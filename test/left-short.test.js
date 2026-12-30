/*
 * A mapping that takes more mappings filled in inside each other than a build goes deep comes
 * out part-filled (#666). An optional placeholder hid it: a key was empty or false and nothing
 * was said. Said now, but only where the card is wrong for it: a mapping left out on one way
 * and filled in on another is nothing to warn about.
 * Run with `npm test`.
 */
const { check } = require('./check.js');
const deepReplace = require('../.test-build/deep-replace.js').default;

console.warn = () => {};
const build = (content, variables, { quiet = new Set(), hass = { states: {} }, itemTemplates = {} } = {}) => {
  const said = [];
  const built = deepReplace(variables, {}, content, 'cam', hass, quiet, undefined, 0, undefined, undefined, false, {
    itemTemplates,
    onWarning: (message) => said.push(message),
  });
  return { built, said };
};
const chain = (count, end = 'end') =>
  [...Array(count).keys()].flatMap((own) => [
    { [`_m${own}`]: { k: own === count - 1 ? end : `[[m${own + 1}.k?]]` } },
    { [`m${own}`]: `[[_m${own}]]` },
  ]);
const asks = { v: '[[m0.k|is:end]]' };
const warning = (names) =>
  `decluttering-card-plus: ${names} could not be filled in all the way, as that takes more than 8 variables filled in ` +
  'inside each other. It is empty or wrong on this card. Shorten the chain of variables it reads.';

check('eight mappings deep comes out right and says nothing (#666)', build(asks, chain(8)), {
  built: { v: true },
  said: [],
});
check('nine deep says which key is wrong (#666)', build(asks, chain(9)), {
  built: { v: false },
  said: [warning('[[m0.k]]')],
});
check('a long chain names five keys at most (#666)', build(asks, chain(30)).said, [
  warning('[[m0.k]], [[m1.k]], [[m2.k]], [[m3.k]], [[m4.k]], …'),
]);
check('a quiet build says nothing (#666)', build(asks, chain(9), { quiet: true }).said, []);
// A card kept quiet while the dashboard's library loads builds again once it has, when it is told to.
const told = [];
const hushed = (count) =>
  deepReplace(chain(count), {}, asks, 'cam', { states: {} }, true, undefined, 0, undefined, undefined, false, {
    onLeftShort: () => told.push(count),
  });
hushed(6);
hushed(12);
check('but lets the card know there is something to look into (#666)', told, [12]);
// Read plainly, the value is filled in by a later pass, though the mappings were left out as before.
const plain = chain(12).map((each) => JSON.parse(JSON.stringify(each).replaceAll('.k?]]', '.k]]')));
check('a card right all the same says nothing (#666)', build({ v: '[[m0.k]]' }, plain), {
  built: { v: 'end' },
  said: [],
});
check(
  'nor does one whose value is empty at the end of the chain (#666)',
  build({ v: '[[m0.k|or:"none"]]' }, chain(12, '')).said,
  [],
);

// A card building again is told again, for `strict:`, without being built twice each time.
const lookups = [];
const heard = new Set();
let count = 0;
const hass = new Proxy({ states: {} }, { get: (target, key) => ((count += 1), target[key]) });
const again = [1, 2, 3].map(() => {
  count = 0;
  const { said } = build(asks, chain(9), { quiet: heard, hass });
  lookups.push(count);
  return said.length;
});
check('a card building again says it each time (#666)', again, [1, 1, 1]);
check('and is only looked into the first time (#666)', lookups[1] < lookups[0] && lookups[1] === lookups[2], true);

// The build after a checked one goes no deeper than any other.
check('the check leaves the limit as it was (#666)', build(asks, chain(9), { quiet: true }).built, { v: false });

// Mappings that lead back to each other: more ways round than the check has room for.
const size = [...Array(9).keys()];
const round = size.flatMap((own) => [
  { [`_m${own}`]: Object.fromEntries(size.map((to) => [`k${to}`, `[[m${to}.k${(to + own) % 9}|is:x?]]`])) },
  { [`m${own}`]: `[[_m${own}]]` },
]);
const cost = (quiet) => {
  count = 0;
  build({ v: '[[m0.k3|is:x?]]' }, round, { quiet, hass });
  return count;
};
const [unchecked, checked] = [cost(true), cost(new Set())];
if (process.env.SHOW) console.log(unchecked, checked);
check('looking into mappings that all lead round to each other stops early (#666)', checked <= unchecked + 5000, true);
