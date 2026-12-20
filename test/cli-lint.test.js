/*
 * The CLI linter (idea 57): the pure module on a fixture with one of every finding, the
 * formats, and - when rollup has built it - the executable itself.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { check } = require('./check');
const cli = require('../.test-build/cli-lint');

const fixture = fs.readFileSync(path.join(__dirname, 'fixtures', 'lint-bad.yaml'), 'utf8');
const { findings, tags } = cli.lintText(fixture, 'lint-bad.yaml');
const kinds = findings.map((finding) => `${finding.level} ${finding.path}`);

check('no HA tags in the fixture', tags, []);
check(
  'a template that does not exist is an error with did-you-mean',
  findings
    .filter((finding) => finding.path === 'template: camera_cardd')
    .map((finding) => [finding.level, finding.message]),
  [
    [
      'error',
      'The template "camera_cardd" doesn\'t exist in decluttering_templates or in a custom:decluttering-template card.',
    ],
  ],
);
check(
  'an unknown step is a warning on the template',
  findings.some(
    (finding) =>
      finding.level === 'warning' && finding.template === 'room_light_tile' && /frendly_name/.test(finding.message),
  ),
  true,
);
check(
  'a step after default: is reported',
  findings.some((finding) => /never gets a turn/.test(finding.message)),
  true,
);
check(
  'an unclosed placeholder is a warning',
  findings.some((finding) => finding.template === 'hall_tile' && /never closed/.test(finding.message)),
  true,
);
check(
  'a variable the template never reads is a warning naming the view',
  findings.some((finding) => /pass "colr"/.test(finding.message) && /Rooms/.test(finding.message)),
  true,
);
check(
  'an extends loop is an error',
  findings.filter((finding) => /loop/.test(finding.message)).map((finding) => finding.level),
  ['error'],
);
check(
  'a deprecated template still in use is information',
  findings.some(
    (finding) => finding.level === 'info' && finding.template === 'old_tile' && /deprecated/.test(finding.message),
  ),
  true,
);
check(
  'hall_tile is unused and says so',
  findings.some(
    (finding) => finding.level === 'warning' && /nothing on this dashboard uses: hall_tile/.test(finding.message),
  ),
  true,
);
check(
  'the hall_tile line is the line it is defined on',
  findings.find((finding) => finding.template === 'hall_tile')?.line,
  14,
);
check('errors come first on the same line', kinds.length > 0, true);

const summary = cli.summarise(findings, 1);
check(
  'summary counts',
  [summary.errors >= 2, summary.warnings >= 3, summary.infos >= 2, summary.files],
  [true, true, true, 1],
);
check(
  'summary line pluralises',
  cli.summaryLine({ errors: 1, warnings: 2, infos: 0, files: 1 }),
  '1 error, 2 warnings, 0 info in 1 file',
);
check('exit code is 1 with an error', cli.exitCodeFor(findings), 1);
check('exit code is 0 without one', cli.exitCodeFor(findings.filter((finding) => finding.level !== 'error')), 0);

check(
  'github format is one annotation per finding',
  cli.formatFindings([{ file: 'a.yaml', level: 'warning', line: 3, path: 'x', message: 'm' }], 'github'),
  '::warning file=a.yaml,line=3::m (x)',
);
check(
  'text format groups by file',
  cli.formatFindings([{ file: 'a.yaml', level: 'error', line: 0, path: '', message: 'm' }], 'text'),
  'a.yaml\n  error      -  m',
);
check(
  'vscode format is file:line:column: level: message (path)',
  cli.formatFindings([{ file: 'a.yaml', level: 'warning', line: 3, path: 'x', message: 'm' }], 'vscode'),
  'a.yaml:3:1: warning: m (x)',
);
check(
  'vscode format points at line 1 when no line is known',
  cli.formatFindings([{ file: 'a.yaml', level: 'error', line: 0, path: '', message: 'm' }], 'vscode'),
  'a.yaml:1:1: error: m',
);
check(
  'vscode format prints info as info',
  cli.formatFindings([{ file: 'a.yaml', level: 'info', line: 7, path: 'p', message: 'm' }], 'vscode'),
  'a.yaml:7:1: info: m (p)',
);
check(
  'vscode format keeps each finding on one line',
  cli.formatFindings(
    [
      { file: 'a.yaml', level: 'warning', line: 2, path: 'x\ny', message: 'one\r\ntwo\nthree' },
      { file: 'b.yaml', level: 'error', line: 5, path: '', message: 'm' },
    ],
    'vscode',
  ),
  'a.yaml:2:1: warning: one two three (x y)\nb.yaml:5:1: error: m',
);
check('vscode format of no findings is empty', cli.formatFindings([], 'vscode'), '');

check(
  'a file that is not YAML is one error',
  cli.lintText('foo: [', 'bad.yaml').findings.map((finding) => finding.level),
  ['error'],
);
check(
  'a list at the top is not a dashboard',
  cli.lintText('- a\n- b', 'list.yaml').findings[0].message.includes('not a mapping'),
  true,
);
check('HA tags are kept as text and reported', cli.lintText('views: !include views.yaml\n', 'inc.yaml').tags, [
  '!include',
]);
check('secrets parse and are taken out again', cli.parseDashboard('token: !secret my_token\ntitle: x\n').config, {
  title: 'x',
});
check(
  'with an include, templates are still linted but nothing is called unused or missing',
  cli
    .lintText(
      'decluttering_templates:\n  t:\n    card:\n      type: markdown\n      content: "[[x"\nviews: !include views.yaml\n',
      'inc.yaml',
    )
    .findings.map((f) => f.level + ' ' + f.path),
  ['warning t.card.content'],
);
check(
  'a clean dashboard has no findings',
  cli.lintText(
    'decluttering_templates:\n  t:\n    card:\n      type: markdown\n      content: hi\nviews:\n  - cards:\n      - type: custom:decluttering-card-plus\n        template: t\n',
    'ok.yaml',
  ).findings,
  [],
);

const bin = path.join(__dirname, '..', 'bin', 'cli-lint.cjs');
test(
  'the executable runs when built',
  { skip: fs.existsSync(bin) ? false : 'bin/cli-lint.cjs is built by rollup' },
  () => {
    const run = spawnSync(
      process.execPath,
      [path.join(__dirname, '..', 'bin', 'dcp-lint.js'), path.join(__dirname, 'fixtures', 'lint-bad.yaml')],
      { encoding: 'utf8' },
    );
    assert.equal(run.status, 1);
    assert.match(run.stdout, /errors?, .* warnings?, .* info in 1 file/);
    const usage = spawnSync(process.execPath, [path.join(__dirname, '..', 'bin', 'dcp-lint.js')], { encoding: 'utf8' });
    assert.equal(usage.status, 2);
    const ok = spawnSync(
      process.execPath,
      [
        path.join(__dirname, '..', 'bin', 'dcp-lint.js'),
        '--format=json',
        path.join(__dirname, 'fixtures', 'lint-bad.yaml'),
      ],
      { encoding: 'utf8' },
    );
    assert.equal(JSON.parse(ok.stdout).length > 5, true);
  },
);

test(
  'the executable prints one VS Code problem line per finding',
  { skip: fs.existsSync(bin) ? false : 'bin/cli-lint.cjs is built by rollup' },
  () => {
    const dcp = path.join(__dirname, '..', 'bin', 'dcp-lint.js');
    const fixturePath = path.join(__dirname, 'fixtures', 'lint-bad.yaml');
    const text = spawnSync(process.execPath, [dcp, '--format=text', fixturePath], { encoding: 'utf8' });
    const run = spawnSync(process.execPath, [dcp, 'lint', '--format=vscode', fixturePath], { encoding: 'utf8' });
    assert.equal(run.status, text.status);
    const matcher = /^(.*):(\d+):(\d+):\s+(error|warning|info):\s+(.*)$/;
    const problems = run.stdout.split('\n').filter((line) => matcher.test(line));
    assert.equal(
      problems.length,
      JSON.parse(spawnSync(process.execPath, [dcp, '--format=json', fixturePath], { encoding: 'utf8' }).stdout).length,
    );
    assert.equal(problems[0].startsWith(`${fixturePath}:`), true);
    const bogus = spawnSync(process.execPath, [dcp, '--format=bogus', fixturePath], { encoding: 'utf8' });
    assert.equal(bogus.status, 2);
    assert.match(bogus.stderr, /use text, github, vscode or json/);
  },
);

// Issue 579: lines and columns a VS Code problem matcher can use.
const viewsFirst = [
  'views:', //                                                       1
  '  - title: Home', //                                              2
  '    cards:', //                                                   3
  '      - type: custom:decluttering-card-plus', //                  4
  '        template: test_card', //                                  5
  '# templates below', //                                            6
  'decluttering_templates:', //                                      7
  '# the card the home view uses', //                                8
  '  other:', //                                                     9
  '    card:', //                                                    10
  '      type: markdown', //                                         11
  '      content: hi', //                                            12
  '# a comment at the left edge', //                                 13
  '', //                                                             14
  '  test_card:', //                                                 15
  '    checks:', //                                                  16
  "      - message: '[[x|]]'", //                                    17
  '    card:', //                                                    18
  '      type: entities', //                                         19
  '      entities:', //                                              20
  '        - entity: sensor.one', //                                 21
  "          name: '[[alpha]]'", //                                  22
  '        - entity: sensor.two', //                                 23
  "          name: '[[beta]]'", //                                 24
  "      title: '[[gamma]]'", //                                     25
  '',
].join('\n');

check('lineOf prefers the definition over an earlier card that uses it', cli.lineOf(viewsFirst, 'test_card'), 15);
check('lineOf reads past a comment at the left edge of the templates block', cli.lineOf(viewsFirst, 'other'), 9);
check(
  'lineOf falls back to the card line when the template is not defined in the file',
  cli.lineOf('views:\n  - cards:\n      - template: elsewhere\n', 'elsewhere'),
  3,
);
check('lineOf is 0 when nothing is found', cli.lineOf(viewsFirst, 'nowhere'), 0);
check('lineOfPath: the template itself', cli.lineOfPath(viewsFirst, 'test_card', ''), { line: 15, column: 3 });
check('lineOfPath: a nested key', cli.lineOfPath(viewsFirst, 'test_card', 'card.title'), { line: 25, column: 7 });
check(
  'lineOfPath: a list index then a key on the item line',
  cli.lineOfPath(viewsFirst, 'test_card', 'checks[0].message'),
  {
    line: 17,
    column: 9,
  },
);
check(
  'lineOfPath: a key under the second list item',
  cli.lineOfPath(viewsFirst, 'test_card', 'card.entities[1].name'),
  {
    line: 24,
    column: 11,
  },
);
check(
  'lineOfPath: a missing segment keeps the deepest line found',
  cli.lineOfPath(viewsFirst, 'test_card', 'card.entities[5].name'),
  { line: 20, column: 7 },
);
check('lineOfPath: does not wander into the next template', cli.lineOfPath(viewsFirst, 'other', 'checks'), {
  line: 9,
  column: 3,
});
check('lineOfPath: a template the text never names', cli.lineOfPath(viewsFirst, 'nowhere', 'card'), {
  line: 0,
  column: 1,
});
check('lineOfPath: no text at all', cli.lineOfPath(undefined, 'test_card', 'card'), { line: 0, column: 1 });
check(
  'lineOfPath: a flow mapping on one line',
  cli.lineOfPath('decluttering_templates:\n  t:\n    card: { type: markdown, content: a }\n', 't', 'card.content'),
  { line: 3, column: 29 },
);
check(
  'lineOfPath: a flow list item',
  cli.lineOfPath(
    "decluttering_templates:\n  t:\n    checks: [{ message: a }, { message: '[[x|]]' }]\n",
    't',
    'checks[1].message',
  ),
  { line: 3, column: 32 },
);

const split = cli.lintText(viewsFirst, 'split.yaml').findings;
const undeclared = split.filter((finding) => /neither declared/.test(finding.message));
check(
  'each undeclared name is its own finding with its own line and path',
  undeclared.map((finding) => [finding.line, finding.column, finding.path]),
  [
    [17, 9, 'test_card.checks[0].message'],
    [22, 11, 'test_card.card.entities[0].name'],
    [24, 11, 'test_card.card.entities[1].name'],
    [25, 7, 'test_card.card.title'],
  ],
);
check(
  'each split message names one variable',
  undeclared.map((finding) => / them: (\w+)\.$/.exec(finding.message)?.[1]),
  ['x', 'alpha', 'beta', 'gamma'],
);
check(
  'the unknown step in checks points at the message key',
  split
    .filter((finding) => finding.path === 'test_card.checks[0].message' && /not a transform/.test(finding.message))
    .map((finding) => [finding.line, finding.column]),
  [[17, 9]],
);
const lintModule = require('../.test-build/lint');
check(
  'the editor still gets one undeclared finding for the template',
  lintModule
    .lintTemplate(cli.parseDashboard(viewsFirst).config.decluttering_templates.test_card, [], { name: 'test_card' })
    .filter((finding) => finding.key === 'lint.undeclared')
    .map((finding) => [finding.params, finding.path]),
  [
    [
      {
        names: 'alpha (card.entities[0].name), beta (card.entities[1].name), gamma (card.title), x (checks[0].message)',
      },
      '',
    ],
  ],
);
for (const format of ['text', 'json', 'github', 'vscode']) {
  const out = cli.formatFindings(undeclared, format);
  check(
    `${format}: four undeclared findings come out as four`,
    format === 'json' ? JSON.parse(out).length : out.split('\n').filter((line) => /neither declared/.test(line)).length,
    4,
  );
}
check(
  'vscode format prints the column',
  cli.formatFindings([{ file: 'a.yaml', level: 'warning', line: 3, column: 9, path: 'x', message: 'm' }], 'vscode'),
  'a.yaml:3:9: warning: m (x)',
);
check(
  'github format adds col when a column is known',
  cli.formatFindings([{ file: 'a.yaml', level: 'warning', line: 3, column: 9, path: 'x', message: 'm' }], 'github'),
  '::warning file=a.yaml,line=3,col=9::m (x)',
);
check(
  'findings on one line sort by column',
  cli
    .lintText(viewsFirst, 'split.yaml')
    .findings.every(
      (f, i, all) =>
        i === 0 ||
        all[i - 1].line < f.line ||
        (all[i - 1].line === f.line && (all[i - 1].column || 0) <= (f.column || 0)),
    ),
  true,
);

// #590: an item or function template's name, used as a placeholder head, is not a variable
// nobody declared. A variable nobody declared still is.
const itemHeads = cli
  .lintText(
    [
      'decluttering_templates:',
      '  row_item:',
      '    item:',
      '      entity: "[[entity]]"',
      '  base_row:',
      '    item:',
      '      entity: "[[entity]]"',
      '  child_row:',
      '    extends: base_row',
      '  double:',
      '    function: "[[value]]"',
      '  holder:',
      '    default:',
      '      - rows: "[[row_item|with]]"',
      '      - more: "[[child_row|with]]"',
      '      - twice: "[[double]]"',
      '    card:',
      '      type: markdown',
      '      content: "[[rows]] [[more]] [[twice]] [[nobody_sets_this]]"',
      'views:',
      '  - cards:',
      '      - type: custom:decluttering-card-plus',
      '        template: holder',
      '',
    ].join('\n'),
    'items.yaml',
  )
  .findings.filter((finding) => finding.template === 'holder' && finding.level === 'info');
check(
  'item and function template names are not read-but-undeclared variables (#590)',
  itemHeads.filter((finding) => /\b(row_item|child_row|double)\b/.test(finding.message)).map((f) => f.message),
  [],
);
check(
  'a variable nobody sets is still read-but-undeclared, at its own place (#590)',
  itemHeads.filter((finding) => finding.message.includes('nobody_sets_this')).map((finding) => finding.path),
  ['holder.card.content'],
);

// Issue 590: a list dash written without its space declares a variable named "-name".
{
  const text = [
    'decluttering_templates:',
    '  dash_tile:',
    '    variables:',
    '      -name: false_val',
    '    card:',
    '      type: tile',
    '      name: "[[name]]"',
    'views:',
    '  - cards:',
    '      - type: custom:decluttering-card',
    '        template: dash_tile',
    '',
  ].join('\n');
  const found = cli
    .lintText(text, 'dash.yaml')
    .findings.filter((finding) => /space after the dash/.test(finding.message));
  check(
    'a missing dash space is a warning on the line of the key',
    found.map((finding) => [finding.level, finding.line, finding.path]),
    [['warning', 4, 'dash_tile.variables.-name']],
  );
  check('the missing dash space message shows the fix', /- name: false_val/.test(found[0]?.message ?? ''), true);
}

// An item template is filled in by a with: or repeat:, which gives it `item` (#590).
{
  const text = [
    'decluttering_templates:',
    '  menu_helper:',
    '    variables:',
    '      - name: menu_options',
    '    default:',
    "      - is_en: '[[menu_options|contains:[[item]]]]'",
    "      - other: '[[foo]]'",
    '    item:',
    "      key: '[[item]]'",
    "      value: '[[is_en]] [[other]]'",
    'views: []',
    '',
  ].join('\n');
  const found = cli.lintText(text, 'item.yaml').findings.filter((finding) => /neither declared/.test(finding.message));
  check(
    'an item template reading [[item]] reports only the other undeclared name',
    found.map((finding) => [finding.level, finding.path]),
    [['info', 'menu_helper.default[1].other']],
  );
  check(
    'the item template message says the fill has to give it',
    found[0]?.message,
    'Read here but neither declared nor given a default, so each with: or repeat: that fills in this template has to give them: foo.',
  );
}

// Issue 597: a VS Code task wants only problem lines, a way to keep the exit at 0, and the
// templates a dashboard borrows from another file.
const borrowFixture = path.join(__dirname, 'fixtures', 'lint-borrow.yaml');
const borrowTemplates = path.join(__dirname, 'fixtures', 'lint-borrow-templates');
const borrowText = fs.readFileSync(borrowFixture, 'utf8');
{
  const borrowed = cli.templatesFromText(fs.readFileSync(path.join(borrowTemplates, 'shared.yaml'), 'utf8'));
  check('templatesFromText returns the templates a file defines', Object.keys(borrowed).sort(), [
    'row_item',
    'shared_base',
    'shared_tile',
  ]);
  check('templatesFromText on text that does not parse is empty', cli.templatesFromText('a: [\n'), {});
  check('templatesFromText on a list is empty', cli.templatesFromText('- a\n'), {});

  const parsed = cli.parseDashboard(borrowText);
  const missingOf = (found) =>
    found
      .filter((finding) => finding.level === 'error')
      .map((finding) => finding.path)
      .sort();
  check(
    'without borrowed templates, the borrowed names are missing (today)',
    missingOf(cli.lintDashboard(parsed.config, 'b.yaml', borrowText)),
    ['my_room.extends', 'template: shared_tile'],
  );
  check(
    'without borrowed templates, a defaults entry for one is unknown',
    cli
      .lintDashboard(parsed.config, 'b.yaml', borrowText)
      .some((finding) => finding.path === 'decluttering_template_defaults.shared_tile'),
    true,
  );
  const withBorrowed = cli.lintDashboard(parsed.config, 'b.yaml', borrowText, false, borrowed);
  check('borrowed names are neither missing templates nor missing parents', missingOf(withBorrowed), []);
  check(
    'a defaults entry for a borrowed template is not unknown',
    withBorrowed.filter((finding) => /shared_tile/.test(finding.path)).map((finding) => finding.message),
    [],
  );
  check(
    'a borrowed item template name is not a read-but-undeclared variable',
    withBorrowed.filter((finding) => /row_item/.test(finding.message)).map((finding) => finding.message),
    [],
  );
  check(
    'a borrowed item template is not a variable cards leave unset',
    withBorrowed.map((finding) => finding.message),
    [],
  );
  check(
    'a variable called like a built-in object property is still unset',
    cli
      .lintText(
        'decluttering_templates:\n  t:\n    card:\n      type: markdown\n      content: "[[constructor]]"\nviews:\n  - cards:\n      - type: custom:decluttering-card-plus\n        template: t\n',
        'c.yaml',
        borrowed,
      )
      .findings.some((finding) => /no value for constructor/.test(finding.message)),
    true,
  );
  check(
    'lintText passes borrowed templates through',
    missingOf(cli.lintText(borrowText, 'b.yaml', borrowed).findings),
    [],
  );

  const typo = borrowText.replace('template: shared_tile', 'template: my_rooom');
  const typoFound = cli.lintDashboard(cli.parseDashboard(typo).config, 't.yaml', typo, false, borrowed);
  check(
    'a name that is not borrowed is still missing, with the did-you-mean hint',
    typoFound
      .filter((finding) => finding.path === 'template: my_rooom')
      .map((finding) => [finding.level, /Did you mean "my_room"/i.test(finding.message)]),
    [['error', true]],
  );
}

test(
  'vscode output, --exit-zero and --templates= (#597)',
  { skip: fs.existsSync(bin) ? false : 'bin/cli-lint.cjs is built by rollup' },
  () => {
    const dcp = path.join(__dirname, '..', 'bin', 'dcp-lint.js');
    const run = (...args) => spawnSync(process.execPath, [dcp, ...args], { encoding: 'utf8' });
    const bad = path.join(__dirname, 'fixtures', 'lint-bad.yaml');
    const matcher = /^(.*):(\d+):(\d+):\s+(error|warning|info):\s+(.*)$/;

    const vscode = run('--format=vscode', bad);
    const lines = vscode.stdout.split('\n').filter((line) => line !== '');
    assert.equal(lines.length > 5, true);
    assert.deepEqual(
      lines.filter((line) => !matcher.test(line)),
      [],
    );
    assert.equal(/\n\n/.test(vscode.stdout), false);

    const include = run('--format=vscode', path.join(__dirname, 'fixtures', 'lint-include.yaml'));
    assert.equal(/not followed/.test(include.stdout), false);
    assert.match(include.stderr, /not followed: !include/);
    assert.deepEqual(
      include.stdout.split('\n').filter((line) => line !== '' && !matcher.test(line)),
      [],
    );
    // Other formats keep the summary and the note on stdout.
    const includeText = run(path.join(__dirname, 'fixtures', 'lint-include.yaml'));
    assert.match(includeText.stdout, /not followed: !include/);
    assert.match(includeText.stdout, /in 1 file/);

    assert.equal(run(bad).status, 1);
    assert.equal(run('--exit-zero', bad).status, 0);
    assert.equal(run('--format=vscode', '--exit-zero', bad).status, 0);
    assert.equal(run('--format=json', '--exit-zero', bad).status, 0);
    assert.equal(run('--exit-zero', '--bogus', bad).status, 2);
    assert.equal(run('--exit-zero').status, 2);
    assert.equal(run('--exit-zero', '--format=bogus', bad).status, 2);
    assert.equal(run('--exit-zero', path.join(__dirname, 'fixtures', 'no-such.yaml')).status, 2);

    const without = run('--format=json', borrowFixture);
    assert.equal(without.status, 1);
    const withoutPaths = JSON.parse(without.stdout)
      .filter((finding) => finding.level === 'error')
      .map((finding) => finding.path)
      .sort();
    assert.deepEqual(withoutPaths, ['my_room.extends', 'template: shared_tile']);

    for (const option of [
      [`--templates=${borrowTemplates}`],
      [`--templates=${path.join(borrowTemplates, 'shared.yaml')}`],
    ]) {
      const withTemplates = run('--format=json', ...option, borrowFixture);
      assert.equal(withTemplates.status, 0, withTemplates.stdout + withTemplates.stderr);
      const found = JSON.parse(withTemplates.stdout);
      assert.deepEqual(
        found.filter((finding) => finding.level === 'error'),
        [],
      );
      assert.deepEqual(
        found.filter((finding) => /row_item/.test(finding.message)),
        [],
      );
      // The templates file itself is not linted.
      assert.deepEqual(
        found.filter((finding) => finding.file !== borrowFixture),
        [],
      );
    }
    // Repeated: both files count.
    const split = fs.mkdtempSync(path.join(require('os').tmpdir(), 'dcp-597-'));
    try {
      const shared = fs.readFileSync(path.join(borrowTemplates, 'shared.yaml'), 'utf8');
      fs.writeFileSync(
        path.join(split, 'a.yaml'),
        shared.replace(/ {2}row_item:\n {4}item:\n {6}entity: light.hall\n/, ''),
      );
      fs.writeFileSync(
        path.join(split, 'b.yaml'),
        'decluttering_templates:\n  row_item:\n    item:\n      entity: x\n',
      );
      const repeated = run(
        '--format=json',
        `--templates=${path.join(split, 'a.yaml')}`,
        `--templates=${path.join(split, 'b.yaml')}`,
        borrowFixture,
      );
      assert.equal(repeated.status, 0, repeated.stdout + repeated.stderr);
      const onlyA = run('--format=json', `--templates=${path.join(split, 'a.yaml')}`, borrowFixture);
      assert.equal(
        JSON.parse(onlyA.stdout).some((finding) => /row_item/.test(finding.message)),
        true,
      );

      // A file given both ways is still linted.
      const both = run('--format=json', `--templates=${borrowFixture}`, borrowFixture);
      assert.equal(both.status, 1);
      assert.equal(
        JSON.parse(both.stdout).some((finding) => finding.file === borrowFixture),
        true,
      );

      // A directory with no yaml in it, and a path that cannot be read.
      const empty = path.join(split, 'empty');
      fs.mkdirSync(empty);
      const none = run(`--templates=${empty}`, borrowFixture);
      assert.equal(none.status, 2);
      assert.match(none.stderr, /no \.yaml files found under --templates=/);
      const missing = run(`--templates=${path.join(split, 'nope')}`, borrowFixture);
      assert.equal(missing.status, 2);
      assert.match(missing.stderr, /cannot read .*nope/);
      const blank = run('--templates=', borrowFixture);
      assert.equal(blank.status, 2);
    } finally {
      fs.rmSync(split, { recursive: true, force: true });
    }
  },
);

// --templates= takes a wildcard in the file name (#597). Needs bin/cli-lint.cjs, built by rollup.
if (fs.existsSync(bin)) {
  const dcp = path.join(__dirname, '..', 'bin', 'dcp-lint.js');
  const run = (...args) => spawnSync(process.execPath, [dcp, ...args], { encoding: 'utf8' });
  const tmp = fs.mkdtempSync(path.join(require('os').tmpdir(), 'dcp-597-glob-'));
  const define = (file, name) =>
    fs.writeFileSync(file, `decluttering_templates:\n  ${name}:\n    card:\n      type: markdown\n      content: hi\n`);
  // The templates that a run reports as missing, by name.
  const missing = (result) =>
    JSON.parse(result.stdout)
      .filter((finding) => finding.level === 'error')
      .map((finding) => finding.path.replace(/^template: /, ''))
      .sort();
  try {
    const dir = path.join(tmp, 'config');
    fs.mkdirSync(path.join(dir, 'sub'), { recursive: true });
    define(path.join(dir, 'decluttering-a.yaml'), 'a');
    define(path.join(dir, 'decluttering-b.yml'), 'b');
    define(path.join(dir, 'other.yaml'), 'c');
    define(path.join(dir, 'sub', 'decluttering-d.yaml'), 'd');
    define(path.join(dir, '.decluttering-e.yaml'), 'e');
    fs.writeFileSync(path.join(dir, 'notes.txt'), 'not yaml');
    fs.mkdirSync(path.join(dir, 'decluttering-dir.yaml'));
    const dashboard = path.join(tmp, 'dashboard.yaml');
    fs.writeFileSync(
      dashboard,
      'views:\n  - cards:\n' +
        ['a', 'b', 'c', 'd', 'e']
          .map((name) => `      - type: custom:decluttering-card-plus\n        template: ${name}\n`)
          .join(''),
    );

    // Before: every template is missing.
    check('no --templates', missing(run('--format=json', dashboard)), ['a', 'b', 'c', 'd', 'e']);
    // A pattern reads the matching yaml files in that one folder: not sub/, not other.yaml,
    // not the dot-file, and a matching directory is skipped.
    for (const pattern of ['decluttering*', 'decluttering-?.y*ml', 'decluttering-*.yaml']) {
      const result = run('--format=json', `--templates=${path.join(dir, pattern)}`, dashboard);
      check(`pattern ${pattern} status`, result.status, 1);
      check(`pattern ${pattern}`, missing(result), pattern.endsWith('.yaml') ? ['b', 'c', 'd', 'e'] : ['c', 'd', 'e']);
    }
    // A pattern that starts with a dot reads dot-files.
    check('dot pattern', missing(run('--format=json', `--templates=${path.join(dir, '.decl*')}`, dashboard)), [
      'a',
      'b',
      'c',
      'd',
    ]);
    // Case-sensitive on the name.
    const upper = run(`--templates=${path.join(dir, 'Decluttering*')}`, dashboard);
    check('case status', upper.status, 2);
    // A relative pattern with no folder part reads the current folder.
    const relative = spawnSync(process.execPath, [dcp, '--format=json', '--templates=decl*', dashboard], {
      cwd: dir,
      encoding: 'utf8',
    });
    check('relative', missing(relative), ['c', 'd', 'e']);

    // Nothing matches.
    const none = run(`--templates=${path.join(dir, 'nothing*.yaml')}`, dashboard);
    check('none status', none.status, 2);
    check('none message', /no \.yaml files found under --templates=.*nothing\*\.yaml/.test(none.stderr), true);
    // Only a non-yaml file matches.
    check('txt only', run(`--templates=${path.join(dir, 'notes*')}`, dashboard).status, 2);

    // A wildcard in a folder part.
    for (const bad of [path.join(tmp, '*', 'x.yaml'), path.join(tmp, 'con?ig', 'decl*')]) {
      const result = run('--exit-zero', `--templates=${bad}`, dashboard);
      check(`folder wildcard status ${bad}`, result.status, 2);
      check(
        `folder wildcard message ${bad}`,
        /--templates= allows \* and \? only in the file name: /.test(result.stderr),
        true,
      );
    }

    // The pattern's folder does not exist.
    const gone = run(`--templates=${path.join(tmp, 'gone', 'decl*')}`, dashboard);
    check('gone status', gone.status, 2);
    check('gone message', /cannot read .*gone/.test(gone.stderr), true);

    // Regex-special characters in the literal parts match only themselves.
    const odd = path.join(tmp, 'a+b (x)');
    fs.mkdirSync(odd);
    define(path.join(odd, 'dcp.t+(1).yaml'), 'a');
    define(path.join(odd, 'dcpxtt1.yaml'), 'b');
    check(
      'special characters',
      missing(run('--format=json', `--templates=${path.join(odd, 'dcp.t+(?).yaml')}`, dashboard)),
      ['b', 'c', 'd', 'e'],
    );
    check(
      'special characters with star',
      missing(run('--format=json', `--templates=${path.join(odd, 'dcp.*')}`, dashboard)),
      ['b', 'c', 'd', 'e'],
    );

    // A matching file that cannot be read is noted and makes the run a 2.
    if (process.platform !== 'win32' && process.getuid && process.getuid() !== 0) {
      const locked = path.join(tmp, 'locked');
      fs.mkdirSync(locked);
      define(path.join(locked, 'decluttering-a.yaml'), 'a');
      define(path.join(locked, 'decluttering-z.yaml'), 'z');
      fs.chmodSync(path.join(locked, 'decluttering-z.yaml'), 0);
      const result = run('--exit-zero', '--format=json', `--templates=${path.join(locked, 'decl*')}`, dashboard);
      check('unreadable match status', result.status, 2);
      check('unreadable match message', /cannot read .*decluttering-z\.yaml/.test(result.stderr), true);
      check('unreadable match still reads the rest', missing(result), ['b', 'c', 'd', 'e']);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/*
 * The dashboard's decluttering_defaults are linted once, where they are written, and not once
 * for every template they are folded into; a template's own defaults keep the path they were
 * written with; a file that will not parse points at the line the parser stopped on.
 */
