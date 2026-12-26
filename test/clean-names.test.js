/*
 * #662: a declaration's `clean:` (#524) reads the value as set through a hidden variable,
 * whose name must never be shown: the card, the debug report, the console tables and the
 * Try a placeholder box all say the `__this__` its author wrote. Run with `npm test`.
 */
const { check } = require('./check');
const deepReplace = require('../.test-build/deep-replace').default;
const {
  newTrace,
  variableRows,
  workOutRows,
  describeSection,
  itemTitle,
  itemValueRows,
} = require('../.test-build/trace');
const { formatReport, sectionTables } = require('../.test-build/report');
const { reportTree } = require('../.test-build/report-tree');
const { reportOutline } = require('../.test-build/report-outline');
const { tryScopes, tryInReport } = require('../.test-build/report-try');

const said = [];
console.warn = (message) => said.push(String(message));

const itemTemplates = { wrap: { item: { type: 'entity', entity: '[[p]]', on: '[[on]]' } } };

/** One card's build as `debug: report` keeps it: the trace, the worked-out rows and the built config. */
function build(variables, template, content, handedDown) {
  const extras = { itemTemplates };
  const run = (what, trace, onMissing, values) =>
    deepReplace(
      values ?? variables,
      values ? {} : template,
      what,
      't',
      undefined,
      true,
      onMissing,
      0,
      trace,
      undefined,
      false,
      extras,
    );
  const trace = newTrace();
  const built = run(content, trace);
  const section = {
    variables: workOutRows(variableRows(variables, template, handedDown), (what, quiet) => run(what, quiet)),
    trace,
    built,
    evaluate: (what, onMissing, values, traced) => run(what, traced, onMissing, values),
  };
  const reports = [{ label: '"t"', chain: [], ms: 1, sections: [section] }];
  const everything = [
    formatReport({ context: { version: '1' }, reports, built }).replace(/\\/g, ''),
    JSON.stringify(reportTree({ reports, neverBuilt: [], built })),
    JSON.stringify(reportOutline(reports)),
    JSON.stringify(describeSection(section)),
    JSON.stringify((trace.items ?? []).map((item) => [itemTitle(item), itemValueRows(item.trace)])),
    JSON.stringify(tryScopes(reports)),
  ].join('\n');
  return { built, section, reports, everything };
}

const picks = [{ p: 'light.a', on: 1 }, { p: 'light.b' }];
const using = (clean) => ({ variables: [{ name: 'picks', default: picks, clean }] });
const REFUSED = '[[wrap|with:__this__|as:p]]';
const content = { whole: '[[picks]]', text: 'x [[picks]] y' };

/* ---------------------------------------------------------------- the card */

check('a refused clean: is left standing as its author wrote it', build([], using(REFUSED), content).built, {
  whole: REFUSED,
  text: `x ${REFUSED} y`,
});
check(
  'a dotted read, a name in a step and one placeholder inside another',
  ['[[__this__.a|nope]]', '[[nothing|or:__this__|nope]]', '[[nothing.[[__this__|nope]]|nope]]'].map(
    (clean) => build([], using(clean), { c: '[[picks]]' }).built.c,
  ),
  ['[[__this__.a|nope]]', '[[nothing|or:__this__|nope]]', '[[nothing.[[__this__|nope]]|nope]]'],
);
check(
  'a body written in quotes',
  build([], using('[["[[p]] [[__this__]]"|repeat:__this__|nope]]'), { c: '[[picks]]' }).built,
  { c: '[["[[p]] [[__this__]]"|repeat:__this__|nope]]' },
);
check(
  'a variable name with a space, or a letter that is not ASCII',
  ['my var', 'größe'].map(
    (name) =>
      build([], { variables: [{ name, default: 'a', clean: '[[__this__|nope]]' }] }, { c: `[[${name}]]` }).built.c,
  ),
  ['[[__this__|nope]]', '[[__this__|nope]]'],
);
const plain = {
  a: 'see __clean_note here',
  b: '[[[ return x["__clean_note"][y[0]] ]]]',
  c: 'open [[ __clean_note',
  d: [['__clean_note']],
  e: '[[on]] __clean_note',
};
check('text outside a placeholder is left as written', build([{ on: 'yes' }], using(REFUSED), plain).built, {
  ...plain,
  e: 'yes __clean_note',
});
check(
  'the names nothing sets are handed on as __this__',
  (() => {
    const names = [];
    deepReplace([], using('[[wrap|repeat:__this__|nope]]'), { c: '[[picks]]' }, 't', undefined, true, (each) =>
      names.push(...each),
    );
    return names;
  })(),
  ['wrap|repeat:__this__|nope'],
);

/* -------------------------------------------------------------- the report */

for (const [what, clean] of [
  ['a refused clean:', REFUSED],
  ['a clean: that works', '[[__this__|count]]'],
  ['a repeat over __this__', '[[wrap|repeat:__this__]]'],
  ['a repeat that leaves entries out', '[[wrap|repeat:__this__|if:on]]'],
  ['a repeat over a key that is not there', '[[wrap|repeat:__this__.nope]]'],
  ['__this__ filled in as a body, its condition closed', '[[__this__|with:a=1|if:__this__=3]]'],
  ['__this__ filled in as a body', '[[__this__|with:a=1]]'],
  ['an option left out', '[[__this__.nope?]]'],
  ['a body written in quotes', '[["[[p]] [[__this__]]"|repeat:__this__|nope]]'],
]) {
  const { everything } = build([], using(clean), { list: ['[[picks]]'], text: 'x [[picks]] y' });
  check(`${what}: the hidden name is nowhere in the report`, everything.match(/.{0,60}__clean_.{0,40}/g), null);
  check(`${what}: __this__ is`, everything.includes('__this__'), true);
}

