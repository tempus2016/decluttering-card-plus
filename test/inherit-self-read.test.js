/*
 * #594: a value that reads its own name reads the value the name would have had without it -
 * the next definition further down the order that decides which wins. With nothing below, it
 * reads as an unset variable, so `default:`, `or:` and `?` work as they do for any other.
 */
const { check } = require('./check');
const deepReplace = require('../.test-build/deep-replace.js').default;
const { collectTemplates } = require('../.test-build/templates.js');
const { resolveVariables, variableValues, isHiddenName, BASE_PREFIX } = require('../.test-build/variables.js');
const { shownDefaults } = require('../.test-build/card-editor/defaults.js');
const { variableRows } = require('../.test-build/trace.js');

const said = [];
const realWarn = console.warn;
console.warn = (...args) => said.push(args.map(String).join(' '));

// Builds `content` for a card on view 0 (section `section`, if given) of `dashboard`.
const build = (dashboard, variables, content = { v: '[[color]]' }, section) => {
  said.length = 0;
  const template = collectTemplates(dashboard, 0, undefined, section).t;
  return deepReplace(variables, template, content, 't');
};
// A dashboard whose template t is `template` (card: {} added), with dashboard-wide `shared` defaults.
const lovelace = (template, shared, view = {}) => ({
  ...(shared ? { decluttering_defaults: shared } : {}),
  decluttering_templates: { t: { card: {}, ...template } },
  views: [{ ...view, cards: [] }],
});
const gaveUp = () => said.some((line) => /gave up|never ends/i.test(line));
const leaked = () => said.some((line) => line.includes(BASE_PREFIX));

/* ------------------------------------------------------------ 1. template default */

const withDefault = (shared) => lovelace({ default: [{ color: '[[color|default:red]]' }] }, shared);

check('1: nothing else sets it, the fallback', build(withDefault(), undefined), { v: 'red' });
check('1: no gave-up warning', [gaveUp(), said.length], [false, 0]);
check('1: a dashboard-wide default comes through', build(withDefault({ color: 'blue' }), undefined), { v: 'blue' });
check('1: still no warning', said.length, 0);
check('1: the card beats both', build(withDefault({ color: 'blue' }), [{ color: 'green' }]), { v: 'green' });
check('1: the card beats the fallback', build(withDefault(), [{ color: 'green' }]), { v: 'green' });

/* -------------------------------------------------------------- 2. declaration */

const withDeclaration = (shared, extra = {}) =>
  lovelace({ variables: [{ name: 'color', default: '[[color|default:red]]' }], ...extra }, shared);

check('2: declaration, nothing else', build(withDeclaration(), undefined), { v: 'red' });
check('2: declaration, dashboard default', build(withDeclaration({ color: 'blue' }), undefined), { v: 'blue' });
check('2: declaration, card', build(withDeclaration({ color: 'blue' }), [{ color: 'green' }]), { v: 'green' });
check(
  '2: a template default: below the declaration is read first',
  build(withDeclaration({ color: 'blue' }, { default: [{ color: 'teal' }] }), undefined),
  { v: 'teal' },
);
check('2: no warnings', [gaveUp(), leaked()], [false, false]);

/* --------------------------------------------------------------------- 3. let: */

const withLet = (text) => lovelace({ let: [{ name: text }] });
check('3: let reads the card', build(withLet('[[name]] (sub)'), [{ name: 'Kitchen' }], { v: '[[name]]' }), {
  v: 'Kitchen (sub)',
});
check('3: no warning', said.length, 0);
const unsetBuild = build(withLet('[[name]] (sub)'), undefined, { v: '[[name]]' });
check(
  '3: unset is said once, naming [[name]] and never the hidden name',
  [said.length, said.some((line) => line.includes('[[name]]')), leaked(), gaveUp()],
  [1, true, false, false],
);
check('3: the unset placeholder is left as the user wrote it', unsetBuild, { v: '[[name]] (sub)' });
check('3: with a fallback', build(withLet('[[name|default:Room]] (sub)'), undefined, { v: '[[name]]' }), {
  v: 'Room (sub)',
});
const unsetNames = [];
const onUnset = (n) => unsetNames.push(...n);
deepReplace(
  undefined,
  collectTemplates(withLet('[[name]] (sub)'), 0).t,
  { v: '[[name]]' },
  't',
  undefined,
  true,
  onUnset,
);
check('3: unset names reported to the caller are the user names', unsetNames, ['name']);

