/*
 * Unit tests for src/report-try.ts: the debug report's Try a placeholder box (#376), which
 * runs a placeholder typed in through one build's own substitution, chosen by scope, and
 * takes out of what it shows anything the report would take out. Run with `npm test`.
 */
const deepReplace = require('../.test-build/deep-replace.js').default;
const { newTrace } = require('../.test-build/trace.js');
const { tryScopes, tryInReport } = require('../.test-build/report-try.js');
const { formatReport } = require('../.test-build/report.js');
const { withStateScope } = require('../.test-build/variables.js');

const { check } = require('./check');

console.warn = () => {};

// attr: reads only an entity the card rebuilds on, as |state does (idea 39).
const HASS = withStateScope(
  {
    states: {
      'camera.front_porch': {
        entity_id: 'camera.front_porch',
        state: 'idle',
        attributes: { friendly_name: 'Front porch' },
      },
    },
  },
  ['camera.front_porch'],
);

// What element.ts keeps on each section: the build's own call, quiet, or an item fill's values in its place.
const evaluate = (variables, template, name) => (content, onMissing, values) =>
  deepReplace(values ?? variables, values ? {} : template, content, values ? undefined : name, HASS, true, onMissing);

function section(label, variables, template, placeholders = [], items) {
  const trace = newTrace();
  for (const [placeholder, became] of placeholders) trace.placeholders.set(placeholder, became);
  if (items) trace.items = items;
  return {
    ...(label ? { label } : {}),
    variables: variables.map((entry) => ({
      variable: Object.keys(entry)[0],
      value: Object.values(entry)[0],
      from: 'card',
    })),
    trace,
    built: {},
    evaluate: evaluate(variables, template, 'cam'),
  };
}

const template = {
  let: { cam_name: '[[cam|attr:friendly_name]]', cam_id: '[[cam|object_id]]_sub' },
  card: { type: 'picture-entity' },
};

const itemTrace = newTrace();
itemTrace.values = new Map([
  ['entity', 'camera.front_porch'],
  ['size', 3],
]);
itemTrace.placeholders.set('[[size]]', 3);

const reports = [
  {
    label: '"cam"',
    chain: [],
    ms: 1,
    sections: [
      section(
        undefined,
        [{ cam: 'camera.front_porch' }, { pin_code: '8642' }],
        template,
        [['[[cam_id]]', '[[cam|object_id]]_sub']],
        [{ placeholder: '[[row|with:entity=x]]', trace: itemTrace }],
      ),
    ],
  },
  {
    label: '"cam"',
    chain: ['"page"'],
    ms: 1,
    sections: [
      section('Copy 1 of 2', [{ cam: 'camera.back_garden' }], template),
      section('Copy 2 of 2', [{ cam: 'camera.driveway' }], template),
      // A section logged before #376 kept no way to build again, and offers nothing to try.
      { variables: [], trace: newTrace(), built: {} },
    ],
  },
];

const scopes = tryScopes(reports);

check(
  'every build in the report is a scope, nested cards and item fills included',
  scopes.map((scope) => scope.label),
  [
    '"cam"',
    '"cam" › Item template [[row|with:entity=x]]',
    '"page" › "cam" › Copy 1 of 2',
    '"page" › "cam" › Copy 2 of 2',
  ],
);

check('a scope offers its own variables, then the placeholders its build met', scopes[0].offered, [
  '[[cam]]',
  '[[pin_code]]',
  '[[cam_id]]',
]);
check('an item fill offers its values', scopes[1].offered, ['[[entity]]', '[[size]]']);

{
  const result = tryInReport(scopes[0], '[[cam|attr:friendly_name|upper]]', reports, true);
  check(
    'a placeholder typed in is built step by step against the card, asking Home Assistant',
    result.steps.map((step) => [step.step, step.value]),
    [
      ['cam', 'camera.front_porch'],
      ['attr:friendly_name', 'Front porch'],
      ['upper', 'FRONT PORCH'],
    ],
  );
  check('and gives its whole value', result.whole, { value: 'FRONT PORCH', kind: 'text' });
}

check(
  "the template's own let: is read too",
  tryInReport(scopes[0], '[[cam_id]]', reports, true).whole.value,
  'front_porch_sub',
);

check(
  'the same placeholder in another scope reads that build',
  [
    tryInReport(scopes[2], '[[cam_id]]', reports, true).whole.value,
    tryInReport(scopes[3], '[[cam_id]]', reports, true).whole.value,
  ],
  ['back_garden_sub', 'driveway_sub'],
);

check("an item fill's scope reads its values", tryInReport(scopes[1], '[[size|add:1]]', reports, true).whole, {
  value: 4,
  kind: 'number',
});

check('a name nothing sets is said to be unset', tryInReport(scopes[0], '[[nope]]', reports, true).unset, ['nope']);

/* ------------------------------------------------------------------ redaction */

