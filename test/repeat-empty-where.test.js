/*
 * #563: `|empty:name` after a `repeat:` - an item template filled once when the repeat has no
 * copies - and the `where:` list step, which keeps every entry that matches.
 */
const { check } = require('./check');
const deepReplace = require('../.test-build/deep-replace.js').default;
const { applyTransform, takesStructure, KNOWN_PARAM_STEPS, whereFrom } = require('../.test-build/variables.js');
const { structureNames, placeholderHeads } = require('../.test-build/structure.js');
const { checkDashboard } = require('../.test-build/templates.js');
const { lintTemplate } = require('../.test-build/lint.js');
const { newTrace } = require('../.test-build/trace.js');
const { argumentValues } = require('../.test-build/code-hooks.js');

const said = [];
const realWarn = console.warn;
console.warn = (...args) => said.push(args.join(' '));

const batteries = [
  { name: 'Hall', level: 'low' },
  { name: 'Kitchen', level: 'ok' },
  { name: 'Porch', level: 'low' },
];
const extras = {
  itemTemplates: {
    battery_row: { item: { entity: 'sensor.x', name: '[[name]] ([[level]])' } },
    no_batteries: { item: { type: 'section', label: 'All batteries fine' } },
    // Its own defaults apply when it is filled in; no item, no position.
    note: { default: [{ word: 'none' }], item: 'nothing: [[word]] [[index?]][[item?]]' },
    pair: { item: ['[[name]]-a', '[[name]]-b'] },
    pair_empty: { item: ['none-a', 'none-b'] },
    gone: { item: '[[missing?]]' },
    gated: { item: '[[name|if:level=never?]]' },
    selfish: { item: '[[selfish|repeat:nothing|empty:selfish]]' },
    zone_row: { item: '[[item]]' },
    no_zone: { item: 'no zones' },
    per: { item: '[[zone_row|repeat:zones|empty:no_zone]]' },
  },
};
const run = (content, vars, trace) =>
  deepReplace(vars, {}, content, 't', undefined, true, undefined, 0, trace, undefined, false, extras);
const strict = (content, vars, trace) =>
  deepReplace(vars, {}, content, 't', undefined, false, undefined, 0, trace, undefined, false, extras);

// --- Feature 1: |empty: after repeat: -------------------------------------------------------

