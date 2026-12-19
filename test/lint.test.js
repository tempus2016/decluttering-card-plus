/*
 * Unit tests for the placeholder lint in src/lint.ts, which the template editor runs as a
 * template is typed. Run with `npm test`.
 */
const { lintTemplate, definedNames } = require('../.test-build/lint.js');
const { KNOWN_STEPS, KNOWN_PARAM_STEPS } = require('../.test-build/variables.js');

const { check } = require('./check');

// The findings as short strings, which reads far better in a failure than the objects.
const lint = (template, known) =>
  lintTemplate(template, known).map((f) => `${f.level} ${f.key} ${JSON.stringify(f.params)} @${f.path}`);

check('nothing to say about no template', lintTemplate(undefined), []);
check('nothing to say about a template that is not an object', lintTemplate('card'), []);

check(
  'a clean template with its variables declared says nothing',
  lint({
    variables: [{ name: 'entity' }],
    default: [{ name: 'Lamp' }],
    card: { type: 'tile', entity: '[[entity]]', name: '[[name|upper]]' },
  }),
  [],
);

/* ------------------------------------------------------------------ brackets */

check(
  'an unclosed [[ is found, with where it is',
  lint({ default: [{ entity: 'x' }], card: { type: 'tile', entity: '[[entity' } }),
  ['warning lint.unclosed {} @card.entity'],
);

check('a stray ]] is found', lint({ default: [{ entity: 'x' }], card: { type: 'tile', entity: 'entity]]' } }), [
  'warning lint.stray_close {} @card.entity',
]);

check(
  'a nested lookup is balanced',
  lint({ default: [{ colours: {} }, { level: 'low' }], card: { color: '[[colours.[[level]]]]' } }),
  [],
);

check(
  'paths go through lists by position',
  lint({ default: [{ a: 1 }], card: { entities: ['ok', { name: '[[a' }] } }),
  ['warning lint.unclosed {} @card.entities[1].name'],
);

check('a description is prose and is not read', lint({ description: 'Takes [[entity', card: { type: 'tile' } }), []);

/* ------------------------------------------------------------------ steps */

check(
  'a mistyped step with an argument is matched by its name and keeps the argument',
  lint({ card: { name: '[[room|defualt:Hall]]' } }).filter((line) => /unknown_step/.test(line)),
  [
    'warning lint.unknown_step {"step":"defualt:Hall","placeholder":"[[room|defualt:Hall]]","closest":"default:Hall"} @card.name',
  ],
);
check(
  'and one nothing like any step has no suggestion',
  lint({ card: { name: '[[room|zzzzzz]]' } }).filter((line) => /unknown_step/.test(line)),
  ['warning lint.unknown_step {"step":"zzzzzz","placeholder":"[[room|zzzzzz]]"} @card.name'],
);

check(
  'an unknown step is named, with its placeholder',
  lint({ default: [{ room: 'x' }], card: { name: '[[room|slgu]]' } }),
  ['warning lint.unknown_step {"step":"slgu","placeholder":"[[room|slgu]]","closest":"slug"} @card.name'],
);
check(
  'if_exists is a known step (#313)',
  lint({ default: [{ room: 'x' }], card: { name: '[[room|if_exists|default:none]]' } }),
  [],
);
check(
  'a bare with and repeat are known steps (#314)',
  lint({ default: [{ row: { a: 1 } }], card: { a: '[[row|with]]', b: ['[[row|repeat]]', '[[row|repeat|flat]]'] } }),
  [],
);
check(
  'the #210 steps are known, and a turned-round if: names its variable',
  lint({
    default: [{ room: 'x' }, { mode: 'a' }],
    card: {
      a: '[[room|exists]]',
      b: '[[room|contains:x]]',
      c: '[[room|find:x]]',
      d: '[[room|if:!mode]]',
      e: '[[room|if:mode!=a]]',
    },
  }),
  [],
);

check(
  'every kind of known step passes',
  lint({
    default: [{ room: 'x' }, { other: 'y' }],
    card: {
      a: '[[room|slug|upper|lower|title|kebab|trim|capitalize]]',
      b: '[[room|json]]',
      c: '[[room|bool]]',
      d: '[[room|friendly_name|area|device|floor|area_id|device_id|domain|object_id|labels]]',
      e: '[[room|attr:brightness]]',
      f: '[[room|replace:_: |prefix:x|suffix:y|max:3|map:a=b]]',
      g: '[[room|or:other|default:none]]',
      h: '[[room|if:other=on]]',
      i: '[[room?]]',
    },
  }),
  [],
);