/* --------------------------------------------------------- 4. view / section */

const viewSelf = (own, shared) =>
  lovelace(own ? { default: [{ color: own }] } : {}, shared, {
    decluttering_defaults: { color: '[[color|default:red]]' },
  });
check('4: view reads the template default', build(viewSelf('teal', { color: 'blue' }), undefined), { v: 'teal' });
check('4: else the dashboard-wide default', build(viewSelf(undefined, { color: 'blue' }), undefined), { v: 'blue' });
check('4: else the fallback', build(viewSelf(), undefined), { v: 'red' });
check('4: the card still wins', build(viewSelf('teal'), [{ color: 'green' }]), { v: 'green' });

const sectionSelf = {
  decluttering_defaults: { color: 'blue' },
  decluttering_templates: { t: { card: {} } },
  views: [
    {
      type: 'sections',
      decluttering_defaults: { color: '[[color]] view' },
      sections: [{ type: 'grid', decluttering_defaults: { color: '[[color]] section' }, cards: [] }],
    },
  ],
};
check('4 + chain: section reads view reads dashboard', build(sectionSelf, undefined, undefined, 0), {
  v: 'blue view section',
});
check('4 + chain: no warnings', said.length, 0);

/* ------------------------------------------------------------------ 5. mappings */

const mapping = lovelace(
  { default: [{ colours: { on: '[[colours.on]] bright', off: '[[colours.off|default:black]]' } }] },
  { colours: { on: 'yellow', off: 'grey' } },
);
check(
  '5: dotted self-reads read the lower mapping',
  build(mapping, undefined, { on: '[[colours.on]]', off: '[[colours.off]]', all: '[[colours]]' }),
  { on: 'yellow bright', off: 'grey', all: { on: 'yellow bright', off: 'grey' } },
);
check('5: no warnings', said.length, 0);
check(
  '5: nested placeholder heads count as a self-read',
  build(lovelace({ default: [{ color: '[[names.[[color]]]]' }, { names: { blue: 'Navy' } }] }, { color: 'blue' })),
  { v: 'Navy' },
);
check(
  '5: a self-read inside a list in the value',
  build(lovelace({ default: [{ tags: ['[[tags]]', 'extra'] }] }, { tags: 'base' }), undefined, { v: '[[tags]]' }),
  { v: ['base', 'extra'] },
);

/* ------------------------------------------------------------------ 6. loops */

build(lovelace({ default: [{ a: '[[b]]' }, { b: '[[a]]' }] }), undefined, { v: '[[a]]' });
check('6: a real loop between two names still warns', gaveUp(), true);
check(
  '6: if:/or: arguments that name the variable are left as they were',
  resolveVariables(undefined, { default: [{ color: '[[x|if:color]]' }, { color: 'blue' }] }).map(
    (e) => Object.keys(e)[0],
  ),
  ['color'],
);

/* ------------------------------------------------------------------ 8. depth */

{
  // A nine-deep chain: v1 reads v2 ... v9 reads color, and color reads itself once.
  const defaults = [];
  for (let at = 1; at < 9; at++) defaults.push({ [`v${at}`]: `[[v${at + 1}]]` });
  defaults.push({ v9: '[[color]]' });
  defaults.push({ color: '[[color|default:red]]' });
  const deep = lovelace({ default: defaults }, { color: 'blue' });
  check('8: a nine-deep chain plus one self-read still settles', build(deep, undefined, { v: '[[v1]]' }), {
    v: 'blue',
  });
  check('8: with nothing said', said.length, 0);
}

/* ------------------------------------------------- order, hidden names, editor */

