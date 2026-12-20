/*
 * lint_ignore: and decluttering_lint_ignore: (#586): kinds of finding switched off on purpose,
 * in the template lint, the health checks, the health card, the picker and the CLI. Errors are
 * never switched off, and with neither key nothing is left out.
 */
const fs = require('fs');
const path = require('path');
const { check } = require('./check');
const cli = require('../.test-build/cli-lint');
const { lintTemplate } = require('../.test-build/lint');
const templates = require('../.test-build/templates');
const { healthEntries } = require('../.test-build/health-card-pure');
const { pickerItems, countText } = require('../.test-build/card-editor/template-picker');
const { comboItems } = require('../.test-build/card-editor/generic-picker');
const { unknownTemplateKeys } = require('../.test-build/template-keys');
const ignore = require('../.test-build/lint-ignore');

const fixtures = path.join(__dirname, 'fixtures');
const read = (file) => fs.readFileSync(path.join(fixtures, file), 'utf8');

// --- with neither key, nothing is counted as ignored ---

for (const file of ['lint-bad.yaml', 'lint-ignore.yaml']) {
  const r = cli.lintText(read(file), file);
  check(
    `${file}: no ignore keys, nothing counted as ignored`,
    [r.findings.length > 0, r.ignored, cli.summarise(r.findings, 1).ignored],
    [true, 0, undefined],
  );
}

// --- acceptance 1 and 6: a dashboard of templates for others, decluttering_lint_ignore: unused ---

const library = `decluttering_lint_ignore: unused
decluttering_templates:
  spare_a:
    card: { type: markdown, content: a }
  spare_b:
    card: { type: markdown, content: b }
  spare_c:
    card: { type: markdown, content: c }
views:
  - title: Empty
    cards: []
`;
const libraryBare = library.replace('decluttering_lint_ignore: unused\n', '');
const libraryLl = cli.parseDashboard(library).config;
const libraryBareLl = cli.parseDashboard(libraryBare).config;

check('without the key, the three templates are unused', templates.checkDashboard(libraryBareLl).unusedTemplates, [
  'spare_a',
  'spare_b',
  'spare_c',
]);
check(
  'decluttering_lint_ignore: unused - the health check lists none',
  templates.checkDashboard(libraryLl).unusedTemplates,
  [],
);
check(
  'keepIgnored still gives them, for the CLI to count',
  templates.checkDashboard(libraryLl, [], { keepIgnored: true }).unusedTemplates,
  ['spare_a', 'spare_b', 'spare_c'],
);
const libraryRun = cli.lintText(library, 'library.yaml');
check('CLI: no findings', libraryRun.findings, []);
check('CLI: three ignored', libraryRun.ignored, 3);
check(
  'CLI: the summary says how many were ignored',
  cli.summaryLine(cli.summarise(libraryRun.findings, 1, libraryRun.ignored)),
  '0 errors, 0 warnings, 0 info in 1 file, 3 ignored',
);
check('CLI: the exit code is unchanged', cli.exitCodeFor(libraryRun.findings), 0);
check('CLI: JSON output holds no ignored finding', JSON.parse(cli.formatFindings(libraryRun.findings, 'json')), []);
check(
  'summary without ignored is as before',
  cli.summaryLine({ errors: 1, warnings: 2, infos: 0, files: 1 }),
  '1 error, 2 warnings, 0 info in 1 file',
);

const libraryAll = templates.collectTemplates(libraryLl);
check(
  'picker: no "unused" for an ignored template',
  pickerItems(libraryAll, libraryLl, undefined).map((item) => [
    item.value,
    item.unusedIgnored,
    countText(item.count, undefined, item.unusedIgnored),
  ]),
  [
    ['spare_a', true, ''],
    ['spare_b', true, ''],
    ['spare_c', true, ''],
  ],
);
check(
  'generic picker: not greyed, no "unused" in the row',
  comboItems(pickerItems(libraryAll, libraryLl, undefined)).map((item) => [item.unused, item.secondary]),
  [
    [false, ''],
    [false, ''],
    [false, ''],
  ],
);
check(
  'picker without the key still says unused',
  pickerItems(templates.collectTemplates(libraryBareLl), libraryBareLl, undefined).map((item) => item.unusedIgnored),
  [undefined, undefined, undefined],
);

// --- acceptance 2: one template's own lint_ignore: [unused] ---