check(
  'an escaped placeholder is the brackets written out, not a placeholder',
  lint({ card: { content: '[[!not|a|chain]]' } }),
  [],
);

check(
  'the optional marker swallowed by an argument is not part of it',
  lint({ default: [{ room: 'x' }], card: { name: '[[room|suffix: room?]]' } }),
  [],
);

check(
  'the known steps include the transforms and the resolvers',
  [
    KNOWN_STEPS.includes('slug'),
    KNOWN_STEPS.includes('friendly_name'),
    KNOWN_STEPS.includes('json'),
    KNOWN_STEPS.includes('bool'),
  ],
  [true, true, true, true],
);

check(
  'the known argument steps include the fallbacks and the condition',
  ['or', 'default', 'if', 'attr', 'map'].every((name) => KNOWN_PARAM_STEPS.includes(name)),
  true,
);

/* ------------------------------------------------------------------ fallbacks */

check(
  'an or: after a default: with text is never reached',
  lint({ default: [{ name: 'x' }, { label: 'y' }], card: { name: '[[name|default:Unnamed|or:label]]' } }),
  ['warning lint.after_default {"step":"or:label","placeholder":"[[name|default:Unnamed|or:label]]"} @card.name'],
);

check(
  'an or: after an empty default: still gets its turn',
  lint({ default: [{ name: 'x' }, { label: 'y' }], card: { name: '[[name|default:|or:label]]' } }),
  [],
);

check(
  'an or: before the default: is the right way round',
  lint({ default: [{ name: 'x' }, { label: 'y' }], card: { name: '[[name|or:label|default:Unnamed]]' } }),
  [],
);

/* ------------------------------------------------------------------ targets */

check(
  'an if: naming a variable the template never mentions is a warning, with a near miss',
  lint({
    variables: [{ name: 'entity' }, { name: 'show_name' }],
    card: { entity: '[[entity]]', name: '[[entity|friendly_name|if:show_nmae]]' },
  }),
  [
    'warning lint.target_unknown {"name":"show_nmae","placeholder":"[[entity|friendly_name|if:show_nmae]]","closest":"show_name"} @card.name',
  ],
);

check(
  'an or: naming a variable read elsewhere in the template is fine',
  lint({ default: [{ name: 'x' }, { label: 'y' }], card: { a: '[[name|or:label]]', b: '[[label]]' } }),
  [],
);

check(
  'an or: target with no near miss gets no suggestion',
  lint({ default: [{ name: 'x' }], card: { a: '[[name|or:zzzzzzzz]]' } }),
  ['warning lint.target_unknown {"name":"zzzzzzzz","placeholder":"[[name|or:zzzzzzzz]]"} @card.a'],
);

check(
  'a target known from elsewhere - a parent, the shared values - is fine',
  lint({ default: [{ name: 'x' }], card: { a: '[[name|if:wide]]' } }, ['wide']),
  [],
);

check(
  'a let value counts as defined',
  lint({ let: { wide: '[[size]]' }, default: [{ size: 1 }, { name: 'x' }], card: { a: '[[name|if:wide]]' } }),
  [],
);

/* ------------------------------------------------------------------ undeclared */

check(
  'variables read but neither declared nor defaulted are one info, each name with where it is first read',
  lint({ card: { type: 'tile', entity: '[[entity]]', name: '[[room.name]]', icon: '[[entity|domain]]' } }),
  ['info lint.undeclared {"names":"entity (card.entity), room (card.name)"} @'],
);

check(
  'the position names every repeat supplies are not undeclared',
  lint({ card: { name: 'Zone [[index]] of [[count]]', first: '[[first]]' } }),
  [],
);

check('one undeclared name keeps the place it is read', lint({ card: { type: 'tile', entity: '[[entity]]' } }), [
  'info lint.undeclared {"names":"entity"} @card.entity',
]);

