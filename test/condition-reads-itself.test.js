/*
 * #525: an `if:` inside a variable's own value that reads that same variable never holds,
 * because the variable has nothing but that value's own unfilled text while it is worked out.
 * Template lint and the card editor say so. Run with `npm test`.
 */
const { check } = require('./check');
const deepReplace = require('../.test-build/deep-replace').default;
const { lintTemplate, conditionsReadingThemselves } = require('../.test-build/lint.js');

const run = (variables, template, content) =>
  deepReplace(variables, template, content, 't', undefined, true, undefined, 0, undefined, undefined, false);

/* What the warning is about: the build, as the reporter met it. */

const pick = { variables: [{ name: 'menu_bg_color_pick', default: 'red' }] };
check(
  'the build: if: on the variable being set never holds, whatever the pick',
  [
    run([{ menu_bg_color: '[[menu_bg_color_pick|if:menu_bg_color|upper?]]' }], pick, { c: '[[menu_bg_color?]]' }),
    run([{ menu_bg_color: '[[menu_bg_color_pick|if:menu_bg_color_pick|upper?]]' }], pick, { c: '[[menu_bg_color?]]' }),
  ],
  [{}, { c: 'RED' }],
);
check(
  'the build: if:! on it always holds',
  run([{ x: '[[y|if:!x|default:fallback]]' }, { y: 'set' }], {}, { c: '[[x]]' }),
  { c: 'fallback' },
);

/* The check itself. */

const find = (entries) => conditionsReadingThemselves(entries).map((e) => `${e.name} ${e.step} ${e.placeholder}`);

check("the reporter's typo is found", find([{ menu_bg_color: '[[menu_bg_color_pick|if:menu_bg_color|to_hex?]]' }]), [
  'menu_bg_color if:menu_bg_color [[menu_bg_color_pick|if:menu_bg_color|to_hex?]]',
]);
check(
  'if:!, unless: and if:name=text are found too',
  find([{ a: '[[b|if:!a]]' }, { c: '[[d|unless:c]]' }, { e: '[[f|if:e=on]]' }]),
  ['a if:!a [[b|if:!a]]', 'c unless:c [[d|unless:c]]', 'e if:e=on [[f|if:e=on]]'],
);
check(
  'the intended spelling, another variable, a dotted key and an escaped placeholder say nothing',
  find([
    { menu_bg_color: '[[menu_bg_color_pick|if:menu_bg_color_pick|to_hex?]]' },
    { a: '[[b|if:c]]' },
    { room: '[[x|if:room.light]]' },
    { a: '[[!b|if:a]]' },
  ]),
  [],
);
check(
  'a condition after with: or repeat: reads the copy, not the variable',
  find([{ rows: '[[row|repeat:lights|if:rows]]' }, { one: '[[row|with:x=1|if:one]]' }]),
  [],
);
check(
  'inside a mapping, a list and text, and through a lookup',
  find([{ m: { k: ['text [[v|if:m]] more'] } }, { n: '[[colours.[[level|if:n]]]]' }]),
  ['m if:m [[v|if:m]]', 'n if:n [[level|if:n]]'],
);
check('values that are not text say nothing', find([{ a: 3 }, { b: null }, { c: true }]), []);

/* Where template lint finds it. */

const lint = (template) =>
  lintTemplate(template)
    .filter((f) => f.key === 'lint.condition_reads_itself')
    .map((f) => `${JSON.stringify(f.params)} @${f.path}`);

check(
  'in let:, in default: and in a declaration default',
  lint({
    variables: [{ name: 'pick' }, { name: 'shade', default: '[[pick|if:shade]]' }],
    let: [{ colour: '[[pick|if:colour|to_hex?]]' }],
    default: [{ label: '[[pick|unless:label]]' }],
    card: { type: 'tile', color: '[[colour]] [[shade]] [[label]]' },
  }),
  [
    '{"name":"colour","placeholder":"[[pick|if:colour|to_hex?]]","step":"if:colour"} @let.colour',
    '{"name":"label","placeholder":"[[pick|unless:label]]","step":"unless:label"} @default.label',
    '{"name":"shade","placeholder":"[[pick|if:shade]]","step":"if:shade"} @variables[1].default',
  ],
);
check(
  'the same condition in the card says nothing: there the variable is already worked out',
  lint({ variables: [{ name: 'pick' }, { name: 'colour' }], card: { type: 'tile', color: '[[pick|if:colour]]' } }),
  [],
);
check(
  'it is a warning',
  lintTemplate({ let: [{ a: '[[b|if:a]]' }], card: { type: 'tile', name: '[[a]]' } }).find(
    (f) => f.key === 'lint.condition_reads_itself',
  )?.level,
  'warning',
);
