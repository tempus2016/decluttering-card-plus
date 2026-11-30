/*
 * Idea 14: the Advanced section of the card editor. Pure: what the form shows for a config,
 * what it writes back, and how many of the settings a card has set.
 */
const { check } = require('./check');
const {
  advancedData,
  applyAdvanced,
  advancedCount,
  advancedSchema,
  hasOwnWatch,
  onErrorCard,
  withOnErrorCard,
  rebuildPlaceholders,
  withoutRebuildEntry,
} = require('../.test-build/card-editor/advanced');

const base = { type: 'custom:decluttering-card-plus', template: 'tile' };

// --- data shown for a config

check('an untouched card shows the defaults', advancedData(base), {
  on_error_mode: 'show',
  strict_errors: 'ignore',
  strict_warnings: 'ignore',
  rebuild_on_watch: 'default',
  debug: 'off',
});

check(
  'every advanced key is read into its field',
  advancedData({
    ...base,
    grid_options: { columns: 6, rows: 2 },
    style: 'ha-card { color: red }',
    on_error: { type: 'markdown', content: 'x' },
    strict: true,
    rebuild_on: 'light.a',
    rebuild_on_watch: 'read',
    debug: 'report',
    name: 'Kitchen tile',
    inherit_variables: true,
  }),
  {
    grid_columns: '6',
    grid_rows: '2',
    style: 'ha-card { color: red }',
    on_error_mode: 'card',
    strict_errors: 'fail',
    strict_warnings: 'ignore',
    rebuild_on: ['light.a'],
    rebuild_on_watch: 'read',
    debug: 'report',
    name: 'Kitchen tile',
    inherit_variables: true,
  },
);

check('on_error: hide shows as the hide mode', advancedData({ ...base, on_error: 'hide' }).on_error_mode, 'hide');
check(
  'debug: true, the original switch, shows as its own option',
  advancedData({ ...base, debug: true }).debug,
  'json',
);
check(
  'grid_options: full is kept as the word',
  advancedData({ ...base, grid_options: { columns: 'full' } }).grid_columns,
  'full',
);
check('a rebuild_on list is shown as a list', advancedData({ ...base, rebuild_on: ['a.b', 'c.d'] }).rebuild_on, [
  'a.b',
  'c.d',
]);

// --- writing back

check(
  'defaults write nothing',
  applyAdvanced({ ...base, variables: [{ x: 1 }] }, { on_error_mode: 'show', debug: 'off' }),
  { ...base, variables: [{ x: 1 }] },
);

check(
  'each field writes its own key',
  applyAdvanced(base, {
    grid_columns: '4',
    grid_rows: 'auto',
    style: 'ha-card {}',
    on_error_mode: 'hide',
    strict_errors: 'fail',
    strict_warnings: 'ignore',
    rebuild_on: ['light.a'],
    debug: 'yaml',
    name: 'N',
    inherit_variables: true,
  }),
  {
    ...base,
    grid_options: { columns: 4, rows: 'auto' },
    style: 'ha-card {}',
    on_error: 'hide',
    strict: true,
    rebuild_on: ['light.a'],
    debug: 'yaml',
    name: 'N',
    inherit_variables: true,
  },
);

check('debug json writes the original true', applyAdvanced(base, { on_error_mode: 'show', debug: 'json' }).debug, true);

check(
  'grid_options keys the form does not draw are kept',
  applyAdvanced(
    { ...base, grid_options: { columns: 2, min_rows: 3 } },
    { on_error_mode: 'show', debug: 'off', grid_columns: '3' },
  ).grid_options,
  { columns: 3, min_rows: 3 },
);

check(
  'clearing the last grid field removes grid_options',
  'grid_options' in
    applyAdvanced({ ...base, grid_options: { columns: 2 } }, { on_error_mode: 'show', debug: 'off', grid_columns: '' }),
  false,
);

