/*
 * A variable that is a mapping only once it is filled in, filled in while another one it reads
 * was still being worked out (#666): what it reads was not there yet, so a key came out false,
 * and that fill was kept and handed to every later build. Which value a dotted name got then
 * depended on which name was asked for first.
 * Run with `npm test`.
 */
const { check } = require('./check.js');
const deepReplace = require('../.test-build/deep-replace.js').default;

const run = (content, variables, hass, extras) =>
  deepReplace(
    JSON.parse(JSON.stringify(variables)),
    {},
    content,
    't',
    hass,
    true,
    undefined,
    0,
    undefined,
    [],
    false,
    extras,
  );

// The order matters: `first` fills x, x fills cam, and cam fills show while cam is unfinished.
const house = ({ show = '[[_show]]', weather = 'both', ele = '[[show.button]]' } = {}) => [
  { first: '[[x.entity]]' },
  { _show: { button: '[[weather|is:both]]', ele } },
  { weather: '[[cam.weather?]]' },
  { x: '[[cam.extra]]' },
  { cam: '[[base]]' },
  { base: { weather, extra: { entity: 'sun.sun' } } },
  { show },
];

const agrees = (label, variables, value, extras) => {
  const whole = { v: { button: value, ele: value } };
  check(`${label}: the source mapping (#666)`, run({ v: '[[_show]]' }, variables, undefined, extras), whole);
  check(`${label}: the filled-in mapping (#666)`, run({ v: '[[show]]' }, variables, undefined, extras), whole);
  check(`${label}: its dotted name (#666)`, run({ v: '[[show.ele]]' }, variables, undefined, extras), { v: value });
};

agrees('a plain reference', house(), true);
agrees('a value that really is false', house({ weather: 'none' }), false);
const merged = [...house({ show: '[[_show|merge:extra_keys]]' }), { extra_keys: null }];
agrees('a merge with nothing', merged, true);
const itemTemplates = {
  yes: { parameters: [], defaults: { on: true, off: false }, function: '[[on|if:value|or:off|bool]]' },
};
const stepped = [...house({ show: '[[_show|merge:extra_keys]]', ele: '[[show.button|yes]]' }), { extra_keys: null }];
agrees('a function template step', stepped, true, { itemTemplates });

// Counted, not timed: a fill that waited is used again where it would wait again, so mappings
// that read each other's dotted names are not filled in once more for every way between them.
const readsFor = (count) => {
  let reads = 0;
  const states = new Proxy(
    { 'light.a': { entity_id: 'light.a', state: 'on' } },
    {
      get: (target, key) => {
        reads += 1;
        return target[key];
      },
      has: (target, key) => {
        reads += 1;
        return key in target;
      },
      getOwnPropertyDescriptor: (target, key) => {
        reads += 1;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    },
  );
  const names = [...Array(count).keys()];
  const variables = names.flatMap((own) => [
    {
      [`_m${own}`]: Object.fromEntries([
        ['there', '[[lamp|exists]]'],
        ...names.filter((other) => other !== own).map((other) => [`of${other}`, `[[m${other}.there]]`]),
      ]),
    },
    { [`m${own}`]: `[[_m${own}]]` },
  ]);
  const content = Object.fromEntries(names.map((name) => [`v${name}`, `[[m${name}]]`]));
  const built = run(content, [...variables, { lamp: 'light.a' }], { states });
  const right = Object.values(built).every(
    (mapping) => Object.keys(mapping).length === count && Object.values(mapping).every((value) => value === true),
  );
  return { reads, right };
};
for (const [count, limit] of [
  [3, 10],
  [4, 19],
]) {
  const { reads, right } = readsFor(count);
  check(`${count} mappings that read each other all fill in (#666)`, right, true);
  check(`${count} mappings that read each other look the lamp up ${limit} times at most (#666)`, reads <= limit, true);
}

// The same variables once for each of a few rooms, each reading the next one's, so fills wait on
// each other all the way round. Every build looks at `hass`, so its lookups count the builds: a
// wait still counted after it had ended had each fill made again, three to five times as many.
const lookupsFor = (count) => {
  let lookups = 0;
  const hass = new Proxy(
    { states: {} },
    {
      get: (target, key) => {
        lookups += 1;
        return target[key];
      },
    },
  );
  const rooms = [...Array(count).keys()];
  const variables = rooms.flatMap((own) => {
    const next = (own + 1) % count;
    return [
      { [`first${own}`]: `[[x${own}.entity]]` },
      {
        [`_show${own}`]: {
          button: `[[weather${own}|is:both]]`,
          ele: `[[show${next}.button]]`,
          link: `[[cam${next}.weather]]`,
        },
      },
      { [`weather${own}`]: `[[cam${own}.weather?]]` },
      { [`x${own}`]: `[[cam${own}.extra]]` },
      { [`cam${own}`]: `[[base${own}]]` },
      { [`base${own}`]: { weather: 'both', extra: { entity: 'sun.sun' }, link: `[[show${next}.button]]` } },
      { [`show${own}`]: `[[_show${own}]]` },
    ];
  });
  const content = Object.fromEntries(rooms.map((room) => [`v${room}`, `[[show${room}]]`]));
  const right = Object.values(run(content, variables, hass)).every(
    ({ button, ele, link }) => button === true && ele === true && link === 'both',
  );
  return { lookups, right };
};
for (const [count, limit] of [
  [3, 1200],
  [4, 11000],
]) {
  const { lookups, right } = lookupsFor(count);
  check(`${count} rooms that wait on each other all fill in (#666)`, right, true);
  check(`${count} rooms that wait on each other are built (#666)`, lookups > 0, true);
  check(`${count} rooms that wait on each other look at hass ${limit} times at most (#666)`, lookups <= limit, true);
}