const one = libraryBare.replace(
  '  spare_b:\n    card: { type: markdown, content: b }',
  '  spare_b:\n    lint_ignore: [unused]\n    card: { type: markdown, content: b }',
);
const oneLl = cli.parseDashboard(one).config;
check('lint_ignore: [unused] on spare_b silences only spare_b', templates.checkDashboard(oneLl).unusedTemplates, [
  'spare_a',
  'spare_c',
]);
const oneRun = cli.lintText(one, 'one.yaml');
check(
  'CLI: two unused, one ignored',
  [oneRun.findings.map((finding) => finding.template), oneRun.ignored],
  [['spare_a', 'spare_c'], 1],
);

// --- acceptance 3: undeclared silenced, target_unknown still said ---

const reader = {
  card: { type: 'tile', name: '[[room.name]]', icon: '[[icon|or:roomz]]' },
};
const keys = (findings) => findings.map((finding) => finding.key);
check('reading [[room.name]] undeclared is reported today', keys(lintTemplate(reader)), [
  'lint.target_unknown',
  'lint.undeclared',
]);
check('lint_ignore: undeclared leaves out only that', keys(lintTemplate({ ...reader, lint_ignore: 'undeclared' })), [
  'lint.target_unknown',
]);
check('the dashboard list passed in does the same', keys(lintTemplate(reader, [], { ignore: ['undeclared'] })), [
  'lint.target_unknown',
]);
check(
  'a template list adds to the dashboard list',
  keys(lintTemplate({ ...reader, lint_ignore: ['target_unknown'] }, [], { ignore: ['undeclared'] })),
  [],
);

// --- acceptance 4: an error code or a bogus one is unknown, and silences nothing ---

const unknownOf = (findings) =>
  findings
    .filter((finding) => finding.key === ignore.IGNORE_UNKNOWN_KEY)
    .map((finding) => [finding.params.code, finding.path]);
check(
  'lint_ignore: [missing_parent, bogus] warns about both',
  unknownOf(lintTemplate({ ...reader, lint_ignore: ['missing_parent', 'bogus', 'undeclared'] })),
  [
    ['missing_parent', 'lint_ignore'],
    ['bogus', 'lint_ignore'],
  ],
);
check(
  'the unknown-code warning cannot itself be ignored',
  unknownOf(lintTemplate({ ...reader, lint_ignore: ['bogus', 'ignore_unknown'] })).map(([code]) => code),
  ['bogus', 'ignore_unknown'],
);
check(
  'a near miss is named',
  lintTemplate({ card: { type: 'markdown' }, lint_ignore: 'unusd' })[0].params.closest,
  'unused',
);
check(
  'the message names the code and the valid ones',
  cli
    .lintText(
      'decluttering_templates:\n  t:\n    lint_ignore: unusd\n    card: { type: markdown }\nviews:\n  - cards:\n      - type: custom:decluttering-card-plus\n        template: t\n',
      'u.yaml',
    )
    .findings.map((finding) => [
      finding.line,
      finding.message.includes('"unusd"'),
      finding.message.includes(ignore.IGNORE_CODES.join(', ')),
      finding.message.includes('Did you mean'),
    ]),
  [[3, true, true, true]],
);

const parentText = `decluttering_lint_ignore: [missing_parent, bogus]
decluttering_templates:
  child_tile:
    lint_ignore: [missing_parent]
    extends: lost_parent
    card: { type: markdown, content: child }
views:
  - cards:
      - type: custom:decluttering-card-plus
        template: child_tile
`;
const parentRun = cli.lintText(parentText, 'parent.yaml');
check(
  'the missing-parent error stays, the unknown codes are warned about once each',
  parentRun.findings.map((finding) => [finding.level, finding.path, finding.line]),
  [
    ['warning', 'decluttering_lint_ignore', 1],
    ['warning', 'decluttering_lint_ignore', 1],
    ['error', 'child_tile.extends', 3],
    ['warning', 'child_tile.lint_ignore', 4],
  ],
);
check('CLI: an error still fails the run', cli.exitCodeFor(parentRun.findings), 1);
check(
  'missing parents and templates are never filtered',
  templates
    .checkDashboard(cli.parseDashboard(parentText.replace('template: child_tile', 'template: gone')).config)
    .missingTemplates.map((each) => each.template),
  ['gone'],
);

// --- acceptance 5: not inherited through extends: ---

