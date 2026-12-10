/*
 * The placeholders a build leaves without a value come out of the report's warnings as one
 * group (#553): by where and whose they are, one line each with why it has no value. The
 * console and the trace's own warnings keep the one sentence they always had.
 * Run with `npm test`.
 */
const { check } = require('./check.js');
const deepReplace = require('../.test-build/deep-replace.js').default;
const { newTrace } = require('../.test-build/trace.js');
const { formatReport, groupedWarnings, allWarnings } = require('../.test-build/report.js');
const { reportTree } = require('../.test-build/report-tree.js');

const realWarn = console.warn;
const said = [];
console.warn = (message) => said.push(String(message));

const traced = (variables, content, itemTemplates, quiet = new Set()) => {
  const trace = newTrace();
  deepReplace(variables, {}, content, 'card', undefined, quiet, undefined, 0, trace, undefined, false, {
    itemTemplates,
  });
  return trace;
};
const build = (label, sections) => ({ label, chain: [], ms: 1, sections });
const section = (trace, label) => ({ label, variables: [], trace, built: {} });
const everyWarning = (trace) => [
  ...trace.warnings,
  ...(trace.items ?? []).reduce((all, item) => all.concat(everyWarning(item.trace)), []),
];

const one = { row: { item: { a: '[[a]]', b: '[[b|or:x]]', k: '[[m.k]]' } } };
const variables = [{ m: {} }];
const OLD =
  'decluttering-card-plus: item template "row" in template "card" uses [[a]], [[b|or:x]], [[m.k]], which nothing gives a value to, so it is rendered as written. Set it on the card, or give it a default in the template. To write those brackets on purpose, escape it as [[!a]].';

// 1 and 4: one group, one origin, three lines with their reasons; the old sentence unchanged.
said.length = 0;
const trace = traced(variables, { card: '[[row|with]]' }, one);
check(
  'the console still says the one sentence (#553)',
  said.filter((s) => s.includes('nothing gives')),
  [OLD],
);
check('the trace keeps the same string (#553)', everyWarning(trace), [OLD]);
const reports = [build('"card"', [section(trace)])];
check(
  'allWarnings still lists the sentence (#553)',
  allWarnings(reports).map((w) => w.warning),
  [OLD],
);
const grouped = groupedWarnings(reports);
check('the sentence is not also a flat warning (#553)', grouped.flat, []);
check('the count stays the number of messages (#553)', grouped.count, 1);
check('one origin with three placeholders and their reasons (#553)', grouped.unset, [
  {
    where: '"card"',
    whose: 'item template "row" in template "card"',
    placeholders: [
      { text: '[[a]]', reason: 'a is not set' },
      { text: '[[b|or:x]]', reason: 'b is not set' },
      { text: '[[m.k]]', reason: 'm has no k' },
    ],
  },
]);

{
  const text = formatReport({ context: { version: '1' }, reports });
  check(
    'the Markdown has the group as a nested list, with no where for one build (#553)',
    text.includes(
      '## Warnings\n\n' +
        '- **No value given**: These are rendered as written. Set each on the card, or give it a default in the template. To write the brackets on purpose, escape them as \\[\\[\\!name\\]\\].\n' +
        '  - item template "row" in template "card"\n' +
        '    - \\[\\[a\\]\\] — a is not set\n' +
        '    - \\[\\[b\\|or:x\\]\\] — b is not set\n' +
        '    - \\[\\[m.k\\]\\] — m has no k\n\n',
    ),
    true,
  );
  check('the sentence is gone from the Markdown (#553)', text.includes('nothing gives a value'), false);
}

{
  const tree = reportTree({ reports, neverBuilt: [] });
  const warnings = tree.find((node) => node.id === 'warnings');
  check('the tree counts the messages (#553)', warnings.meta, '1');
  const group = warnings.children.find((node) => node.id === 'warnings-unset');
  check(
    'the tree has one group titled No value given (#553)',
    [group.kind, group.title, group.meta],
    ['group', 'No value given', '3'],
  );
  check('its note comes first (#553)', group.children[0].title.startsWith('These are rendered as written.'), true);
  const origin = group.children[1];
  check(
    'one origin, no where for one build (#553)',
    [origin.kind, origin.title, origin.meta],
    ['group', 'item template "row" in template "card"', undefined],
  );
  check(
    'each placeholder a warning leaf with its reason (#553)',
    origin.children.map((leaf) => [leaf.kind, leaf.title, leaf.meta, leaf.warn]),
    [
      ['leaf', '[[a]]', 'a is not set', true],
      ['leaf', '[[b|or:x]]', 'b is not set', true],
      ['leaf', '[[m.k]]', 'm has no k', true],
    ],
  );
  check('no other leaf repeats the sentence (#553)', warnings.children.length, 1);
}

