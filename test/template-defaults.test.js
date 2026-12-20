/*
 * decluttering_template_defaults: values a dashboard (or the library) gives one template by
 * name, above that template's own defaults and below anything the card, its view or its
 * section sets (#595).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
// Straight-line groups: check() makes one test per assertion itself.
const section = (name, fn) => fn();
const { check } = require('./check');
const {
  collectTemplates,
  collectAllTemplates,
  findTemplate,
  checkDashboard,
  setLibraryForTest,
} = require('../.test-build/templates.js');
const { resolveVariables, inheritableVariables } = require('../.test-build/variables.js');
const { variableRows } = require('../.test-build/trace.js');
const { localize } = require('../.test-build/localize.js');
const fill = require('../.test-build/deep-replace.js').default;
const cli = require('../.test-build/cli-lint');

const page = () => ({
  decluttering_defaults: [{ color: 'grey' }, { shade: 'flat-shade' }],
  decluttering_template_defaults: {
    tpl_a: { color: 'blue', colours: { on: 'lit' } },
    tpl_c: [{ color: 'green' }],
  },
  decluttering_templates: {
    tpl_a: { default: [{ color: 'red' }], card: { type: 'x', c: '[[color]]', s: '[[shade]]' } },
    tpl_b: { default: [{ color: 'red' }], card: { type: 'x', c: '[[color]]' } },
    tpl_c: { card: { type: 'x', c: '[[color]]' } },
    tpl_d: { card: { type: 'x', c: '[[color]]' } },
    tpl_map: { card: { type: 'x', on: '[[colours.on]]' } },
  },
  views: [{ decluttering_defaults: [{ shade: 'view-shade' }] }, { decluttering_defaults: [{ color: 'pink' }] }],
});

const build = (templates, name, variables) => fill(variables, templates[name], templates[name].card, name);

section('a scoped value beats the template default and reaches only its template', () => {
  setLibraryForTest(undefined);
  const ll = page();
  const all = collectTemplates(ll);
  check('template default overridden', build(all, 'tpl_a').c, 'blue');
  check('other template untouched', build(all, 'tpl_b').c, 'red');
  check('list form accepted', build(all, 'tpl_c').c, 'green');
  check('flat default still fills a template with none', build(all, 'tpl_d').c, 'grey');
  check('flat default still fills a name the scoped block leaves', build(all, 'tpl_a').s, 'flat-shade');
  check('card wins', build(all, 'tpl_a', [{ color: 'green' }]).c, 'green');
  const inView = collectTemplates(ll, 1);
  check('view decluttering_defaults wins', build(inView, 'tpl_a').c, 'pink');
  check('findTemplate gives it too', build({ tpl_a: findTemplate(ll, 'tpl_a', 0) }, 'tpl_a').c, 'blue');
});

section('a mapping value has its dotted names', () => {
  setLibraryForTest(undefined);
  const ll = page();
  ll.decluttering_template_defaults.tpl_map = { colours: { on: 'x-on' } };
  check('dotted read', build(collectTemplates(ll), 'tpl_map').on, 'x-on');
});

section('a scoped value is never written into the template or its export', () => {
  setLibraryForTest(undefined);
  const ll = page();
  const before = JSON.stringify(ll);
  const all = collectTemplates(ll);
  build(all, 'tpl_a');
  check('dashboard config not mutated', JSON.stringify(ll), before);
  check('copy JSON has no scoped value', JSON.stringify(all.tpl_a).includes('blue'), false);
  check('copy JSON has no scoped mapping', JSON.stringify(all.tpl_a).includes('lit'), false);
});

section('bad input is ignored', () => {
  setLibraryForTest(undefined);
  for (const bad of [3, 'text', null, ['x'], { tpl_a: 5 }, { tpl_a: 'blue' }, { tpl_a: null }]) {
    const ll = page();
    ll.decluttering_template_defaults = bad;
    check(`ignored: ${JSON.stringify(bad)}`, build(collectTemplates(ll), 'tpl_a').c, 'red');
  }
  const ll = page();
  ll.decluttering_template_defaults = { __proto__: null, ['__proto__']: { color: 'x' }, constructor: { color: 'y' } };
  check('odd names do not throw', build(collectTemplates(ll), 'tpl_a').c, 'red');
  const none = page();
  delete none.decluttering_template_defaults;
  delete none.decluttering_defaults;
  none.views = [];
  const raw = collectTemplates(none);
  check('nothing given: templates as resolved', raw.tpl_a.card.c, '[[color]]');
  check('nothing given: no copy', Object.getOwnPropertySymbols(raw.tpl_a).length, 0);
});

section('an unknown scoped name changes no build and is reported', () => {
  setLibraryForTest(undefined);
  const ll = page();
  ll.decluttering_template_defaults.tpl_aa = { color: 'x' };
  check('build unchanged', build(collectTemplates(ll), 'tpl_b').c, 'red');
  check('health check names it', checkDashboard(ll).unknownTemplateDefaults, [
    { template: 'tpl_aa', closest: 'tpl_a' },
  ]);
  check('nothing to report on a good page', checkDashboard(page()).unknownTemplateDefaults, []);
  const yaml = [
    'decluttering_template_defaults:',
    '  tpl_one: { color: blue }',
    '  tpl_onee: { color: blue }',
    'decluttering_templates:',
    '  tpl_one:',
    '    card: { type: x, c: "[[color]]" }',
    'views: []',
  ].join('\n');
  const findings = cli.lintText(yaml, 'scoped.yaml').findings.filter((f) => f.message.includes('tpl_onee'));
  check('linter warns once', findings.length, 1);
  check('linter level', findings[0]?.level, 'warning');
  check('linter names the closest', findings[0]?.message.includes('tpl_one"'), true);
});

section('a variable set only by the scoped block is not reported unset', () => {
  setLibraryForTest(undefined);
  const ll = {
    decluttering_template_defaults: { needs: { size: 3 } },
    decluttering_templates: { needs: { card: { type: 'x', s: '[[size]]' } } },
    views: [{ cards: [{ type: 'custom:decluttering-card-plus', template: 'needs' }] }],
  };
  check('no unset', checkDashboard(ll).unsetVariables, []);
});

section('the debug trace labels the scoped value', () => {
  setLibraryForTest(undefined);
  const all = collectTemplates(page());
  const row = variableRows([], all.tpl_a).find((each) => each.variable === 'color');
  check('source', row.from, 'template_defaults');
  check('label', localize('trace.from_template_defaults'), 'dashboard value for this template');
  const shade = variableRows([], all.tpl_a).find((each) => each.variable === 'shade');
  check('flat default still labelled dashboard', shade.from, 'dashboard');
});

section('order: card > view > scoped > declaration > default > flat', () => {
  setLibraryForTest(undefined);
  const ll = page();
  ll.decluttering_templates.tpl_a.variables = [{ name: 'color', default: 'declared' }];
  ll.decluttering_template_defaults.tpl_b = { color: 'scoped-b' };
  ll.decluttering_templates.tpl_b.variables = [{ name: 'color', default: 'declared' }];
  const all = collectTemplates(ll);
  check('scoped over declaration', build(all, 'tpl_a').c, 'blue');
  const resolved = resolveVariables([], all.tpl_b);
  check('resolve', resolved.find((entry) => 'color' in entry).color, 'scoped-b');
  check(
    'handed down to a nested card',
    inheritableVariables([], all.tpl_b).find((entry) => 'color' in entry).color,
    'scoped-b',
  );
});

test('the library gives scoped values too, under the dashboard', async () => {
  const lib = {
    decluttering_template_defaults: {
      tpl_a: { color: 'lib-blue', shade: 'lib-shade' },
      lent: { tone: 'lib-tone' },
    },
    decluttering_templates: { lent: { default: [{ tone: 'own-tone' }], card: { type: 'y', t: '[[tone]]' } } },
    views: [],
  };
  setLibraryForTest(lib);
  const ll = page();
  const here = collectTemplates(ll);
  assert.equal(build(here, 'tpl_a').c, 'blue', "dashboard's own wins");
  assert.equal(build(here, 'tpl_a').s, 'lib-shade', 'library fills the rest');
  const hass = {
    callWS: (m) => Promise.resolve(m.url_path === 'decluttering-templates' ? lib : { views: [] }),
  };
  const all = await collectAllTemplates(hass, ll, 0);
  assert.equal(build(all, 'lent').t, 'lib-tone', 'borrowed template gets the library value');
  assert.equal(build(all, 'tpl_a').c, 'blue', 'borrowed: dashboard still wins');
  ll.decluttering_template_defaults.lent = { tone: 'page-tone' };
  const again = await collectAllTemplates(hass, ll, 0);
  assert.equal(build(again, 'lent').t, 'page-tone', "borrowed: card's dashboard beats the library");
  setLibraryForTest(undefined);
});

section('extends children do not inherit the parent block', () => {
  setLibraryForTest(undefined);
  const ll = page();
  ll.decluttering_templates.child = { extends: 'tpl_a' };
  check('child keeps the parent own default', build(collectTemplates(ll), 'child').c, 'red');
});

section('a name the block gives is not one every card has to set (#595)', () => {
  setLibraryForTest(undefined);
  const { lintTemplate, givenNames } = require('../.test-build/lint.js');
  const ll = {
    decluttering_let: { worked: '[[camera|upper]]' },
    decluttering_template_defaults: { cam: { cameras: { front: { light: 'switch.front' } }, color: 'blue' } },
    decluttering_templates: {
      cam: { card: { type: 'x', l: '[[cameras.[[camera]].light?]]', c: '[[color]]', w: '[[worked]]' } },
      other: { card: { type: 'x', c: '[[color]]' } },
    },
    views: [{ cards: [{ type: 'custom:decluttering-card', template: 'cam', variables: [{ camera: 'front' }] }] }],
  };
  const all = collectTemplates(ll);
  check(
    'the names given',
    givenNames(all.cam)
      .filter((name) => !name.includes('.'))
      .sort(),
    ['cameras', 'color', 'worked'],
  );
  check('none for a template as written', givenNames(ll.decluttering_templates.cam), []);
  const undeclared = (name) =>
    lintTemplate(all[name], [], { name })
      .filter((f) => f.key === 'lint.undeclared')
      .map((f) => f.params.names);
  check('only the name a card sets is left', undeclared('cam'), ['camera']);
  check('another template still has to be given it', undeclared('other'), ['color']);
  const said = cli.lintDashboard(ll, 'f.yaml').filter((f) => f.message.includes('neither declared'));
  check('the command-line linter agrees', said.map((f) => `${f.template}: ${f.message.split(': ')[1]}`).sort(), [
    'cam: camera.',
    'other: color.',
  ]);
});

section('a name the block gives that its template never reads is said (#595)', () => {
  setLibraryForTest(undefined);
  const { checkUnreadTemplateDefaults } = require('../.test-build/unread.js');
  const text = `decluttering_let:
  worked: '[[let_feeder]]'
decluttering_template_defaults:
  cam:
    colour: blue
    cameras:
      front: {light: switch.front}
    feeder: '[[second_feeder]]'
    second_feeder: x
    label: '[[feeder]]'
    let_feeder: y
    in_row: z
  quiet:
    color: red
decluttering_templates:
  row:
    item: {a: '[[in_row]]'}
  cam:
    card: {type: x, l: '[[cameras.[[camera]].light?]]', c: '[[color]]', n: '[[label]]', w: '[[worked]]', r: '[[row|with]]'}
  quiet:
    card: {type: x, c: '[[color]]'}
views:
  - cards:
      - {type: 'custom:decluttering-card', template: cam, variables: [{camera: front}, {color: red}]}
      - {type: 'custom:decluttering-card', template: quiet}
`;
  const ll = require('js-yaml').load(text);
  check(
    'only the name nothing reads, with the one it was meant to be',
    checkUnreadTemplateDefaults(collectTemplates(ll)),
    [{ template: 'cam', name: 'colour', closest: 'color' }],
  );
  check(
    'the command-line linter says it at its line',
    cli
      .lintText(text, 'f.yaml')
      .findings.filter((f) => f.path.startsWith('decluttering_template_defaults.'))
      .map((f) => `${f.line}:${f.column} ${f.level} ${f.path} ${f.message.includes('Did you mean "color"?')}`),
    ['5:5 warning decluttering_template_defaults.cam.colour true'],
  );
  check(
    'nothing to say without the block',
    checkUnreadTemplateDefaults(collectTemplates({ decluttering_templates: ll.decluttering_templates })),
    [],
  );
});