check(
  'resolveVariables keeps a self-read definition winning and the lower one under a hidden name',
  resolveVariables(undefined, collectTemplates(withDefault({ color: 'blue' }), 0).t).map((e) => Object.keys(e)[0]),
  ['color', `${BASE_PREFIX}color`],
);
check('hidden names are recognised', [isHiddenName(`${BASE_PREFIX}color`), isHiddenName('color')], [true, false]);
check(
  'a config with no self-read resolves exactly as before',
  resolveVariables([{ a: 1 }], { default: [{ a: 2 }, { b: '[[a]]' }] }),
  [{ a: 1 }, { b: '[[a]]' }],
);

check(
  'editor: the Default line shows the dashboard value the default falls back to',
  Object.fromEntries(shownDefaults(['color'], [], collectTemplates(withDefault({ color: 'blue' }), 0).t)),
  { color: 'blue' },
);
check(
  'editor: and the fallback when there is none',
  Object.fromEntries(shownDefaults(['color'], [], collectTemplates(withDefault(), 0).t)),
  { color: 'red' },
);

{
  const template = collectTemplates(withDefault({ color: 'blue' }), 0).t;
  const rows = variableRows([], template);
  check(
    'report: no hidden row, the winning layer keeps its row and says what it falls back to',
    rows.map((row) => [row.variable, row.from, row.below]),
    [['color', 'default', ['dashboard']]],
  );
}

check(
  'values never list a hidden name to whoever only reads names',
  Object.keys(
    variableValues(resolveVariables(undefined, collectTemplates(withDefault({ color: 'blue' }), 0).t)),
  ).filter((name) => !isHiddenName(name)),
  ['color'],
);

/* ------------------------------------------------- lint, health, unread */

{
  const { usedVariables, diagnoseInstance } = require('../.test-build/variables.js');
  const { checkDashboard } = require('../.test-build/templates.js');
  const { checkUnreadVariables } = require('../.test-build/unread.js');
  const { lintTemplate } = require('../.test-build/lint.js');
  const dash = (template, shared, cardVariables) => ({
    ...(shared ? { decluttering_defaults: shared } : {}),
    decluttering_templates: { t: template },
    views: [
      {
        cards: [
          {
            type: 'custom:decluttering-card-plus',
            template: 't',
            ...(cardVariables ? { variables: cardVariables } : {}),
          },
        ],
      },
    ],
  });
  const looks = (ll) => {
    const template = collectTemplates(ll, 0).t;
    return {
      used: usedVariables(template),
      diagnosed: diagnoseInstance(ll.views[0].cards[0].variables, template),
      lint: lintTemplate(ll.decluttering_templates.t, ['t'], { name: 't' }).length,
      unset: checkDashboard(ll).unsetVariables,
      unread: checkUnreadVariables(ll, collectTemplates(ll, 0)).map((finding) => finding.name),
    };
  };
  const clean = (used) => ({
    used,
    diagnosed: { missing: [], unused: [], required: [] },
    lint: 0,
    unset: [],
    unread: [],
  });
  check(
    'a self-reading default with a fallback is neither unset nor unused',
    looks(
      dash(
        { card: { type: 'tile', name: '[[color]]' }, default: [{ color: '[[color|default:red]]' }] },
        { color: 'blue' },
      ),
    ),
    clean(['color']),
  );
  check(
    'nor through a declaration',
    looks(
      dash({
        card: { type: 'tile', name: '[[color]]' },
        variables: [{ name: 'color', default: '[[color|default:red]]' }],
      }),
    ),
    clean(['color']),
  );
  check(
    'a self-reading let: reads the card, so its value is not unread',
    looks(
      dash(
        { card: { type: 'tile', name: '[[name]]' }, variables: [{ name: 'name' }], let: [{ name: '[[name]] (sub)' }] },
        undefined,
        [{ name: 'K' }],
      ),
    ),
    clean(['name']),
  );
  const unsetLet = looks(dash({ card: { type: 'tile', name: '[[name]]' }, let: [{ name: '[[name]] (sub)' }] }));
  check(
    'with nothing below, the name its author wrote is the unset one',
    [unsetLet.used, unsetLet.diagnosed.missing, unsetLet.unset],
    [['name'], ['name'], [{ template: 't', names: ['name'], count: 1 }]],
  );
}

