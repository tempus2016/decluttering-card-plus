/*
 * A value worked out inside a build is worked out once for the whole build (#646): two values
 * reading the same third value used to work it out once each, and every layer of such values
 * doubled that again, which took a card with a few hundred variables five to ten seconds.
 * Counted by reads of hass.states, the same on every machine. The rest pins what must not
 * change with it: a copy's own answers, loops, limits, warnings, `log` lines. The expected
 * values were taken from the build before the change. Run with `npm test`.
 */
const { check } = require('./check.js');
const deepReplace = require('../.test-build/deep-replace.js').default;
const { newTrace } = require('../.test-build/trace.js');

// One build, with everything it gives and says.
const LEVELS = ['debug', 'info', 'warn', 'error', 'log'];
function build(content, defaults, options = {}) {
  const { itemTemplates = {}, hass = { states: {} }, traced = false, quiet = new Set(), budget, shield } = options;
  const real = Object.fromEntries(LEVELS.map((level) => [level, console[level]]));
  const lines = [];
  for (const level of LEVELS) {
    console[level] = (...args) =>
      lines.push(
        args
          .map(String)
          .join(' ')
          .replace(/\d\d:\d\d:\d\d\.\d+/, 'TIME'),
      );
  }
  const trace = traced ? { ...newTrace(), logAs: '"t"' } : undefined;
  try {
    const out = deepReplace(
      options.variables ?? [],
      { default: defaults },
      content,
      't',
      hass,
      quiet,
      undefined,
      0,
      trace,
      shield,
      false,
      { itemTemplates, ...(budget ? { budget } : {}) },
    );
    return { out, lines, warnings: trace?.warnings };
  } finally {
    Object.assign(console, real);
  }
}

let reads = 0;
const counting = (states) => ({
  states: new Proxy(states, {
    get: (target, key) => {
      reads += 1;
      return target[key];
    },
    has: (target, key) => {
      reads += 1;
      return key in target;
    },
    getOwnPropertyDescriptor: (target, key) => {
      reads += 1;
      return Reflect.getOwnPropertyDescriptor(target, key);
    },
  }),
});
const lamp = { 'light.lamp': { entity_id: 'light.lamp', state: 'on', attributes: {} } };

// Two names a layer, each reading both names of the layer below through a step.
const layered = (layers) => {
  const defaults = [{ a0: '[[lamp|exists]]' }, { b0: '[[lamp|exists]]' }, { lamp: 'light.lamp' }];
  for (let layer = 1; layer <= layers; layer += 1) {
    const [a, b] = [`a${layer - 1}`, `b${layer - 1}`];
    defaults.push({ [`a${layer}`]: `[[${a}|if:${b}]]` }, { [`b${layer}`]: `[[${b}|if:${a}]]` });
  }
  return defaults;
};
const readsFor = (layers) => {
  reads = 0;
  const { out } = build({ top: `[[a${layers}|if:b${layers}]]` }, layered(layers), { hass: counting(lamp) });
  check(`${layers} layers of values come out right (#646)`, out, { top: true });
  return reads;
};
const three = readsFor(3);
const six = readsFor(6);
check('three more layers do not multiply the work (#646)', six <= three * 3, true);

{
  // A copy that sets a shared name itself gets its own answer, and the card keeps the card's.
  const defaults = [
    { colour: 'red' },
    { shade: '[[colour|upper]]' },
    { label: '[[shade|if:colour]]' },
    { blue: { colour: 'blue' } },
    { rows: [{ colour: 'green' }, { colour: 'pink' }, { other: 1 }] },
  ];
  const itemTemplates = { box: { item: { l: '[[label|upper]]', s: '[[shade|if:label]]' } } };
  const content = {
    before: '[[label|upper]]',
    one: '[[box|with:blue]]',
    rows: '[[box|repeat:rows]]',
    after: '[[shade|if:label]]',
  };
  check('each copy has its own answers (#646)', build(content, defaults, { itemTemplates }).out, {
    before: 'RED',
    one: { l: 'BLUE', s: 'BLUE' },
    rows: [
      { l: 'GREEN', s: 'GREEN' },
      { l: 'PINK', s: 'PINK' },
      { l: 'RED', s: 'RED' },
    ],
    after: 'RED',
  });
}