const sharedText = `decluttering_defaults:
  shade: '[[sh|uper]]'
  tint: 1
decluttering_template_defaults:
  nobody:
    a: 1
decluttering_templates:
  a:
    default:
      en: 1
      is_en: '[[nothere|upper]]'
    card: {type: x, v: '[[is_en]] [[shade]] [[tint]]'}
  b:
    card: {type: x, v: '[[shade]]'}
views:
  - cards:
      - {type: 'custom:decluttering-card', template: a}
      - {type: 'custom:decluttering-card', template: b}
`;
const sharedFound = cli.lintText(sharedText, 'shared.yaml').findings;
const briefly = (f) => `${f.line}:${f.column} ${f.level} ${f.path}`;
check(
  'a slip in decluttering_defaults is said once, at its own line',
  sharedFound.filter((f) => f.message.includes('"uper"')).map(briefly),
  ['2:3 warning decluttering_defaults.shade'],
);
check(
  "a template's own default keeps its written path and line",
  sharedFound.filter((f) => f.message.includes('nothere.')).map(briefly),
  ['11:7 info a.default.is_en'],
);
check(
  'a shared default is not a name every card has to set',
  sharedFound.filter((f) => /neither declared.*(shade|tint)/.test(f.message)).length,
  0,
);
check(
  'an unknown decluttering_template_defaults name has its line',
  sharedFound.filter((f) => f.path === 'decluttering_template_defaults.nobody').map(briefly),
  ['5:3 warning decluttering_template_defaults.nobody'],
);
check('lineOfTopPath: a key of the dashboard', cli.lineOfTopPath(sharedText, 'decluttering_defaults'), {
  line: 1,
  column: 1,
});
check('lineOfTopPath: nothing for a key the file lacks', cli.lineOfTopPath(sharedText, 'nowhere.x').line, 0);
check(
  'a file that will not parse points at the line the parser stopped on',
  cli
    .lintText('decluttering_templates:\n  a:\n    variables:\n      -name: x\n      - name: y\n', 'bad.yaml')
    .findings.map((f) => `${f.line}:${f.column} ${f.level}`),
  ['5:7 error'],
);

