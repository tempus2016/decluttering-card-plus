/*
 * Unit tests for the `log` step (#557): it writes the value as it stands at that point in the
 * chain to the console while the build is traced, and hands it on untouched - so a chain with
 * `log` anywhere in it builds exactly what the chain without it builds. Run with `npm test`.
 */
const deepReplace = require('../.test-build/deep-replace.js').default;
const { newTrace, wantsTrace } = require('../.test-build/trace.js');
const { TRANSFORM_SUFFIX, isBuiltinStep, isBuiltinStepName, withLogContext } = require('../.test-build/variables.js');
const { check } = require('./check');

// Every console call the step makes, by level. The real methods go back at the end.
const LEVELS = ['debug', 'info', 'warn', 'error'];
const real = Object.fromEntries(LEVELS.map((level) => [level, console[level]]));
let calls = [];
const stub = () => {
  for (const level of LEVELS) console[level] = (...args) => calls.push({ level, args });
};
const restore = () => {
  for (const level of LEVELS) console[level] = real[level];
};
// The calls the `log` step made, not the build's own warnings.
const logs = () =>
  calls.filter((call) => call.args[0] === '%s' && String(call.args[1]).startsWith('decluttering-card-plus '));

const templates = {
  table: { function: '[[value.a]]-[[value.b]]' },
  shout: { function: '[[value|upper]]!' },
  inside: { function: '[[value|log:inside]]' },
  cell: { item: '[[a]]/[[b]]' },
  logcell: { item: '[[a|log:cell]]' },
};
const variables = [
  { name: 'Hall' },
  { n: 5 },
  { flag: 'on' },
  { off: '' },
  { empty: '' },
  { other: 'Other' },
  { obj: { a: 1, b: 2 } },
  { list: ['p', 'q'] },
  { list2: ['r'] },
  { csv: 'a, b, c' },
  { x: { a: 1 } },
  { y: { b: 2 } },
  {
    rows: [
      { a: 1, b: 2 },
      { a: 3, b: 4 },
    ],
  },
];
const CARD = '"my_card"';
const build = (content, { traced = false, quiet = new Set(), vars = variables } = {}) =>
  deepReplace(
    vars,
    {},
    content,
    'my_card',
    undefined,
    quiet,
    undefined,
    0,
    traced ? { ...newTrace(), logAs: CARD } : undefined,
    undefined,
    false,
    { itemTemplates: templates },
  );

// The chains the transparency table runs, each as [name, steps].
const CHAINS = [
  ['name', ['upper']],
  ['name', ['upper', 'prefix:x-']],
  ['n', ['add:1']],
  ['n', ['mul:2', 'round']],
  ['flag', ['bool']],
  ['empty', ['bool']],
  ['flag', ['not']],
  ['obj', []],
  ['list', []],
  ['obj', ['json']],
  ['obj', ['count']],
  ['obj', ['contains:a']],
  ['obj', ['default:z']],
  ['empty', ['default:z']],
  ['nothing', ['default:z']],
  ['empty', ['or:other']],
  ['nothing', ['or:obj']],
  ['empty', ['upper', 'default:z']],
  ['name', ['if:flag']],
  ['name', ['unless:flag', 'default:closed']],
  ['name', ['if:off', 'default:closed']],
  ['obj', ['if:flag']],
  ['csv', ['split']],
  ['csv', ['split', 'join:+']],
  ['csv', ['split', 'first']],
  ['csv', ['split', 'upper']],
  ['empty', ['split', 'default:d,e']],
  ['x', ['merge:y']],
  ['list', ['merge:list2']],
  ['x', ['merge:y', 'table']],
  ['obj', ['table']],
  ['name', ['shout']],
  ['cell', ['with:obj']],
  ['cell', ['repeat:rows']],
  ['cell', ['if:flag', 'with:obj']],
  ['list', ['to_map']],
  ['obj', ['to_list']],
];
const LOGS = ['log', 'log:here', 'log:"a, b",warn'];

// Every way of putting a `log` into the chain: each kind, at each place.
const withLog = (steps) => {
  const out = [];
  for (const kind of LOGS)
    for (let at = 0; at <= steps.length; at += 1) out.push([...steps.slice(0, at), kind, ...steps.slice(at)]);
  out.push(['log', ...steps, 'log:end,debug']);
  return out;
};
const placeholder = (name, steps) => `[[${[name, ...steps].join('|')}]]`;