check(
  'placeholders in let values and declared defaults are read too',
  lint({ let: { slug: '[[room|slgu]]' }, variables: [{ name: 'x', default: '[[y|zzqx]]' }] }),
  [
    'warning lint.unknown_step {"step":"slgu","placeholder":"[[room|slgu]]","closest":"slug"} @let.slug',
    'warning lint.unknown_step {"step":"zzqx","placeholder":"[[y|zzqx]]"} @variables[0].default',
    'info lint.undeclared {"names":"room (let.slug), y (variables[0].default)"} @',
  ],
);

check('a placeholder in a key is read like one in a value', lint({ default: [{ a: 1 }], card: { '[[a|bogus]]': 1 } }), [
  'warning lint.unknown_step {"step":"bogus","placeholder":"[[a|bogus]]"} @card',
]);

check(
  'the same mistake twice in one place is said once',
  lint({ default: [{ a: 1 }], card: { name: '[[a|bogus]] and [[a|bogus]]' } }),
  ['warning lint.unknown_step {"step":"bogus","placeholder":"[[a|bogus]]"} @card.name'],
);

check(
  'an inner lookup standing in for a word is not read as a target',
  lint({ default: [{ a: 1 }, { b: 2 }], card: { name: '[[a|or:[[b]]]]' } }),
  [],
);

check(
  'definedNames gathers declarations, defaults and let names',
  definedNames({
    variables: [{ name: 'a' }],
    default: { b: 1 },
    let: [{ c: '[[a]]' }],
  }),
  ['a', 'b', 'c'],
);

/* -------------------------------------------- steps added alongside the lint */

check(
  'arithmetic, list and state steps are known steps, not typos',
  lint(
    {
      template: 't',
      default: [{ n: 1 }, { l: 'a,b' }, { e: 'light.x' }],
      card: {
        a: '[[n|add:1|sub:2|mul:3|div:4|mod:5|round|round:2|pad:3]]',
        b: '[[l|join|join:-|split|split:;|first|last|count]]',
        c: '[[e|state]] [[e|icon]] [[e|translate]]',
      },
    },
    [],
  ),
  [],
);

check('a name in defaults: counts as defined', definedNames({ template: 't', defaults: { colour: 'red' } }), [
  'colour',
]);

// `with:` and `repeat:` (#227) are steps the lint knows, and what they supply is defined.
check(
  'a repeat: body reading what the repeat supplies is not undeclared',
  lintTemplate({
    default: { lights: { domain: 'light' }, row: { entity: '[[entity]]', name: '[[name]]' } },
    card: { type: 'entities', entities: ['[[row|repeat:lights]]'] },
  }),
  [],
);
check(
  'a misspelt with: is an unknown step with the right suggestion',
  lintTemplate({ card: { x: '[[row|wiht:entity=x]]' } }).map((f) => [f.key, f.params.closest]),
  [
    ['lint.unknown_step', 'with:entity=x'],
    ['lint.undeclared', undefined],
  ],
);

check(
  'a condition on a key inside a declared variable is fine: choose selector (#346)',
  lint({
    variables: [{ name: 'dims', selector: { choose: { choices: { Ratio: { selector: { text: {} } } } } } }],
    default: [{ x: 1 }, { ratio_block: '[[x|if:dims.active_choice=Ratio|if:dims.Ratio?]]' }],
    card: { d: '[[dims.chosen|if:dims.active_choice=Dimensions|or:ratio_block?]]' },
  }),
  [],
);

check(
  'a dotted target under a name nothing gives is still a warning (#346)',
  lint({ default: [{ name: 'x' }], card: { a: '[[name|if:nope.key]]' } }),
  ['warning lint.target_unknown {"name":"nope.key","placeholder":"[[name|if:nope.key]]"} @card.a'],
);

// #344: a part of the card editor named wrong in editor_hide: is never hidden.
check(
  'editor_hide names the editor does not know are flagged',
  lint({ editor_hide: ['repeat', 'advnced'], card: { type: 'tile' } }),
  ['warning lint.editor_hide_unknown {"name":"advnced","closest":"advanced"} @editor_hide'],
);
check('editor_hide with known names says nothing', lint({ editor_hide: 'repeat', card: { type: 'tile' } }), []);

/* ------------------------------------------------------------------ show_if / hide_if (#347) */

check(
  'show_if and hide_if naming declared variables say nothing',
  lint({
    variables: [
      { name: 'kind', default: 'Frigate' },
      { name: 'zones', show_if: 'kind=Frigate', hide_if: ['!kind', 'if:kind!=Frigate'] },
    ],
    card: { type: 'tile', name: '[[kind]] [[zones]]' },
  }),
  [],
);