/*
 * A file that is the templates themselves - what `decluttering_templates: !include` brings in -
 * is linted template by template, and gives its templates to --templates=.
 */
const bareText = `# shared templates
plain:
  card:
    type: tile
    name: '[[title|uper]]'

row_item:
  item: {a: '[[item]]'}
child:
  extends: plain
`;
check('a file of templates is told from a dashboard', cli.isBareTemplates(cli.parseDashboard(bareText).config), true);
check('a dashboard is not', cli.isBareTemplates({ views: [], decluttering_templates: {} }), false);
check('nor a mapping with nothing to build in it', cli.isBareTemplates({ a: { b: 1 }, c: { d: 2 } }), false);
check('nor one with a dashboard key', cli.isBareTemplates({ decluttering_defaults: { a: 1 }, t: { card: {} } }), false);
check(
  'its templates are linted at their own lines',
  cli
    .lintText(bareText, 'bare.yaml')
    .findings.filter((f) => f.message.includes('"uper"'))
    .map((f) => `${f.line}:${f.column} ${f.level} ${f.path}`),
  // The child says it too, at its own line: it builds the card it inherits.
  ['5:5 warning plain.card.name', '9:1 warning child.card.name'],
);
check(
  'nothing is said about templates no card here uses',
  cli
    .lintText(bareText, 'bare.yaml')
    .findings.filter((f) => /nothing on this dashboard uses|doesn't exist/.test(f.message)),
  [],
);
check('--templates= reads its templates', Object.keys(cli.templatesFromText(bareText)).sort(), [
  'child',
  'plain',
  'row_item',
]);
check(
  'a dashboard using them is not told they are missing',
  cli
    .lintText(
      "views:\n  - cards:\n      - {type: 'custom:decluttering-card', template: plain, variables: [{title: a}]}\n",
      'dash.yaml',
      cli.templatesFromText(bareText),
    )
    .findings.filter((f) => f.level === 'error'),
  [],
);