check(
  'switching on_error to show removes the key, card and all',
  'on_error' in applyAdvanced({ ...base, on_error: { type: 'markdown' } }, { on_error_mode: 'show', debug: 'off' }),
  false,
);

check(
  'switching to the card mode keeps a card already there',
  applyAdvanced({ ...base, on_error: { type: 'markdown' } }, { on_error_mode: 'card', debug: 'off' }).on_error,
  { type: 'markdown' },
);

check(
  'switching to the card mode with no card yet writes nothing until a card is picked',
  'on_error' in applyAdvanced(base, { on_error_mode: 'card', debug: 'off' }),
  false,
);

check(
  'strict off removes the key rather than writing false',
  'strict' in
    applyAdvanced(
      { ...base, strict: true },
      { on_error_mode: 'show', debug: 'off', strict_errors: 'ignore', strict_warnings: 'ignore' },
    ),
  false,
);
check(
  'an empty rebuild_on list removes the key',
  'rebuild_on' in
    applyAdvanced({ ...base, rebuild_on: 'a.b' }, { on_error_mode: 'show', debug: 'off', rebuild_on: [] }),
  false,
);
check(
  'an empty name removes the key',
  'name' in applyAdvanced({ ...base, name: 'x' }, { on_error_mode: 'show', debug: 'off', name: '' }),
  false,
);

check(
  'keys outside the section pass through untouched',
  applyAdvanced(
    { ...base, for_each_from: { template: '{{ states.light | map(attribute="entity_id") | list }}' }, columns: 2 },
    { on_error_mode: 'show', debug: 'off' },
  ),
  { ...base, for_each_from: { template: '{{ states.light | map(attribute="entity_id") | list }}' }, columns: 2 },
);

// --- the fallback card

check('the fallback card is the on_error mapping', onErrorCard({ ...base, on_error: { type: 'markdown' } }), {
  type: 'markdown',
});
check('hide is not a card', onErrorCard({ ...base, on_error: 'hide' }), undefined);
check('picking a fallback card writes it', withOnErrorCard(base, { type: 'tile' }).on_error, { type: 'tile' });
check(
  'removing the fallback card leaves the card mode with nothing',
  'on_error' in withOnErrorCard({ ...base, on_error: { type: 'tile' } }, undefined),
  false,
);

// --- the count in the summary

check('nothing set counts zero', advancedCount(base), 0);
check(
  'every setting counts once',
  advancedCount({
    ...base,
    grid_options: { rows: 1 },
    style: 'x',
    on_error: 'hide',
    strict: true,
    rebuild_on: 'a.b',
    debug: 'yaml',
    name: 'n',
    inherit_variables: true,
  }),
  8,
);
check('a false strict does not count', advancedCount({ ...base, strict: false }), 0);

// --- the schema

const schema = advancedSchema();
check(
  'the schema names every field in the order the mockup shows',
  schema.map((entry) => entry.name),
  [
    'grid_columns',
    'grid_rows',
    'style',
    'on_error_mode',
    'show_card_errors',
    'strict_errors',
    'strict_warnings',
    'rebuild_on',
    'rebuild_on_watch',
    'debug',
    'name',
    'inherit_variables',
  ],
);
check('rebuild_on takes several entities', schema.find((e) => e.name === 'rebuild_on').selector.entity.multiple, true);
check(
  'debug offers the four modes and the original switch',
  schema.find((e) => e.name === 'debug').selector.select.options.map((o) => o.value),
  ['off', 'json', 'yaml', 'console', 'report'],
);
check(
  'on_error offers show, hide and a card of my choosing',
  schema.find((e) => e.name === 'on_error_mode').selector.select.options.map((o) => o.value),
  ['show', 'hide', 'card'],
);

// --- strict, level by level (#390)

