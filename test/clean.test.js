/*
 * #524: a declaration's `clean:` runs on its value before the template reads it, with
 * `__this__` as the value as set. Run with `npm test`.
 */
const { check } = require('./check');
const deepReplace = require('../.test-build/deep-replace').default;
const { resolveVariables, variableValues, withCleanedValues } = require('../.test-build/variables');

const run = (variables, template, content, extras, hass) =>
  deepReplace(variables, template, content, 't', hass, true, undefined, 0, undefined, undefined, false, extras);

const colours = {
  types: { colour_choice: { type: 'select', allowed: ['red', 'green', 'blue'], clean: '[[__this__|to_hex]]' } },
  variables: [
    { name: 'bg', type: 'colour_choice', default: 'red' },
    { name: 'fg', type: 'colour_choice', default: '[[bg]]' },
  ],
};

check('a type carries clean: to the variables that name it', run([{ bg: 'blue' }], colours, { c: '[[bg]]' }), {
  c: '#0000ff',
});
check('a default is cleaned too', run([], colours, { c: '[[bg]]' }), { c: '#ff0000' });
check('a placeholder after it reads the cleaned value', run([{ bg: 'green' }], colours, { c: '[[bg|upper]]' }), {
  c: '#008000',
});
check(
  'a default that reads another cleaned variable is cleaned once more without harm',
  run([{ bg: 'blue' }], colours, { c: '[[fg]]' }),
  { c: '#0000ff' },
);
check('inside text', run([{ bg: 'blue' }], colours, { c: 'colour: [[bg]];' }), { c: 'colour: #0000ff;' });

const plain = { variables: [{ name: 'x', clean: '[[__this__|upper]]' }] };
check(
  'a variable nothing sets stays unset, as it is without clean:',
  run([], plain, { c: '[[x?]]' }),
  run([], { variables: [{ name: 'x' }] }, { c: '[[x?]]' }),
);
check('the value as set, filled first', run([{ x: '[[y]]' }, { y: 'abc' }], plain, { c: '[[x]]' }), { c: 'ABC' });
check('a blank clean: is no clean:', run([{ x: 'abc' }], { variables: [{ name: 'x', clean: ' ' }] }, { c: '[[x]]' }), {
  c: 'abc',
});

const mapped = { variables: [{ name: 'o', clean: '[[__this__.a]]' }] };
check(
  'dotted names of the value as set read through __this__',
  run([{ o: { a: 'in', b: 2 } }], mapped, { c: '[[o]]' }),
  {
    c: 'in',
  },
);
check(
  'a dotted name of the variable reads the cleaned value, not the one as set',
  run([{ o: { a: 1 } }], { variables: [{ name: 'o', clean: '[[__this__|json]]' }] }, { c: '[[o.a?]]' }),
  run([{ o: '{"a":1}' }], { variables: [{ name: 'o' }] }, { c: '[[o.a?]]' }),
);

// The issue's own list example: an item template repeated over the value, keeping enabled ones.
const detections = {
  variables: [{ name: 'dets', clean: '[[det_row|repeat:__this__|if:enabled]]' }],
};
const itemTemplates = {
  det_row: {
    defaults: { enabled: '[[entity|exists]]' },
    item: { type: '[[type]]', entity: '[[entity]]' },
  },
};
check(
  'repeat:__this__ builds the list from the value as set',
  run(
    [{ dets: [{ type: 'person', entity: 'sensor.a' }, { type: 'car' }] }],
    detections,
    { cards: '[[dets]]' },
    { itemTemplates },
    { states: { 'sensor.a': { entity_id: 'sensor.a', state: 'on', attributes: {} } } },
  ),
  { cards: [{ type: 'person', entity: 'sensor.a' }] },
);

// And a function template as the step.
const engine = { variables: [{ name: 'live', clean: '[[__this__|engine_name]]' }] };
const functions = { engine_name: { function: 'engine_[[value|lower]]' } };
check(
  'a function template as the cleaning step',
  run([{ live: 'Go2RTC' }], engine, { p: '[[live]]' }, { itemTemplates: functions }),
  { p: 'engine_go2rtc' },
);

check(
  'the editor and its checks still read the value as set',
  variableValues(resolveVariables([{ bg: 'blue' }], colours)).bg,
  'blue',
);
check('a name like __this__x is left alone', withCleanedValues([{ x: 1 }], [{ name: 'x', clean: '[[__this__x]]' }]), [
  { x: '[[__this__x]]' },
  { __clean_x: 1 },
]);

check(
  '__this__ outside a placeholder is text, and one inside still reads the value',
  ['__this__ W', '__this__: [[__this__|upper]]', '[[[ return "__this__ [[__this__]]" ]]]', '[[ __this__'].map(
    (clean) => run([{ x: 'a' }], { variables: [{ name: 'x', clean }] }, { c: '[[x]]' }).c,
  ),
  ['__this__ W', '__this__: A', '[[[ return "__this__ a" ]]]', '[[ __this__'],
);
check(
  '__this__ is read wherever a placeholder can name a variable',
  ['[[nope|or:__this__]]', '[[[__this__]]]', '[[__this__?]]', '[[t_[[__this__]]]]', '[[__this__|if:__this__=a]]'].map(
    (clean) => run([{ x: 'a' }, { t_a: 'T' }], { variables: [{ name: 'x', clean }] }, { c: '[[x]]' }).c,
  ),
  ['a', '[a]', 'a', 'T', 'a'],
);

const said = [];
const warn = console.warn;
console.warn = (message) => said.push(String(message));
deepReplace([{ x: 'a' }], { variables: [{ name: 'x', clean: '[[__this__|no_such_step]]' }] }, { c: '[[x]]' }, 't');
console.warn = warn;
check(
  'a warning names __this__, not the hidden name',
  said.some((m) => m.includes('[[__this__|no_such_step]]')) && !said.some((m) => m.includes('__clean_')),
  true,
);
