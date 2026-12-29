/*
 * #662: Try a placeholder says why a placeholder was refused, marks the step that refused it,
 * and follows the value back to the variables it came from. Run with `npm test`.
 */
const { check } = require('./check');
const deepReplace = require('../.test-build/deep-replace.js').default;
const { newTrace, variableRows } = require('../.test-build/trace.js');
const { tryPlaceholderIn } = require('../.test-build/playground.js');
const { tryScopes, tryInReport } = require('../.test-build/report-try.js');

const said = [];
console.warn = (message) => said.push(String(message));

const ITEMS = {
  wrap: { item: { x: 1 } },
  show: { item: { name: '[[size]]', other: '[[ghost]]' } },
  loop: { item: { rows: '[[wrap|repeat:item.zones]]' } },
  keyed: { item: { v: '[[item|upper]]' } },
  plain: { item: { e: '[[p]]' } },
  outer: { item: { inner: '[[show|with:size=2]]' } },
};

/** One card's report, as `debug: report` keeps it, and what the box says for a placeholder in it. */
function box(variables, template, content = { out: 'x' }) {
  const evaluate = (what, onMissing, values, trace) =>
    deepReplace(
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
      { itemTemplates: ITEMS },
    );
  const trace = newTrace();
  const built = evaluate(content, () => {}, undefined, trace);
  const section = { variables: variableRows(variables, template), trace, built, evaluate };
  const reports = [{ label: '"t"', chain: [], ms: 1, sections: [section] }];
  const scopes = tryScopes(reports);
  return (expression, redacting = true, scope = 0) => tryInReport(scopes[scope], expression, reports, redacting);
}

const LIST = (name) => `${name} is a list, not a mapping; use repeat:${name} to go through a list`;
const UNSET = 'nothing sets it';
const rows = (result) => (result.followed ?? []).map((row) => [row.placeholder, row.value, row.why]);

/* ---------------------------------------------------------- the reproduction */

const cleaned = { variables: [{ name: 'picks', default: ['a', 'b'], clean: '[[wrap|with:__this__]]' }] };
{
  const result = box([], cleaned, { out: '[[picks]]' })('[[picks]]');
  check('a refused clean: is followed to the reason and the value it read', rows(result), [
    ['[[picks]]', '[[wrap|with:__this__]]', undefined],
    ['[[wrap|with:__this__]]', undefined, LIST('__this__')],
    ['wrap', undefined, 'item template'],
    ['__this__', ['a', 'b'], undefined],
  ]);
  check('and the result says why it was left', result.whole.why, LIST('__this__'));
}

const listed = { variables: [{ name: 'picks', default: ['a', 'b'] }] };
{
  const result = box([], listed)('[[wrap|with:picks]]');
  check(
    'the reason is on the with: step, and the item template in front of it is not the mistake',
    result.steps.map((step) => [step.step, step.item === true, step.why]),
    [
      ['wrap', true, undefined],
      ['with:picks', false, LIST('picks')],
    ],
  );
  check(
    'the list it was given is shown',
    rows(result).find(([name]) => name === 'picks'),
    ['picks', ['a', 'b'], undefined],
  );
  check(
    'and the item template is called one, not an unset variable',
    rows(result).find(([name]) => name === 'wrap'),
    ['wrap', undefined, 'item template'],
  );
}
{
  const result = tryPlaceholderIn(listed, [], '[[wrap|with:picks]]', {}, { itemTemplates: ITEMS });
  check('the template editor gives the same', [result.steps[1].why, result.steps[0].item], [LIST('picks'), true]);
}

/* --------------------------------------------------------------- the message */

check(
  'with: over text keeps its message, and so does one over a name nothing sets',
  ['[[wrap|with:txt]]', '[[wrap|with:nope]]'].map((each) => box([{ txt: 'plain' }], {})(each).whole.why),
  ['txt is not a mapping', 'nope is not a mapping'],
);
check(
  'a list reached through another variable is called a list too',
  box([{ items: [1, 2] }, { lst: '[[items]]' }], {})('[[wrap|with:lst]]').whole.why,
  LIST('lst'),
);

/* ---------------------------------------------------------------- following */

check(
  'a default that reads a name nothing sets ends by saying so',
  rows(box([], { default: [{ title: '[[ghost]]' }] })('[[title]]')).pop(),
  ['[[ghost]]', undefined, UNSET],
);
check(
  'a name a refused step reads that nothing sets says so',
  rows(box([{ a: { b: 1 } }], {})('[[a|merge:ghost|nope]]')).find(([name]) => name === 'ghost'),
  ['ghost', undefined, UNSET],
);
check('a plain variable that filled in has nothing to add', box([{ cam: 'x' }], {})('[[cam]]').followed, []);
check('nor has a chain that did', box([{ cam: 'x' }], {})('[[cam|upper|lower]]').followed, []);
check('nor a name nothing sets, which its own rows say', box([], {})('[[ghost|upper]]').followed, []);
check('a value made of others shows how it got there', rows(box([{ b: 'x' }, { a: '[[b|upper]]!' }], {})('[[a]]')), [
  ['[[a]]', '[[b|upper]]!', undefined],
  ['[[b|upper]]', 'X', undefined],
]);

/* ------------------------------------------------------- inside an item template */

