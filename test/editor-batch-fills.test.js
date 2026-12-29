/*
 * #646: a big template's card editor took half a minute to open and locked up after each
 * edit, because every field's default, every value the checks judge and every name a
 * show_if reads was filled in by a build of its own - and each build sets up the whole
 * variable list first. They are now filled in together, one build for the lot, and each
 * must come out exactly as it did one at a time. Builds are counted by reads of a variable
 * entry, which every build makes and which is the same on every machine.
 * Run with `npm test`.
 */
const { check } = require('./check');
const {
  shownDefaults,
  filledDefault,
  filledDefaults,
  defaultFiller,
  fillAllowed,
  primeFills,
  withoutVariable,
} = require('../.test-build/card-editor/defaults');
const { SharedFills } = require('../.test-build/card-editor/shared-fills');
const { filledReader, shownIfReads, withInheritedValues } = require('../.test-build/variables');
const { budgetFor, budgetSpent } = require('../.test-build/deep-replace');

const itemTemplates = { label: { item: '[[room]] ([[floor]])' } };
const extras = { itemTemplates };
const template = {
  card: { type: 'tile', entity: '[[entity]]' },
  variables: [
    { name: 'room', default: 'kitchen' },
    { name: 'floor', default: 'ground' },
    { name: 'count', default: 3 },
    { name: 'title', default: '[[room]] lights' },
    { name: 'size', default: '[[count]]' },
    { name: 'entity', default: 'light.[[room]]' },
    { name: 'labelled', default: '[[label|with]]' },
    { name: 'nowhere', default: '[[missing_thing]]' },
    { name: 'part', default: '[[room]] and [[missing_thing]]' },
    { name: 'escaped', default: '[[!room]]' },
    { name: 'list', default: ['[[room]]', '[[floor]]'] },
  ],
};
const names = template.variables.map((each) => each.name);
const values = new Map(template.variables.map((each) => [each.name, each.default]));
const one = (name, variables = []) => filledDefault(values.get(name), variables, template, undefined, extras);

{
  const together = filledDefaults(values, [], template, undefined, extras);
  check(
    'filled together, each default comes out as it did filled on its own (#646)',
    names.map((name) => together.get(name).value),
    names.map((name) => one(name)),
  );
  check(
    'the ones that cannot be filled say so (#646)',
    names.filter((name) => together.get(name).unresolved),
    ['nowhere', 'part', 'escaped'],
  );
  check('a number stays a number (#646)', together.get('size').value, 3);
}

check(
  'shownDefaults shows what it showed one at a time (#646)',
  Object.fromEntries(shownDefaults(names, [{ room: 'hall' }], template, undefined, extras)),
  Object.fromEntries(
    names
      .map((name) => [name, one(name, [{ room: 'hall' }])])
      .filter(([name]) => name !== 'room')
      .concat([['room', 'hall']])
      .filter(([, value]) => value !== undefined && value !== ''),
  ),
);

// Every build reads each of the card's variables at least once: counted, it says how many builds there were.
let reads = 0;
const counted = () => {
  const entry = {};
  Object.defineProperty(entry, 'floor', {
    enumerable: true,
    get: () => {
      reads += 1;
      return 'upstairs';
    },
  });
  return [entry];
};
const buildsFor = (asked) => {
  const variables = counted();
  reads = 0;
  shownDefaults(asked, variables, template, undefined, extras);
  return reads;
};
{
  const once = buildsFor(['title']);
  // No with: here: a nested build reads the variables again, which is a build of its own either way.
  const many = buildsFor(['title', 'entity', 'nowhere', 'list', 'size', 'part']);
  check('six computed defaults cost about one build, not six (#646)', many < 2 * once, true);
}

{
  // A card that sets a name: that one is filled without its own line, as before.
  const variables = [{ room: 'hall' }, { title: 'mine' }];
  const fill = defaultFiller(values, variables, template, undefined, extras);
  check(
    'defaultFiller fills each value as filledDefault without its own line (#646)',
    names.map((name) => fill(values.get(name), name)),
    names.map((name) => {
      const without = variables.filter((entry) => !(name in entry));
      return filledDefault(values.get(name), without.length ? without : undefined, template, undefined, extras);
    }),
  );
  check(
    'a value other than the one it was asked about is filled on its own (#646)',
    fill('[[floor]] up', 'title'),
    'ground up',
  );
}

{
  const budget = budgetFor({ value: { s0: '[[room]]' } });
  check('a fresh budget is not spent (#646)', budgetSpent(budget), false);
  check('one with no room left is (#646)', budgetSpent({ left: 0, fills: 0 }), true);
  check('one with every fill used is (#646)', budgetSpent({ left: 100, fills: 2000 }), true);
}

{
  const written = { a: '[[x]]', b: '[[y]]', c: 'plain', d: '[[z]]' };
  const filledAs = { '[[a]]': 'one', '[[b]]': 2, '[[d]]': '[[d]]' };
  let single = 0;
  let batches = 0;
  const read = filledReader(
    written,
    (content) => {
      single += 1;
      return filledAs[content];
    },
    (contents) => {
      batches += 1;
      return contents.map((content) => filledAs[content]);
    },
  );
  read.prime(['a', 'b', 'c', 'd', 'a']);
  check('primed, the reader gives what reading one at a time gives (#646)', ['a', 'b', 'c', 'd'].map(read), [
    'one',
    2,
    'plain',
    '[[z]]',
  ]);
  check('primed names were filled in one batch and none alone (#646)', [batches, single], [1, 0]);

  let lazy = 0;
  const failing = filledReader(
    written,
    (content) => {
      lazy += 1;
      return filledAs[content];
    },
    () => undefined,
  );
  failing.prime(['a', 'b']);
  check(
    'a batch that gives nothing leaves each to be filled when read (#646)',
    [failing('a'), failing('b'), lazy],
    ['one', 2, 2],
  );
}