const form = (strict_errors, strict_warnings) => ({
  on_error_mode: 'show',
  debug: 'off',
  strict_errors,
  strict_warnings,
});
check('strict: true shows as errors fail, warnings ignore', advancedData({ ...base, strict: true }), {
  on_error_mode: 'show',
  strict_errors: 'fail',
  strict_warnings: 'ignore',
  rebuild_on_watch: 'default',
  debug: 'off',
});
check(
  'the level-by-level form is read into both fields',
  advancedData({ ...base, strict: { errors: 'report', warnings: 'notice' } }),
  {
    on_error_mode: 'show',
    strict_errors: 'report',
    strict_warnings: 'notice',
    rebuild_on_watch: 'default',
    debug: 'off',
  },
);
check(
  'errors fail and warnings ignore is still written strict: true',
  applyAdvanced(base, form('fail', 'ignore')).strict,
  true,
);
check('any other pair is written level by level', applyAdvanced(base, form('fail', 'notice')).strict, {
  errors: 'fail',
  warnings: 'notice',
});
check('a level left on ignore is not written', applyAdvanced(base, form('ignore', 'report')).strict, {
  warnings: 'report',
});
check(
  'an ignore the card wrote out is kept, as it overrides the dashboard',
  applyAdvanced({ ...base, strict: { errors: 'ignore', warnings: 'notice' } }, form('ignore', 'notice')).strict,
  { errors: 'ignore', warnings: 'notice' },
);
check('a level-by-level strict counts once', advancedCount({ ...base, strict: { warnings: 'notice' } }), 1);
check(
  'the strict dropdowns offer the modes of each level',
  ['strict_errors', 'strict_warnings'].map((name) =>
    schema.find((e) => e.name === name).selector.select.options.map((o) => o.value),
  ),
  [
    ['ignore', 'report', 'fail'],
    ['ignore', 'notice', 'report'],
  ],
);

// #411: a placeholder in rebuild_on cannot be drawn in the entity picker, and is kept as written.
check(
  'a placeholder in rebuild_on survives the form',
  applyAdvanced(
    { ...base, rebuild_on: ['sun.sun', '[[camera]]'] },
    { on_error_mode: 'show', debug: 'off', rebuild_on: ['sun.sun', 'input_select.mode'] },
  ).rebuild_on,
  ['sun.sun', 'input_select.mode', '[[camera]]'],
);
check(
  'a placeholder on its own survives an emptied picker',
  applyAdvanced({ ...base, rebuild_on: '[[camera]]' }, { on_error_mode: 'show', debug: 'off', rebuild_on: [] })
    .rebuild_on,
  ['[[camera]]'],
);

// #411: the placeholders are listed beside the picker, counted, and can be taken out one by one.
check('the placeholders of a mixed list', rebuildPlaceholders({ ...base, rebuild_on: ['sun.sun', '[[camera]]'] }), [
  '[[camera]]',
]);
check('a placeholder written on its own', rebuildPlaceholders({ ...base, rebuild_on: '[[camera]]' }), ['[[camera]]']);
check('entity ids are not placeholders', rebuildPlaceholders({ ...base, rebuild_on: 'sun.sun' }), []);
check('no rebuild_on, no placeholders', rebuildPlaceholders(base), []);
check('a placeholder alone counts as rebuild_on set', advancedCount({ ...base, rebuild_on: '[[camera]]' }), 1);
check('entities and placeholders count once', advancedCount({ ...base, rebuild_on: ['sun.sun', '[[camera]]'] }), 1);
check('the template rebuild_on counts too', advancedCount(base, { card: {}, rebuild_on: '[[camera]]' }), 1);
check(
  'the card and the template still count once',
  advancedCount({ ...base, rebuild_on: 'sun.sun' }, { card: {}, rebuild_on: ['[[camera]]'] }),
  1,
);
check('a template without rebuild_on counts nothing', advancedCount(base, { card: {} }), 0);
check(
  'removing a placeholder keeps the rest in order',
  withoutRebuildEntry({ ...base, rebuild_on: ['sun.sun', '[[camera]]', 'light.a'] }, '[[camera]]').rebuild_on,
  ['sun.sun', 'light.a'],
);
check(
  'removing the last entry removes the key',
  'rebuild_on' in withoutRebuildEntry({ ...base, rebuild_on: '[[camera]]' }, '[[camera]]'),
  false,
);
check(
  'removing leaves the config it was given alone',
  (() => {
    const config = { ...base, rebuild_on: ['[[camera]]'] };
    withoutRebuildEntry(config, '[[camera]]');
    return config.rebuild_on;
  })(),
  ['[[camera]]'],
);