/* ------------------------------------- text that only looks like a hidden name */

{
  // Users can write `__base_` themselves: in a value, a key, a variable name or a warning.
  const content = { url: '/local/__base_img.png', __base_key: 'k', v: '[[color]]', w: '[[__base_x]]' };
  const plain = lovelace({ default: [{ color: 'red' }] });
  const selfRead = lovelace({ default: [{ color: '[[color|default:red]]' }] });
  const expected = { url: '/local/__base_img.png', __base_key: 'k', v: 'red', w: 'mine' };
  check('__base_ text is left alone with no self-read', build(plain, [{ __base_x: 'mine' }], content), expected);
  check('__base_ text is left alone next to a self-read', build(selfRead, [{ __base_x: 'mine' }], content), expected);
  check('and nothing is said', said.length, 0);
  build(selfRead, undefined, { v: '[[color]]', w: '[[__base_x]]' });
  check(
    'an unset __base_ variable is named as written',
    said.some((line) => line.includes('[[__base_x]]')),
    true,
  );
  check('a variable called __base_x is not hidden', isHiddenName('__base_x'), false);
  check(
    'nor is it treated as a fallback in the order',
    resolveVariables([{ __base_x: 1 }], { default: [{ color: '[[color|default:red]]' }] }).map(
      (e) => Object.keys(e)[0],
    ),
    ['__base_x', 'color'],
  );
  const { usedVariables } = require('../.test-build/variables.js');
  check(
    'lint sees a __base_ variable by its own name',
    usedVariables({ card: { name: '[[__base_x]] [[color]]' }, default: [{ color: '[[color|default:red]]' }] }).sort(),
    ['__base_x', 'color'],
  );
}

/* ------------------------------------- a long chain with nothing below the self-read */

{
  const chain = (color) => {
    const defaults = [];
    for (let at = 0; at < 8; at++) defaults.push({ [`v${at}`]: `[[v${at + 1}]]` });
    defaults.push({ v8: '[[color]]' }, { color });
    return lovelace({ default: defaults });
  };
  check(
    '8 links to a plain value settle',
    [build(chain('red'), undefined, { v: '[[v0]]' }), said.length],
    [{ v: 'red' }, 0],
  );
  check(
    '8 links to a self-read with nothing below settle the same, with no warning',
    [build(chain('[[color|default:red]]'), undefined, { v: '[[v0]]' }), said.length],
    [{ v: 'red' }, 0],
  );
  build(lovelace({ default: [{ a: '[[b]]' }, { b: '[[a]]' }, { color: '[[color|default:red]]' }] }), undefined, {
    v: '[[a]]',
    w: '[[color]]',
  });
  check('a real a/b loop next to a self-read still warns', gaveUp(), true);
}

/* ------------------------------------- a large config with no self-read builds as fast as before */

{
  const { withInheritedValues, readsItself } = require('../.test-build/variables.js');
  // A list with no self-read comes back as it went in, not copied or looked through again per name.
  const plain = [{ a: '[[b]]' }, { b: 'x' }, { a: 'lower' }, { rooms: [{ name: 'Hall' }] }];
  check('no self-read: the very same list back', withInheritedValues(plain) === plain, true);
  check(
    'a self-read in a list of mappings is still found',
    readsItself([{ name: 'Hall' }, { label: '[[rooms|count]]' }], 'rooms'),
    true,
  );
  check('and data with no placeholder in it reads nothing', readsItself([{ name: '[rooms]' }], 'rooms'), false);

  // 200 copies, each with 100 item defaults and 1000 variables around it: 2.6 s on 3.10.0+#594, 0.4 s before.
  const row = { default: [], item: {} };
  for (let at = 0; at < 100; at++) {
    row.default.push({ [`f${at}`]: `z${at}` });
    row.item[`k${at}`] = `[[f${at}]] [[item]]`;
  }
  const variables = [{ list: Array.from({ length: 200 }, (_, at) => `e${at}`) }];
  for (let at = 0; at < 1000; at++) variables.push({ [`g${at}`]: `G${at}` });
  const started = Date.now();
  const built = deepReplace(
    variables,
    {},
    { e: '[[row|repeat:list]]' },
    't',
    undefined,
    true,
    undefined,
    0,
    undefined,
    undefined,
    false,
    {
      itemTemplates: { row },
    },
  );
  const took = Date.now() - started;
  check('a large build is right', [built.e.length, built.e[199].k99], [200, 'z99 e199']);
  check(`and does not crawl (${took} ms)`, took < 2000, true);
}

