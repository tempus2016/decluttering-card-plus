/*
 * A `repeat:` whose copies lead back to it nested nine times deeper at every level, and the
 * card died with "Maximum call stack size exceeded" instead of saying what was wrong.
 * Run with `npm test`.
 */
const { check } = require('./check');
const deepReplace = require('../.test-build/deep-replace').default;

console.warn = () => {};

const build = (variables, content, itemTemplates) => {
  const warnings = [];
  const built = deepReplace(
    variables,
    {},
    content,
    't',
    undefined,
    new Set(),
    undefined,
    0,
    undefined,
    undefined,
    false,
    {
      itemTemplates,
      onWarning: (message) => warnings.push(message),
    },
  );
  return { built, warnings };
};

for (const [what, item] of [
  ['a fallback', { a: { a: '[[e|or:c]]' } }],
  ['a mapping', { a: { a: '[[c]]' } }],
]) {
  const { built, warnings } = build(
    [{ c: { rows: '[[tile|repeat:list]]' } }, { list: ['x'] }],
    { rows: '[[tile|repeat:list]]', other: '[[list]]' },
    { tile: { item } },
  );
  check(`a repeat that leads back to itself by way of ${what} is left as written`, built, {
    rows: '[[tile|repeat:list]]',
    other: ['x'],
  });
  check(
    `and by way of ${what} the loop is named`,
    warnings.some((each) => each.includes('tile fills itself in without end (tile → tile)')),
    true,
  );
}

{
  // Two templates that lead to each other.
  const { built, warnings } = build(
    [{ list: ['x'] }],
    { rows: '[[one|repeat:list]]' },
    { one: { item: { a: ['[[two|repeat:list]]'] } }, two: { item: { b: ['[[one|repeat:list]]'] } } },
  );
  check('two that lead to each other still build', JSON.stringify(built).length < 100000, true);
  check(
    'and say so',
    warnings.some((each) => each.includes('without end')),
    true,
  );
}

{
  // A tree whose last branch says it has no children is no loop, though every copy above it holds the same placeholder.
  const grow = (leaf) => {
    let tree = leaf;
    for (let n = 1; n < 6; n += 1) tree = { n, children: [tree] };
    return build([{ tree: [tree] }], ['[[node|repeat:tree]]'], {
      node: { item: { n: '[[n]]', under: ['[[node|repeat:children]]'] } },
    });
  };
  let want = { n: 0, under: [] };
  for (let n = 1; n < 6; n += 1) want = { n, under: [want] };
  const { built, warnings } = grow({ n: 0, children: [] });
  check('a tree of copies is filled in to its end', built, [want]);
  check('and warns of nothing', warnings, []);

  // One that does not say so reads the children of the branch above, which never ends.
  const loops = grow({ n: 0 });
  check('a last branch with no children of its own leaves the placeholder', loops.built, [
    { n: 5, under: ['[[node|repeat:children]]'] },
  ]);
  check(
    'and is named as a loop',
    loops.warnings.some((each) => each.includes('node fills itself in without end')),
    true,
  );
}
