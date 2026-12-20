/*
 * #617: `multiple:` written on a variable carries through to an object selector it gets
 * from a named type, so one type serves as both the single and the list version.
 * Run with `npm test`.
 */
const { check } = require('./check');
const { collectTemplates } = require('../.test-build/templates');
const { declarationSelector, getDeclarations, resolveVariables, variableValues } = require('../.test-build/variables');
const { lintTemplate } = require('../.test-build/lint');
const { rowsFrom, typeGivesObject } = require('../.test-build/declarations-rows.js');

// console.warn is what the card says things through; the suite only wants the results.
console.warn = () => undefined;

const toggleFields = {
  name: { label: 'Name', selector: { text: {} } },
  colour: { label: 'Colour', type: 'colour', default: 'red' },
};
const DASHBOARD = {
  decluttering_types: {
    colour: { selector: { select: { options: ['red', 'blue'] } } },
    toggle_type: { label: 'Toggle', selector: { object: { label_field: 'name', fields: toggleFields } } },
    toggle_list: { selector: { object: { multiple: true, fields: toggleFields } } },
    room: { selector: { entity: { domain: 'light' } } },
    nested: {
      selector: { object: { fields: { inner: { label: 'Inner', type: 'toggle_type', multiple: true } } } },
    },
  },
  decluttering_templates: {
    t: {
      variables: [
        { name: 'light_switch', type: 'toggle_type' },
        { name: 'more_toggle_items', type: 'toggle_type', multiple: true },
        { name: 'one_of_list', type: 'toggle_list', multiple: false },
        { name: 'list_as_is', type: 'toggle_list' },
        { name: 'own_selector', type: 'toggle_type', multiple: true, selector: { object: { fields: {} } } },
        { name: 'lights', type: 'room', multiple: true },
        { name: 'wrapper', type: 'nested' },
      ],
      card: { type: 'markdown', content: 'x' },
    },
  },
  views: [],
};

const template = collectTemplates(DASHBOARD).t;
const declared = Object.fromEntries(getDeclarations(template).map((each) => [each.name, each]));
const object = (name) => declarationSelector(declared[name]).object;

check('multiple: true on the variable makes the type object a list', object('more_toggle_items').multiple, true);
check('the rest of the type object is kept', object('more_toggle_items').label_field, 'name');
check(
  'the type itself is not changed: another variable naming it stays single',
  object('light_switch').multiple,
  undefined,
);
check('multiple: false makes a list type take one', object('one_of_list').multiple, false);
check('a list type with nothing said stays a list', object('list_as_is').multiple, true);
check('a selector written on the variable is used as written', object('own_selector'), { fields: {} });
check('a type giving any other selector keeps it as the type says', declarationSelector(declared.lights), {
  entity: { domain: 'light' },
});
check(
  'an object field naming an object type takes multiple: too, and the key goes',
  (({ label, selector, multiple }) => [label, selector.object.multiple, selector.object.label_field, multiple])(
    declared.wrapper.selector.object.fields.inner,
  ),
  ['Inner', true, 'name', undefined],
);

// The field defaults: a single object is filled in with them, a list left unset.
const values = variableValues(resolveVariables(undefined, template));
check('an unset single object is filled with its field defaults', values.light_switch, { colour: 'red' });
check('an unset list from the same type is not made a single object', values.more_toggle_items, undefined);
check(
  'each entry of the list gets the field defaults',
  variableValues(resolveVariables([{ more_toggle_items: [{ name: 'a' }] }], template)).more_toggle_items,
  [{ name: 'a', colour: 'red' }],
);

// The lint's single-default warning (#627) sees the list the variable made.
const lintOf = (variable) =>
  lintTemplate(
    collectTemplates({
      ...DASHBOARD,
      decluttering_templates: { l: { variables: [variable], card: { type: 'markdown', content: 'x' } } },
    }).l,
  )
    .filter((finding) => finding.key === 'lint.default_not_list')
    .map((finding) => finding.path);