const inherit = libraryBare.replace(
  '  spare_a:\n    card: { type: markdown, content: a }',
  '  spare_a:\n    lint_ignore: unused\n    card: { type: markdown, content: a }\n  spare_kid:\n    extends: spare_a',
);
const inheritLl = cli.parseDashboard(inherit).config;
check(
  "a child does not take its parent's lint_ignore",
  templates.collectTemplates(inheritLl).spare_kid.lint_ignore,
  undefined,
);
check('so the child is still called unused', templates.checkDashboard(inheritLl).unusedTemplates, [
  'spare_b',
  'spare_c',
  'spare_kid',
]);
check(
  'nor does the template lint',
  keys(
    lintTemplate(
      templates.collectTemplates(
        cli.parseDashboard(
          'decluttering_templates:\n  p:\n    lint_ignore: undeclared\n    card: { type: markdown, content: "[[x]]" }\n  k:\n    extends: p\n',
        ).config,
      ).k,
    ),
  ),
  ['lint.undeclared'],
);

// --- acceptance 7: the key is known ---

check(
  'lint_ignore is a template key',
  [ignore.LINT_IGNORE_KEY, unknownTemplateKeys({ decluttering_templates: { t: { lint_ignore: 'unused', card: {} } } })],
  ['lint_ignore', []],
);

// --- the other health checks ---

const fixture = read('lint-ignore.yaml');
const withDashboard = (codes) => `decluttering_lint_ignore: [${codes}]\n${fixture}`;
const run = (text) => cli.lintText(text, 'f.yaml');
const messages = (text) => run(text).findings.map((finding) => finding.message);
const bare = run(fixture);
for (const [code, says] of [
  ['unset', 'with no value for'],
  ['unread', 'which the template never reads'],
  ['unknown_key', 'misspelt_key'],
  ['deprecated', 'is deprecated'],
  ['undeclared', 'neither declared nor given a default'],
]) {
  const before = messages(fixture).filter((message) => message.includes(says)).length;
  const after = run(withDashboard(code));
  check(
    `${code}: said before, not after, and counted`,
    [
      before > 0,
      after.findings.filter((finding) => finding.message.includes(says)).length,
      after.ignored,
      after.findings.length + after.ignored >= bare.findings.length,
    ],
    [true, 0, before, true],
  );
}
const ll = cli.parseDashboard(withDashboard('unset, deprecated')).config;
const all = templates.collectTemplates(ll);
const card = healthEntries(ll, all, 'test');
check(
  'health card: unset and deprecated not counted when ignored',
  [card.counts.unset, card.counts.deprecated, card.entries.map((entry) => entry.kind)],
  [0, 0, []],
);
const kept = templates.ignoredCodesOf(ll, all);
check('ignoredCodesOf: the dashboard codes for its own templates', [...kept('room_tile')].sort(), [
  'deprecated',
  'unset',
]);
check(
  'a borrowed template answers to its own key alone',
  [...templates.ignoredCodesOf(ll, { lent: { lint_ignore: ['unread'], card: {} } })('lent')],
  ['unread'],
);

// --- the codes themselves ---

check('health codes', ignore.HEALTH_IGNORE_CODES, ['unused', 'unset', 'unread', 'unknown_key', 'deprecated']);
const linted = [
  ...new Set(
    [...fs.readFileSync(path.join(__dirname, '..', 'src', 'lint.ts'), 'utf8').matchAll(/'(lint\.[a-z_]+)'/g)]
      .map((match) => match[1].slice(5))
      // Not findings: where a finding is, and the warning about a code nobody knows.
      .filter((code) => code !== 'where' && code !== 'ignore_unknown'),
  ),
].sort();
check('every lint finding has its code', [...ignore.LINT_IGNORE_CODES].sort(), linted);
check(
  'ignoreCodes reads one text or a list',
  [
    ignore.ignoreCodes('unused'),
    ignore.ignoreCodes(['a', 1, ' b ']),
    ignore.ignoreCodes(undefined),
    ignore.ignoreCodes(null),
  ],
  [['unused'], ['a', 'b'], [], []],
);
check(
  'errors have no code',
  ['missing_parent', 'missing_template', 'extends_loop', 'not_mapping'].filter((code) =>
    ignore.IGNORE_CODES.includes(code),
  ),
  [],
);

// --- kinds of finding added since the first build ---

const several = {
  variables: [{ name: 'rooms', allowed: ['a', 'b'], multiple: true, default: 'a' }],
  card: { type: 'markdown', content: '[[rooms]]' },
};
check('a single default for several values is said (#628)', keys(lintTemplate(several)), ['lint.default_not_list']);
check('default_not_list switches it off', keys(lintTemplate({ ...several, lint_ignore: 'default_not_list' })), []);

const itemReader = { default: [{ a: '[[foo]]' }], item: { name: '[[a]]' } };
check('an item template has its own wording of undeclared (#593)', keys(lintTemplate(itemReader)), [
  'lint.undeclared_item',
]);
check('undeclared covers it', keys(lintTemplate({ ...itemReader, lint_ignore: 'undeclared' })), []);
check('so does its own code', keys(lintTemplate({ ...itemReader, lint_ignore: 'undeclared_item' })), []);

