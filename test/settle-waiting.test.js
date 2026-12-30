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

/*
 * A key that reads another key of its own filled-in mapping through a step (#666): inside the
 * one fill that finds `m.b`, `m.a` is not there yet, and a step with an answer for an unset
 * value gave it. `[[m.b]]` came out false beside a `[[m]]` that showed b as true.
 */
const yes = itemTemplates;
const ownKeys = (label, mapping, b, { others = [], m = '[[_m]]', source, whole, hass, extras } = {}) => {
  const variables = [{ _m: mapping }, ...others, { m }];
  const said = (content) => run({ v: content }, variables, hass, extras ?? { itemTemplates: yes }).v;
  check(`${label}: the dotted name (#666)`, said('[[m.b]]'), b);
  check(`${label}: the filled-in mapping (#666)`, said('[[m]]'), whole ?? { ...mapping, b });
  check(`${label}: the source mapping (#666)`, said('[[_m]]'), source ?? { ...mapping, b });
};
ownKeys('is:', { a: 'both', b: '[[m.a|is:both]]' }, true);
ownKeys('is: with another value', { a: 'none', b: '[[m.a|is:both]]' }, false);
ownKeys('is: and a merge with nothing', { a: 'both', b: '[[m.a|is:both]]' }, true, {
  others: [{ extra: null }],
  m: '[[_m|merge:extra]]',
});
ownKeys('is: and a merge that changes the key read', { a: 'none', b: '[[m.a|is:both]]' }, true, {
  others: [{ extra: { a: 'both' } }],
  m: '[[_m|merge:extra]]',
  whole: { a: 'both', b: true },
});
ownKeys('bool', { a: 'yes', b: '[[m.a|bool]]' }, true);
ownKeys('not', { a: true, b: '[[m.a|not]]' }, false);
ownKeys('default:', { a: 'both', b: '[[m.a|default:x]]' }, 'both');
ownKeys('or:', { a: 'both', b: '[[m.a|or:other]]' }, 'both', { others: [{ other: 'x' }] });
ownKeys('exists', { a: 'light.a', b: '[[m.a|exists]]' }, true, { hass: { states: { 'light.a': { state: 'on' } } } });
ownKeys('count', { a: [1, 2], b: '[[m.a|count]]' }, 2);
ownKeys('contains:', { a: 'x both', b: '[[m.a|contains:both]]' }, true);

const labels = { others: [{ label: 'shown' }, { no: 'hidden' }] };
ownKeys('if: that holds', { a: true, b: '[[label|if:m.a|or:no]]' }, 'shown', labels);
ownKeys('if: that does not', { a: false, b: '[[label|if:m.a|or:no]]' }, 'hidden', labels);
ownKeys('unless: that holds', { a: false, b: '[[label|unless:m.a|or:no]]' }, 'shown', labels);
ownKeys('unless: that does not', { a: true, b: '[[label|unless:m.a|or:no]]' }, 'hidden', labels);
ownKeys('or: naming the key', { a: 'both', b: '[[unset|or:m.a]]' }, 'both');
ownKeys('an optional one', { a: 'both', b: '[[m.a?]]' }, 'both');
ownKeys('a key of a key', { a: { x: 'both' }, b: '[[m.a.x|is:both]]' }, true);
ownKeys('a key named by a placeholder', { a: 'both', b: '[[m.[[key]]|is:both]]' }, true, { others: [{ key: 'a' }] });
ownKeys('by way of another variable', { a: 'both', b: '[[z|is:both]]' }, true, { others: [{ z: '[[m.a]]' }] });
ownKeys('in an item template', { a: 'both', b: '[[tpl|with]]' }, true, {
  extras: { itemTemplates: { tpl: { item: '[[m.a|is:both]]' } } },
});

// Each key reads the next through a step, so each is right only once the next one is.
const chain = [
  ['b', '[[m.c|is:true]]'],
  ['c', '[[m.d|is:both]]'],
  ['d', 'both'],
];
const chained = { b: true, c: true, d: 'both' };
for (const [order, links] of [
  ['first to last', chain],
  ['last to first', [...chain].reverse()],
]) {
  ownKeys(`a chain written ${order}`, Object.fromEntries(links), true, { whole: chained, source: chained });
}

// `a` is not there until `cam` is, and `cam` reads the mapping back.
const cam = [
  { first: '[[x.entity]]' },
  { x: '[[cam.extra]]' },
  { cam: '[[base]]' },
  { base: { weather: 'both', extra: { entity: 'sun.sun' }, back: '[[m.b]]' } },
];
ownKeys('a key from a mapping still being filled in', { a: '[[cam.weather?]]', b: '[[m.a|is:both]]' }, true, {
  others: cam,
  whole: { a: 'both', b: true },
  source: { a: 'both', b: true },
});

