/*
 * The card editor's templates keep their identity when they are collected again with the same
 * content (#646), so what was built from them is not built again. Run with `npm test`.
 */
const { check } = require('./check.js');
const { keepSameTemplates, sameContent } = require('../.test-build/card-editor/same-templates.js');
const {
  collectTemplates,
  collectAllTemplates,
  itemTemplatesOf,
  setLibraryForTest,
} = require('../.test-build/templates.js');
const { VIEW_VALUES, OUTER_LET } = require('../.test-build/variables.js');

const make = () => ({
  a: { default: [{ x: 1 }], card: { type: 't', list: [1, { y: 2 }] }, [VIEW_VALUES]: [{ room: 'hall' }] },
  b: { card: { type: 'u' }, [OUTER_LET]: [{ from: 'view_let', values: [{ v: 1 }] }] },
});
const before = make();

check('the same content is the collection it was', keepSameTemplates(before, make()) === before, true);
check('nothing before gives the new one', Object.keys(keepSameTemplates(undefined, before)), ['a', 'b']);
{
  const next = make();
  next.a.card.list[1].y = 3;
  const kept = keepSameTemplates(before, next);
  check('a changed plain key gives the new template', kept.a === next.a, true);
  check('and keeps the one beside it', kept.b === before.b, true);
  check('in a new collection', kept === before, false);
}
{
  const next = make();
  next.a[VIEW_VALUES] = [{ room: 'kitchen' }];
  next.b[OUTER_LET][0].values[0].v = 2;
  const kept = keepSameTemplates(before, next);
  check('a changed symbol-keyed value is seen', [kept.a === next.a, kept.b === next.b], [true, true]);
}
{
  const next = make();
  delete next.b[OUTER_LET];
  check('and one taken away', keepSameTemplates(before, next).b === next.b, true);
}
{
  const next = { ...make(), c: { card: 1 } };
  const kept = keepSameTemplates(before, next);
  check('an added name is there', [Object.keys(kept), kept.a === before.a], [['a', 'b', 'c'], true]);
  const { a } = make();
  const fewer = keepSameTemplates(before, { a });
  check('a removed name is gone', [Object.keys(fewer), fewer.a === before.a], [['a'], true]);
  const { b } = make();
  check('another order is another collection', Object.keys(keepSameTemplates(before, { b, a })), ['b', 'a']);
  const named = keepSameTemplates(before, { a, constructor: { card: 1 } });
  check('a template called constructor is a template', named.constructor, { card: 1 });
}
{
  const ring = () => {
    const node = { name: 'n', list: [] };
    node.list.push(node);
    return node;
  };
  check('a value that holds itself is compared', sameContent(ring(), ring()), true);
  const other = ring();
  other.name = 'm';
  check('and told apart', sameContent(ring(), other), false);
  // Forty levels of one block used twice: 2^40 places, forty blocks.
  const shared = (last) => {
    let node = last;
    for (let i = 0; i < 40; i += 1) node = { l: node, r: node };
    return node;
  };
  check('a block shared by many places is looked at once', sameContent(shared(1), shared(1)), true);
  check('key order counts', sameContent({ a: 1, b: 2 }, { b: 2, a: 1 }), false);
  check('a list is not a mapping', sameContent([], {}), false);
  check('undefined is not absent', sameContent({ a: undefined }, {}), false);
  check('an object that is not config is only itself', sameContent({ d: new Date(1) }, { d: new Date(2) }), false);
}

// The two ways of collecting, with the real functions: the same content when nothing is borrowed.
const rich = {
  decluttering_defaults: [{ shared: 1 }],
  decluttering_let: [{ dl: '[[shared]]' }],
  decluttering_variables: [{ name: 'colour', default: 'red' }],
  decluttering_types: { tone: { allowed: ['a', 'b'] } },
  decluttering_template_defaults: { child: { size: 3 } },
  decluttering_templates: {
    base: { default: [{ size: 1 }], card: { type: 'x' } },
    child: { extends: 'base', variables: [{ name: 'kind', type: 'tone' }], defaults: { more: 2 } },
    mapped: { variables: { colour: 'blue' }, card: { type: 'y' } },
    row: { item: { a: '[[b]]' } },
  },
  views: [
    { decluttering_defaults: [{ room: 'hall' }], decluttering_let: [{ vl: 1 }], sections: [{ cards: [] }] },
    { cards: [] },
  ],
};
const plainDashboard = { decluttering_templates: { t: { card: { type: 'x' } } }, views: [{ cards: [] }] };
// No library dashboard, as on most installs.
const hass = {
  callWS: async () => {
    throw Object.assign(new Error('none'), { code: 'config_not_found' });
  },
};

(async () => {
  for (const [what, ll] of Object.entries({ plain: plainDashboard, rich })) {
    for (const [view, section] of [
      [0, undefined],
      [0, 0],
      [1, undefined],
    ]) {
      const own = collectTemplates(ll, view, undefined, section);
      const all = await collectAllTemplates(hass, ll, view, undefined, section);
      check(`${what} view ${view}: nothing borrowed keeps every template`, keepSameTemplates(own, all) === own, true);
    }
  }
  const items = itemTemplatesOf(rich);
  const own = collectTemplates(rich, 0);
  setLibraryForTest({
    decluttering_defaults: [{ size: 9 }],
    decluttering_templates: { lent: { item: 'z' } },
    views: [],
  });
  const withLibrary = keepSameTemplates(own, collectTemplates(rich, 0));
  check('a library default reaches the templates', withLibrary.mapped === own.mapped, false);
  const itemsNow = keepSameTemplates(items, itemTemplatesOf(rich));
  check(
    'a lent item template is seen, the others kept',
    [itemsNow.lent, itemsNow.row === items.row],
    [{ item: 'z' }, true],
  );
  setLibraryForTest(null);
  check('and gone again they are as before', Object.keys(keepSameTemplates(items, itemTemplatesOf(rich))), ['row']);
})();