/* ------------------------------------- read through a step, with nothing below */

{
  // A value worked out inside the build keeps the hidden name until the outermost build is done:
  // given back as `[[nm]]`, the build read nm again and doubled what came after it.
  const unset = (value, content) => build(lovelace({ default: [{ nm: value }] }), undefined, content);
  check('default: on a self-read with nothing below adds nothing', unset('[[nm]]!', { v: '[[nm|default:zz]]' }), {
    v: '[[nm]]!',
  });
  check('nor does or:', unset('[[nm]]!', { v: '[[nm|or:zz]]' }), { v: '[[nm]]!' });
  check('nor before it', unset('x[[nm]]', { v: '[[nm|default:zz]]' }), { v: 'x[[nm]]' });
  check('and nothing is said but the name', [said.length, leaked()], [1, false]);
  check('a let: the same', build(lovelace({ let: [{ nm: '[[nm]]!' }] }), undefined, { v: '[[nm|default:zz]]' }), {
    v: '[[nm]]!',
  });

  const { newTrace } = require('../.test-build/trace.js');
  const trace = newTrace();
  said.length = 0;
  const built = deepReplace(
    [{ l: [1] }],
    {},
    { e: '[[row|repeat:l]]' },
    't',
    undefined,
    false,
    undefined,
    0,
    trace,
    undefined,
    false,
    { itemTemplates: { row: { default: [{ label: '[[label]]!' }], item: '[[label|default:q]]' } } },
  );
  check('in an item template too', built, { e: ['[[label]]!'] });
  check(
    'said once, by the item template',
    said.map((line) => /item template "row"/.test(line)),
    [true],
  );
  const values = JSON.stringify([...trace.items[0].trace.values]);
  check(
    'and its values in the report are as written',
    [values.includes(BASE_PREFIX), values.includes('[[label]]!')],
    [false, true],
  );
}

/* ------------------------------------- a loop through a self-read names each name once */

{
  // Both a and its hidden fallback stand left; they are said as one [[a]].
  build(lovelace({ default: [{ a: '[[a]][[b]]' }, { b: '[[b]][[a]]' }] }, { a: 'A', b: 'B' }), undefined, {
    a: '[[a]]',
    b: '[[b]]',
  });
  const line = said.find((each) => /never ends/.test(each)) ?? '';
  check('the names left are each said once', line.match(/could not fill in ([^.]*)\./)?.[1], '[[b]], [[a]]');
  // a reads its own fallback, which reads b, which reads a: the step through the fallback is not a second [[a]].
  build(lovelace({ default: [{ a: '[[a]]+' }, { b: '[[a]]' }] }, { a: '[[b]]' }), undefined, { v: '[[a]]' });
  const loop = said.find((each) => /leads back/.test(each)) ?? '';
  check('the loop says each step once', loop.includes('[[b]] → [[a]] → [[b]]'), true);
  check('and no name twice in a row', /\[\[a\]\] → \[\[a\]\]/.test(loop), false);
}

/* ------------------------------------- handed down to a nested card (#161) */

