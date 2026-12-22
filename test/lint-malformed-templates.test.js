/*
 * The linter on templates and cards written half-way: an empty template, `card:` with nothing
 * under it, extends: entries that are not names, and a card whose template: names nothing.
 * A number in template: is a name (YAML reads `template: 2024` as one).
 */
const { check } = require('./check');
const cli = require('../.test-build/cli-lint');
const { templatesNamedBy, templateNameOf, checkDashboard } = require('../.test-build/templates');

const lint = (text) =>
  cli.lintText(text, 'x.yaml').findings.map((finding) => [finding.level, finding.line, finding.path, finding.message]);

check(
  'an empty template is said to be empty',
  lint(`decluttering_templates:
  light_card:
    card:
      type: tile
  new_one:
views:
  - cards:
      - type: custom:decluttering-card-plus
        template: light_card
      - type: custom:decluttering-card-plus
        template: new_one
`).filter(([level]) => level === 'error'),
  [
    [
      'error',
      5,
      'new_one',
      'The template "new_one" is empty. Give it a card:, row:, badge: or element:, or take it out',
    ],
  ],
);

check(
  'card: with nothing under it is an error',
  lint(`decluttering_templates:
  a:
    card:
views: []
`).filter(([level]) => level === 'error'),
  [['error', 2, 'a.card', 'The template "a" has card: with nothing under it, so there is nothing to build']],
);

check(
  'a template with content is not called empty',
  lint(`decluttering_templates:
  a:
    row:
      entity: light.a
views: []
`).filter(([level]) => level === 'error'),
  [],
);

check(
  'extends: entries that are not names are each a warning',
  lint(`decluttering_templates:
  p:
    card:
      type: tile
  a:
    extends:
      - p
      - 5
      -
    card:
      type: tile
views: []
`)
    .filter(([, , path]) => path === 'a.extends')
    .map(([level, , , message]) => [level, message]),
  [
    ['warning', 'extends: 5 is not a template name, so it is skipped'],
    ['warning', 'extends: null is not a template name, so it is skipped'],
  ],
);

check(
  'a card with a list, a mapping or no template: is an error at the card',
  lint(`decluttering_templates:
  a:
    card:
      type: tile
views:
  - cards:
      - type: custom:decluttering-card-plus
        template: a
      - type: custom:decluttering-card-plus
        template: [a]
      - type: custom:decluttering-card-plus
        template:
          a: 1
      - type: custom:decluttering-card-plus
      - type: custom:decluttering-card-plus
        template:
`).filter(([level]) => level === 'error'),
  [
    ['error', 10, 'views[0].cards[1].template', 'template: should be one template\'s name, not ["a"]'],
    ['error', 12, 'views[0].cards[2].template', 'template: should be one template\'s name, not {"a":1}'],
    ['error', 14, 'views[0].cards[3].template', 'This card has no template: to build from'],
    ['error', 16, 'views[0].cards[4].template', 'This card has no template: to build from'],
  ],
);

check(
  'a card choosing by domain needs no template:',
  lint(`decluttering_templates:
  a:
    card:
      type: tile
views:
  - cards:
      - type: custom:decluttering-card-plus
        template_by_domain:
          default: a
`).filter(([level]) => level === 'error'),
  [],
);

check('a number in template: is the name in digits', templateNameOf(2024), '2024');
check('a list in template: names nothing', templateNameOf(['a']), undefined);
check('empty text names nothing', templateNameOf(''), undefined);
check(
  'a card with template: 2024 uses template "2024"',
  templatesNamedBy({ type: 'custom:decluttering-card-plus', template: 2024 }),
  ['2024'],
);
check(
  'so "2024" is neither unused nor missing',
  (() => {
    const report = checkDashboard({
      decluttering_templates: { 2024: { card: { type: 'tile' } } },
      views: [{ cards: [{ type: 'custom:decluttering-card-plus', template: 2024 }] }],
    });
    return [report.unusedTemplates, report.missingTemplates];
  })(),
  [[], []],
);