// #411 opt-in: rebuild_on_watch, and entries written as {entity, watch}, kept through the form.
const watching = { entity: 'camera.front', watch: ['state', 'camera_name'] };
check(
  'a watching entry is listed beside the picker',
  rebuildPlaceholders({ ...base, rebuild_on: ['sun.sun', watching] }),
  [watching],
);
check('the picker shows only the plain ids', advancedData({ ...base, rebuild_on: ['sun.sun', watching] }).rebuild_on, [
  'sun.sun',
]);
check(
  'a change on the tab keeps a watching entry',
  applyAdvanced(
    { ...base, rebuild_on: ['sun.sun', watching] },
    advancedData({ ...base, rebuild_on: ['sun.sun', watching] }),
  ).rebuild_on,
  ['sun.sun', watching],
);
check(
  'removing a watching entry',
  withoutRebuildEntry({ ...base, rebuild_on: ['sun.sun', watching] }, watching).rebuild_on,
  ['sun.sun'],
);
check('no rebuild_on_watch shows the default', advancedData(base).rebuild_on_watch, 'default');
check('read shows as read', advancedData({ ...base, rebuild_on_watch: 'read' }).rebuild_on_watch, 'read');
check('all shows as all', advancedData({ ...base, rebuild_on_watch: 'all' }).rebuild_on_watch, 'all');
check('a list shows as custom', advancedData({ ...base, rebuild_on_watch: ['state'] }).rebuild_on_watch, 'custom');
const watchForm = (config, mode) => applyAdvanced(config, { ...advancedData(config), rebuild_on_watch: mode });
check(
  'the default writes nothing',
  'rebuild_on_watch' in watchForm({ ...base, rebuild_on_watch: 'read' }, 'default'),
  false,
);
check('read is written', watchForm(base, 'read').rebuild_on_watch, 'read');
check('all is written', watchForm(base, 'all').rebuild_on_watch, 'all');
check('a written list is kept', watchForm({ ...base, rebuild_on_watch: ['state', 'x'] }, 'custom').rebuild_on_watch, [
  'state',
  'x',
]);
check(
  'an untouched card writes no rebuild_on_watch',
  'rebuild_on_watch' in applyAdvanced(base, advancedData(base)),
  false,
);
check('rebuild_on_watch counts', advancedCount({ ...base, rebuild_on_watch: 'read' }), 1);
const watchSchema = (config, template) =>
  advancedSchema(undefined, config, template).find((entry) => entry.name === 'rebuild_on_watch').selector.select
    .options;
check(
  'the watch options',
  watchSchema(base).map((option) => option.value),
  ['default', 'read', 'all', 'none'],
);
check(
  'a written list adds its own option',
  watchSchema({ ...base, rebuild_on_watch: ['state'] }).map((o) => o.value),
  ['default', 'read', 'all', 'none', 'custom'],
);
// #528: none is a word the form writes, not a custom list.
check(
  'none is picked as none',
  watchSchema({ ...base, rebuild_on_watch: 'none' }).map((o) => o.value),
  ['default', 'read', 'all', 'none'],
);
check(
  'picking none writes it',
  applyAdvanced(base, { ...advancedData(base), rebuild_on_watch: 'none' }).rebuild_on_watch,
  'none',
);
check(
  'a card with none reads back as none',
  advancedData({ ...base, rebuild_on_watch: 'none' }).rebuild_on_watch,
  'none',
);
check(
  'the default says what the template says',
  watchSchema(base, { card: {}, rebuild_on_watch: 'read' })[0].label.includes('read'),
  true,
);