{
  const { followed } = box([], {})('[[show|with:size=3]]');
  check(
    'a placeholder left standing inside a fill says which fill',
    followed.filter((row) => row.placeholder === '[[ghost]]').map((row) => [row.within, row.why]),
    [['Item template [[show|with:size=3]]', UNSET]],
  );
}
check(
  'and inside a fill in a fill',
  box(
    [],
    {},
  )('[[outer|with:a=1]]')
    .followed.filter((row) => row.placeholder === '[[ghost]]')
    .map((row) => row.within),
  ['Item template [[show|with:size=2]]'],
);
check(
  "a value of the fill's own that a refused placeholder names is shown",
  box([{ list: [{ a: 1 }] }], {})('[[keyed|repeat:list]]').followed.filter((row) => row.placeholder === 'item'),
  [
    {
      placeholder: 'item',
      value: { a: 1 },
      kind: 'mapping',
      within: 'Item template [[keyed|repeat:list]] - Copy 1 of 1',
    },
  ],
);
check(
  'a repeat over a list the copy does not have is explained',
  rows(box([{ list: [{ a: 1 }] }], {})('[[loop|repeat:list]]')).some(([, , why]) =>
    /gave nothing: this copy has no item\.zones/.test(why ?? ''),
  ),
  true,
);

/* ------------------------------------------------------------------- limits */

{
  const result = box([{ a: '[[b]]' }, { b: '[[a]]' }], {})('[[wrap|with:a]]');
  check(
    'two variables that read each other come to an end',
    [result.followed.length > 0, result.followed.length <= 50],
    [true, true],
  );
  const seen = result.followed.map((row) => JSON.stringify(row));
  check('with each row once', new Set(seen).size, seen.length);
}
check(
  'a long repeat stops at 50 rows',
  box([{ list: Array.from({ length: 80 }, (_, n) => ({ n })) }], {})('[[show|repeat:list]]').followed.length,
  50,
);

/* ------------------------------------------------------------------ secrets */

const hides = (result) => !/7k9/i.test(JSON.stringify(result));
const PIN = [{ pin: '7k9' }];
check(
  'a short secret is in no row and no reason, however it is reached',
  [
    [PIN, {}, '[[pin]]'],
    [PIN, {}, '[[pin|upper|map:a=b]]'],
    [PIN, {}, '[[wrap|with:pin]]'],
    [PIN, {}, '[[plain|with:p=[[pin]]]]'],
    [PIN, {}, '[[wrap|with:size=[[pin]]|nope]]'],
    [PIN, {}, '[[wrap|with:[[pin]]]]'],
    [[{ pin: { p: '7k9' } }], {}, '[[plain|with:pin]]'],
    [[{ pin: ['7k9'] }], {}, '[[wrap|with:pin]]'],
    [[{ pin: ['7k9'] }], {}, '[[keyed|repeat:pin]]'],
    [[], { variables: [{ name: 'pin', default: '7k9', clean: '[[wrap|with:__this__]]' }] }, '[[pin]]'],
    [[], { variables: [{ name: 'pin', default: '7k9', clean: '[[__this__|map:a=b]]' }] }, '[[pin]]'],
    [[...PIN, { got: '[[pin]]' }], {}, '[[got]]'],
    [[...PIN, { got: '[[pin]]' }], {}, '[[wrap|with:got]]'],
    [[...PIN, { got: '[[pin|upper]]-x' }], {}, '[[wrap|with:got]]'],
    [[...PIN, { got: '[[pin]]' }], {}, '[[got|map:a=b]]'],
    [[...PIN, { mid: '[[pin]]' }, { far: '[[mid|upper]]' }], {}, '[[wrap|with:far]]'],
    [[...PIN, { mid: '[[pin]]' }, { far: '[[mid|upper]]' }], {}, '[[plain|with:q=[[far]]]]'],
  ].map(([variables, template, expression]) => [expression, hides(box(variables, template)(expression))]),
  [
    '[[pin]]',
    '[[pin|upper|map:a=b]]',
    '[[wrap|with:pin]]',
    '[[plain|with:p=[[pin]]]]',
    '[[wrap|with:size=[[pin]]|nope]]',
    '[[wrap|with:[[pin]]]]',
    '[[plain|with:pin]]',
    '[[wrap|with:pin]]',
    '[[keyed|repeat:pin]]',
    '[[pin]]',
    '[[pin]]',
    '[[got]]',
    '[[wrap|with:got]]',
    '[[wrap|with:got]]',
    '[[got|map:a=b]]',
    '[[wrap|with:far]]',
    '[[plain|with:q=[[far]]]]',
  ].map((expression) => [expression, true]),
);
{
  const result = box([{ pin: ['7k9'] }], {})('[[wrap|with:pin]]');
  check(
    'the row for the secret is there, its value taken out, and the reason still says what to do',
    [rows(result).find(([name]) => name === 'pin'), result.whole.why],
    [['pin', '<redacted>', undefined], LIST('pin')],
  );
}
check(
  'a secret under a clean: is judged by the variable it is for',
  rows(box([], { variables: [{ name: 'pin', default: ['7k9'], clean: '[[wrap|with:__this__]]' }] })('[[pin]]')).pop(),
  ['__this__', '<redacted>', undefined],
);
{
  const long = 'ab'.repeat(400);
  const text = JSON.stringify(box([{ pin: long }], {})('[[pin|upper|map:a=b]]'));
  check('a long one a reason quotes the start of is not in it either', /abab/i.test(text), false);
}
check(
  'redact: false shows it all',
  rows(box([{ pin: ['7k9'] }], {})('[[wrap|with:pin]]', false)).find(([name]) => name === 'pin'),
  ['pin', ['7k9'], undefined],
);

check(
  'a value that reads its own name (#594) is said as its author wrote it',
  rows(box([{ a: '[[a|zzzz]]' }], { default: [{ a: 'low' }] })('[[a]]')),
  [
    ['[[a]]', '[[a|zzzz]]', undefined],
    ['[[a|zzzz]]', undefined, '[[a|zzzz]]: "zzzz" is not a step this card knows.'],
    ['a', 'low', undefined],
  ],
);
check('nothing was said in the console', said, []);
