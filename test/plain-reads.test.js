const { check } = require('./check');
const { plainReads, readsTheSame } = require('../.test-build/plain-reads');
const deepReplace = require('../.test-build/deep-replace').default;

const names = (raw, values = {}, templates = {}) => {
  const reads = plainReads(raw, values, templates);
  return reads && [...reads.names.keys()].sort();
};

// #646: what a value is worked out from, when its text says so.
check('a plain name is read', names('[[a]]'), ['a']);
check('text with no placeholder reads nothing', names('plain | text'), []);
check('a name read by way of another counts', names('[[a]]', { a: '[[b|title]]', b: 'x' }), ['a', 'b']);
check('a dotted name reads the mapping too', names('[[m.k.j]]'), ['m', 'm.k', 'm.k.j']);
check('a step reading a variable counts', names('[[a|if:b.c|or:d]]'), ['a', 'b', 'b.c', 'd']);
check('a placeholder in a step counts', names('[[a|contains:[[b]]]]'), ['a', 'b']);
check('a mapping is read through', names({ x: ['[[a]]'], '[[k]]': 1 }), ['a', 'k']);
check('a loop ends', names('[[a]]', { a: '[[b]]', b: '[[a]]' }), ['a', 'b']);

// #646: a list made by repeats inside repeats is made from its templates and their own values too.
const tile = { item: { name: '[[who|upper]]' }, default: [{ who: '[[house]]' }] };
check('an item template is read through', names('[[tile]]', {}, { tile }), ['house', 'tile', 'who']);
check('so is one that is repeated', names('[[tile|repeat:rows]]', {}, { tile }), ['house', 'rows', 'tile', 'who']);
check('and one filled in with a mapping', names('[[tile|with:m]]', {}, { tile }), ['house', 'm', 'tile', 'who']);
check(
  "a function's step reads its value and argument",
  names('[[a|shout:b]]', {}, { shout: { function: '[[value]][[inner]]' } }),
  ['a', 'b'],
);
check('any name of a mapping may be the one read', names('[[m.[[k]]]]', { 'm.x': '[[y]]', 'n.x': 1 }), [
  'k',
  'm',
  'm.x',
  'y',
]);

for (const [what, raw, values, templates] of [
  ['a whole name worked out from another', '[[[[k]]]]'],
  ['a name worked out two levels in', '[[m.[[j]].[[k]]]]'],
  ['a variable name worked out for or:', '[[a|or:[[b]]]]'],
  ['a function step', '[[a|my_function]]'],
  ['with: a name worked out', '[[a|with:[[b]]]]'],
  ['log', '[[a|log]]'],
  ['quoted text', '[["x"|if:a]]'],
  [
    'an item template that cleans',
    '[[tile]]',
    {},
    { tile: { item: '[[x]]', variables: [{ name: 'x', clean: '[[value]]' }] } },
  ],
  [
    'an item template with a type',
    '[[tile]]',
    {},
    { tile: { item: '[[x]]', variables: [{ name: 'x', type: 'colour' }] } },
  ],
  ['an item template that reads its own name', '[[tile]]', {}, { tile: { item: '[[__this__]]' } }],
  ['an item template with a setting this does not know', '[[tile]]', {}, { tile: { item: '[[x]]', other: 1 } }],
  ['an item template whose body is not judged', '[[tile]]', {}, { tile: { item: '[["x"|if:a]]' } }],
  ['a placeholder that never closes', 'x [[a'],
  ['a bracket left over', '[[a]]]'],
  ['a value further in that is not judged', '[[a]]', { a: '[[b|repeat:[[c]]]]' }],
]) {
  check(`${what} is not judged`, names(raw, values, templates), undefined);
}

{
  const started = Date.now();
  names(`[[0${'-'.repeat(50000)}!]]`);
  check('a long run of dashes in a name is read in no time', Date.now() - started < 1000, true);
}

const reads = plainReads('[[a]]', { a: '[[b]]', b: 1 });
check('the same values read the same', readsTheSame(reads, { a: '[[b]]', b: 1, other: 2 }), true);
check('a value read by way of another tells them apart', readsTheSame(reads, { a: '[[b]]', b: 2 }), false);
check('a name since given a value does too', readsTheSame(plainReads('[[a]]', {}), { a: 1 }), false);

const keyed = plainReads('[[m.[[k]]]]', { k: 'x', 'm.x': 1 });
check('the same mapping reads the same', readsTheSame(keyed, { k: 'x', 'm.x': 1 }), true);
check('one more key in it tells them apart', readsTheSame(keyed, { k: 'x', 'm.x': 1, 'm.y': 2 }), false);