// What is not there still reads as unset.
ownKeys('a key it does not have, with default:', { a: 1, b: '[[m.zz|default:x]]' }, 'x');
ownKeys('a key it does not have, with is:', { a: 1, b: '[[m.zz|is:both]]' }, false);

// Keys that lead back to themselves have no one answer: each gives what it gave before #666.
ownKeys('a key that reads itself', { a: 1, b: '[[m.b|default:x]]' }, 'x');
const upper = { b: '[[m.b|upper|default:x]]' };
ownKeys('a key that reads itself and changes it', upper, 'x', { whole: { b: 'X' }, source: { b: 'X' } });
const each = { b: false, c: false };
ownKeys('two keys that read each other', { b: '[[m.c|not]]', c: '[[m.b|not]]' }, true, { whole: each, source: each });

// Two other variables that read each other's keys: following them has to end, and nothing is filled in.
const astray = [{ x: '[[y.a]]' }, { y: '[[x.b]] [[y.c]]' }];
const lost = { a: '[[x.k]]', b: false };
ownKeys('a key from variables that go round for ever', { a: '[[x.k]]', b: '[[m.a|is:both]]' }, false, {
  others: astray,
  whole: lost,
  source: lost,
});

// Counted, not timed. Every build looks at hass, so its lookups count the builds.
const lookupsOf = (variables, content, extras) => {
  let lookups = 0;
  const hass = new Proxy({ states: {} }, { get: (target, key) => ((lookups += 1), target[key]) });
  return { built: run(content, variables, hass, extras), lookups };
};
const mappings = (count, keys) => {
  const names = [...Array(count).keys()];
  const variables = names.flatMap((name) => [
    { [`_m${name}`]: keys(name, (name + 1) % count) },
    { [`m${name}`]: `[[_m${name}]]` },
  ]);
  return [variables, Object.fromEntries(names.map((name) => [`v${name}`, `[[m${name}.b]]`]))];
};
const allTrue = (built) => Object.values(built).every((value) => value === true);
const apart = lookupsOf(...mappings(12, (own) => ({ a: 'both', b: `[[m${own}.a|is:both]]` })));
check('twelve mappings that read themselves all come out right (#666)', allTrue(apart.built), true);
check('and look at hass 100 times at most (#666)', apart.lookups > 0 && apart.lookups <= 100, true);
const ring = (count) =>
  lookupsOf(...mappings(count, (own, next) => ({ a: 'both', b: `[[m${own}.a|is:both]]`, c: `[[m${next}.b]]` })));
const four = ring(4);
check('four that read each other as well all come out right (#666)', allTrue(four.built), true);
check('and look at hass 324 times at most (#666)', four.lookups <= 324, true);
// Past what one build may fill in again, a name can be left as it was, but the build ends quickly.
check('eight that read each other look at hass 2500 times at most (#666)', ring(8).lookups <= 2500, true);
// Read plainly or through a function template's step, a key waits by itself: the counts before #666.
const plain = lookupsOf(...mappings(4, (own) => ({ a: true, b: `[[m${own}.a]]` })));
check(
  'mappings that read themselves plainly are filled in once (#666)',
  [allTrue(plain.built), plain.lookups],
  [true, 20],
);
const viaFunction = lookupsOf(...mappings(4, (own) => ({ a: true, b: `[[m${own}.a|yes]]` })), { itemTemplates: yes });
check(
  'and so are ones that read themselves through a function step (#666)',
  [allTrue(viaFunction.built), viaFunction.lookups],
  [true, 24],
);

// Filling a mapping in again has room of its own, so big texts leave the rest of the card as much as before.
const [heavy, asked] = mappings(6, (own) => ({
  a: 'both',
  b: `[[m${own}.a|is:both]]`,
  c: '[[long]]',
  d: '[[long]]',
}));
const texts = { one: '[[long]]', two: '[[long]]', three: '[[long]]' };
const roomy = run({ ...texts, ...asked }, [{ long: 'x'.repeat(250000) }, ...heavy], { states: {} });
check(
  'big mappings filled in again leave the room the rest of the card needs (#666)',
  Object.keys(texts).map((name) => roomy[name].length),
  [250000, 250000, 250000],
);

/*
 * A mapping first filled in so deep that one it reads was past the depth limit (#666). Mappings
 * that have nothing to do with each other are filled in inside each other, so seven of them
 * ahead of `show` left `cam` out of its fill, and that fill was kept for the whole card.
 */