// 2: two item templates give two origins under the one group; the same fill twice is said once.
{
  const two = { first: { item: { a: '[[a]]' } }, second: { item: { b: '[[b]]', c: '[[c]]' } } };
  const trace = traced([], { one: '[[first|with]]', two: '[[second|with]]', again: '[[first|with]]' }, two);
  const grouped = groupedWarnings([build('"card"', [section(trace)])]);
  check(
    'two item templates, two origins (#553)',
    grouped.unset.map((group) => [group.whose, group.placeholders.map((p) => p.text)]),
    [
      ['item template "first" in template "card"', ['[[a]]']],
      ['item template "second" in template "card"', ['[[b]]', '[[c]]']],
    ],
  );
  const tree = reportTree({ reports: [build('"card"', [section(trace)])], neverBuilt: [] });
  const group = tree.find((node) => node.id === 'warnings').children.find((node) => node.id === 'warnings-unset');
  check('the tree has both under the one group (#553)', group.children.length, 3);
}

// 3: more than one build says where each origin came from.
{
  const first = traced(variables, { card: '[[row|with]]' }, one);
  const second = traced([], { own: '[[missing]]' }, {});
  const reports = [build('"card"', [section(first)]), build('"other"', [section(second, 'copy 1')])];
  const text = formatReport({ context: { version: '1' }, reports });
  check(
    'with more builds the origin says where (#553)',
    text.includes('  - "other" › copy 1: template "card"\n'),
    true,
  );
  check('and the card build too (#553)', text.includes('  - "card": item template "row" in template "card"\n'), true);
  const tree = reportTree({ reports, neverBuilt: [] });
  const group = tree.find((node) => node.id === 'warnings').children.find((node) => node.id === 'warnings-unset');
  check(
    'the tree origin carries where as its meta (#553)',
    group.children.slice(1).map((node) => node.meta),
    ['"card"', '"other" › copy 1'],
  );
}

// 5: other warnings stay flat, ahead of the group.
{
  const trace = traced([{ list: 'text' }], { rows: '[[list|repeat]]', own: '[[gone]]' }, one);
  const reports = [build('"card"', [section(trace)])];
  const grouped = groupedWarnings(reports);
  check('another warning stays flat (#553)', grouped.flat.length > 0, true);
  check(
    'and as it was (#553)',
    grouped.flat.map((w) => w.warning),
    allWarnings(reports)
      .map((w) => w.warning)
      .filter((w) => !w.includes('nothing gives')),
  );
  const text = formatReport({ context: { version: '1' }, reports });
  check(
    'flat warnings come before the group (#553)',
    text.indexOf(grouped.flat[0].warning.slice(0, 20)) < text.indexOf('No value given'),
    true,
  );
}

// 6: redaction applies to the placeholder text and the reason.
{
  const trace = newTrace();
  trace.warnings.push('w');
  trace.unset = [
    {
      whose: 'template "x"',
      message: 'w',
      placeholders: [{ text: '[[token=abc123secret]]', reason: 'token=abc123secret is not set' }],
    },
  ];
  const reports = [build('"x"', [section(trace)])];
  const text = formatReport({ context: { version: '1' }, reports });
  check('the Markdown redacts the placeholder and reason (#553)', text.includes('abc123secret'), false);
  const tree = JSON.stringify(reportTree({ reports, neverBuilt: [] }));
  check('the tree redacts them too (#553)', tree.includes('abc123secret'), false);
  check(
    'unredacted keeps them (#553)',
    JSON.stringify(reportTree({ reports, neverBuilt: [], unredacted: true })).includes('abc123secret'),
    true,
  );
}

// A quiet build has no entry, as it has no warning.
{
  const trace = traced(variables, { card: '[[row|with]]' }, one, true);
  check('a quiet build notes nothing (#553)', [trace.warnings, trace.unset], [[], undefined]);
}

// #560: a function whose own body uses a placeholder nothing fills gives nothing, and the
// report says which placeholder that was, not only that the function gave nothing.
{
  const fns = { uses_unset: { function: '[[value]]-[[nothing_here]]' } };
  said.length = 0;
  const trace = traced([{ v: 'hall' }], { a: '[[v|uses_unset]]', b: '[[v|uses_unset]]' }, fns);
  const grouped = groupedWarnings([build('"card"', [section(trace)])]);
  check('the unset placeholder is in the report (#560)', grouped.unset, [
    {
      where: '"card"',
      whose: 'template "uses_unset"',
      placeholders: [{ text: '[[nothing_here]]', reason: 'nothing_here is not set' }],
    },
  ]);
  check(
    'and the gave-nothing line stays, once (#560)',
    grouped.flat.map((w) => w.warning.includes('uses_unset gave nothing')),
    [true],
  );
  check(
    'the inner warning is noted once on the trace (#560)',
    trace.warnings.filter((w) => w.includes('[[nothing_here]]')).length,
    1,
  );
  const quietTrace = traced([{ v: 'hall' }], { a: '[[v|uses_unset]]' }, fns, true);
  check('a quiet build still notes nothing (#560)', [quietTrace.warnings, quietTrace.unset], [[], undefined]);
}

console.warn = realWarn;