const dashText = `decluttering_lint_ignore: [variable_missing_dash_space]
decluttering_templates:
  dash_tile:
    variables:
      -label: hi
    card: { type: markdown, content: '[[label]]' }
views:
  - cards:
      - type: custom:decluttering-card-plus
        template: dash_tile
`;
const dashRun = run(dashText);
check(
  'a variables: key missing its space (#592) is switched off and counted',
  [
    run(dashText.replace(/^decluttering_lint_ignore.*\n/, '')).findings.some((f) => f.message.includes('-label')),
    dashRun.findings.some((f) => f.message.includes('-label')),
    dashRun.ignored,
  ],
  [true, false, 1],
);

const defaultsText = `decluttering_template_defaults:
  plain_tile:
    colour: red
decluttering_templates:
  plain_tile:
    card: { type: markdown, content: hi }
views:
  - cards:
      - type: custom:decluttering-card-plus
        template: plain_tile
`;
const unreadDefault = (r) => r.findings.filter((f) => f.path === 'decluttering_template_defaults.plain_tile.colour');
check(
  'a decluttering_template_defaults name never read (#606) is an unread finding',
  [
    unreadDefault(run(defaultsText)).length,
    unreadDefault(run(`decluttering_lint_ignore: unread\n${defaultsText}`)).length,
    run(`decluttering_lint_ignore: unread\n${defaultsText}`).ignored,
  ],
  [1, 0, 1],
);
const { sweepDashboard } = require('../.test-build/health-findings');
const sweep = (text) => sweepDashboard(cli.parseDashboard(text).config, false, undefined, undefined);
check(
  'the health panel leaves it out too',
  [
    sweep(defaultsText).unreadDefaults.length,
    sweep(`decluttering_lint_ignore: unread\n${defaultsText}`).unreadDefaults,
  ],
  [1, []],
);
check(
  'the health panel leaves out unused, unset, unread and deprecated',
  (() => {
    const found = sweep(withDashboard('unused, unset, unread, deprecated, unknown_key'));
    return [
      found.report.unusedTemplates,
      found.report.unsetVariables,
      found.report.unknownKeys,
      found.unread,
      found.retired,
      found.report.missingParents.map((each) => each.template),
    ];
  })(),
  [[], [], [], [], [], ['child_tile']],
);
const sharedSlip = `decluttering_lint_ignore: unknown_step
decluttering_defaults:
  shade: '[[sh|uper]]'
decluttering_templates:
  a:
    card: { type: markdown, content: '[[shade]]' }
views:
  - cards:
      - type: custom:decluttering-card-plus
        template: a
`;
check(
  "the dashboard's codes cover its decluttering_defaults block",
  [
    run(sharedSlip.replace(/^decluttering_lint_ignore.*\n/, '')).findings.some((f) => f.message.includes('uper')),
    run(sharedSlip).findings.some((f) => f.message.includes('uper')),
    run(sharedSlip).ignored,
  ],
  [true, false, 1],
);
check(
  'a file of templates alone counts what its templates ignore',
  run('spare_a:\n  lint_ignore: undeclared\n  card: { type: markdown, content: "[[x]]" }\n').ignored,
  1,
);

// A value that is not text - a number, true, a mapping, a list inside the list - switches nothing
// off, so it is pointed out like a misspelt code rather than dropped without a word.
{
  const said = (value) =>
    lintTemplate({ lint_ignore: value, card: { type: 'markdown', content: 'x' } }, [], {})
      .filter((finding) => finding.key === 'lint.ignore_unknown')
      .map((finding) => finding.params.code);
  check(
    'lint_ignore: values that are not text are pointed out',
    [said(5), said(true), said({ unused: true }), said(['unused', 7, null, ['unset']]), said(null), said('unused')],
    [['5'], ['true'], ['{"unused":true}'], ['7', '["unset"]'], [], []],
  );
  const dashboard = (value) =>
    cli
      .lintText(
        `decluttering_lint_ignore: ${value}\ndecluttering_templates:\n  t:\n    card: { type: markdown, content: x }\nviews:\n  - cards:\n      - type: custom:decluttering-card-plus\n        template: t\n`,
        'd.yaml',
      )
      .findings.filter((finding) => finding.path === 'decluttering_lint_ignore')
      .map((finding) => finding.line);
  check('decluttering_lint_ignore: a mapping is pointed out at its line', dashboard('{ unused: true }'), [1]);
  check('and a list holding a number', dashboard('[unused, 5]'), [1]);
}