stub();
let mismatches = [];
for (const traced of [false, true]) {
  for (const [name, steps] of CHAINS) {
    for (const shape of [(p) => ({ v: p }), (p) => ({ v: `is ${p}.` }), (p) => ({ v: `${p}?` })]) {
      const base = JSON.stringify(build(shape(placeholder(name, steps)), { traced }));
      for (const logged of withLog(steps)) {
        // A placeholder left as written keeps its own text, `log` and all; that is the only difference allowed.
        const written = JSON.stringify(placeholder(name, logged)).slice(1, -1);
        const plain = JSON.stringify(placeholder(name, steps)).slice(1, -1);
        const got = JSON.stringify(build(shape(placeholder(name, logged)), { traced }))
          .split(written)
          .join(plain);
        if (got !== base) mismatches.push({ traced, chain: placeholder(name, logged), base, got });
      }
    }
  }
}
// Optional placeholders, the trailing `?` after the log.
for (const [name, steps] of CHAINS) {
  const base = JSON.stringify(build({ v: `[[${[name, ...steps].join('|')}?]]` }));
  const got = JSON.stringify(build({ v: `[[${[name, ...steps, 'log'].join('|')}?]]` }));
  if (got !== base) mismatches.push({ chain: `${name} optional`, base, got });
}
restore();
check('a log anywhere in a chain builds what the chain alone builds', mismatches, []);

// The ones the issue names, spelled out.
check('a whole mapping is still the mapping', build({ my_obj: '[[obj|log]]' }), { my_obj: { a: 1, b: 2 } });
check('a bare number is still a number', build({ v: '[[n|log|add:1]]' }), { v: 6 });
check('a yes is still a real true', build({ v: '[[flag|bool|log]]' }), { v: true });
check('a split list is still a list', build({ v: '[[csv|split|log]]' }), { v: ['a', 'b', 'c'] });
check('a mapping still reaches a function as itself (#548)', build({ v: '[[obj|log|table]]' }), { v: '1-2' });
check('json still counts as first', build({ v: '[[obj|log|json]]' }), { v: '{"a":1,"b":2}' });

/* The gate. */
stub();
calls = [];
build({ v: '[[name|log]]' });
check('nothing is logged without debug:', logs().length, 0);
calls = [];
build({ v: '[[name|log|upper|log:after]]' }, { traced: true });
check('one line per log while traced', logs().length, 2);
calls = [];
build({ v: '[[name|log]]', w: '[[name|log]]' }, { traced: true });
check('the same line twice is not deduped', logs().length, 2);
// The editor's checks: quiet, and a trace (if any) with no card name on it.
calls = [];
build({ v: '[[name|log]]' }, { quiet: true });
check('a quiet build logs nothing', logs().length, 0);
calls = [];
deepReplace(variables, {}, { v: '[[name|log]]' }, 'my_card', undefined, true, undefined, 0, newTrace());
check('nor does a quiet build with a trace of its own but no card', logs().length, 0);
calls = [];
withLogContext({ card: CARD }, () => build({ v: '[[name|log]]' }, { quiet: true }));
check('a quiet build inside a traced one says nothing either', logs().length, 0);
calls = [];
withLogContext({ card: CARD }, () => build({ v: '[[name|log]]' }));
check('while one that is not quiet keeps the traced build around it', logs().length, 1);
// A card with debug: on keeps its first build quiet while the dashboard's library loads; that is still its build.
calls = [];
build({ v: '[[name|log]]' }, { traced: true, quiet: true });
check("a card's own quiet build still logs", logs().length, 1);
calls = [];
build({ v: '[[name|inside]]' }, { traced: true, quiet: true });
check('and so does a function body inside it', logs().length, 1);
calls = [];
withLogContext({ card: CARD }, () => build({ v: '[[name|inside]]' }, { quiet: true }));
check('a function body in a quiet build with no card says nothing', logs().length, 0);
calls = [];
build({ v: '[[name|log]]' }, { traced: true, quiet: false });
check('a build that is not quiet logs', logs().length, 1);
calls = [];
build({ v: '[[name|inside]]' }, { traced: true });
check('a function body logs for a traced card', logs().length, 1);
check('under the card, with its own label', String(logs()[0]?.args[1]).includes(`${CARD} · inside:`), true);
check('with the value the function was handed', logs()[0]?.args[2], 'Hall');
calls = [];
build({ v: '[[name|inside]]' });
check('and says nothing for a card without debug:', logs().length, 0);
calls = [];
build({ v: '[[logcell|with:obj]]' }, { traced: true });
check('an item template filled by a traced build logs too', logs().length, 1);
calls = [];
build({ v: '[[logcell|with:obj]]' });
check('and not for an untraced one', logs().length, 0);
calls = [];
build({ v: '[[name|log]]' }, { traced: true });
build({ v: '[[name|log]]' });
check('a traced build puts back what was there before', logs().length, 1);
restore();
check('debug: true asks for tracing', wantsTrace({ debug: true }), true);
check('debug: console asks for tracing', wantsTrace({ debug: 'console' }), true);
check('no debug: does not', wantsTrace({}), false);