check(
  'shownIfReads finds the names show_if and hide_if read, groups too (#646)',
  [
    ...shownIfReads(
      [
        { name: 'f', show_if: ['camera', 'mode=away'], hide_if: '!enabled' },
        { name: 'g', group: 'G' },
      ],
      {},
      { G: { show_if: 'show_group' } },
    ),
  ].sort(),
  ['camera', 'enabled', 'mode', 'show_group'],
);

{
  // Cached per entry: the same entries handed down give the same answer, and a new one is read afresh.
  const self = { title: '[[title]] and more' };
  const plainEntry = { room: 'x' };
  const first = withInheritedValues([self, plainEntry, { title: 'base' }]);
  const again = withInheritedValues([self, plainEntry, { title: 'base' }]);
  check('a self-read is handed down the same way twice (#646)', again, first);
  check('the self-read reads the value below it (#646)', first.length, 4);
  check('a list with no self-read comes back as it was (#646)', withInheritedValues([plainEntry]).length, 1);
}

/*
 * Round three: the defaults, the Resets, the checks and the `allowed:` lists still asked with a
 * build or more each after every edit. What the first of them works out is now there for the rest.
 */
{
  const choosing = {
    ...template,
    variables: [
      ...template.variables,
      { name: 'pick', allowed: '[[list]]' },
      { name: 'none_yet', allowed: '[[missing_thing]]' },
      { name: 'one_only', default: '[[room]]', allowed: '[[room]]' },
      { name: 'dropped', allowed: ['[[missing_thing?]]', '[[floor]]'] },
      { name: 'made', allowed: '[[label|with]]' },
    ],
  };
  const all = choosing.variables;
  for (const variables of [undefined, [{ room: 'hall' }], [{ room: 'hall' }, { title: 'mine' }, { one_only: 'x' }]]) {
    const shared = { ...extras, fills: new SharedFills() };
    primeFills(all, variables, choosing, {}, undefined, shared);
    const said = `with ${JSON.stringify(variables ?? null)} (#646)`;
    const allNames = all.map((each) => each.name);
    const sorted = (map) => [...map].sort(([a], [b]) => (a < b ? -1 : 1));
    check(
      `shared, the shown defaults are what they were ${said}`,
      sorted(shownDefaults(allNames, variables, choosing, undefined, shared)),
      sorted(shownDefaults(allNames, variables, choosing, undefined, extras)),
    );
    check(
      `shared, each default filled in alone is what it was ${said}`,
      all.map((each) =>
        filledDefault(each.default, withoutVariable(variables, each.name), choosing, undefined, shared),
      ),
      all.map((each) =>
        filledDefault(each.default, withoutVariable(variables, each.name), choosing, undefined, extras),
      ),
    );
    check(
      `shared, each allowed: list and whether it gave up is what it was ${said}`,
      all.map((each) => fillAllowed(each, withoutVariable(variables, each.name), choosing, undefined, shared)),
      all.map((each) => fillAllowed(each, withoutVariable(variables, each.name), choosing, undefined, extras)),
    );
  }
}

{
  // Every value here has something to fill it, so nothing needs asking a second time.
  const plain = {
    card: { type: 'tile' },
    variables: [
      { name: 'floor', default: 'ground' },
      { name: 'title', default: '[[floor]] lights' },
      { name: 'pick', default: '[[floor]]', allowed: ['[[floor]]', 'attic'] },
      { name: 'zone', allowed: ['[[title]]', '[[floor]]'] },
    ],
  };
  const plainNames = plain.variables.map((each) => each.name);
  const variables = counted();
  const shared = { ...extras, fills: new SharedFills() };
  primeFills(plain.variables, variables, plain, {}, undefined, shared);
  let missed = 0;
  const get = shared.fills.get.bind(shared.fills);
  shared.fills.get = (...asked) => {
    const found = get(...asked);
    if (!found?.sure) missed += 1;
    return found;
  };
  shownDefaults(plainNames, variables, plain, undefined, shared);
  for (const each of plain.variables) {
    filledDefault(each.default, variables, plain, undefined, shared);
    fillAllowed(each, variables, plain, undefined, shared);
  }
  check('once filled in together, nothing asks for a build of its own (#646)', missed, 0);
}

{
  const fills = new SharedFills();
  fills.set([{ a: 1 }], '"[[x]]"', { value: 'one', unresolved: false, sure: true });
  check('a fill is not given for other variables (#646)', fills.get([{ a: 2 }], '"[[x]]"'), undefined);
  fills.set([{ a: 1 }], '"[[x]]"', { value: 'guess', unresolved: false, sure: false });
  check('nor replaced by one less sure (#646)', fills.get([{ a: 1 }], '"[[x]]"').value, 'one');
}