check(
  'a single object default on a variable made a list is warned about',
  lintOf({ name: 'm', type: 'toggle_type', multiple: true, default: { name: 'a' } }),
  ['variables[0].default'],
);
check('and not when the variable stays single', lintOf({ name: 'm', type: 'toggle_type', default: { name: 'a' } }), []);
check(
  'nor when multiple: false turns a list type single',
  lintOf({ name: 'm', type: 'toggle_list', multiple: false, default: { name: 'a' } }),
  [],
);

// The template editor offers the switch only where it does something.
const types = DASHBOARD.decluttering_types;
const gives = (declaration) => typeGivesObject(rowsFrom([declaration])[0], types);
check('a row naming an object type is offered the switch', gives({ name: 'x', type: 'toggle_type' }), true);
check('a row naming another kind of type is not', gives({ name: 'x', type: 'room' }), false);
check('nor a row with a selector of its own', gives({ name: 'x', type: 'toggle_type', selector: { text: {} } }), false);
check(
  'nor a built-in type or an unknown name',
  [gives({ name: 'x', type: 'text' }), gives({ name: 'x', type: 'nope' })],
  [false, false],
);

// The template editor lints the template as written and hands the dashboard's types beside it,
// so the single-default warning must read those types too, not only the ones the template carries.
{
  const raw = { variables: [], card: { type: 'markdown', content: 'x' } };
  const editorLint = (variable) =>
    lintTemplate({ ...raw, variables: [variable] }, [], { types: DASHBOARD.decluttering_types })
      .filter((finding) => finding.key === 'lint.default_not_list')
      .map((finding) => finding.path);
  check(
    'editor: a single object default on a dashboard type made a list is warned about',
    editorLint({ name: 'm', type: 'toggle_type', multiple: true, default: { name: 'a' } }),
    ['variables[0].default'],
  );
  check(
    'editor: and on a dashboard list type',
    editorLint({ name: 'm', type: 'toggle_list', default: { name: 'a' } }),
    ['variables[0].default'],
  );
  check(
    'editor: not when the variable stays single',
    editorLint({ name: 'm', type: 'toggle_type', default: { name: 'a' } }),
    [],
  );
}

// The switch shows what the field takes, and writes only what differs from the type (#617).
{
  const { moreData, withMore } = require('../.test-build/declarations-rows.js');
  const flip = (declaration, to) => {
    const row = rowsFrom([declaration])[0];
    const shown = moreData(row, types).multiple;
    const after = withMore(row, { ...moreData(row, types), multiple: to }, types);
    const written = Object.prototype.hasOwnProperty.call(after, 'multiple') ? after.multiple : 'unset';
    return [shown, written];
  };
  check('a list type shows the switch on', flip({ name: 'x', type: 'toggle_list' }, true), [true, 'unset']);
  check('turning a list type off writes multiple: false', flip({ name: 'x', type: 'toggle_list' }, false), [
    true,
    false,
  ]);
  check(
    'and turning it back on takes the key away again',
    flip({ name: 'x', type: 'toggle_list', multiple: false }, true),
    [false, 'unset'],
  );
  check('a single type turned on writes multiple: true', flip({ name: 'x', type: 'toggle_type' }, true), [false, true]);
  check('and turned off again takes the key away', flip({ name: 'x', type: 'toggle_type', multiple: true }, false), [
    true,
    'unset',
  ]);
  const row = rowsFrom([{ name: 'x', type: 'toggle_type', label: 'L', default: [] }])[0];
  const after = withMore(row, { ...moreData(row, types), multiple: true }, types);
  check('the other keys are left as they were', [after.label, after.default, after.type], ['L', [], 'toggle_type']);
  const select = rowsFrom([{ name: 's', type: 'select', allowed: ['a', 'b'] }])[0];
  check(
    'a dropdown still writes true or nothing',
    [
      moreData(select, types).multiple,
      withMore(select, { ...moreData(select, types), multiple: true }, types).multiple,
    ],
    [undefined, true],
  );
}
||||||| b3432827
