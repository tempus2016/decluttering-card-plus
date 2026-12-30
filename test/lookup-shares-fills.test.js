/*
 * #646: every build of a lookup in the debug report filled in all of the card's mappings again.
 * They share what they work out now. Run with `npm test`.
 */
const { check } = require('./check');
const deepReplace = require('../.test-build/deep-replace.js').default;
const { sharingFills } = require('../.test-build/deep-replace.js');
const { newTrace, variableRows } = require('../.test-build/trace.js');
const { withStateScope } = require('../.test-build/variables.js');
const { tryScopes, tryInReport } = require('../.test-build/report-try.js');

console.warn = () => {};

// Counted, not timed: every `|state` step reads its entity from hass.
let reads = 0;
const states = new Proxy(
  { 'light.a': { entity_id: 'light.a', state: 'on', attributes: {} } },
  { get: (target, key) => ((reads += key === 'light.a' ? 1 : 0), target[key]) },
);
const hass = withStateScope({ states }, ['light.a']);

const builderFor = (variables, itemTemplates = {}) => {
  return (content, onMissing, values, trace) =>
    deepReplace(values ?? variables, {}, content, 't', hass, true, onMissing, 0, trace, undefined, false, {
      itemTemplates,
    });
};
const scopeFor = (variables, itemTemplates) => {
  const evaluate = builderFor(variables, itemTemplates);
  const trace = newTrace();
  const built = evaluate({ out: 'x' }, () => {}, undefined, trace);
  const section = { variables: variableRows(variables, {}), trace, built, evaluate };
  return tryScopes([{ label: '"t"', chain: [], ms: 1, sections: [section] }])[0];
};
const readsOf = (run) => {
  reads = 0;
  run();
  return reads;
};

{
  // `other` reads a key of `show`, so every build of this card fills `show` in, whatever it is for.
  const card = [
    { _show: Object.fromEntries([...Array(20).keys()].map((n) => [`k${n}`, `${n} [[lamp|state]]`])) },
    { show: '[[_show]]' },
    { other: '[[show.k1]]' },
    { lamp: 'light.a' },
    { plain: 'text' },
  ];
  const evaluate = builderFor(card);
  const once = readsOf(() => evaluate({ value: '[[plain]]' }, () => {}));
  const scope = scopeFor(card);
  const looked = readsOf(() =>
    check('the value is right', tryInReport(scope, '[[plain]]', [], true).whole.value, 'text'),
  );
  check('one build fills the mapping in (#646)', once > 0, true);
  check('a lookup does it once, not once a build (#646)', looked, once);
  check(
    'and the next lookup reads the states afresh (#646)',
    readsOf(() => tryInReport(scope, '[[plain]]', [], true)),
    once,
  );
}

{
  const card = [{ _m: { a: '[[lamp|state]]' } }, { m: '[[_m]]' }, { lamp: 'light.a' }];
  const evaluate = builderFor(card);
  const one = () => evaluate({ value: '[[m.a]]' }, () => {}).value;
  const alone = readsOf(one);
  check(
    'nested, what is shared is kept until the outer one is done',
    readsOf(() => sharingFills(() => [sharingFills(one), one()])),
    alone,
  );
  check(
    'one that throws leaves nothing behind',
    readsOf(() => {
      try {
        sharingFills(() => {
          one();
          throw new Error('stop');
        });
      } catch {
        one();
      }
    }),
    2 * alone,
  );
}

/* Cards made at random: a lookup says what each build gives on its own. */
let seed = 646;
const random = (most) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return Math.floor(seed / 65536) % most;
};
const KEYS = ['m.a', 'm.b', 'n.a', 'n.b', 'c', 'd', 'e'];
const written = (from) => {
  const name = () => KEYS[from + random(KEYS.length - from)];
  return [
    () => `[[${name()}]]`,
    () => `[[${name()}|is:x]]`,
    () => `[[${name()}|default:z]]`,
    () => `[[${name()}?]]`,
    () => `[[c|if:${name()}|or:d]]`,
    () => `[[wrap|with:q=e]]`,
    () => `[[lamp|state]] [[${name()}]]`,
  ][random(7)]();
};
const items = { wrap: { item: { v: '[[q]] [[m.a]]' } } };
let differs = 0;
for (let round = 0; round < 250; round += 1) {
  const value = (from) => (from < KEYS.length && random(4) ? written(from) : ['x', 'y', true][random(3)]);
  const card = [
    { _m: { a: value(1), b: value(2) } },
    { m: random(2) ? '[[_m]]' : '[[_m|merge:n]]' },
    { _n: { a: value(3), b: value(4) } },
    { n: '[[_n]]' },
    { c: value(5) },
    { d: value(6) },
    { e: 'x' },
    { lamp: 'light.a' },
  ];
  const scope = scopeFor(card, items);
  const evaluate = builderFor(card, items);
  for (const asked of ['[[m]]', '[[m.b]]', written(0), `${written(0).replace(/\?/, '').slice(0, -2)}|upper]]`]) {
    const said = tryInReport(scope, asked, [], true);
    const alone = (text) => evaluate({ value: text }, () => {})?.value;
    const text = alone(`<${asked}>`);
    const steps = said.steps.every((step) => JSON.stringify(alone(step.written)) === JSON.stringify(step.value));
    const same =
      steps &&
      JSON.stringify(said.whole.value) === JSON.stringify(alone(asked)) &&
      said.inText === (typeof text === 'string' ? text.slice(1, -1) : undefined);
    if (!same) differs += 1;
  }
}
check('a lookup in a card made at random says what each build gives on its own (#646)', differs, 0);
