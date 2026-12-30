/*
 * #646: looking a placeholder up built the whole card again for every variable the value reads,
 * to find out whether it was made out of a secret. What could be is told from how it is written
 * first, and only that is built. Run with `npm test`.
 */
const { check } = require('./check');
const deepReplace = require('../.test-build/deep-replace.js').default;
const { newTrace, variableRows } = require('../.test-build/trace.js');
const { resolveVariables } = require('../.test-build/variables.js');
const { tryScopes, tryInReport } = require('../.test-build/report-try.js');
const { secretReach } = require('../.test-build/secret-reach.js');

console.warn = () => {};

/** What the box says for a placeholder in every build of a card, and how many builds that took. */
function box(variables, template = {}, itemTemplates = {}, content = { out: 'x' }) {
  let builds = 0;
  const evaluate = (what, onMissing, values, trace) => {
    builds += 1;
    const extras = { itemTemplates };
    return deepReplace(
      values ?? variables,
      values ? {} : template,
      what,
      't',
      undefined,
      true,
      onMissing,
      0,
      trace,
      undefined,
      false,
      extras,
    );
  };
  const trace = newTrace();
  const built = evaluate(content, () => {}, undefined, trace);
  const section = { variables: variableRows(variables, template), trace, built, evaluate };
  const written = () => ({ variables: resolveVariables(variables, template), template, itemTemplates });
  const ask = (withWritten) => {
    const reports = [
      { label: '"t"', chain: [], ms: 1, sections: [{ ...section, ...(withWritten ? { written } : {}) }] },
    ];
    const scopes = tryScopes(reports);
    return (expression, scope = 0) => {
      builds = 0;
      return { said: tryInReport(scopes[scope], expression, reports, true), builds };
    };
  };
  return { fast: ask(true), slow: ask(false) };
}

/* ------------------------------------------------------------ how many builds */

{
  const parts = Object.fromEntries([...Array(30).keys()].map((n) => [`k${n}`, `[[v${n}|upper]]`]));
  const values = [...Array(30).keys()].map((n) => ({ [`v${n}`]: `[[w${n}]]!` }));
  const reads = [...Array(30).keys()].map((n) => ({ [`w${n}`]: `text ${n}` }));
  const { fast, slow } = box([{ big: parts }, ...values, ...reads]);
  const quick = fast('[[big]]');
  check('a mapping of thirty formulas is not built once for each (#646)', quick.builds <= 3, true);
  check('which it was', slow('[[big]]').builds > 30, true);
  check('and says the same', quick.said, slow('[[big]]').said);

  const one = box([
    { big: { ...parts, last: '[[locked|upper]]' } },
    { locked: '[[pin]]' },
    { pin: 4321 },
    ...values,
    ...reads,
  ]);
  const kept = one.fast('[[big]]');
  check('with one secret in it, only what could reach it is built', kept.builds <= 6, true);
  check('and it stays hidden', JSON.stringify(kept.said).includes('4321'), false);
  check('as it was', kept.said, one.slow('[[big]]').said);
}

{
  // A worked-out name that comes to a whole mapping: this never came back.
  const { fast, slow } = box([{ m: { a: 'x', b: '[[c]]' } }, { c: 'pin' }]);
  const { said, builds } = fast('[[[[m]]]]');
  check(
    'a name that comes to a mapping is not followed for ever (#646)',
    [said.whole.kind, builds < 6],
    ['unresolved', true],
  );
  check('nor when every name is built', slow('[[[[m]]]]').builds < 6, true);
}

/* ------------------------------------------- everything a secret can come through */

const ITEMS = {
  body: { item: { a: '[[thing]]' }, default: [{ thing: '[[pin]]' }] },
  plainbody: { item: { a: '[[other]]' } },
  wrapfn: { function: '[[value|or:pin]]' },
};
const ways = {
  'by name': [{ x: '[[pin]]' }],
  'by way of another': [{ x: '[[y]]' }, { y: 'a [[z]] b' }, { z: '[[pin]]' }],
  'by a key': [{ x: '[[door.pin]]' }, { door: { pin: 4321 } }],
  'as a step’s target': [{ x: '[[nothing|or:pin]]' }],
  'in a mapping': [{ x: '[[m]]' }, { m: { a: { b: '[[pin]]' } } }],
  'in a list': [{ x: '[[m]]' }, { m: ['a', '[[pin]]'] }],
  'by a worked-out key': [{ x: '[[door.[[which]]]]' }, { which: 'pin' }, { door: { pin: 4321 } }],
  'by a worked-out name': [{ x: '[[[[which]]]]' }, { which: 'pin' }],
  'by a name worked out further down': [
    { x: '[[y]]' },
    { y: '[[door.[[k]]]]' },
    { k: '[[j]]' },
    { j: 'pin' },
    { door: { pin: 1 } },
  ],
  'by an item template’s default': [{ x: '[[body|with:q=1]]' }],
  'by a function template': [{ x: '[[nothing|wrapfn]]' }],
  'by a body in place': [{ x: '[["[[pin]]"|with:q=1]]' }],
  'by a merge': [{ x: '[[m|merge:n]]' }, { m: { a: 1 } }, { n: { b: '[[pin]]' } }],
  'by a value under another of its name': [{ x: '[[x|or:plain]]' }, { x: '[[pin]]' }],
};
for (const [how, variables] of Object.entries(ways)) {
  const reach = secretReach({ variables: [...variables, { pin: 4321 }], itemTemplates: ITEMS });
  check(`a secret read ${how} is one that could be (#646)`, reach('x'), true);
}
const reachIn = (template, variables = []) =>
  secretReach({ variables: resolveVariables(variables, template), template });