check(
  'a show_if naming a variable nobody defines is called out, with the closest',
  lint({
    variables: [{ name: 'use_zones' }, { name: 'prefix', show_if: 'use_zone' }],
    card: { type: 'tile', name: '[[use_zones]] [[prefix]]' },
  }),
  [
    'warning lint.target_unknown {"name":"use_zone","placeholder":"show_if: use_zone","closest":"use_zones"} @variables[1].show_if',
  ],
);

check(
  'a placeholder written as a hide_if is not a condition, and says what is',
  lint({
    variables: [{ name: 'normal' }, { name: 'prefix', hide_if: ['[[normal]]'] }],
    card: { type: 'tile', name: '[[normal]] [[prefix]]' },
  }),
  ['warning lint.condition_malformed {"key":"hide_if","condition":"[[normal]]"} @variables[1].hide_if'],
);

/* ------------------------------------------------------------------ strict (#390) */

check(
  'a boolean or a well-written strict says nothing',
  [
    lint({ strict: true, card: { type: 'tile' } }),
    lint({ strict: { errors: 'fail', warnings: 'notice' }, card: { type: 'tile' } }),
    lint({ strict: { error: 'report', warn: 'report' }, card: { type: 'tile' } }),
  ],
  [[], [], []],
);
check('a mode a level does not have is found', lint({ strict: { warnings: 'fail' }, card: { type: 'tile' } }), [
  'warning lint.strict_unknown {"key":"warnings","value":"fail","allowed":"ignore, notice, report"} @strict',
]);
check('a level strict does not know is found', lint({ strict: { info: 'ignore' }, card: { type: 'tile' } }), [
  'warning lint.strict_unknown {"key":"info","value":"ignore","allowed":"errors, warnings"} @strict',
]);

/* ------------------------------------------------- list dash missing its space (#590) */

check(
  'a variables: key that is a list entry missing the space after the dash is found',
  lint({ variables: { '-name': 'false_val' }, card: { type: 'tile' } }).filter((f) =>
    f.includes('variable_missing_dash_space'),
  ),
  ['warning lint.variable_missing_dash_space {"key":"-name","fixed":"- name: false_val"} @variables.-name'],
);
check(
  'a missing dash space with a mapping value shows just the fixed key',
  lint({ variables: { '-name': { selector: { text: {} } } }, card: { type: 'tile' } }).filter((f) =>
    f.includes('variable_missing_dash_space'),
  ),
  ['warning lint.variable_missing_dash_space {"key":"-name","fixed":"- name"} @variables.-name'],
);
check(
  'an ordinary mapping declaration says nothing about dashes',
  lint({ variables: { foo: 1 }, card: { type: 'tile' } }).filter((f) => f.includes('variable_missing_dash_space')),
  [],
);
check(
  'a list of declarations says nothing about dashes',
  lint({ variables: [{ name: 'foo' }], card: { type: 'tile' } }).filter((f) =>
    f.includes('variable_missing_dash_space'),
  ),
  [],
);

/* ---------------------------------- item templates read what the fill gives (#590) */

check(
  'an item template reading [[item]] in its defaults says nothing undeclared (#590)',
  lint({
    variables: [{ name: 'menu_options' }],
    default: [{ is_en: '[[menu_options|contains:[[item]]]]' }],
    item: { key: '[[item]]', value: '[[is_en]]' },
  }),
  [],
);

check(
  'an item template may read item fields, key, value and entity (#590)',
  lint({
    default: [{ a: '[[item.name]]' }, { b: '[[key]]' }, { c: '[[value]]' }, { d: '[[entity]]' }],
    item: { name: '[[a]] [[b]] [[c]] [[d]]' },
  }),
  [],
);

check(
  'an item template reading an undeclared name says so in its own words (#590)',
  lint({ default: [{ a: '[[foo]]' }], item: { name: '[[a]]' } }),
  ['info lint.undeclared_item {"names":"foo"} @default[0].a'],
);

check(
  'two undeclared names in an item template still carry each name and place (#590)',
  lintTemplate({ default: [{ a: '[[foo]]' }, { b: '[[bar]]' }], item: { name: '[[a]] [[b]]' } })
    .filter((f) => f.key === 'lint.undeclared_item')
    .map((f) => f.names),
  [
    [
      { name: 'foo', path: 'default[0].a' },
      { name: 'bar', path: 'default[1].b' },
    ],
  ],
);

