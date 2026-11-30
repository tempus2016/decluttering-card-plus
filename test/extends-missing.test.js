/*
 * #527: an extends: naming a template that is not there was passed over without a word,
 * and the template built as if it had no parent. The health panel and dcp-lint say so now.
 * Run with `npm test`.
 */
const { check } = require('./check');
const { checkDashboard } = require('../.test-build/templates.js');
const cli = require('../.test-build/cli-lint.js');

const dashboard = (templates, cards = []) => ({ decluttering_templates: templates, views: [{ cards }] });

const typo = dashboard({
  base_weather_item: { item: { type: 'tile' } },
  weather_icon_item: { extends: 'weather_base_item', item: { icon: 'mdi:weather' } },
});

check("the reporter's swapped words are found", checkDashboard(typo).missingParents, [
  { template: 'weather_icon_item', parent: 'weather_base_item' },
]);
check(
  'a near miss is named',
  checkDashboard(dashboard({ tile_base: { card: {} }, kid: { extends: 'tile_bse' } })).missingParents,
  [{ template: 'kid', parent: 'tile_bse', closest: 'tile_base' }],
);
check(
  'a parent that is there says nothing, and neither does a template without extends:',
  checkDashboard(dashboard({ base: { card: { type: 'tile' } }, child: { extends: 'base' }, plain: { card: {} } }))
    .missingParents,
  [],
);
check(
  'each missing parent of a list is named once, the ones there are not',
  checkDashboard(dashboard({ base: { card: {} }, child: { extends: ['base', 'gone', 'gone'] } })).missingParents,
  [{ template: 'child', parent: 'gone' }],
);
check(
  'a borrowed parent is there for the build, so it is not missing',
  checkDashboard(dashboard({ child: { extends: 'lib_base' } }), ['lib_base']).missingParents,
  [],
);
check(
  'a template card on a view is checked as well as decluttering_templates',
  checkDashboard(dashboard({}, [{ type: 'custom:decluttering-template-plus', template: 'kid', extends: 'nope' }]))
    .missingParents,
  [{ template: 'kid', parent: 'nope' }],
);
check(
  'a template is never suggested as its own parent',
  checkDashboard(dashboard({ tile_one: { extends: 'tile_onee' } })).missingParents,
  [{ template: 'tile_one', parent: 'tile_onee' }],
);

const found = cli
  .lintDashboard(typo, 'dash.yaml')
  .filter((f) => f.path === 'weather_icon_item.extends')
  .map((f) => `${f.level} ${f.message}`);
check('dcp-lint reports it as an error', found, [
  'error "weather_icon_item" says extends: weather_base_item, but there is no template called "weather_base_item", so it is built without it.',
]);
check(
  'a partial file leaves it to the whole dashboard',
  cli.lintDashboard(typo, 'dash.yaml', undefined, true).filter((f) => f.path === 'weather_icon_item.extends'),
  [],
);
