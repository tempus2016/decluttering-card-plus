/*
 * #630: `|as:name` after a `repeat:` gives each copy its entry under a name of its own as well
 * as `item`, so an inner repeat - whose `item` is the inner entry - cannot hide the outer one.
 */
const { check } = require('./check');
const deepReplace = require('../.test-build/deep-replace.js').default;
const { KNOWN_PARAM_STEPS, loopNames, loopNameProblem } = require('../.test-build/variables.js');
const { structureNames } = require('../.test-build/structure.js');
const { checkDashboard } = require('../.test-build/templates.js');
const { lintTemplate } = require('../.test-build/lint.js');
const { newTrace } = require('../.test-build/trace.js');
const cli = require('../.test-build/cli-lint.js');

const said = [];
const realWarn = console.warn;
console.warn = (...args) => said.push(args.join(' '));

const extras = {
  itemTemplates: {
    // The reporter's shape: an outer repeat over sub types, an inner one over detectors.
    detection: { item: { entity: 'binary_sensor.[[det]]_[[sub_type]]', name: '[[sub_type]] on [[item]]' } },
    per_type: { item: '[[detection|repeat:detectors|as:det]]' },
    // The let: the issue started from, kept as it was: let: still reads the innermost item.
    per_type_let: { let: [{ sub: '[[item]]' }], item: '[[pair|repeat:detectors]]' },
    pair: { item: '[[sub]]/[[item]]' },
    // A mapping entry: `[[room.name]]` reads a field, and `item` is still the entry.
    room_row: { item: '[[room.name]] ([[room.floor]]) [[item.name]] [[index]]/[[count]]' },
    // Nested item templates the copy fills see the name too.
    outer_room: { item: '[[light_row|repeat:lights|as:light]]' },
    light_row: { item: '[[label_of|with]]' },
    label_of: { item: '[[room.name]]: [[light]] [[item]]' },
    show: { item: '[[x]]' },
    entry: { item: '[[e.key]]=[[e.value]] [[key]]' },
    own_item: { item: '[[row.item]]|[[item]]' },
    bare: { for_each: ['a', 'b'], item: '[[letter]]' },
  },
};
const run = (content, vars, trace) =>
  deepReplace(vars, {}, content, 't', undefined, true, undefined, 0, trace, undefined, false, extras);
const strict = (content, vars, trace) =>
  deepReplace(vars, {}, content, 't', undefined, false, undefined, 0, trace, undefined, false, extras);

// --- Building --------------------------------------------------------------------------------