{
  const { runTemplate } = require('../.test-build/try-template.js');
  const { handDownParts } = require('../.test-build/variables.js');
  const CARD = 'custom:decluttering-card-plus';
  // The outer template's default reads its own name; the nested card asks for the outer's variables.
  const nested = (outer, shared, card = {}, name = '[[color]]') =>
    runTemplate(
      {
        ...(shared ? { decluttering_defaults: shared } : {}),
        decluttering_templates: {
          inner: { card: { type: 'tile', name } },
          outer: { ...outer, card: { type: CARD, template: 'inner', inherit_variables: true } },
        },
      },
      { type: CARD, template: 'outer', ...card },
      { states: {}, entities: {}, devices: {}, areas: {} },
    ).final;
  check(
    'a self-reading default is handed down once',
    nested({ default: [{ color: '[[color]] C' }] }, { color: 'blue' }),
    {
      type: 'tile',
      name: 'blue C',
    },
  );
  check('with nothing below, its fallback once', nested({ default: [{ color: '[[color|default:red]] C' }] }), {
    type: 'tile',
    name: 'red C',
  });
  check(
    'a card value reading its own name, once',
    nested({ default: [{ color: 'D' }] }, undefined, { variables: [{ color: '[[color]] (card)' }] }),
    { type: 'tile', name: 'D (card)' },
  );
  check(
    'a mapping read by its dotted name, once',
    nested({ default: [{ room: { light: '[[room.light]] L' } }] }, { room: { light: 'la' } }, {}, '[[room.light]]'),
    { type: 'tile', name: 'la L' },
  );
  check(
    'a list with no self-read hands down as before, with no fallbacks',
    handDownParts([{ a: 1 }], { default: [{ b: '[[a]]' }] }),
    { entries: [{ a: 1 }, { b: '[[a]]' }], fallbacks: [] },
  );
}

/* ------------------------------------- an entry of a mapping reading another entry (#658) */