{
  const result = tryInReport(scopes[0], '[[pin_code|upper]]', reports, true);
  check(
    'a secret-named variable shows no value at any step',
    [...result.steps.map((step) => step.value), result.whole.value, result.inText],
    ['<redacted>', '<redacted>', '<redacted>', '<redacted>'],
  );
}

check(
  'nor does a secret asked for inside a step',
  tryInReport(scopes[0], '[[nope|default:[[pin_code]]]]', reports, true).whole.value,
  '<redacted>',
);

check(
  'a secret named anywhere in longer text hides the whole of it',
  tryInReport(scopes[0], 'code [[pin_code|add:0]] and [[cam]]', reports, true).whole.value,
  '<redacted>',
);

check(
  "a number that is a secret's value goes too",
  tryInReport(scopes[0], '[[x|default:8642]]', reports, true).whole.value,
  '<redacted>',
);

check(
  "the report's own rules run over the rest",
  tryInReport(scopes[0], 'http://192.168.1.5/[[cam]]', reports, true).whole.value,
  'http://<redacted-ip>/camera.front_porch',
);

check(
  'with redact: false everything shows as it is',
  tryInReport(scopes[0], '[[pin_code]]', reports, false).whole.value,
  '8642',
);

{
  // A mapping with nothing secret in it comes back as itself, so the box can lay it out as YAML (#551).
  const room = { name: 'Den', lights: ['light.a', 'light.b'] };
  const scope = tryScopes([
    { label: '"room"', chain: [], ms: 1, sections: [section(undefined, [{ room }, { pin_code: '8642' }], {})] },
  ])[0];
  check('a mapping without secrets comes back as a mapping', tryInReport(scope, '[[room]]', reports, true).whole, {
    value: room,
    kind: 'mapping',
  });
  const locked = tryInReport(scope, '[[room|merge:pin_code]]', reports, true).whole.value;
  check('a mapping that reads a secret is still hidden', locked, '<redacted>');
  const holding = { name: 'Den', code: '8642' };
  const holdingScope = tryScopes([
    { label: '"room"', chain: [], ms: 1, sections: [section(undefined, [{ room: holding }], {})] },
  ])[0];
  const shown = tryInReport(holdingScope, '[[room]]', reports, true).whole.value;
  check(
    'a known secret inside a mapping is still taken out',
    [typeof shown, shown.includes('8642')],
    ['string', false],
  );
}

check(
  'the build kept for the box is not written into the report',
  formatReport({ context: { version: '0' }, reports }).includes('evaluate'),
  false,
);

/* ------------------------------------------------ remembered results (#555) */

{
  // A state change re-renders the box: the same question against the same report is not built again.
  const { tryMemo, reportSecrets } = require('../.test-build/report-try.js');
  let calls = 0;
  const counted = (scope) => ({
    ...scope,
    evaluate: (...args) => {
      calls += 1;
      return scope.evaluate(...args);
    },
  });
  // One build runs evaluate once per step, so count builds in what one build takes.
  const per = (scope, expression) => {
    const before = calls;
    tryMemo()(scope, expression, reports, true, 0);
    const took = calls - before;
    calls = before;
    return took;
  };
  const memo = tryMemo();
  const scope = counted(tryScopes(reports)[0]);
  const pin = per(scope, '[[pin_code|upper]]');
  const cam = per(scope, '[[cam]]');
  check('a build asks evaluate at least once', pin > 0 && cam > 0, true);
  const first = memo(scope, '[[pin_code|upper]]', reports, true, 0);
  memo(scope, '[[pin_code|upper]]', reports, true, 0);
  memo(scope, '[[pin_code|upper]]', reports, true, 0);
  check('the same scope, expression and report build once', calls, pin);
  check(
    'and redact as before',
    first.whole.value,
    tryInReport(scopes[0], '[[pin_code|upper]]', reports, true).whole.value,
  );
  memo(scope, '[[cam]]', reports, true, 0);
  check('another expression builds again', calls, pin + cam);
  const rebuilt = [...reports];
  memo(scope, '[[cam]]', rebuilt, true, 0);
  check('a new report builds again', calls, pin + 2 * cam);
  memo(scope, '[[cam]]', rebuilt, false, 0);
  check('redact: false builds again', calls, pin + 3 * cam);
  memo(scope, '[[cam]]', rebuilt, false, 1);
  check('opening the box again builds again', calls, pin + 4 * cam);
  const other = counted(tryScopes(reports)[2]);
  memo(other, '[[cam]]', rebuilt, false, 1);
  check('another scope builds again', calls, pin + 4 * cam + per(other, '[[cam]]'));

  check('the known secrets are worked out once per report', reportSecrets(reports) === reportSecrets(reports), true);
  check('and again for a new one', reportSecrets(reports) === reportSecrets(rebuilt), false);
  check('the known secrets are the same', reportSecrets(rebuilt), reportSecrets(reports));
}