/* Levels. */
stub();
const levelOf = (step) => {
  calls = [];
  build({ v: `[[name|${step}]]` }, { traced: true });
  return logs().map((call) => call.level);
};
check('log:x,warn is console.warn', levelOf('log:x,warn'), ['warn']);
check('log:x,debug is console.debug', levelOf('log:x,debug'), ['debug']);
check('log:x,error is console.error', levelOf('log:x,error'), ['error']);
check('an unknown level is info', levelOf('log:x,loud'), ['info']);
check('no level is info', levelOf('log:x'), ['info']);
check('bare log is info', levelOf('log'), ['info']);
calls = [];
build({ v: '[[name|log:error]]' }, { traced: true });
check('a single argument is the label, not the level', logs()[0]?.level, 'info');
check('and reads as the label', String(logs()[0]?.args[1]).endsWith(' · error:'), true);
calls = [];
build({ v: '[[name|log:"after merging, a, b",warn]]' }, { traced: true });
check('a quoted label keeps its commas', String(logs()[0]?.args[1]).endsWith(' · after merging, a, b:'), true);
check('and the level after it still counts', logs()[0]?.level, 'warn');

/* What it prints. */
const lastValue = (content) => {
  calls = [];
  build(content, { traced: true });
  return logs()[0]?.args[2];
};
const mapped = lastValue({ v: '[[obj|log]]' });
check('a mapping goes to the console as an object', typeof mapped, 'object');
check('equal to the value', mapped, { a: 1, b: 2 });
check('a list first in the chain is a list', Array.isArray(lastValue({ v: '[[list|log]]' })), true);
check('a split list is a list', lastValue({ v: '[[csv|split|log]]' }), ['a', 'b', 'c']);
check('a merge: result is the mapping', lastValue({ v: '[[x|merge:y|log]]' }), { a: 1, b: 2 });
check('a list merge: result is the list', lastValue({ v: '[[list|merge:list2|log]]' }), ['p', 'q', 'r']);
check('text is printed as it is', lastValue({ v: '[[name|upper|log]]' }), 'HALL');
check('a number first in the chain stays a number', lastValue({ v: '[[n|log]]' }), 5);
check('an empty value says so', lastValue({ v: '[[empty|log|default:z]]' }), '(no value)');
check('an unset value says so', lastValue({ v: '[[nothing|log|default:z]]' }), '(no value)');
check('a closed condition leaves no value', lastValue({ v: '[[name|if:off|log|default:z]]' }), '(no value)');
calls = [];
build({ v: '[[name|log:here]]' }, { traced: true });
const [format, prefix] = logs()[0]?.args ?? [];
check('the prefix goes through %s', format, '%s');
check(
  'the prefix names the card and the label',
  /^decluttering-card-plus \d\d:\d\d:\d\d\.\d{3} "my_card" · here:$/.test(prefix),
  true,
);
calls = [];
build({ v: '[[name|log]]' }, { traced: true });
check(
  'without a label it ends at the card',
  /^decluttering-card-plus \d\d:\d\d:\d\d\.\d{3} "my_card":$/.test(logs()[0]?.args[1]),
  true,
);
restore();

/* Grammar. */
const SUFFIX = new RegExp(`^\\[\\[name${TRANSFORM_SUFFIX}\\]\\]$`);
for (const written of ['[[name|log|upper]]', '[[name|log:"x, y"|default:z]]', '[[name|upper|log:after,debug]]']) {
  check(`${written} reads as a placeholder`, SUFFIX.test(written), true);
}
check('[[name|log|upper]] builds', build({ v: '[[name|log|upper]]' }), { v: 'HALL' });
check('[[empty|log:"x, y"|default:z]] builds', build({ v: '[[empty|log:"x, y"|default:z]]' }), { v: 'z' });
check('[[name|upper|log:after,debug]] builds', build({ v: '[[name|upper|log:after,debug]]' }), { v: 'HALL' });
check(
  'log is a built-in step',
  [isBuiltinStep('log'), isBuiltinStep('log:a,warn'), isBuiltinStepName('log')],
  [true, true, true],
);