// #474: an entry with its own watch: keeps it, and the dropdown says so.
check('no entries, no own watch', hasOwnWatch([]), false);
check('plain entity entries have no own watch', hasOwnWatch([{ entry: 'light.a' }, { entry: '[[x]]' }]), false);
check('an entry without watch: has no own watch', hasOwnWatch([{ entry: { entity: '[[cam]]' } }]), false);
check(
  'an entry with watch: has its own',
  hasOwnWatch([{ entry: 'light.a' }, { entry: { entity: '[[cam]]', watch: ['name'] } }]),
  true,
);
const ownWatchField = (template) =>
  advancedSchema(undefined, base, template, true).find((entry) => entry.name === 'rebuild_on_watch');
check(
  'with an own watch the default says those entries keep it',
  ownWatchField().selector.select.options[0].label,
  'Any change, except entries that say their own',
);
check(
  'with an own watch the template default says so too',
  ownWatchField({ card: {}, rebuild_on_watch: 'read' }).selector.select.options[0].label,
  'As the template says: read, except entries that say their own',
);
check(
  'with an own watch the helper says those entries keep it',
  ownWatchField().helper.endsWith('An entry that says its own watch: keeps it, whatever is picked here'),
  true,
);
check('without one the default stays as it was', watchSchema(base)[0].label, 'Any change (default)');
check(
  'the other options do not change',
  ownWatchField()
    .selector.select.options.slice(1)
    .map((o) => o.label),
  watchSchema(base)
    .slice(1)
    .map((o) => o.label),
);

/* ------------------------------------------------------------ only what was changed is written (review) */

const UNTOUCHED = [
  { ...base, strict: false },
  { ...base, strict: true },
  { ...base, strict: { errors: 'ignore' } },
  { ...base, rebuild_on: 'sensor.a' },
  { ...base, rebuild_on: ['sensor.a', 'light.*', 'group', 'sensor.b'] },
  { ...base, rebuild_on: ['[[entity]]', 'sensor.a', { entity: 'sensor.b', watch: 'read' }] },
  { ...base, grid_options: { columns: '007', rows: 2.5, min_rows: 1 } },
  { ...base, name: '  x ' },
  { ...base, style: 'ha-card { color: red }\n' },
  { ...base, debug: true, inherit_variables: true, show_card_errors: false },
  { ...base, on_error: 'hide', rebuild_on_watch: ['state'] },
  { ...base, on_error: { type: 'markdown', content: 'x' }, debug: 'report' },
];
for (const config of UNTOUCHED) {
  check(
    `the form left as it was writes ${JSON.stringify(config).slice(base.type.length + 28)} back untouched`,
    applyAdvanced(config, advancedData(config)),
    config,
  );
}
check(
  'a card that turned strict off keeps it off through another edit',
  applyAdvanced({ ...base, strict: false }, { ...advancedData({ ...base, strict: false }), debug: 'yaml' }),
  { ...base, strict: false, debug: 'yaml' },
);
const mixed = { ...base, rebuild_on: ['sensor.a', 'light.*', '[[entity]]'] };
check(
  'an entity picked keeps what the picker cannot draw',
  applyAdvanced(mixed, { ...advancedData(mixed), rebuild_on: ['sensor.a', 'sensor.c'] }).rebuild_on,
  ['sensor.a', 'sensor.c', 'light.*', '[[entity]]'],
);
const grid = { ...base, grid_options: { columns: '007', rows: 2.5 } };
check(
  'a row count changed leaves the columns as written',
  applyAdvanced(grid, { ...advancedData(grid), grid_rows: '3' }).grid_options,
  { columns: '007', rows: 3 },
);