const refused = build([], using(REFUSED), content);
const tables = sectionTables(refused.reports[0], true)[0];
check('the steps to a refused clean: are still followed', Object.values(tables.variables[0]).slice(-2)[0], REFUSED);
check('a refused placeholder says which variable it is for', tables.placeholders.map(Object.values), [
  ['[[picks]]', REFUSED],
  [`${REFUSED} (picks)`, 'left as written: as: only works after a repeat:'],
]);
check(
  'a refused clean: handed down to a nested card is not shown there with the hidden name either',
  build([{ got: '[[wrap|with:__clean_picks|as:p]]' }], {}, { c: '[[got]]' }, ['got']).everything.includes('__clean_'),
  false,
);

// A named type gives the same clean: to both: each keeps its row, and says whose it is.
const typed = {
  types: { colour: { type: 'text', clean: '[[__this__|to_hex]]' } },
  variables: [
    { name: 'bg', type: 'colour', default: 'red' },
    { name: 'fg', type: 'colour', default: 'blue' },
  ],
};
const both = build([], typed, { a: '[[bg]]', b: '[[fg]]' });
const rows = (redacting) => sectionTables(both.reports[0], redacting)[0].placeholders.map(Object.values);
const wanted = [
  ['[[bg]]', '[[__this__|to_hex]]'],
  ['[[fg]]', '[[__this__|to_hex]]'],
  ['[[__this__|to_hex]] (bg)', '#ff0000'],
  ['[[__this__|to_hex]] (fg)', '#0000ff'],
];
check('two variables sharing a clean: both have their row', [rows(true), rows(false)], [wanted, wanted]);

/* ----------------------------------------------------------------- secrets */

const secret = build(
  [{ pin: '7k9' }, { door: { pin: '[[pin]]' } }],
  { variables: [{ name: 'pin', clean: '[[__this__|upper]]' }, { name: 'door' }] },
  { pin: '[[pin]]', door: '[[door]]' },
);
check('the short secret did reach the build', secret.built, { pin: '7K9', door: { pin: '7K9' } });
const secretText = [
  formatReport({ context: { version: '1' }, reports: secret.reports, built: secret.built }),
  JSON.stringify(reportTree({ reports: secret.reports, neverBuilt: [], built: secret.built })),
];
check(
  'a short secret with a clean: is nowhere in the redacted report',
  secretText.map((text) => /7k9/i.test(text)),
  [false, false],
);
check(
  'nor in the steps of a variable that reads it, which are still there',
  Object.values(sectionTables(secret.reports[0], true)[0].variables[1]).pop(),
  '[[pin]] → <redacted>; [[__this__|upper]] → <redacted>',
);

// A placeholder can reach a secret by a key of it, or through a step, and not only as its first name.
const reached = (variables, declared, what) =>
  sectionTables(build(variables, { variables: declared }, what).reports[0], true)[0];
check(
  'a short secret read by a key, by a step or under a clean: is redacted in its row',
  [
    [[{ pin: { a: '7k9' } }], [{ name: 'pin' }], { c: '[[pin.a]]' }],
    [[{ door: { pin: '7k9' } }], [{ name: 'door' }], { c: '[[door.pin]]' }],
    [[{ pin: '7k9' }], [{ name: 'pin' }], { c: '[[zz|or:pin]]' }],
    [[{ pin: { a: '7k9' } }], [{ name: 'pin', clean: '[[__this__.a]]' }], { c: '[[pin]]' }],
    [[{ pin: '7k9' }], [{ name: 'pin', clean: '[[zz|or:__this__]]' }], { c: '[[pin]]' }],
    [[{ 'pin.a': '7k9' }], [], { c: '[[pin.a]]' }],
  ].map((args) => {
    const table = reached(...args);
    return [/7k9/.test(JSON.stringify(table.placeholders)), JSON.stringify(table.placeholders).includes('<redacted>')];
  }),
  Array(6).fill([false, true]),
);
check(
  'nor in the steps, or the row of a variable set by its key',
  [
    reached([{ pin: { a: '7k9' } }, { got: '[[pin.a]]' }], [], { c: '[[got]]' }).variables.map((row) =>
      Object.values(row).pop(),
    ),
    /7k9/.test(JSON.stringify(reached([{ 'pin.a': '7k9' }], [], { c: 'x' }).variables)),
  ],
  [['', '[[pin.a]] → <redacted>'], false],
);
check(
  'one that reads no secret is still shown',
  reached([{ a: { b: 'x' } }, { spin: 'y' }], [], { c: '[[a.b]]', d: '[[zz|or:spin]]' }).placeholders.map((row) =>
    Object.values(row).pop(),
  ),
  ['x', 'y'],
);

/* ------------------------------------------------------- try a placeholder */

const scopes = tryScopes(refused.reports);
check('the box offers the variable and not the hidden name', scopes[0].offered, ['[[picks]]']);
check(
  'trying it gives the text its author wrote',
  tryInReport(scopes[0], '[[picks]]', refused.reports, true).whole.value,
  REFUSED,
);

check(
  'nor is the hidden name in any row or reason it gives (#662)',
  ['[[picks]]', 'x [[picks]]', '[[wrap|with:__clean_picks]]', '[[wrap|with:picks|as:p]]', '[[__clean_picks|nope]]'].map(
    (each) =>
      [true, false].some((redacting) =>
        JSON.stringify({ ...tryInReport(scopes[0], each, refused.reports, redacting), inText: '', whole: '' })
          .replace(/"written":"[^"]*"|"step":"[^"]*"/g, '')
          .includes('__clean_'),
      ),
  ),
  Array(5).fill(false),
);

check(
  'no warning says the hidden name',
  said.filter((message) => message.includes('__clean_')),
  [],
);
