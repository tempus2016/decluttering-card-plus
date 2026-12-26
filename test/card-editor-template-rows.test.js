/*
 * What each field falls back to, read from one list of the template's rows (#646), is what
 * listing every variable for each field gives, whatever the card sets and wherever the value
 * is written. Run with `npm test`.
 */
const { check } = require('./check.js');
const { defaultTarget, templateRows } = require('../.test-build/card-editor/defaults.js');
const { OWN_DEFAULTS, OUTER_LET, TEMPLATE_VALUES, VIEW_VALUES } = require('../.test-build/variables.js');

const own = [{ colour: 'amber' }, { me: '[[me|default:x]]' }, { m: { on: 1, deep: { k: 2 } } }];
const template = {
  let: [{ inner: '[[colour]]' }],
  variables: [
    { name: 'icon', default: 'mdi:lightbulb' },
    { name: 'title', default: '[[room]] lights' },
    { name: 'none' },
    { name: 'off', default: false },
    {
      name: 'room_card',
      selector: { object: { fields: { size: { default: 'big' }, name: {} } } },
    },
    {
      name: 'zones',
      default: [{ name: 'a' }],
      selector: { object: { multiple: true, fields: { size: { default: 'big' }, name: {} } } },
    },
  ],
  default: [...own, { size: 'dashboard' }, { lib: 'library' }, { me: 'below' }],
  card: { type: 'x' },
  [OWN_DEFAULTS]: own,
  [VIEW_VALUES]: [{ view: 'v' }, { sect: 's' }, { title: 'from the view' }],
  [TEMPLATE_VALUES]: [{ scoped: 1 }, { libscoped: 2 }],
  [OUTER_LET]: [
    { from: 'section_let', values: [{ sl: 1 }] },
    { from: 'view_let', values: [{ vl: 1 }] },
    { from: 'dashboard_let', values: [{ dl: '[[dl]]' }] },
  ],
};
const places = {
  section: [{ sect: 's' }],
  dashboard: [{ size: 'dashboard' }, { me: 'below' }],
  library: [{ lib: 'library' }],
  dashboardScoped: [{ scoped: 1 }],
  libraryScoped: [{ libscoped: 2 }],
};
const names = [
  ...['inner', 'icon', 'title', 'none', 'off', 'room_card', 'zones', 'colour', 'me', 'm', 'size', 'lib', 'view'],
  ...['sect', 'scoped', 'libscoped', 'sl', 'vl', 'dl', 'missing', 'constructor', 'm.on', 'm.deep.k', 'room_card.size'],
];
const everything = names.map((name) => ({ [name]: 'card' }));
const cards = {
  nothing: undefined,
  list: [{ icon: 'mine' }, { title: 'mine', room: 'Hall' }, { me: '[[me]]!' }],
  mapping: { icon: 'mine', m: { on: 5, extra: 6 }, missing: { a: 1 } },
  dotted: [{ 'm.on': 3 }, { 'icon.x': 1 }, { 'room_card.size': 'small' }, { constructor: 1 }],
  everything,
};
for (const [card, variables] of Object.entries(cards)) {
  const rows = templateRows(template);
  for (const name of names) {
    check(
      `card with ${card}, ${name}: the same answer (#646)`,
      defaultTarget(name, variables, template, places, rows),
      defaultTarget(name, variables, template, places),
    );
  }
}
const sources = names.map((name) => defaultTarget(name, undefined, template, places, templateRows(template))?.source);
check('every source is among them (#646)', [...new Set(sources)].filter(Boolean).sort(), [
  'dashboard',
  'library',
  'section',
  'template',
  'view',
]);
check(
  'a dotted name still reads the card (#646)',
  defaultTarget('m.on', cards.mapping, template, places, templateRows(template)),
  defaultTarget('m.on', cards.mapping, template, places),
);
check(
  'no template gives nothing (#646)',
  defaultTarget('icon', undefined, undefined, places, templateRows(undefined)),
  undefined,
);