const fillers = (count) =>
  [...Array(count).keys()].flatMap((own) => [
    { [`use${own}`]: `[[m${own}.a]]` },
    { [`_m${own}`]: { a: 1 } },
    { [`m${own}`]: `[[_m${own}]]` },
  ]);
const deepShow = (count, { ele, show = '[[_show]]', weather = 'both', camFirst = false, own = '' }) => {
  const cam = { [`cam${own}`]: `[[base${own}]]` };
  return [
    ...(camFirst ? [cam] : []),
    ...fillers(count),
    { [`_show${own}`]: { button: `[[weather${own}|is:both]]`, ele } },
    { [`show${own}`]: show },
    { [`weather${own}`]: `[[cam${own}.weather?]]` },
    { [`base${own}`]: { weather } },
    ...(camFirst ? [] : [cam]),
    { extra: null },
  ];
};
for (const [label, options, value] of [
  ['read plainly', { ele: '[[show.button]]' }, true],
  ['read through a function step', { ele: '[[show.button|yes]]' }, true],
  ['with cam listed first', { ele: '[[show.button|yes]]', camFirst: true }, true],
  ['merged with nothing', { ele: '[[show.button|yes]]', show: '[[_show|merge:extra]]' }, true],
  ['that really is false', { ele: '[[show.button|yes]]', weather: 'none' }, false],
]) {
  for (let count = 0; count <= 12; count += 1) {
    const variables = deepShow(count, options);
    check(
      `a key ${label} behind ${count} other mappings (#666)`,
      ['[[show]]', '[[show.button]]', '[[show.ele]]'].map(
        (v) => run({ v }, variables, undefined, { itemTemplates: yes }).v,
      ),
      [{ button: value, ele: value }, value, value],
    );
  }
}
// Inside a `with:` body, which is a build further in itself.
check(
  'a mapping first filled in too deep is right in a with: body as well (#666)',
  run({ v: '[[outer|with]]' }, deepShow(7, { ele: '[[show.button|yes]]' }), undefined, {
    itemTemplates: { ...yes, outer: { item: { in: '[[inner|with]]' } }, inner: { item: '[[show]]' } },
  }),
  { v: { in: { button: true, ele: true } } },
);

// A hundred in one template, each left short the same way: the cap is past what a big template needs.
const hundred = [...Array(100).keys()];
const many = lookupsOf(
  [
    ...fillers(7),
    ...hundred.flatMap((own) => deepShow(0, { ele: `[[show${own}.button]]`, show: `[[_show${own}]]`, own })),
  ],
  Object.fromEntries(hundred.map((own) => [`v${own}`, `[[show${own}]]`])),
);
check(
  'a hundred mappings first filled in too deep all come out right (#666)',
  Object.values(many.built).filter(({ button, ele }) => button === true && ele === true).length,
  100,
);
check('and look at hass 2200 times at most (#666)', many.lookups > 0 && many.lookups <= 2200, true);

// Mappings that all read each other go past the limit whichever is first: making those fills again must not multiply.
const twelve = [...Array(12).keys()];
const everyOther = lookupsOf(
  twelve.flatMap((own) => [
    {
      [`_m${own}`]: {
        there: true,
        ...Object.fromEntries(twelve.map((other) => [`of${other}`, `[[m${other}.there]]`])),
      },
    },
    { [`m${own}`]: `[[_m${own}]]` },
  ]),
  Object.fromEntries(twelve.map((own) => [`v${own}`, `[[m${own}]]`])),
);
check(
  'twelve mappings that all read each other all fill in (#666)',
  Object.values(everyOther.built).every((mapping) => Object.values(mapping).every((value) => value === true)),
  true,
);
check('and look at hass 15500 times at most (#666)', everyOther.lookups <= 15500, true);

// Each key falls back to the next mapping's, all the way round, so no fill ever finds an answer. Making
// one again while the names it left out are unfinished had these at 24844 lookups for ten and 126552 for eleven.
const ringOf = (count, keys) =>
  [...Array(count).keys()].flatMap((own) => [
    {
      [`_m${own}`]: {
        name: `r${own}`,
        ...Object.fromEntries(keys.map((key) => [key, `[[m${(own + 1) % count}.${key}?]]`])),
      },
    },
    { [`m${own}`]: `[[_m${own}]]` },
  ]);