check(
  'a card template reading [[item]] is still told it is undeclared (#590)',
  lint({ card: { type: 'tile', name: '[[item]]' } }),
  ['info lint.undeclared {"names":"item"} @card.name'],
);

// `defaults:` is `default:` spelled plural, and is read for mistakes the same way.
check(
  'a misspelt step in defaults: is found',
  lint({ defaults: { a: '[[b|uper]]' }, variables: [{ name: 'b' }], card: { type: 'x', v: '[[a]]' } }).map((line) =>
    line.replace(/ \{.*\}/, ''),
  ),
  ['warning lint.unknown_step @defaults.a'],
);
check(
  'a name read in defaults: and never given is found',
  lint({ defaults: { a: '[[foo|upper]]' }, card: { type: 'x', v: '[[a]]' } }),
  ['info lint.undeclared {"names":"foo"} @defaults.a'],
);
check('a list under defaults: too', lint({ defaults: [{ a: '[[foo]]' }], card: { type: 'x', v: '[[a]]' } }), [
  'info lint.undeclared {"names":"foo"} @defaults[0].a',
]);
check(
  'an item template reading an undeclared name in defaults: says so in its own words',
  lint({ defaults: { a: '[[foo]]' }, item: { name: '[[a]]' } }),
  ['info lint.undeclared_item {"names":"foo"} @defaults.a'],
);

// An item template's body is read for how it is written, not for whose names it uses.
check(
  'a misspelt step in an item body is found',
  lint({ item: { name: '[[item|uper]]' } }).map((line) => line.replace(/ \{.*\}/, '')),
  ['warning lint.unknown_step @item.name'],
);
check("a name an item body reads is the caller's to give", lint({ item: { name: '[[anything]] [[item]]' } }), []);
check(
  'an if: in an item body naming something from the caller is left alone',
  lint({ item: { name: '[[item|if:shown|or:other]]' } }),
  [],
);

/* ------------------------------------------------------------------ allowed: from a placeholder (#624) */

check(
  "an unset name in a declaration's allowed: is said, with where it is",
  lint({ variables: [{ name: 'pick', allowed: '[[pick_choices:with]]' }], card: { type: 'tile', name: '[[pick]]' } }),
  ['info lint.undeclared {"names":"pick_choices:with"} @variables[0].allowed'],
);
check(
  'an allowed: filled by an item template on the dashboard says nothing',
  lint({ variables: [{ name: 'pick', allowed: '[[pick_choices|with]]' }], card: { type: 'tile', name: '[[pick]]' } }, [
    'pick_choices',
  ]),
  [],
);
check(
  'an allowed: read from a name the dashboard gives says nothing',
  lint({ variables: [{ name: 'pick', allowed: '[[choices]]' }], card: { type: 'tile', name: '[[pick]]' } }, [
    'choices',
  ]),
  [],
);
check(
  'a written allowed: list says nothing',
  lint({ variables: [{ name: 'pick', allowed: ['a', 'b'] }], card: { type: 'tile', name: '[[pick]]' } }),
  [],
);

/* ------------------------------------------------------------------ single default for several values (#627) */

// Only the new findings, so the checks below are not about anything else the template says.
const notList = (template) => lint(template).filter((f) => f.includes('lint.default_not_list'));
const card627 = (name) => ({ type: 'tile', name: `[[${name}]]` });