check(
  'copies exist: the fallback is not used',
  run({ rows: ['[[battery_row|repeat:batteries|if:level=low|empty:no_batteries]]'] }, [{ batteries }]),
  {
    rows: [
      { entity: 'sensor.x', name: 'Hall (low)' },
      { entity: 'sensor.x', name: 'Porch (low)' },
    ],
  },
);
check(
  'an empty list: the fallback goes in once',
  run({ rows: ['[[battery_row|repeat:batteries|empty:no_batteries]]'] }, [{ batteries: [] }]),
  { rows: [{ type: 'section', label: 'All batteries fine' }] },
);
check(
  'every entry filtered out by if: gives the fallback',
  run({ rows: ['[[battery_row|repeat:batteries|if:level=low|empty:no_batteries]]'] }, [
    { batteries: [{ name: 'A', level: 'ok' }] },
  ]),
  { rows: [{ type: 'section', label: 'All batteries fine' }] },
);
check(
  'empty: may come before the condition too',
  run({ rows: ['[[battery_row|repeat:batteries|empty:no_batteries|if:level=low]]'] }, [
    { batteries: [{ name: 'A', level: 'ok' }] },
  ]),
  { rows: [{ type: 'section', label: 'All batteries fine' }] },
);
check(
  'every copy dropping out gives the fallback',
  run({ rows: ['[[gated|repeat:batteries|empty:no_batteries]]'] }, [{ batteries }]),
  { rows: [{ type: 'section', label: 'All batteries fine' }] },
);
check(
  'a list missing inside a nested copy gives the fallback in that copy',
  run({ out: '[[per|repeat:places]]' }, [{ places: [{ zones: ['z1', 'z2'] }, { other: 1 }] }]),
  { out: [['z1', 'z2'], ['no zones']] },
);
check(
  'the fallback is filled with the card values and its own defaults, no item or position',
  run({ out: '[[battery_row|repeat:batteries|empty:note]]' }, [{ batteries: [] }]),
  { out: ['nothing: none '] },
);
check(
  'with |flat a list body is laid out entry by entry',
  run({ out: ['[[pair|repeat:batteries|flat|empty:pair_empty]]', 'x'] }, [{ batteries: [] }]),
  { out: ['none-a', 'none-b', 'x'] },
);
check(
  'without |flat a list body is one entry',
  run({ out: ['[[pair|repeat:batteries|empty:pair_empty]]'] }, [{ batteries: [] }]),
  { out: [['none-a', 'none-b']] },
);
check(
  'a fallback body that drops out gives nothing',
  run({ out: ['[[battery_row|repeat:batteries|empty:gone]]', 'x'] }, [{ batteries: [] }]),
  { out: ['x'] },
);
check(
  'a closed gate before repeat: is not replaced by the fallback',
  run({ out: ['[[battery_row|if:show|repeat:batteries|empty:no_batteries?]]', 'x'] }, [
    { batteries: [] },
    { show: false },
  ]),
  { out: ['x'] },
);
said.length = 0;
check(
  'a refused repeat stays refused (not a list source)',
  strict({ out: ['[[battery_row|repeat:word|empty:no_batteries]]'] }, [{ word: 'text' }]),
  { out: ['[[battery_row|repeat:word|empty:no_batteries]]'] },
);
check(
  '... and says why',
  said.some((m) => m.includes('word')),
  true,
);
said.length = 0;
check('empty: after with: is refused', strict({ out: '[[battery_row|with:name=a,level=b|empty:no_batteries]]' }, []), {
  out: '[[battery_row|with:name=a,level=b|empty:no_batteries]]',
});
check(
  '... saying it belongs after repeat:',
  said.some((m) => m.includes('empty: only works after a repeat:')),
  true,
);
said.length = 0;
check('empty: on a plain value is refused too', strict({ out: '[[word|empty:no_batteries]]' }, [{ word: 'x' }]), {
  out: '[[word|empty:no_batteries]]',
});
check(
  '... with the same message',
  said.some((m) => m.includes('empty: only works after a repeat:')),
  true,
);
said.length = 0;
check(
  'empty: written twice is refused',
  strict({ out: ['[[battery_row|repeat:batteries|empty:no_batteries|empty:note]]'] }, [{ batteries: [] }]),
  { out: ['[[battery_row|repeat:batteries|empty:no_batteries|empty:note]]'] },
);
check(
  '... saying so',
  said.some((m) => m.includes('has more than one')),
  true,
);
said.length = 0;
check(
  'an unknown fallback name is refused',
  strict({ out: ['[[battery_row|repeat:batteries|empty:nowhere]]'] }, [{ batteries: [] }]),
  { out: ['[[battery_row|repeat:batteries|empty:nowhere]]'] },
);
check(
  '... naming it',
  said.some((m) => m.includes('empty: names nowhere')),
  true,
);
said.length = 0;
{
  const started = Date.now();
  strict({ out: ['[[selfish|repeat:nothing|empty:selfish]]'] }, [{ nothing: [] }]);
  check('a fallback that fills itself in is stopped quickly', Date.now() - started < 2000, true);
  check(
    '... saying it fills itself in',
    said.some((m) => m.includes('selfish')),
    true,
  );
}
{
  const trace = newTrace();
  run({ rows: ['[[battery_row|repeat:batteries|if:level=low|empty:no_batteries]]'] }, [{ batteries: [] }], trace);
  check(
    'the debug report says the fallback went in',
    trace.dropped.some((d) => d.includes('made no copies') && d.includes('no_batteries')),
    true,
  );
  const none = newTrace();
  run({ rows: ['[[battery_row|repeat:batteries|empty:no_batteries]]'] }, [{ batteries }], none);
  check(
    'and says nothing when copies were made',
    none.dropped.some((d) => d.includes('made no copies')),
    false,
  );
}
check(
  'structureNames reads a repeat with empty: after it',
  ['index', 'name', 'level'].every((n) =>
    structureNames({
      card: { a: '[[battery_row|repeat:batteries|if:level=low|empty:no_batteries]]' },
      default: [{ batteries }],
    }).includes(n),
  ),
  true,
);
check(
  'the fallback name counts as a placeholder head',
  placeholderHeads({ a: '[[battery_row|repeat:batteries|empty:no_batteries]]' }).has('no_batteries'),
  true,
);
check(
  'the dashboard sweep does not call the fallback template unused',
  checkDashboard({
    decluttering_templates: {
      battery_row: { item: { name: '[[name]]' } },
      no_batteries: { item: { type: 'section' } },
      card_t: { card: { type: 'entities', entities: ['[[battery_row|repeat:batteries|empty:no_batteries]]'] } },
    },
    views: [{ cards: [{ type: 'custom:decluttering-card-plus', template: 'card_t', variables: [{ batteries: [] }] }] }],
  }).unusedTemplates,
  [],
);
check(
  'the lint does not call empty: an unknown step',
  lintTemplate({
    card: { type: 'entities', entities: ['[[battery_row|repeat:batteries|empty:no_batteries]]'] },
    default: [{ batteries: [] }],
  }).some((f) => f.key === 'lint.unknown_step'),
  false,
);

// --- Feature 2: where: ----------------------------------------------------------------------

