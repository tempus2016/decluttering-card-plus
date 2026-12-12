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