check(
  'a single entity as the default of a multiple entity selector is said once',
  notList({
    variables: [{ name: 'lights', selector: { entity: { multiple: true } }, default: 'light.a' }],
    card: card627('lights'),
  }),
  ['warning lint.default_not_list {"name":"lights","value":"light.a"} @variables[0].default'],
);
check(
  'a list as the default of a multiple entity selector says nothing',
  notList({
    variables: [{ name: 'lights', selector: { entity: { multiple: true } }, default: ['light.a'] }],
    card: card627('lights'),
  }),
  [],
);
check(
  'a single value as the default of allowed: with multiple: is said',
  notList({
    variables: [{ name: 'pick', allowed: ['a', 'b', 'c'], multiple: true, default: 'a' }],
    card: card627('pick'),
  }),
  ['warning lint.default_not_list {"name":"pick","value":"a"} @variables[0].default'],
);
check(
  'a list as the default of allowed: with multiple: says nothing',
  notList({
    variables: [{ name: 'pick', allowed: ['a', 'b', 'c'], multiple: true, default: ['a'] }],
    card: card627('pick'),
  }),
  [],
);
check(
  'type: entity ignores multiple:, so a single default says nothing',
  notList({
    variables: [{ name: 'pick', allowed: ['a', 'b'], multiple: true, type: 'entity', default: 'a' }],
    card: card627('pick'),
  }),
  [],
);
check(
  'type: select with allowed: and multiple: still takes several',
  notList({
    variables: [{ name: 'pick', allowed: ['a', 'b'], multiple: true, type: 'select', default: 'a' }],
    card: card627('pick'),
  }),
  ['warning lint.default_not_list {"name":"pick","value":"a"} @variables[0].default'],
);
check(
  'allowed: without multiple: says nothing about a single default',
  notList({ variables: [{ name: 'pick', allowed: ['a', 'b'], default: 'a' }], card: card627('pick') }),
  [],
);
check(
  'multiple: with no allowed: says nothing',
  notList({ variables: [{ name: 'pick', multiple: true, default: 'a' }], card: card627('pick') }),
  [],
);
check(
  'a written multiple select selector with allowed: is said',
  notList({
    variables: [{ name: 'pick', selector: { select: { multiple: true } }, allowed: ['a', 'b'], default: 'a' }],
    card: card627('pick'),
  }),
  ['warning lint.default_not_list {"name":"pick","value":"a"} @variables[0].default'],
);
check(
  'a written selector without multiple wins over multiple: beside it',
  notList({
    variables: [{ name: 'pick', selector: { select: {} }, allowed: ['a', 'b'], multiple: true, default: 'a' }],
    card: card627('pick'),
  }),
  [],
);
check(
  'one mapping as the default of a multiple object selector is said, as JSON',
  notList({
    variables: [{ name: 'rows', selector: { object: { multiple: true, fields: { x: {} } } }, default: { x: 1 } }],
    card: card627('rows'),
  }),
  ['warning lint.default_not_list {"name":"rows","value":"{\\"x\\":1}"} @variables[0].default'],
);
check(
  'a long mapping default is cut short',
  lintTemplate({
    variables: [{ name: 'rows', selector: { object: { multiple: true } }, default: { text: 'x'.repeat(100) } }],
    card: card627('rows'),
  })
    .filter((f) => f.key === 'lint.default_not_list')
    .map((f) => [f.params.value.length <= 61, f.params.value.endsWith('…')]),
  [[true, true]],
);
check(
  'a placeholder, null or empty default on a multiple declaration says nothing',
  notList({
    variables: [
      { name: 'a', selector: { entity: { multiple: true } }, default: '[[other]]' },
      { name: 'b', selector: { entity: { multiple: true } }, default: null },
      { name: 'c', selector: { entity: { multiple: true } }, default: '' },
    ],
    card: { type: 'tile', name: '[[a]][[b]][[c]]' },
  }),
  [],
);
check(
  'a single value in the template default: block for a multiple declaration is said there',
  notList({
    variables: [{ name: 'lights', selector: { entity: { multiple: true } } }],
    default: { lights: 'light.a' },
    card: card627('lights'),
  }),
  ['warning lint.default_not_list {"name":"lights","value":"light.a"} @default.lights'],
);
check(
  'a list in the template default: block says nothing',
  notList({
    variables: [{ name: 'lights', selector: { entity: { multiple: true } } }],
    default: { lights: ['light.a'] },
    card: card627('lights'),
  }),
  [],
);
check(
  'a named type carrying allowed: and multiple: is followed',
  notList({
    types: { colours: { allowed: ['red', 'blue'], multiple: true } },
    variables: [{ name: 'pick', type: 'colours', default: 'red' }],
    card: card627('pick'),
  }),
  ['warning lint.default_not_list {"name":"pick","value":"red"} @variables[0].default'],
);
check(
  'the mapping form of variables: is read the same way',
  notList({
    variables: { lights: { selector: { entity: { multiple: true } }, default: 'light.a' } },
    card: card627('lights'),
  }),
  ['warning lint.default_not_list {"name":"lights","value":"light.a"} @variables[0].default'],
);