// Each case gives, traced and not, what it gave before the change: see EXPECTED.
const deep = [{ z0: 'end' }];
for (let at = 1; at <= 12; at += 1) deep.push({ [`z${at}`]: `[[z${at - 1}|upper|if:z${at - 1}]]` });
const nested = { itemTemplates: { a: { item: { n: '[[a|with:more]]' } }, b: { item: '[[x|if:y]]' } } };
const CASES = {
  self: [{ v: '[[me|upper]]', w: '[[other|if:me]]' }, [{ me: '[[me|upper]] x' }, { other: '[[me|if:me]]' }]],
  mutual: [
    { one: '[[p|upper]]', two: '[[q|if:p]]', three: '[[p|if:q]]' },
    [{ p: '[[q|upper]]' }, { q: '[[p|lower]]' }, { r: '[[p|if:q]]' }],
  ],
  // The loop is broken inside the copy, so what is in progress around it decides the answer.
  through_copy: [
    { one: '[[y|upper]]', two: '[[x.k|if:y]]', three: '[[x|json]]' },
    [{ x: '[[b|with:own]]' }, { y: '[[x|json|upper]]' }, { own: { y: 'yes' } }],
    nested,
  ],
  too_deep: [{ far: '[[z12|upper]]', near: '[[z3|if:z12]]', mid: '[[z6|if:z9]]' }, deep],
  fills_itself: [
    { box: '[[a|with:more]]', again: '[[t|if:u]]' },
    [{ more: { k: 1 } }, { t: '[[a|with:more]]' }, { u: '[[t|json]]' }],
    nested,
  ],
  style: [
    { style: 'color: [[c|if:n]]', title: '[[c|if:n]] [[n|upper]]' },
    [{ n: '[[light.lamp|friendly_name]]' }, { c: '[[n|if:n]]' }],
    {
      hass: {
        states: { 'light.lamp': { entity_id: 'light.lamp', state: 'on', attributes: { friendly_name: 'a; } b' } } },
      },
      variables: [{ 'light.lamp': 'light.lamp' }],
    },
  ],
  no_room: [
    { a: '[[big|upper]]', b: '[[big|if:big]]', c: '[[small|upper]]' },
    [
      { big: '[[half]] [[half]] [[half]]' },
      { half: '[[bit]] [[bit]] [[bit]]' },
      { bit: 'x'.repeat(30) },
      { small: '[[bit|upper]]' },
    ],
    { room: 200 },
  ],
  log: [
    { a: '[[top|upper]]', b: '[[side|if:top]]', c: '[[low|if:side]]' },
    [{ low: '[[raw|log:low|upper]]' }, { side: '[[low|log:side]]' }, { top: '[[low|if:side|log:top]]' }, { raw: 'r' }],
  ],
  refused: [
    { a: '[[top|if:side]]', b: '[[side|if:top]]' },
    [{ low: '[[raw|round:x]]' }, { side: '[[low|if:low]]' }, { top: '[[low|if:side]]' }, { raw: 'word' }],
  ],
};
const EXPECTED = require('./fixtures/nested-reads.json');
for (const [name, [content, defaults, options = {}]] of Object.entries(CASES)) {
  for (const traced of [false, true]) {
    const { room, ...rest } = options;
    const result = build(content, defaults, { ...rest, traced, ...(room ? { budget: { left: room, fills: 0 } } : {}) });
    const key = traced ? `${name}_traced` : name;
    check(
      `${key}: the same output, warnings and log as before (#646)`,
      JSON.parse(JSON.stringify(result)),
      EXPECTED[key],
    );
  }
}

{
  // Nothing worked out is kept past the build it was worked out in.
  const defaults = layered(2);
  const top = { top: '[[a2|if:b2|or:"off"]]' };
  const variables = [];
  check('a build with the lamp there (#646)', build(top, defaults, { hass: { states: lamp }, variables }).out, {
    top: 'true',
  });
  check('and one without it reads it again (#646)', build(top, defaults, { variables }).out, { top: 'off' });

  const states = { ...lamp };
  let failing = true;
  const hass = {
    states: new Proxy(states, {
      getOwnPropertyDescriptor: (target, key) => {
        if (failing && key === 'light.boom') throw new Error('boom');
        return Reflect.getOwnPropertyDescriptor(target, key);
      },
      get: (target, key) => {
        if (failing && key === 'light.boom') throw new Error('boom');
        return target[key];
      },
      has: (target, key) => key in target,
    }),
  };
  let thrown = '';
  try {
    build({ x: '[[a2|if:b2]] [[light.boom|exists]]' }, [...defaults, { 'light.boom': 'light.boom' }], { hass });
  } catch (err) {
    thrown = err.message;
  }
  check('a build that throws (#646)', thrown, 'boom');
  failing = false;
  delete states['light.lamp'];
  check('leaves nothing behind for the next (#646)', build(top, defaults, { hass }).out, { top: 'off' });
}

// A fill kept for the whole build is paid for once, not again by every value that needed it.
{
  const big = 'x'.repeat(300000);
  const readers = Array.from({ length: 20 }, (_, i) => i);
  const { out } = build(
    { ...Object.fromEntries(readers.map((i) => [`k${i}`, `[[y${i}|lower]]`])), last: '[[text]]' },
    [{ cam: 'c' }, { x: '[[cam|fn]]' }, ...readers.map((i) => ({ [`y${i}`]: `[[x|upper]]-${i}` })), { text: big }],
    {
      itemTemplates: {
        fn: {
          function: '[[m.a]]',
          default: [{ src: { a: 'ok', pad: big } }, { extra: { b: 1 } }, { m: '[[src|merge:extra]]' }],
        },
      },
    },
  );
  check('twenty readers of one large fill leave room for the rest', out.last.length, big.length);
}