{
  const { withInheritedValues, diagnoseInstance } = require('../.test-build/variables.js');
  const { checkDashboard } = require('../.test-build/templates.js');
  const { checkUnreadVariables } = require('../.test-build/unread.js');
  const { runTemplate } = require('../.test-build/try-template.js');
  const CARD = 'custom:decluttering-card-plus';

  const m = { bg: 'yellow', fg: '[[m.bg]]', other: '[[m.fg]]' };
  const content = { all: '[[m]]', fg: '[[m.fg]]' };
  const filled = { all: { bg: 'yellow', fg: 'yellow', other: 'yellow' }, fg: 'yellow' };
  const places = {
    'default:': [lovelace({ default: [{ m }] })],
    'a declaration': [lovelace({ variables: [{ name: 'm', default: m }] })],
    'let:': [lovelace({ let: [{ m }] })],
    'a card variable': [lovelace({}), [{ m }]],
  };
  for (const [place, [dashboard, variables]] of Object.entries(places)) {
    check(`658: a sibling entry is read, in ${place}`, build(dashboard, variables, content), filled);
    check(`658: with nothing said, in ${place}`, said, []);
  }

  const one = (upper, lower, read = { v: '[[m]]' }, template = {}) =>
    build(lovelace({ default: [{ m: upper }], ...template }, lower && { m: lower }), undefined, read);

  check(
    '658: through steps, and down a chain',
    one({ a: 'x', b: '[[m.a|upper]]', c: '[[m.b]]1', d: '[[m.c]]2' }, undefined, { v: '[[m]]', d: '[[m.d]]' }),
    { v: { a: 'x', b: 'X', c: 'X1', d: 'X12' }, d: 'X12' },
  );
  const field = { name: 'm', selector: { object: { fields: { bg: { default: 'teal' }, fg: {} } } } };
  check(
    '658: a sibling only a field default gives',
    one({ fg: '[[m.bg]]' }, undefined, { v: '[[m]]', fg: '[[m.fg]]' }, { variables: [field] }),
    { v: { fg: 'teal', bg: 'teal' }, fg: 'teal' },
  );
  check('658: its own sibling beats a lower one', one({ bg: 'yellow', fg: '[[m.bg]]' }, { bg: 'blue' }), {
    v: { bg: 'yellow', fg: 'yellow' },
  });
  check('658: a sibling only the lower mapping has', one({ fg: '[[m.bg]]' }, { bg: 'blue' }), { v: { fg: 'blue' } });
  check(
    '658: the same entry reads below, a sibling reads this mapping',
    one({ on: '[[m.on]] bright', off: '[[m.on]]' }, { on: 'yellow' }, { v: '[[m]]', on: '[[m.on]]', off: '[[m.off]]' }),
    { v: { on: 'yellow bright', off: 'yellow bright' }, on: 'yellow bright', off: 'yellow bright' },
  );
  check('658: no warnings from any of them', said, []);
  check(
    '658: merge: over a lower mapping with a sibling read',
    build(
      lovelace({ default: [{ m: '[[m|merge:extra]]' }, { extra: { x: 1 } }] }, { m: { bg: 'yellow', fg: '[[m.bg]]' } }),
      undefined,
      { v: '[[m]]' },
    ),
    { v: { bg: 'yellow', fg: 'yellow', x: 1 } },
  );
  check('658: merge: says nothing', said, []);
  check(
    '658: a key that is a placeholder',
    build(lovelace({ default: [{ m: { bg: 'yellow', fg: '[[m.[[which]]]]' } }, { which: 'bg' }] }), undefined, content),
    { all: { bg: 'yellow', fg: 'yellow' }, fg: 'yellow' },
  );
  check(
    '658: names that start the same are not confused',
    one({ on: 'yes', on_color: '[[m.on]]' }, { on: 'no', on_color: 'red' }),
    { v: { on: 'yes', on_color: 'yes' } },
  );
  check('658: in a nested mapping', one({ a: { x: 'deep', y: '[[m.a.x]]' } }, { a: { x: 'low' } }), {
    v: { a: { x: 'deep', y: 'deep' } },
  });
  check(
    '658: an entry reading a dotted name of its own reads below',
    one({ a: { y: '[[m.a.x]]!', x: 'up' }, b: '[[m.b.c]]' }, { b: { c: 'low' } }),
    {
      v: { a: { y: 'up!', x: 'up' }, b: 'low' },
    },
  );
  check(
    '658: the chosen entry and its own name are one value, its suffix added once',
    one({ active_choice: 'a', a: '[[m.a]] s' }, { a: 'base' }, { chosen: '[[m.chosen]]', a: '[[m.a]]', v: '[[m]]' }),
    { chosen: 'base s', a: 'base s', v: { active_choice: 'a', a: 'base s' } },
  );
  check('658: and nothing said', said, []);

  one({ a: '[[m.b]]', b: '[[m.a]]' });
  check('658: two siblings reading each other warn as any loop does', [gaveUp(), leaked()], [true, false]);

  const list = resolveVariables([{ m }], {});
  check('658: only sibling reads: the very same list back', withInheritedValues(list) === list, true);

  check(
    '658: handed down to a nested card filled in',
    runTemplate(
      {
        decluttering_templates: {
          inner: { card: { type: 'tile', name: '[[m.other]]', all: '[[m]]' } },
          outer: { default: [{ m }], card: { type: CARD, template: 'inner', inherit_variables: true } },
        },
      },
      { type: CARD, template: 'outer' },
      { states: {}, entities: {}, devices: {}, areas: {} },
    ).final,
    { type: 'tile', name: 'yellow', all: filled.all },
  );

  const dash = (template, variables) => ({
    decluttering_templates: { t: template },
    views: [{ cards: [{ type: CARD, template: 't', ...(variables ? { variables } : {}) }] }],
  });
  const plain = dash({ card: { type: 'tile', name: '[[m.fg]]', all: '[[m]]' }, default: [{ m }] });
  check(
    '658: the editor and the health card find nothing missing or unset',
    [diagnoseInstance(undefined, collectTemplates(plain, 0).t), checkDashboard(plain).unsetVariables],
    [{ missing: [], unused: [], required: [] }, []],
  );
  const reaching = dash({ card: { type: 'tile', name: '[[m.fg]]' }, let: [{ m: { fg: '[[m.bg]]' } }] }, [
    { m: { bg: 'pink' } },
  ]);
  check(
    '658: a let: mapping reading an entry only the card has: the card value is not unread',
    checkUnreadVariables(reaching, collectTemplates(reaching, 0)),
    [],
  );
  check(
    '658: and it is what the card shows',
    build(lovelace({ let: [{ m: { fg: '[[m.bg]]' } }] }), [{ m: { bg: 'pink' } }], { v: '[[m.fg]]' }),
    { v: 'pink' },
  );
}

console.warn = realWarn;
