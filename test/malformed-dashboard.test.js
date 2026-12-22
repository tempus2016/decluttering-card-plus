/*
 * A dashboard half-written by hand: a template entry left empty (`name:` with nothing under
 * it, so null) or `views:` that is not a list. Nothing that reads the dashboard - the usage
 * counts, the health sweep, the "template not found" card, the rename - may throw on it.
 */
const {
  checkDashboard,
  collectUsages,
  totalUsages,
  listPlainCards,
  listSections,
  viewIndexFromPath,
  findTemplateLocation,
  replaceSectionCards,
} = require('../.test-build/templates.js');
const { missingTemplateDetail } = require('../.test-build/error-card.js');
const { renameVariableInDashboard, renameVariableInTemplate } = require('../.test-build/rename-variable.js');

const { check } = require('./check');

console.warn = () => {};

const card = (template) => ({ type: 'custom:decluttering-card-plus', template });

const withEmpty = {
  decluttering_templates: {
    light_card: { card: { type: 'tile', entity: '[[entity]]' } },
    uses_light: { card: { type: 'vertical-stack', cards: [card('light_card')] } },
    new_one: null,
    another: null,
  },
  views: [{ path: 'home', cards: [card('light_card'), card('new_one')] }],
};

const throws = (fn) => {
  try {
    fn();
    return false;
  } catch (e) {
    return e.message;
  }
};

check('usages of a template are counted past an empty entry', collectUsages(withEmpty, 'light_card'), {
  views: [{ title: 'home', path: 'home', index: 0, count: 1 }],
  templates: ['uses_light'],
});
check('the total counts them too', totalUsages(withEmpty, 'light_card'), 2);
check(
  'checkDashboard reads a dashboard with empty entries',
  throws(() => checkDashboard(withEmpty)),
  false,
);
check(
  'the "template not found" card names the nearest template and its uses',
  missingTemplateDetail(withEmpty, 'light_crad', ['light_card', 'new_one', 'another']).closest,
  { name: 'light_card', uses: 2 },
);
check(
  'a variable is renamed in a dashboard with empty entries',
  throws(() => renameVariableInDashboard(withEmpty, 'light_card', 'entity', 'thing')),
  false,
);
check(
  'renaming in an empty template itself changes nothing',
  throws(() => renameVariableInDashboard(withEmpty, 'new_one', 'entity', 'thing')),
  false,
);
check('an empty template is handed back as it is', renameVariableInTemplate(null, 'a', 'b'), null);

for (const [label, views] of [
  ['a mapping', {}],
  ['text', 'home'],
  ['a number', 5],
]) {
  const ll = { decluttering_templates: { light_card: { card: { type: 'tile' } } }, views };
  check(`views as ${label}: usages are none`, collectUsages(ll, 'light_card'), { views: [], templates: [] });
  check(`views as ${label}: no plain cards`, listPlainCards(ll), []);
  check(`views as ${label}: no sections`, listSections(ll), []);
  check(`views as ${label}: the first view is picked`, viewIndexFromPath(ll, 'home'), 0);
  check(`views as ${label}: the template is declared at the root`, findTemplateLocation(ll, 'light_card'), {
    declared: true,
  });
  check(
    `views as ${label}: checkDashboard reads it`,
    throws(() => checkDashboard(ll)),
    false,
  );
}

check(
  'section cards are not swapped into views that are not a list',
  replaceSectionCards({ views: { 0: { sections: [{ cards: [] }] } } }, 0, 0, [], [card('light_card')]),
  { views: { 0: { sections: [{ cards: [] }] } } },
);

/*
 * The card editor redraws its template picker on every update, so a throw there left the
 * whole editor stuck. A template written as text, a list or a number is as much of a trap as
 * an empty one: `'card' in 'text'` throws too.
 */
const { pickerItems } = require('../.test-build/card-editor/template-picker.js');
const { getThingType } = require('../.test-build/build.js');
const { healthEntries } = require('../.test-build/health-card-pure.js');
const { checkUnreadVariables } = require('../.test-build/unread.js');
const { collectTemplates, templatePickerOptions, deprecatedInUse } = require('../.test-build/templates.js');

for (const [label, odd] of [
  ['empty', null],
  ['text', 'oops'],
  ['a list', [1]],
  ['a number', 5],
]) {
  const ll = {
    decluttering_defaults: [{ colour: 'red' }],
    decluttering_templates: { light_card: withEmpty.decluttering_templates.light_card, odd_one: odd },
    views: [{ path: 'home', cards: [card('light_card'), card('odd_one')] }],
  };
  const templates = collectTemplates(ll);
  check(
    `a template that is ${label}: the picker offers the others`,
    pickerItems(templates, ll, undefined).map((item) => item.value),
    ['light_card'],
  );
  check(
    `a template that is ${label}: one extending it builds from its own content`,
    collectTemplates({
      decluttering_templates: { odd_one: odd, child: { extends: 'odd_one', card: { type: 'tile' } } },
    }).child,
    { card: { type: 'tile' } },
  );
  check(`a template that is ${label}: it defines no kind of card`, getThingType(odd), undefined);
  for (const [what, run] of [
    ['the health card', () => healthEntries(ll, templates, 'home')],
    ['the unread check', () => checkUnreadVariables(ll, templates)],
    ['the template dropdown', () => templatePickerOptions(templates)],
    ['the deprecated check', () => deprecatedInUse(ll)],
    ['the dashboard check', () => checkDashboard(ll)],
  ]) {
    check(`a template that is ${label}: ${what} reads the dashboard`, throws(run), false);
  }
}
