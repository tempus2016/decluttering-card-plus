const { check } = require('./check');
const { plainReads, readsTheSame } = require('../.test-build/plain-reads');
const deepReplace = require('../.test-build/deep-replace').default;

const names = (raw, values = {}, templates = {}) => {
  const reads = plainReads(raw, values, (name) => name in templates);
  return reads && [...reads.keys()].sort();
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

for (const [what, raw, values, templates] of [
  ['a name worked out from another', '[[m.[[k]]]]'],
  ['a variable name worked out for or:', '[[a|or:[[b]]]]'],
  ['a function step', '[[a|my_function]]'],
  ['with:', '[[a|with:b]]'],
  ['repeat:', '[[a|repeat:b]]'],
  ['quoted text', '[["x"|if:a]]'],
  ['an item template', '[[tile]]', {}, { tile: { item: '[[x]]' } }],
  ['a placeholder that never closes', 'x [[a'],
  ['a bracket left over', '[[a]]]'],
  ['a value further in that is not judged', '[[a]]', { a: '[[b|repeat:c]]' }],
]) {
  check(`${what} is not judged`, names(raw, values, templates), undefined);
}

{
  const started = Date.now();
  names(`[[0${'-'.repeat(50000)}!]]`);
  check('a long run of dashes in a name is read in no time', Date.now() - started < 1000, true);
}

const reads = plainReads('[[a]]', { a: '[[b]]', b: 1 }, () => false);
check('the same values read the same', readsTheSame(reads, { a: '[[b]]', b: 1, other: 2 }), true);
check('a value read by way of another tells them apart', readsTheSame(reads, { a: '[[b]]', b: 2 }), false);
check(
  'a name since given a value does too',
  readsTheSame(
    plainReads('[[a]]', {}, () => false),
    { a: 1 },
  ),
  false,
);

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
