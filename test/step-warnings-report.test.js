/*
 * A placeholder step that refuses a value - a colour step given something that is not a colour,
 * a number step given a bad argument - says so in the console, and the card's `debug: report`
 * lists it as well (#584).
 * Run with `npm test`.
 */
const { check } = require('./check.js');
const deepReplace = require('../.test-build/deep-replace.js').default;
const { newTrace } = require('../.test-build/trace.js');
const { allWarnings } = require('../.test-build/report.js');
const { warnings } = require('../.test-build/warnings.js');

const realWarn = console.warn;
const said = [];
console.warn = (message) => said.push(String(message));

const template = { variables: ['c'], card: { type: 'tile', color: '[[c|to_hex]]' } };
const build = (value, { trace, quiet, itemTemplates } = {}) =>
  deepReplace(
    [{ c: value }],
    template,
    template.card,
    'colours',
    undefined,
    quiet,
    undefined,
    0,
    trace,
    undefined,
    false,
    itemTemplates ? { itemTemplates } : undefined,
  );
const notColour = (value) => (text) => text.includes('to_hex works on a colour') && text.includes(`"${value}"`);
const logged = (value) => warnings().filter((w) => notColour(value)(w.message)).length;
const printed = (value) => said.filter(notColour(value)).length;
const everyWarning = (trace) => [
  ...trace.warnings,
  ...(trace.items ?? []).reduce((all, item) => all.concat(everyWarning(item.trace)), []),
];

// The report lists the step's warning.
const first = newTrace();
check('a traced build keeps the value as it was (#584)', build('', { trace: first }).color, '');
check('the step warning is on the trace (#584)', first.warnings.filter(notColour('')).length, 1);
check(
  'the report lists it (#584)',
  allWarnings([
    { label: '"colours"', chain: [], ms: 1, sections: [{ label: '', variables: [], trace: first, built: {} }] },
  ])
    .map((w) => w.warning)
    .filter(notColour('')).length,
  1,
);

// Every traced build records it; the console hears it once a page.
const a = newTrace();
const b = newTrace();
build('plum-ish', { trace: a });
build('plum-ish', { trace: b });
check('the first trace has it (#584)', a.warnings.filter(notColour('plum-ish')).length, 1);
check('the second trace has it too (#584)', b.warnings.filter(notColour('plum-ish')).length, 1);
check('the console was told once (#584)', printed('plum-ish'), 1);
check('the warnings log has it once (#584)', logged('plum-ish'), 1);

/*
 * A card's first build is often quiet, while the dashboard's library loads, and a refused step
 * leaves nothing that would build it again: so a quiet traced build notes it on its trace, and
 * the console is told as it always was.
 */
const quietTrace = newTrace();
build('teal-ish', { quiet: true, trace: quietTrace });
check('a quiet traced build notes it (#584)', quietTrace.warnings.filter(notColour('teal-ish')).length, 1);
check('the console is told as before (#584)', printed('teal-ish'), 1);

// A quiet build with no trace - an editor check - notes nothing on the trace around it.
const outer = newTrace();
const { withStepWarnings } = require('../.test-build/variables.js');
withStepWarnings(outer.warnings, () => build('slate-ish', { quiet: true }));
check('an untraced quiet build notes nothing (#584)', outer.warnings.filter(notColour('slate-ish')).length, 0);
withStepWarnings(outer.warnings, () => build('slate-ish'));
check(
  'an untraced loud build notes it on the trace around it (#584)',
  outer.warnings.filter(notColour('slate-ish')).length,
  1,
);

// No trace, not quiet: the console as before.
build('mauve-ish');
build('mauve-ish');
check('an untraced build prints once (#584)', printed('mauve-ish'), 1);

// From inside an item template's body, it reaches the card's report.
const itemTrace = newTrace();
deepReplace(
  [],
  {},
  { card: '[[row|with:c=ochre-ish]]' },
  'colours',
  undefined,
  new Set(),
  undefined,
  0,
  itemTrace,
  undefined,
  false,
  { itemTemplates: { row: { item: { color: '[[c|to_hex]]' } } } },
);
check(
  'a with: body warning reaches the card trace (#584)',
  everyWarning(itemTrace).filter(notColour('ochre-ish')).length,
  1,
);
check(
  'and the report (#584)',
  allWarnings([
    { label: '"colours"', chain: [], ms: 1, sections: [{ label: '', variables: [], trace: itemTrace, built: {} }] },
  ])
    .map((w) => w.warning)
    .filter(notColour('ochre-ish')).length,
  1,
);

/*
 * A value the build reads worked out on the way - a `let:` or `default:` entry, a declaration's
 * default - read through another step, by `if:` or by a dotted name: its step's warning is the
 * card's too, the way its `log` step is (#587).
 */
const settled = (label, shape, value) => {
  const trace = newTrace();
  const made = { ...shape, card: shape.card ?? { type: 'tile', color: '[[h|upper]]' } };
  deepReplace([{ c: value }], made, made.card, 'colours', undefined, new Set(), undefined, 0, trace);
  check(`${label} reaches the report (#584)`, everyWarning(trace).filter(notColour(value)).length, 1);
};
settled('a let: value read through a step', { let: { h: '[[c|to_hex]]' } }, 'let-ish');
settled('a default: value read through a step', { default: [{ h: '[[c|to_hex]]' }] }, 'default-ish');
settled(
  "a declaration's default read through a step",
  { variables: [{ name: 'h', default: '[[c|to_hex]]' }] },
  'declared-ish',
);
settled(
  'a let: value read by if:',
  { let: { h: '[[c|to_hex]]' }, card: { type: 'tile', color: '[[c|if:h]]' } },
  'if-ish',
);

// An editor check - quiet, no trace - still notes nothing from a value it works out on the way.
const around = newTrace();
const checked = { let: { h: '[[c|to_hex]]' }, card: { type: 'tile', color: '[[h|upper]]' } };
withStepWarnings(around.warnings, () =>
  deepReplace([{ c: 'check-ish' }], checked, checked.card, 'colours', undefined, true),
);
check(
  'an untraced quiet build notes nothing from a let: (#584)',
  around.warnings.filter(notColour('check-ish')).length,
  0,
);

console.warn = realWarn;
