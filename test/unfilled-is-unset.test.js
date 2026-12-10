/*
 * #560: a variable whose value is only a placeholder that nothing could fill - a default of
 * `[[cam_entity|object_id]]` with no cam_entity - is a gap to `?`, `or:` and `default:`, as it
 * already was to `if:` (#429). Run with `npm test`, which transpiles the source first.
 */
const deepReplace = require('../.test-build/deep-replace.js').default;
const { neverFilled } = require('../.test-build/variables.js');

const { check } = require('./check');

const warnings = [];
const realWarn = console.warn;
console.warn = (m) => warnings.push(m);

const template = {
  default: [{ src: '[[cam_entity|object_id]]' }, { backup: 'backup_camera' }, { standard: { columns: 6 } }],
};
const card = {
  opt: '[[src?]]',
  or: '[[src|or:backup]]',
  def: '[[src|default:none]]',
  upperDefault: '[[src|upper|default:x]]',
  orUpper: '[[src|or:backup|upper]]',
  emptyDefault: '[[src|default:?]]',
  orNothing: '[[src|or:nothing_set?]]',
  inText: 'a [[src|or:backup]] b',
  optInText: 'a [[src?]] b',
  grid: '[[src|or:standard]]',
};

check('the helper: a lone placeholder never filled', neverFilled('[[cam|object_id]]'), true);
check('the helper: an escaped one is text', neverFilled('[[!cam]]'), false);
check('the helper: text around one is a value', neverFilled('Cam [[cam]]'), false);
check('the helper: a state left for rebuild_on keeps its brackets', neverFilled('[[cam|state]]'), false);
check('the helper: anything but text is a value', neverFilled({ a: 1 }), false);

warnings.length = 0;
check('unset: ? drops, or: and default: stand in', deepReplace([], template, card), {
  or: 'backup_camera',
  def: 'none',
  upperDefault: 'x',
  orUpper: 'BACKUP_CAMERA',
  inText: 'a backup_camera b',
  optInText: 'a  b',
  grid: { columns: 6 },
});
check(
  'and nothing is said about cam_entity, which every placeholder covered',
  warnings.some((w) => w.includes('cam_entity')),
  false,
);

check('set: every one takes the value as ever', deepReplace([{ cam_entity: 'camera.front_door' }], template, card), {
  opt: 'front_door',
  or: 'front_door',
  def: 'front_door',
  upperDefault: 'FRONT_DOOR',
  orUpper: 'FRONT_DOOR',
  emptyDefault: 'front_door',
  orNothing: 'front_door',
  inText: 'a front_door b',
  optInText: 'a front_door b',
  grid: 'front_door',
});

check(
  'through two links: a reads b, b reads c, nothing sets c',
  deepReplace(
    [],
    { default: [{ a: '[[b]]' }, { b: '[[c|object_id]]' }, { backup: 'bk' }] },
    {
      x: '[[a|or:backup]]',
      y: '[[a?]]',
    },
  ),
  { x: 'bk' },
);

check(
  'a value a refused step left as written is hollow too',
  deepReplace(
    [],
    { default: [{ list: '[[nothing|repeat:missing_list]]' }, { backup: 'bk' }] },
    {
      x: '[[list?]]',
      y: '[[list|or:backup]]',
    },
  ),
  { y: 'bk' },
);

// What stays as it was.
warnings.length = 0;
check('bare [[src]] still puts the inner placeholder in', deepReplace([], template, { name: '[[src]]' }), {
  name: '[[cam_entity|object_id]]',
});
check(
  'and still reports it',
  warnings.some((w) => w.includes('cam_entity')),
  true,
);
check('a chain with no stand-in is as it was', deepReplace([], template, { name: '[[src|upper]]' }), {
  name: '[[CAM_ENTITY|OBJECT_ID]]',
});
check(
  'text around the placeholder is a value',
  deepReplace(
    [],
    { default: [{ src: 'Cam [[cam_entity]]' }, { backup: 'bk' }] },
    {
      x: '[[src?]]',
      y: '[[src|or:backup]]',
    },
  ),
  { x: 'Cam [[cam_entity]]', y: 'Cam [[cam_entity]]' },
);
check(
  'an escaped [[!literal]] is text written on purpose',
  deepReplace(
    [],
    { default: [{ src: '[[!literal]]' }, { backup: 'bk' }] },
    {
      x: '[[src?]]',
      y: '[[src|or:backup]]',
    },
  ),
  { x: '[[literal]]', y: '[[literal]]' },
);
check(
  'an if: still reads it as not set (#429)',
  deepReplace([], template, { x: '[[backup|if:src]]', y: '[[backup|if:!src]]' }),
  { x: '[[backup|if:src]]', y: 'backup_camera' },
);
check(
  'a state the card does not follow keeps its brackets through a default:',
  deepReplace([{ e: 'light.hall' }], { default: [{ s: '[[e|state]]' }] }, { x: '[[s|default:off]]' }, undefined, {
    states: { 'light.hall': { state: 'on', attributes: {} } },
  }),
  { x: '[[e|state]]' },
);

// Strict counts what is left standing: an optional that dropped is nothing to count.
{
  const left = [];
  deepReplace([], template, { x: '[[src?]]', y: '[[src|or:backup]]' }, 't', undefined, true, (n) => left.push(...n));
  check('strict: nothing left over for ? and or:', left, []);
  const bare = [];
  deepReplace([], template, { x: '[[src]]' }, 't', undefined, true, (n) => bare.push(...n));
  check('strict: a bare one is still left over', bare.length > 0, true);
}

// The same inside a with: body, whose defaults read something nothing sets.
check(
  'inside a with: body',
  deepReplace([], {}, { rows: ['[[row|with:x=1]]'] }, 't', undefined, true, undefined, 0, undefined, undefined, false, {
    itemTemplates: {
      row: {
        default: [{ label: '[[who|upper]]' }, { fallback: 'nobody' }],
        item: { n: '[[label|or:fallback]]', o: '[[label?]]', x: '[[x]]' },
      },
    },
  }),
  { rows: [{ n: 'nobody', x: '1' }] },
);

// A repeat body whose placeholders are filled in each copy is not hollow, even with a `?`
// on the repeat (found by the regression run on the #491 dashboard).
{
  const items = {
    pick_slugs: {
      defaults: { return: '[[title|slug]]' },
      item: '[[return|repeat:opts|if:enabled?]]',
    },
  };
  const opts = [
    { title: 'Toggle Show Alerts', enabled: true },
    { title: 'Hidden One', enabled: false },
    { title: 'Show Diagnostics', enabled: true },
  ];
  const tpl = { default: [{ opts }, { chosen: '[[pick_slugs|with]]' }] };
  const out = deepReplace(
    [],
    tpl,
    { a: '[[chosen|json]]', b: '[[return|repeat:opts|if:enabled?]]' },
    'card',
    undefined,
    true,
    undefined,
    0,
    undefined,
    undefined,
    false,
    {
      itemTemplates: items,
    },
  );
  check('a repeat with ? over copies that fill keeps its copies', out.a, '["toggle_show_alerts","show_diagnostics"]');
}

console.warn = realWarn;