const wholeOf = (count) => Object.fromEntries([...Array(count).keys()].map((own) => [`v${own}`, `[[m${own}]]`]));
for (const keys of [['icon'], ['icon', 'color', 'label', 'unit']]) {
  for (let count = 8; count <= 12; count += 1) {
    const { built, lookups } = lookupsOf(ringOf(count, keys), wholeOf(count));
    const label = `${count} mappings whose ${keys.length} optional keys lead round to each other`;
    check(
      `${label} leave those out (#666)`,
      built,
      Object.fromEntries([...Array(count).keys()].map((own) => [`v${own}`, { name: `r${own}` }])),
    );
    check(`${label} look at hass 750 times at most (#666)`, lookups > 0 && lookups <= 750, true);
  }
}
// The same in a line that does end, listed last one first: twelve came to 103324 lookups.
const line = lookupsOf(
  [...Array(12).keys()]
    .reverse()
    .flatMap((own) => [
      { [`_m${own}`]: { name: `r${own}`, icon: own === 11 ? 'mdi:lamp' : `[[m${own + 1}.icon?]]` } },
      { [`m${own}`]: `[[_m${own}]]` },
    ]),
  wholeOf(12),
);
check(
  'twelve mappings that hand a key along all get it (#666)',
  Object.values(line.built).filter(({ icon }) => icon === 'mdi:lamp').length,
  12,
);
check('and look at hass 12000 times at most (#666)', line.lookups > 0 && line.lookups <= 12000, true);
// Forty, listed first one first, take more than one build may make again: what is left stays as it was, in good time.
const long = lookupsOf(
  [...Array(40).keys()].flatMap((own) => [
    { [`_m${own}`]: { name: `r${own}`, icon: own === 39 ? 'mdi:lamp' : `[[m${own + 1}.icon?]]` } },
    { [`m${own}`]: `[[_m${own}]]` },
  ]),
  wholeOf(40),
);
check(
  'forty mappings that hand a key along keep the rest of what they hold (#666)',
  Object.values(long.built).map(({ name }) => name),
  [...Array(40).keys()].map((own) => `r${own}`),
);
check('and look at hass 2500 times at most (#666)', long.lookups > 0 && long.lookups <= 2500, true);

/*
 * Each key of a mapping made by `clean:` was filled in by a build of its own, and each of those
 * filled in all the others again inside itself: four keys looked at hass 1980 times (#646).
 */
const tidyKeys = [...Array(4).keys()];
const tidied = (content) => {
  let lookups = 0;
  const hass = new Proxy({ states: {} }, { get: (target, key) => ((lookups += 1), target[key]) });
  const built = deepReplace(
    [{ which: 'k3' }],
    {
      variables: [
        { name: 'room', default: { k0: 'b0', k1: 'b1', k2: 'b2' }, clean: '[[tidy|with:__this__]]' },
        ...tidyKeys.map((own) => ({ name: `use${own}`, default: `[[room.k${own}]]` })),
        'which',
      ],
    },
    content,
    't',
    hass,
    true,
    undefined,
    0,
    undefined,
    [],
    false,
    {
      itemTemplates: {
        tidy: {
          defaults: { k3: '[[k0]] too' },
          item: Object.fromEntries(tidyKeys.map((own) => [`k${own}`, `[[k${own}]]`])),
        },
      },
    },
  );
  return { built, lookups };
};
const oneKey = tidied({ v: '[[use3]]' });
check('one key of a cleaned mapping fills in (#646)', oneKey.built, { v: 'b0 too' });
check('and looks at hass 60 times at most (#646)', oneKey.lookups > 0 && oneKey.lookups <= 60, true);
const allKeys = tidied(Object.fromEntries(tidyKeys.map((own) => [`v${own}`, `[[use${own}]]`])));
check('every key of a cleaned mapping fills in (#646)', allKeys.built, { v0: 'b0', v1: 'b1', v2: 'b2', v3: 'b0 too' });
check('and looks at hass 200 times at most (#646)', allKeys.lookups > 0 && allKeys.lookups <= 200, true);
check('a worked-out key of a cleaned mapping fills in (#646)', tidied({ v: '[[room.[[which]]]]' }).built, {
  v: 'b0 too',
});

// The key is only known once `which` is filled in, and what it comes to is not text (#646).
const workedOut = [
  { which: 'q' },
  { base: { q: '[[mode|is:on?]]' } },
  { marks: '[[wrap|with:base]]' },
  { mode: 'off' },
  { other: { r: 1 } },
  { asks: '[[marks.q]]' },
];
check(
  'a worked-out key falls through to or: as a written one does (#646)',
  ['[[marks.[[which]]|or:other]]', '[[marks.q|or:other]]'].map(
    (v) => run({ v }, workedOut, undefined, { itemTemplates: { wrap: { item: { q: '[[q]]' } } } }).v,
  ),
  ['false', 'false'],
);
