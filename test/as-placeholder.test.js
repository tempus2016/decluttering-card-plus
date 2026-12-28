/*
 * Unit tests for asPlaceholder in src/placeholders.ts (#667): what is typed into a placeholder
 * box may leave its brackets out, and text that only holds a placeholder stays text.
 */
const { asPlaceholder, plainNames } = require('../.test-build/placeholders.js');
const { splitPlaceholder } = require('../.test-build/playground.js');

const { check } = require('./check');

const names = plainNames(['[[my_map]]', '[[cam]]', '[[room|title]]', '[[room.name]]', '[[größe]]', 'cam [[x]]']);

check('the names are the offered placeholders that are one name on its own', names, ['my_map', 'cam', 'größe']);

for (const [name, typed, expected] of [
  ['nothing stays nothing', '', ''],
  ['and so do spaces alone', '   ', ''],
  ['a bare name is wrapped', 'cam', '[[cam]]'],
  ['known or not', 'nope', '[[nope]]'],
  ['spaces around it dropped', '  cam ', '[[cam]]'],
  ['a key of one', 'room.name', '[[room.name]]'],
  ['a chain of steps, spaces in it kept', 'cam|default:My name', '[[cam|default:My name]]'],
  ['one with its brackets is left alone', '[[cam]]', '[[cam]]'],
  ['one with text after it too', '[[cam]] is on', '[[cam]] is on'],
  ['text around a placeholder is left alone', 'is [[x]]', 'is [[x]]'],
  ['its spaces included', ' is [[x]] ', ' is [[x]] '],
  ['a step that reads a placeholder, on a name nothing sets', 'nope|default:[[x]]', '[[nope|default:[[x]]]]'],
  ['a key read from a placeholder, on a variable', 'my_map.[[key]]', '[[my_map.[[key]]]]'],
  ['further down it too', 'my_map.a.[[key]]|upper', '[[my_map.a.[[key]]|upper]]'],
  ['the same on something that is no variable is text', 'sensor.[[room]]', 'sensor.[[room]]'],
  ['a name straight against a placeholder is text', 'cam[[x]]', 'cam[[x]]'],
  ['brackets that do not balance are left alone', 'cam|default:[[x', 'cam|default:[[x'],
  ['nor in the wrong order', 'cam|a]]b[[', 'cam|a]]b[['],
  ['closing brackets alone', 'cam]]', 'cam]]'],
  ['letters of any alphabet make a name', 'größe.[[key]]', '[[größe.[[key]]]]'],
]) {
  check(name, asPlaceholder(typed, names), expected);
}

check(
  'what was wrapped is one placeholder, taken apart at its own pipes',
  splitPlaceholder(asPlaceholder('nope|default:[[x|upper]]', [])),
  { name: 'nope', steps: ['default:[[x|upper]]'], optional: false },
);