/* -------------------------------------------------- brackets left out (#667) */

{
  // Wrapped before it is built, a secret's name typed bare is still seen to be one.
  const { asPlaceholder, plainNames } = require('../.test-build/placeholders.js');
  const typed = asPlaceholder('pin_code|upper', plainNames(scopes[0].offered));
  const result = tryInReport(scopes[0], typed, reports, true);
  check(
    'a secret-named variable typed without its brackets shows no value at any step',
    [typed, ...result.steps.map((step) => step.value), result.whole.value, result.inText],
    ['[[pin_code|upper]]', '<redacted>', '<redacted>', '<redacted>', '<redacted>'],
  );
}

/* --------------------------------------------------- the build picker (#667) */

{
  const { scopeOptions } = require('../.test-build/report-try.js');
  const { reportOutline, outlineLines } = require('../.test-build/report-outline.js');
  const { treeRedactor } = require('../.test-build/report-tree.js');
  const DCP = 'custom:decluttering-card-plus';
  const fill = (name, values = {}, extra = {}) => {
    const trace = newTrace();
    trace.values = new Map(Object.entries(values));
    trace.items = extra.items;
    return { placeholder: `[[${name}|with:]]`, name, source: 'item', step: 'with', ...extra, trace };
  };
  const copy = (name, number, count, values, extra = {}) =>
    fill(name, values, { placeholder: `[[${name}|repeat:list]]`, step: 'repeat', copy: { number, count }, ...extra });
  const cards = (...templates) => ({ cards: templates.map((name) => ({ type: DCP, template: name })) });
  const report = (name, sections, extra = {}) => ({
    label: `"${name}"`,
    chain: [],
    ms: 1,
    template: { name, config: { card: { type: 'tile' } } },
    sections,
    ...extra,
  });
  const nested = [
    report('page', [
      {
        ...section(
          undefined,
          [{ pin_code: '8642' }],
          {},
          [],
          [
            fill('header', {}, { items: [fill('title_line', { name: 'Title' }, {})] }),
            copy('row', 1, 2, { name: 'Front door' }),
            copy('row', 2, 2, {}, { items: [fill('badge', { name: '8642' })] }),
          ],
        ),
        built: cards('room', 'lamp'),
      },
    ]),
    report(
      'room',
      [
        // Kept no way to build again: the ones after it still go by their own place in the list.
        { label: 'Copy 1 of 3', variables: [], trace: newTrace(), built: {} },
        section('Copy 2 of 3', [{ room: 'den' }], {}, [], [fill('light', { size: 1 })]),
        section('Copy 3 of 3', [{ room: 'attic' }], {}),
      ],
      { chain: ['"page"'], path: ['cards', 0] },
    ),
    report('lamp', [section(undefined, [{ lamp: 'light.a' }], {})], { chain: ['"page"'], path: ['cards', 1] }),
  ];
  const all = tryScopes(nested);
  const options = scopeOptions(nested, all, undefined, treeRedactor(nested));
  const pad = (depth) => '\u00a0'.repeat(3 * depth);

  check(
    'the picker reads as an indented list of short names, in the order of the outline',
    options.map((option) => option.label),
    [
      'page',
      `${pad(1)}header`,
      `${pad(2)}Title`,
      `${pad(1)}row › Front door 1/2`,
      `${pad(1)}row 2/2`,
      `${pad(2)}<redacted>`,
      `${pad(1)}room › Copy 2 of 3`,
      `${pad(2)}light`,
      `${pad(1)}room › Copy 3 of 3`,
      `${pad(1)}lamp`,
    ],
  );
  check(
    'each goes by its id in the report',
    options.map((option) => option.value),
    ['r0', 'r0-s0-i0', 'r0-s0-i0-i0', 'r0-s0-i1', 'r0-s0-i2', 'r0-s0-i2-i0', 'r1-s1', 'r1-s1-i0', 'r1-s2', 'r2'],
  );
  const keys = outlineLines(reportOutline(nested)).map((line) => line.node.key);
  check(
    'and each id is a line of the outline',
    all.filter((scope) => !keys.includes(scope.id)).map((scope) => scope.id),
    [],
  );
  check(
    'every build is in it exactly once',
    options.map((option) => option.value).sort(),
    all.map((scope) => scope.id).sort(),
  );
  check(
    'a secret used as a name shows with redact: false only',
    scopeOptions(nested, all).filter((option) => option.label.includes('8642')).length,
    1,
  );
  check("the card's own build is the first", options[0].value, all[0].id);

  const lost = { ...all[0], id: 'elsewhere', label: 'code 8642 › "lost"' };
  check(
    'a build the outline does not have goes last under its full path, redacted',
    scopeOptions(nested, [...all, lost], undefined, treeRedactor(nested)).slice(-1),
    [{ value: 'elsewhere', label: 'code <redacted> › "lost"' }],
  );
}