const rows = [
  { name: 'Hall', level: 'low', enabled: true },
  { name: 'Kitchen', level: 'ok', enabled: false },
  { name: 'Porch', level: 'low' },
  { name: 'Shed' },
  'loose',
  { name: 'Nested', level: { deep: 'low' } },
];
const vars = [{ rows }, { wanted: 'low' }];
const names = (list) => list.map((e) => (e && typeof e === 'object' ? e.name : e));

check('where:level=low keeps every match', names(whereFrom(rows, 'level=low')), ['Hall', 'Porch']);
check(
  'where:level!=low keeps the rest, missing fields, scalars and mappings included',
  names(whereFrom(rows, 'level!=low')),
  ['Kitchen', 'Shed', 'loose', 'Nested'],
);
check('where:enabled keeps the yeses', names(whereFrom(rows, 'enabled')), ['Hall']);
check('where:!enabled keeps the noes and the missing', names(whereFrom(rows, '!enabled')), [
  'Kitchen',
  'Porch',
  'Shed',
  'loose',
  'Nested',
]);
check('a quoted value matches as text', whereFrom([{ n: 'a, b' }, { n: 'c' }], 'n="a, b"'), [{ n: 'a, b' }]);
check('a mapping of mappings, with key', whereFrom({ hall: { level: 'low' }, kitchen: { level: 'ok' } }, 'key=hall'), [
  { level: 'low' },
]);
check('scalar entries compare themselves as item', whereFrom(['light.a', 'light.b'], 'item=light.b'), ['light.b']);
check('item!= on scalars', whereFrom(['light.a', 'light.b'], 'item!=light.b'), ['light.a']);

check('|count after where:', run({ n: '[[rows|where:level=low|count]]' }, vars), { n: 2 });
check('|count gives 0 for none', run({ n: '[[rows|where:level=gone|count]]' }, vars), { n: 0 });
check('inside text', run({ t: 'There are [[rows|where:level=low|count]] batteries to replace' }, vars), {
  t: 'There are 2 batteries to replace',
});
check('inside text, 0', run({ t: 'There are [[rows|where:level=none|count]] batteries to replace' }, vars), {
  t: 'There are 0 batteries to replace',
});
check('a nested-placeholder value', run({ n: '[[rows|where:level=[[wanted]]|count]]' }, vars), { n: 2 });
check('a quoted value in a placeholder', run({ n: '[[rows|where:level="low"|count]]' }, vars), { n: 2 });
check(
  '|join and |first after where:',
  run({ j: '[[names|where:item!=b|join:+]]', f: '[[rows|where:level=low|first]]' }, [
    { names: ['a', 'b', 'c'] },
    { rows },
  ]),
  { j: 'a+c', f: JSON.stringify(rows[0]) },
);
check(
  'a mapping of mappings through a placeholder',
  run({ n: '[[m|where:key!=a|count]]' }, [{ m: { a: { x: 1 }, b: { x: 2 }, c: { x: 3 } } }]),
  { n: 2 },
);
check('as the whole value it is a real list', run({ low: '[[rows|where:level=low]]' }, vars), {
  low: [rows[0], rows[2]],
});
check(
  'a variable holding it feeds repeat:',
  run({ out: '[[battery_row|repeat:low]]' }, [{ batteries }, { low: '[[batteries|where:level=low]]' }]),
  {
    out: [
      { entity: 'sensor.x', name: 'Hall (low)' },
      { entity: 'sensor.x', name: 'Porch (low)' },
    ],
  },
);
check(
  'and the fallback when it keeps nothing',
  run({ out: ['[[battery_row|repeat:low|empty:no_batteries]]'] }, [
    { batteries: [{ name: 'A', level: 'ok' }] },
    { low: '[[batteries|where:level=low]]' },
  ]),
  { out: [{ type: 'section', label: 'All batteries fine' }] },
);
said.length = 0;
check('text has no entries: an empty list', applyTransform('where:level=low|count', 'just text'), '0');
check(
  '... and says so',
  said.some((m) => m.includes('where:level=low') && m.includes('just text')),
  true,
);
check('a list split makes is looked through as scalars', applyTransform('split|where:item!=b|join:,', 'a,b,c'), 'a,c');
check(
  'takesStructure: where: takes a list or mapping whole',
  [takesStructure('where:a=b', [1]), takesStructure('where:a=b', { a: {} }), takesStructure('where:a=b', 'text')],
  [true, true, false],
);
check(
  'where and empty are known steps',
  ['where', 'empty'].every((s) => KNOWN_PARAM_STEPS.includes(s)),
  true,
);
check('where: has sample arguments', argumentValues('where').length > 0, true);
check(
  'the lint does not call where: an unknown step',
  lintTemplate({ card: { type: 'markdown', content: '[[rows|where:level=low|count]]' }, default: [{ rows }] }).some(
    (f) => f.key === 'lint.unknown_step',
  ),
  false,
);

console.warn = realWarn;
