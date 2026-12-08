/*
 * #510: a field declared `preview_on: leave` tells the edit dialog's preview about its value
 * only once the field is left, so typing a number a slow card rebuilds on does not rebuild it
 * per keystroke. These cover the decision: which edits wait and which go straight through.
 */
const { check } = require('./check');
const {
  onlyLeaveFieldsChanged,
  updatesOnLeave,
  previewDelay,
  heldChange,
} = require('../.test-build/card-editor/preview-on');

const declarations = [
  { name: 'weather_scale', type: 'number', preview_on: 'leave' },
  { name: 'offset', preview_on: 'leave' },
  { name: 'camera', type: 'entity' },
  { name: 'title', preview_on: 'typing' },
];
const card = (variables, more = {}) => ({
  type: 'custom:decluttering-card',
  template: 'camera_card',
  variables,
  ...more,
});
const before = card([{ camera: 'camera.front' }, { weather_scale: 1 }]);

check('updatesOnLeave: leave waits', updatesOnLeave({ preview_on: 'leave' }), true);
check('updatesOnLeave: typing does not', updatesOnLeave({ preview_on: 'typing' }), false);
check('updatesOnLeave: unset does not', updatesOnLeave({}), false);
check('updatesOnLeave: no declaration', updatesOnLeave(undefined), false);

check(
  'a leave field changing waits',
  onlyLeaveFieldsChanged(before, card([{ camera: 'camera.front' }, { weather_scale: 1.5 }]), declarations),
  true,
);
check(
  'a leave field set for the first time waits',
  onlyLeaveFieldsChanged(before, card([{ camera: 'camera.front' }, { weather_scale: 1 }, { offset: 4 }]), declarations),
  true,
);
check(
  'a leave field cleared waits',
  onlyLeaveFieldsChanged(before, card([{ camera: 'camera.front' }]), declarations),
  true,
);
check(
  'two leave fields changing together wait',
  onlyLeaveFieldsChanged(before, card([{ camera: 'camera.front' }, { weather_scale: 2 }, { offset: 1 }]), declarations),
  true,
);
check(
  'a field without preview_on goes straight through',
  onlyLeaveFieldsChanged(before, card([{ camera: 'camera.back' }, { weather_scale: 1 }]), declarations),
  false,
);
check(
  'preview_on: typing goes straight through',
  onlyLeaveFieldsChanged(
    before,
    card([{ camera: 'camera.front' }, { weather_scale: 1 }, { title: 'x' }]),
    declarations,
  ),
  false,
);
check(
  'a leave field with another field goes straight through',
  onlyLeaveFieldsChanged(before, card([{ camera: 'camera.back' }, { weather_scale: 3 }]), declarations),
  false,
);
check(
  'an undeclared variable goes straight through',
  onlyLeaveFieldsChanged(before, card([{ camera: 'camera.front' }, { weather_scale: 1 }, { extra: 1 }]), declarations),
  false,
);
check(
  'a layout change with a leave field goes straight through',
  onlyLeaveFieldsChanged(
    before,
    card([{ camera: 'camera.front' }, { weather_scale: 2 }], { columns: 2 }),
    declarations,
  ),
  false,
);
check(
  'a template change goes straight through',
  onlyLeaveFieldsChanged(
    before,
    { ...card([{ camera: 'camera.front' }, { weather_scale: 2 }]), template: 'other' },
    declarations,
  ),
  false,
);
check(
  'nothing changed sends as before',
  onlyLeaveFieldsChanged(before, card([...before.variables]), declarations),
  false,
);
check('no config yet sends', onlyLeaveFieldsChanged(undefined, before, declarations), false);
check(
  'mapping-form variables are read the same',
  onlyLeaveFieldsChanged(
    card({ camera: 'camera.front', weather_scale: 1 }),
    card([{ camera: 'camera.front' }, { weather_scale: 1.25 }]),
    declarations,
  ),
  true,
);

/*
 * #567: `preview_on: <ms>` holds a field's changes until it has gone that long without
 * another, for fields clicked rather than typed in - a multi-select's checkboxes, a dropdown,
 * a slider - where leaving the field happens on every pick.
 */
check('previewDelay: a whole number of ms', previewDelay({ preview_on: 800 }), 800);
check('previewDelay: the smallest', previewDelay({ preview_on: 1 }), 1);
check('previewDelay: the largest', previewDelay({ preview_on: 10000 }), 10000);
for (const bad of [0, -5, 1.5, 20000, '800', 'leave', 'typing', null, NaN, Infinity]) {
  check(`previewDelay: ${String(bad)} is not a delay`, previewDelay({ preview_on: bad }), undefined);
}
check('previewDelay: unset', previewDelay({}), undefined);
check('previewDelay: no declaration', previewDelay(undefined), undefined);
check('updatesOnLeave: a delay does not wait for leave', updatesOnLeave({ preview_on: 800 }), false);

const timed = [
  { name: 'rooms', type: 'select', preview_on: 800 },
  { name: 'zoom', type: 'number', preview_on: 1500 },
  { name: 'scale', preview_on: 'leave' },
  { name: 'title', preview_on: 'typing' },
  { name: 'bad', preview_on: 0 },
  { name: 'text', preview_on: '800' },
];
const start = card([{ rooms: ['a'] }, { zoom: 1 }, { scale: 1 }]);

check(
  'a delay field alone is held for its delay',
  heldChange(start, card([{ rooms: ['a', 'b'] }, { zoom: 1 }, { scale: 1 }]), timed),
  { mode: 'delay', delay: 800 },
);
check(
  'a leave field with a delay field is held until left',
  heldChange(start, card([{ rooms: ['a', 'b'] }, { zoom: 1 }, { scale: 2 }]), timed),
  { mode: 'leave' },
);
check(
  'a leave field alone is held until left',
  heldChange(start, card([{ rooms: ['a'] }, { zoom: 1 }, { scale: 2 }]), timed),
  { mode: 'leave' },
);
check(
  'a delay field with a typing field goes straight through',
  heldChange(start, card([{ rooms: ['b'] }, { zoom: 1 }, { scale: 1 }, { title: 'x' }]), timed),
  undefined,
);
check(
  'several delay fields wait for the longest',
  heldChange(start, card([{ rooms: ['b'] }, { zoom: 2 }, { scale: 1 }]), timed),
  { mode: 'delay', delay: 1500 },
);
check(
  'a delay of 0 goes straight through',
  heldChange(start, card([{ rooms: ['a'] }, { zoom: 1 }, { scale: 1 }, { bad: 'x' }]), timed),
  undefined,
);
check(
  'a delay written as text goes straight through',
  heldChange(start, card([{ rooms: ['a'] }, { zoom: 1 }, { scale: 1 }, { text: 'x' }]), timed),
  undefined,
);
check(
  'a delay field with a layout change goes straight through',
  heldChange(start, card([{ rooms: ['b'] }, { zoom: 1 }, { scale: 1 }], { columns: 2 }), timed),
  undefined,
);
check('no config yet is not held', heldChange(undefined, start, timed), undefined);
check(
  'onlyLeaveFieldsChanged still says no for a delay field',
  onlyLeaveFieldsChanged(start, card([{ rooms: ['b'] }, { zoom: 1 }, { scale: 1 }]), timed),
  false,
);