// Copies that set what a shared value reads each get their own answer; the rest share one.
const itemTemplates = {
  tile: { item: { name: '[[shown|upper]]', same: '[[fixed|upper]]', on: '[["yes"|if:is_two|or:no]]' } },
};
const variables = [
  { rows: [{ who: 'one' }, { who: 'two' }, { who: 'three', shown: 'own' }] },
  { shown: '[[who]]-[[house]]' },
  { is_two: '[[who|is:two]]' },
  { fixed: '[[house]]!' },
  { house: 'home' },
  { no: 'no' },
];
check(
  'each copy reads its own values',
  deepReplace(
    variables,
    {},
    ['[[tile|repeat:rows]]'],
    't',
    undefined,
    true,
    undefined,
    0,
    undefined,
    undefined,
    false,
    {
      itemTemplates,
    },
  ),
  [
    { name: 'ONE-HOME', same: 'HOME!', on: 'no' },
    { name: 'TWO-HOME', same: 'HOME!', on: 'yes' },
    { name: 'OWN', same: 'HOME!', on: 'no' },
  ],
);

const build = (list, content, templates, hass) => {
  const warnings = new Set();
  const built = deepReplace(list, {}, content, 't', hass, true, undefined, 0, undefined, undefined, false, {
    itemTemplates: templates,
    onWarning: (message) => warnings.add(message),
  });
  return { built, warnings: [...warnings] };
};

// A list made by repeats inside repeats, asked for by copies that differ by values it may or may not read.
const nested = {
  inner: { item: '[[prefix]][[key]]-[[icons.[[key]]]]' },
  outer: { item: { group: '[[group]]', on: ['[[inner|repeat:keys]]'] } },
  card: {
    item: { id: '[[id]]', has: '[[id|if:is_x]]', all: '[[made|count]]', first: '[[made.0.on.0]]', made: '[[made]]' },
  },
};
const nestedVariables = [
  { made: ['[[outer|repeat:groups]]'] },
  {
    groups: [
      { group: 'g1', keys: [{ key: 'x' }] },
      { group: 'g2', keys: [{ key: 'x' }, { key: 'y' }] },
    ],
  },
  { icons: { x: 'X', y: 'Y' } },
  { prefix: 'p' },
  { is_x: true },
];
const made = (prefix, x = 'X') => [
  { group: 'g1', on: [`${prefix}x-${x}`] },
  { group: 'g2', on: [`${prefix}x-${x}`, `${prefix}y-Y`] },
];
check(
  'copies share a nested list, but for one that sets what it reads',
  build(
    [
      { cards: [{ id: 1 }, { id: 2 }, { id: 3, prefix: 'own-' }, { id: 4, icons: { x: 'Z', y: 'Y' } }, { id: 5 }] },
      ...nestedVariables,
    ],
    ['[[card|repeat:cards]]'],
    nested,
  ).built.map(({ id, made: list }) => [id, list]),
  [
    [1, made('p')],
    [2, made('p')],
    [3, made('own-')],
    [4, made('p', 'Z')],
    [5, made('p')],
  ],
);

{
  // A chain of item templates near the depth limit, asked for from the top and from further in.
  const chain = { asks: { item: { is: '[[far|if:end]]', far: '[[far]]' } } };
  const last = 7;
  for (let i = 0; i < last; i += 1) chain[`s${i}`] = { item: i === last - 1 ? '[[end]]' : `[[s${i + 1}|with:m]]` };
  const list = [{ far: '[[s0|with:m]]' }, { m: { z: 1 } }, { end: 'end' }, { rows: [{ q: 1 }] }];
  const alone = build(list, { deep: ['[[asks|repeat:rows]]'] }, chain).built.deep;
  const both = build(list, { top: '[[far]]', deep: ['[[asks|repeat:rows]]'], again: '[[far]]' }, chain).built;
  check('the depth limit does not depend on what was asked before', both.deep, alone);
  check('nor does what is asked nearer the top', both.again, both.top);
}

{
  // How often a list made by repeats inside repeats looks at the house is how often it is made.
  let looked = 0;
  const states = new Proxy(
    { 'light.x': { state: 'on' } },
    {
      get: (target, key) => {
        looked += 1;
        return target[key];
      },
      has: (target, key) => {
        looked += 1;
        return key in target;
      },
      getOwnPropertyDescriptor: (target, key) => {
        looked += 1;
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
    },
  );
  const looking = {
    inner: { item: '[[key]]-[[key|prefix:light.|exists]]' },
    outer: { item: { group: '[[group]]', on: ['[[inner|repeat:keys]]'] } },
    card: { item: { id: '[[id]]', all: '[[made|count]]', more: '[[id|if:several]]' } },
  };
  const looks = (cards) => {
    looked = 0;
    const list = [
      { cards },
      { made: '[[outer|repeat:groups]]' },
      { several: '[[made|count|is:2]]' },
      ...nestedVariables.slice(1),
    ];
    const { built } = build(list, ['[[card|repeat:cards]]'], looking, { states });
    check(`${cards.length} copies read a nested list`, built[0], { id: 1, all: 2, more: 1 });
    return looked;
  };
  const one = looks([{ id: 1 }]);
  check('a nested list looks at the house', one > 0, true);
  const six = looks([1, 2, 3, 4, 5, 6].map((id) => ({ id })));
  check('and is not made again for every copy (#646)', six, one);
}
