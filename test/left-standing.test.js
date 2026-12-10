/*
 * A card built quietly before the library dashboard is read builds again when that build
 * left anything standing - a refused placeholder or a function that gave nothing as much
 * as an unset one - so its warnings reach the console and `debug: report`.
 * Run with `npm test`.
 */
const { check } = require('./check.js');
const { leftStanding } = require('../.test-build/build.js');

check('a built card with nothing left is fine', leftStanding({ type: 'markdown', content: 'hall' }), false);
check(
  'a placeholder a function gave nothing for counts',
  leftStanding({ type: 'markdown', content: 'x [[v|uses_unset]]' }),
  true,
);
check('one deep in a list counts', leftStanding({ type: 'entities', entities: [{ name: '[[a]]' }] }), true);
check('nothing built counts as nothing left', [leftStanding(undefined), leftStanding(null)], [false, false]);
const loop = {};
loop.self = loop;
check('something that cannot be written out counts as nothing left', leftStanding(loop), false);