const types = ['sound', 'motion'];
const detectors = ['cam1', 'cam2'];
check(
  'two names in nested repeats: each copy combines both',
  run({ entities: ['[[per_type|repeat:types|as:sub_type|flat]]'] }, [{ types }, { detectors }]),
  {
    entities: [
      { entity: 'binary_sensor.cam1_sound', name: 'sound on cam1' },
      { entity: 'binary_sensor.cam2_sound', name: 'sound on cam2' },
      { entity: 'binary_sensor.cam1_motion', name: 'motion on cam1' },
      { entity: 'binary_sensor.cam2_motion', name: 'motion on cam2' },
    ],
  },
);
check(
  'let: is unchanged: it still reads the innermost item',
  run({ out: ['[[per_type_let|repeat:types|flat]]'] }, [{ types }, { detectors }]),
  { out: ['cam1/cam1', 'cam2/cam2', 'cam1/cam1', 'cam2/cam2'] },
);
check('without as: a repeat is built as before', run({ out: ['[[show|repeat:types]]'] }, [{ types }, { x: 'card' }]), {
  out: ['card', 'card'],
});
check(
  'a mapping entry: name.field reads a field, item and the position still work',
  run({ out: ['[[room_row|repeat:rooms|as:room]]'] }, [
    {
      rooms: [
        { name: 'Hall', floor: 'ground' },
        { name: 'Loft', floor: 'top' },
      ],
    },
  ]),
  { out: ['Hall (ground) Hall 1/2', 'Loft (top) Loft 2/2'] },
);
check(
  'item templates the copy fills read the name, however deep',
  run({ out: ['[[outer_room|repeat:rooms|as:room|flat]]'] }, [
    { rooms: [{ name: 'Hall', lights: ['light.a', 'light.b'] }] },
  ]),
  { out: ['Hall: light.a light.a', 'Hall: light.b light.b'] },
);
check(
  'the name wins over a card variable of the same name inside the copies',
  run({ out: ['[[show|repeat:types|as:x]]'] }, [{ types }, { x: 'card' }]),
  { out: ['sound', 'motion'] },
);
check(
  'the name wins over a field of the entry with the same name',
  run({ out: ['[[show|repeat:rows|as:x]]'] }, [{ rows: [{ x: 'field' }] }]),
  { out: [{ x: 'field' }] },
);
check(
  '|entries: the name is the key/value entry',
  run({ out: ['[[entry|repeat:colours|entries|as:e]]'] }, [{ colours: { low: 'red', ok: 'green' } }]),
  { out: ['low=red low', 'ok=green ok'] },
);
check(
  'an entry with an item key of its own: the name is still the whole entry',
  run({ out: ['[[own_item|repeat:rows|as:row]]'] }, [{ rows: [{ item: 'inner' }] }]),
  { out: ['inner|inner'] },
);
check(
  'a bare repeat over the item template’s own for_each takes as: too',
  run({ out: ['[[bare|repeat|as:letter]]'] }, []),
  { out: ['a', 'b'] },
);
check('the copy’s conditions read the name', run({ out: ['[[show|repeat:types|as:x|if:x=motion]]'] }, [{ types }]), {
  out: ['motion'],
});
check(
  'a condition reads a field through the name',
  run({ out: ['[[room_row|repeat:rooms|as:room|if:room.enabled]]'] }, [
    {
      rooms: [
        { name: 'Hall', floor: 'ground', enabled: true },
        { name: 'Loft', floor: 'top', enabled: false },
      ],
    },
  ]),
  { out: ['Hall (ground) Hall 1/1'] },
);
check(
  'as: may come before flat and the conditions',
  run({ out: ['[[per_type|repeat:types|as:sub_type|if:sub_type=sound|flat]]'] }, [{ types }, { detectors }]).out.length,
  2,
);
{
  const hass = {
    states: {
      'light.kitchen': { entity_id: 'light.kitchen', state: 'on', attributes: { friendly_name: 'Kitchen [[x]]' } },
    },
    entities: { 'light.kitchen': { entity_id: 'light.kitchen' } },
    devices: {},
    areas: {},
  };
  const out = deepReplace(
    [{ lights_here: { domain: 'light' } }, { x: 'LEAK' }],
    {},
    { out: ['[[reg_row|repeat:lights_here|as:light]]'] },
    't',
    hass,
    true,
    undefined,
    0,
    undefined,
    (text) => text.replace(/\[\[/g, '[​['),
    false,
    { itemTemplates: { reg_row: { item: '[[light]] [[light.name]]' } } },
  );
  check('a registry copy: the name is its entity id', out.out[0].startsWith('light.kitchen '), true);
  check("... and name.field is Home Assistant's text, shielded", out.out[0].includes('LEAK'), false);
}

// --- Refusals --------------------------------------------------------------------------------

const refused = (chain, message) => {
  said.length = 0;
  const content = { out: [`[[show|${chain}]]`] };
  check(`refused: ${chain}`, strict(content, [{ types }]), content);
  check(
    `... saying "${message}"`,
    said.some((m) => m.includes(message)),
    true,
  );
};
refused('repeat:types|as:', 'as: needs a name after it');
refused('repeat:types|as:item', 'would hide the copy');
refused('repeat:types|as:key', 'would hide the copy');
refused('repeat:types|as:index', 'would hide the copy');
refused('repeat:types|as:entity', 'would hide the copy');
refused('repeat:types|as:2nd', 'is not a name a copy can be given');
refused('repeat:types|as:__this__', 'is not a name a copy can be given');
refused('repeat:types|as:a|as:b', 'takes one as:');
refused('with:x=1|as:a', 'as: only works after a repeat:');
said.length = 0;
check('as: on a plain value is refused', strict({ out: '[[word|as:a]]' }, [{ word: 'x' }]), { out: '[[word|as:a]]' });
check(
  '... with the same message',
  said.some((m) => m.includes('as: only works after a repeat:')),
  true,
);
check('loopNameProblem: a plain name is fine', loopNameProblem('sub_type'), undefined);
check('as is a known step with an argument', KNOWN_PARAM_STEPS.includes('as'), true);

// --- The debug report --------------------------------------------------------------------------

{
  const trace = newTrace();
  run(
    { entities: ['[[per_type|repeat:types|as:sub_type|flat]]'] },
    [{ types: ['sound'] }, { detectors: ['cam1'] }],
    trace,
  );
  const outer = trace.items[0];
  const inner = outer.trace.items[0];
  check(
    'the report names the outer copy by its placeholder, as: included',
    outer.placeholder,
    '[[per_type|repeat:types|as:sub_type|flat]]',
  );
  check("the inner copy's report shows the outer name's value", inner.trace.placeholders.get('[[sub_type]]'), 'sound');
}

// --- Checks: lint, health, editor ---------------------------------------------------------------

check(
  'structureNames gives the name to the body',
  structureNames({
    card: { type: 'entities', entities: ['[[per_type|repeat:types|as:sub_type|flat]]'] },
    default: [{ types }],
  }).includes('sub_type'),
  true,
);
check(
  'structureNames leaves out a name as: cannot take',
  structureNames({
    card: { entities: ['[[show|repeat:types|as:item]]', '[[show|repeat:types|as:2x]]'] },
    default: [{ types }],
  }).includes('2x'),
  false,
);
check(
  'loopNames finds every good name',
  loopNames('[[a|repeat:l|as:one]] [[b|repeat:m|as:two|flat]] [[c|repeat:n|as:item]]'),
  ['one', 'two'],
);
check(
  'the lint does not call as: an unknown step',
  lintTemplate(
    {
      card: { type: 'entities', entities: ['[[per_type|repeat:types|as:sub_type]]'] },
      default: [{ types }],
    },
    ['per_type'],
  ).map((f) => f.key),
  [],
);
// An item template's body is never read for whose names it uses; its defaults are (#590).
const reads_in_default = { default: [{ label: '[[sub_type]] on [[det]]' }], item: { name: '[[label]]' } };
check(
  "an item template reading the name is not told it is undeclared, given the dashboard's as: names",
  lintTemplate(reads_in_default, [], { loopNames: ['sub_type', 'det'] }).map((f) => f.key),
  [],
);
check(
  '... and without them it is, as before',
  lintTemplate(reads_in_default, []).map((f) => f.key),
  ['lint.undeclared_item'],
);
check(
  'a card template does not borrow the item templates’ names',
  lintTemplate({ card: { type: 'tile', entity: '[[sub_type]]' } }, [], { loopNames: ['sub_type'] }).map((f) => f.key),
  ['lint.undeclared'],
);
check(
  'the lint warns about a name as: cannot take',
  lintTemplate({ card: { entities: ['[[show|repeat:types|as:item]]'] }, default: [{ types }] }, ['show']).map(
    (f) => f.key,
  ),
  ['warn.as_taken'],
);
check(
  'the lint warns about as: with no repeat: before it',
  lintTemplate({ card: { name: '[[word|as:a]]' }, default: [{ word: 'x' }] }).map((f) => f.key),
  ['warn.as_after_repeat'],
);

const dashboard = {
  decluttering_templates: {
    ...extras.itemTemplates,
    reads_in_default,
    detections_card: {
      card: { type: 'entities', entities: ['[[per_type|repeat:types|as:sub_type|flat]]'] },
      variables: [{ name: 'types' }, { name: 'detectors' }],
    },
  },
  views: [
    {
      cards: [
        {
          type: 'custom:decluttering-card-plus',
          template: 'detections_card',
          variables: [{ types }, { detectors }],
        },
      ],
    },
  ],
};
{
  const swept = checkDashboard(dashboard);
  check('the health sweep finds nothing unset', swept.unsetVariables, []);
}
{
  const yaml = require('js-yaml');
  const { findings } = cli.lintText(yaml.dump(dashboard), 'd.yaml');
  check(
    'the CLI lint does not call sub_type or det undeclared',
    findings.filter((f) => /\bsub_type\b|\bdet\b/.test(f.message)).map((f) => f.message),
    [],
  );
}

console.warn = realWarn;