/* The template editor's lint knows the step. */
{
  const { lintTemplate } = require('../.test-build/lint.js');
  const { argumentValues } = require('../.test-build/code-hooks.js');
  const findings = (content) =>
    lintTemplate({ variables: [{ x: 'a' }], card: { type: 'markdown', content } }, []).map((f) => f.key);
  check(
    'the lint finds nothing more in a chain with log',
    findings('[[x|log|upper]] [[x|log:"a, b",warn|default:z]] [[x|upper|log:after,debug]]'),
    findings('[[x|upper]] [[x|default:z]] [[x|upper]]'),
  );
  check('the autocomplete offers a label and a level', argumentValues('log'), ['label', 'label,warn', 'label,debug']);
}

/*
 * A `log` inside a value the build works out on the way (#587): a template's `let:` or `default:`
 * entry, or a declaration's default. Each is settled by a quiet build of its own, which keeps the
 * card's log context rather than dropping it - and has none to keep for a card without debug:.
 */
{
  const inValues = [
    ...variables,
    { via: '[[name|log:inlet]]' },
    { gate: '[[flag|log:gate]]' },
    { held: '[[obj|log:held]]' },
  ];
  const withFn = {
    ...templates,
    framed: { default: [{ shown: '[[value|log:fdef]]' }], function: '<[[shown]]>' },
    loud: { default: [{ shown: '[[value|log:fdef]]' }], function: '<[[shown|upper]]>' },
  };
  const run = (content, { traced = false, quiet = new Set() } = {}) => {
    calls = [];
    const out = deepReplace(
      inValues,
      {},
      content,
      'my_card',
      undefined,
      quiet,
      undefined,
      0,
      traced ? { ...newTrace(), logAs: CARD } : undefined,
      undefined,
      false,
      { itemTemplates: withFn },
    );
    return { out, lines: logs().map((call) => [String(call.args[1]).split(' · ')[1], call.args[2]]) };
  };
  stub();
  const bare = run({ v: '[[via]]' }, { traced: true });
  check('a log in a value read bare writes once', bare.lines, [['inlet:', 'Hall']]);
  check('and the value is built as before', bare.out, { v: 'Hall' });
  const chained = run({ v: '[[via|upper]]' }, { traced: true });
  check('a log in a value read through a chain writes once', chained.lines, [['inlet:', 'Hall']]);
  check('and the chain still applies', chained.out, { v: 'HALL' });
  const gated = run({ v: '[[other|if:gate]]' }, { traced: true });
  check('a log in a value read by if: writes once', gated.lines, [['gate:', 'on']]);
  check('and the condition still holds', gated.out, { v: 'Other' });
  const called = run({ v: '[[name|framed]]' }, { traced: true });
  check("a log in a function's default: writes once", called.lines, [['fdef:', 'Hall']]);
  check('and the function still builds', called.out, { v: '<Hall>' });
  const shaped = run({ v: '[[name|loud]]' }, { traced: true });
  check("a log in a function's default: read through a chain writes once", shaped.lines, [['fdef:', 'Hall']]);
  check('and that function still builds', shaped.out, { v: '<HALL>' });
  const dotted = run({ v: '[[held.a]]' }, { traced: true });
  check('a log in a value read by a dotted name writes once', dotted.lines, [['held:', { a: 1, b: 2 }]]);
  check('and the dotted name still reads', dotted.out, { v: 1 });
  // One build reading the same worked-out value several ways says it once; the next build says it again.
  const several = { a: '[[via|upper]]', b: '[[via|lower]]', c: '[[via]]', d: '[[other|if:via]]', e: '[[via]]' };
  check('a value read five ways in one build writes once', run(several, { traced: true }).lines, [['inlet:', 'Hall']]);
  check('and once again in the next build', run(several, { traced: true }).lines, [['inlet:', 'Hall']]);
  check(
    'a dotted name read twice writes once',
    run({ a: '[[held.a]]', b: '[[held.b|upper]]' }, { traced: true }).lines.length,
    1,
  );
  // A log written in the content itself is each copy's own line, the same value or not.
  check(
    'the same log step in the content twice writes twice',
    run({ a: '[[name|log:own]]', b: '[[name|log:own]]' }, { traced: true }).lines.length,
    2,
  );
  for (const [what, content] of [
    ['bare', { v: '[[via]]' }],
    ['through a chain', { v: '[[via|upper]]' }],
    ['by if:', { v: '[[other|if:gate]]' }],
    ["in a function's default:", { v: '[[name|framed]]' }],
    ["in a function's default: through a chain", { v: '[[name|loud]]' }],
    ['by a dotted name', { v: '[[held.a]]' }],
  ]) {
    check(`a value read ${what} logs nothing without debug:`, run(content).lines, []);
    let quietLines;
    withLogContext({ card: CARD }, () => {
      quietLines = run(content, { quiet: true }).lines;
    });
    check(`a value read ${what} in a quiet build with no card logs nothing`, quietLines, []);
  }
  restore();
}