check(
  'one a clean: brings in',
  reachIn({ variables: [{ name: 'x', default: 1, clean: '[[__this__|or:pin]]' }] })('x'),
  true,
);
check(
  'one in a text of the template',
  reachIn({ let: { x: '[[$say]]' }, language: { en: { say: 'It is [[pin]]' }, de: { say: 'x' } } })('x'),
  true,
);
check(
  'one in another language’s text',
  reachIn({ let: { x: '[[$say]]' }, language: { en: { say: 'x' }, de: { say: '[[pin]]' } } })('x'),
  true,
);
check('a name of its own', secretReach({ variables: [] })('door.api_token'), true);

const no = {
  variables: [{ x: '[[y|upper]]' }, { y: 'Enter the password' }, { pin: 4321 }, { z: '[[pin]]' }],
  itemTemplates: ITEMS,
};
check('one read by nothing on the way is not', secretReach(no)('x'), false);
check('nor a word in a sentence', secretReach(no)('y'), false);
check('nor a name nothing sets', secretReach(no)('nowhere'), false);
check('two that read each other end', secretReach({ variables: [{ a: '[[b]]' }, { b: '[[a]]' }] })('a'), false);

/* ------------------------------- the same answer as building every one, whatever the card */

let seed = Number(process.env.SEED ?? 646);
const ROUNDS = Number(process.env.ROUNDS ?? 60);
const random = (most) => {
  seed = (seed * 1103515245 + 12345) & 0x7fffffff;
  return seed % most;
};
const NAMES = ['a', 'b', 'c', 'd', 'm', 'n', 'e', 'f', 'pin', 'api_token', 'word', 'last'];
// Only names after the one being written, so nothing reads itself: a loop is built many times over.
let after = 0;
const name = () => NAMES[after + random(NAMES.length - after)];
const read = () =>
  [
    () => `[[${name()}]]`,
    () => `[[${name()}|upper]]`,
    () => `[[${name()}|or:${name()}]]`,
    () => `[[a|if:${name()}|or:${name()}]]`,
    () => (after > 4 ? `[[${name()}]]` : `[[m.${name()}]]`),
    () => (after > 4 ? `[[${name()}]]` : '[[m.[[word]]]]'),
    () => '[[[[word]]]]',
    () => (after > 4 ? `[[${name()}]]` : `[[m|merge:n]]`),
    () => (after > 6 ? `[[${name()}]]` : `[[wrap|with:q=${name()}]]`),
    () => `[[${name()}|twice]]`,
  ][random(10)]();
const FUZZ_ITEMS = {
  wrap: { item: { v: '[[q]] [[e]]' }, default: [{ e: '[[f]]' }] },
  twice: { function: '[[value]][[last?]]' },
};
let differs = 0;
let hidden = 0;
let saved = 0;
for (let round = 0; round < ROUNDS; round += 1) {
  const variables = NAMES.map((each, index) => {
    after = Math.min(index + 1, NAMES.length - 1);
    // Which name a worked-out one comes to: one of a mapping's keys, or a secret.
    if (each === 'word') return { word: ['pin', 'api_token', 'last'][random(3)] };
    if (each === 'last') return { last: `val${random(90)}` };
    if (each === 'm' || each === 'n')
      return { [each]: { [name()]: random(2) ? read() : `val${random(90)}`, k: read() } };
    if (each === 'pin' || each === 'api_token') return { [each]: random(3) ? `s3cr${random(9)}t` : read() };
    return { [each]: random(3) ? read() : random(2) ? name() : `val${random(90)}` };
  });
  after = 0;
  const { fast, slow } = box(variables, {}, FUZZ_ITEMS, { out: '[[wrap|with:q=1]]' });
  for (const asked of ['[[a]]', '[[m]]', read(), read()]) {
    const [one, other] = [fast(asked), slow(asked)];
    if (JSON.stringify(one.said) !== JSON.stringify(other.said)) differs += 1;
    if (JSON.stringify(other.said).includes('<redacted>')) hidden += 1;
    saved += other.builds - one.builds;
  }
}
check('cards made at random hide exactly what they did (#646)', differs, 0);
check('with plenty hidden in them', hidden > ROUNDS / 4, true);
check('for fewer builds', saved > 0, true);