/*
 * A `log` inside an item template that a worked-out value fills through `with:` or `repeat:`
 * (#631): a default of `[[detections|with]]` whose item repeats another item template. Each of
 * those nested builds keeps the card's log context, as a function's body does, and has none to
 * keep for a card without debug: or a quiet build with no card.
 */
{
  const inValues = [
    ...variables,
    { detection_list: '[[detections|with]]' },
    { d: '[[tpl|with]]' },
    { dm: '[[tplm|with]]' },
    { flagged: '[[flag|log:cond]]' },
  ];
  const items = {
    list_item: { default: { ret: { type: '[[name|log:inner]]', entity: '[[entity]]' } }, item: '[[ret|with]]' },
    detections: {
      default: {
        source: [
          { name: 'car', entity: 'binary_sensor.car' },
          { name: 'cat', entity: 'binary_sensor.cat' },
        ],
      },
      item: ['[[list_item|repeat:source]]'],
    },
    trigger: { item: '[[entity]]' },
    tpl: { item: '[[name|log:body]]' },
    tplm: { item: { a: '[[name|log:body]]' } },
    each: { for_each: '[[list|log:fe]]', item: '[[item]]' },
    row: { item: '[[item]]' },
  };
  const run = (content, { traced = false, quiet = new Set() } = {}) => {
    calls = [];
    const out = deepReplace(
      inValues,
      {},
      content,
      'my_card',
      undefined,
      quiet,
      undefined,
      0,
      traced ? { ...newTrace(), logAs: CARD } : undefined,
      undefined,
      false,
      { itemTemplates: items },
    );
    return { out, lines: logs().map((call) => [String(call.args[1]).split(' · ')[1], call.args[2]]) };
  };
  stub();
  const nested = run({ entities: '[[trigger|repeat:detection_list]]' }, { traced: true });
  check('a log in item templates filled by a default writes for each copy', nested.lines, [
    ['inner:', 'car'],
    ['inner:', 'cat'],
  ]);
  check('and the repeat still builds', nested.out, { entities: ['binary_sensor.car', 'binary_sensor.cat'] });
  const body = run({ v: '[[d|upper]]' }, { traced: true });
  check('a log in a with: body reached from a default writes once', body.lines, [['body:', 'Hall']]);
  check('and the body still builds', body.out, { v: 'HALL' });
  const mapped = run({ a: '[[dm.a]]', b: '[[dm|json]]' }, { traced: true });
  check('a log in a mapping with: body reached from a default writes once', mapped.lines, [['body:', 'Hall']]);
  check('and the mapping still reads', mapped.out, { a: 'Hall', b: '{"a":"Hall"}' });
  const own = run({ v: '[[each|repeat]]' }, { traced: true });
  check("a log in an item template's for_each writes", own.lines, [['fe:', ['p', 'q']]]);
  check('and the for_each still repeats', own.out, { v: ['p', 'q'] });
  const gated = run({ v: '[[row|repeat:list|if:flagged]]' }, { traced: true });
  check("a log in a copy's if: condition writes once", gated.lines, [['cond:', 'on']]);
  check('and the copies still build', gated.out, { v: ['p', 'q'] });
  for (const [what, content] of [
    ['through a default', { entities: '[[trigger|repeat:detection_list]]' }],
    ['in a with: body from a default', { v: '[[d|upper]]' }],
    ['in a mapping with: body from a default', { a: '[[dm.a]]', b: '[[dm|json]]' }],
    ['in a for_each', { v: '[[each|repeat]]' }],
    ["in a copy's if:", { v: '[[row|repeat:list|if:flagged]]' }],
  ]) {
    check(`a log ${what} logs nothing without debug:`, run(content).lines, []);
    let quietLines;
    withLogContext({ card: CARD }, () => {
      quietLines = run(content, { quiet: true }).lines;
    });
    check(`a log ${what} in a quiet build with no card logs nothing`, quietLines, []);
  }
  restore();
}
