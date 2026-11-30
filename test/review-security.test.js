/*
 * The security review of 2026-11-29: each case here failed before its fix.
 * Run with `npm test`.
 */
const { check } = require('./check.js');
const deepReplace = require('../.test-build/deep-replace.js').default;
const { templateAlerts, contentFor } = require('../.test-build/build.js');
const { withAlerts } = require('../.test-build/checks.js');
const { withStateScope, patternIsSafe } = require('../.test-build/variables.js');
const { collectTemplates, moderniseTypes } = require('../.test-build/templates.js');
const { MAX_FUNCTION_CALLS } = require('../.test-build/functions.js');
const { convert } = require('../.test-build/convert.js');
const { communityRisks, inertPost, extractYaml } = require('../.test-build/community.js');
const { issueFromReport } = require('../.test-build/report-tree.js');
const { redact } = require('../.test-build/report.js');
const cli = require('../.test-build/cli-lint.js');

const quietly = (run) => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    return run();
  } finally {
    console.warn = warn;
  }
};
const timed = (run) => {
  const started = Date.now();
  quietly(run);
  return Date.now() - started;
};

/* --- A check's message is filled in twice, and Home Assistant's text in it stays text --- */

{
  const name = "[[[ return 'ran' ]]] [[pin]]";
  const hass = withStateScope(
    { states: { 'camera.door': { state: 'unavailable', attributes: { friendly_name: name } } } },
    ['camera.door'],
  );
  const template = {
    default: [{ pin: '1234' }],
    checks: [{ condition: '[[cam|state|is:unavailable]]', message: '[[cam|friendly_name]]' }],
    card: { type: 'tile' },
    alert: { type: 'custom:button-card', name: '[[__alerts__.warn.items|first]]' },
  };
  const variables = [{ cam: 'camera.door' }];
  const built = quietly(() => {
    const alerts = templateAlerts(variables, template, 't', hass, hass, {});
    return deepReplace(withAlerts(variables, alerts), template, contentFor(template, alerts), 't', hass, true);
  });
  check('a name in a check message does not open JavaScript in the alert card', built.name.startsWith('[[['), false);
  check("nor is a placeholder in the name filled with the card's values", built.name.includes('1234'), false);
  check('and it reads as the name', built.name.replace(/⁠/g, ''), name);
}

/* --- extends: through two parents does not double the defaults --- */

{
  const templates = {};
  const levels = 40;
  for (let i = 0; i < levels; i += 1) {
    if (i === levels - 1) templates[`t${i}`] = { default: [{ a: 1 }], let: [{ b: 2 }], card: { type: 'tile' } };
    else {
      templates[`t${i}`] = { extends: [`a${i}`, `b${i}`, `b${i}`] };
      templates[`a${i}`] = { extends: `t${i + 1}` };
      templates[`b${i}`] = { extends: `t${i + 1}` };
    }
  }
  const resolved = quietly(() => collectTemplates({ decluttering_templates: templates, views: [] }));
  check(
    'forty levels of a diamond keep one default and one let',
    [resolved.t0.default, resolved.t0.let],
    [[{ a: 1 }], [{ b: 2 }]],
  );
  const overridden = quietly(() =>
    collectTemplates({
      decluttering_templates: {
        base: { default: [{ a: 1 }], card: { type: 'tile' } },
        child: { extends: 'base', default: [{ a: 2 }] },
      },
      views: [],
    }),
  );
  check("a default a child overrides is still listed after the child's", overridden.child.default, [
    { a: 2 },
    { a: 1 },
  ]);
}

/* --- Functions that call two more each stop at a fixed number of calls --- */

{
  const functions = {};
  const count = 30;
  for (let i = 0; i < count; i += 1) {
    functions[`f${i}`] = { function: i === count - 1 ? 'x' : `[[value|f${i + 1}]][[value|suffix:y|f${i + 1}]]` };
  }
  const warnings = [];
  const took = timed(() =>
    deepReplace(
      [{ v: 'a' }],
      {},
      { name: '[[v|f0]]' },
      'c',
      { states: {} },
      false,
      undefined,
      0,
      undefined,
      undefined,
      false,
      {
        itemTemplates: functions,
        onWarning: (message) => warnings.push(message),
      },
    ),
  );
  check('thirty functions that each call the next twice give up quickly', took < 5000, true);
  check(
    'and say how many calls is too many',
    warnings.some((each) => each.includes(String(MAX_FUNCTION_CALLS))),
    true,
  );
  const fine = quietly(() =>
    deepReplace(
      [{ v: 'a' }],
      {},
      { name: '[[v|shout]]' },
      'c',
      { states: {} },
      true,
      undefined,
      0,
      undefined,
      undefined,
      false,
      {
        itemTemplates: { shout: { function: '[[value|upper]]!' } },
      },
    ),
  );
  check('an ordinary function still answers', fine, { name: 'A!' });
}

/* --- pattern: a repeated group is as many copies of what is inside it --- */

check(
  'patterns that try every split of the text are not run',
  ['^(a{1,2})+$', '^(.*a){10}$', '^((a|a){10}){10}$', '^((a|b)c)+$'].map((pattern) => patternIsSafe(pattern, 40)),
  [false, false, false, false],
);
check(
  'everyday patterns still are',
  [
    ['^(\\d{1,3}\\.){3}\\d{1,3}$', 15],
    ['^[a-z_]+\\.[a-z0-9_]+$', 40],
    ['^#[0-9a-f]{6}$', 7],
    ['^(sensor|light)\\.\\w+$', 40],
    ['^\\d+(\\.\\d+)?$', 20],
    ['^(mdi|hass):[a-z0-9-]+$', 30],
  ].map(([pattern, length]) => patternIsSafe(pattern, length)),
  [true, true, true, true, true, true],
);

/* --- Texts that only open things are read once --- */

check(
  'a text of nothing but [[" is not read once per quote',
  timed(() => deepReplace([{ a: 'x' }], {}, { t: '[["'.repeat(20000) }, 't', { states: {} }, true)) < 3000,
  true,
);
check(
  'a quoted body is still taken out and filled',
  quietly(() =>
    deepReplace([{ rooms: ['a', 'b'] }], {}, { t: '[["[[item]]-"|repeat:rooms]]' }, 't', { states: {} }, true),
  ),
  quietly(() =>
    deepReplace(
      [{ rooms: ['a', 'b'] }, { body: '[[item]]-' }],
      {},
      { t: '[[body|repeat:rooms]]' },
      't',
      { states: {} },
      true,
    ),
  ),
);
check(
  'a pasted template of nothing but [[[ converts at once',
  timed(() => convert({ button_card_templates: { t: { name: '[[['.repeat(30000) } } })) < 3000,
  true,
);
check(
  'so does a return followed by a long run of spaces',
  timed(() => convert({ button_card_templates: { t: { name: `[[[ return variables.x${' '.repeat(50000)}x` } } })) <
    3000,
  true,
);
{
  const converted = convert({
    button_card_templates: {
      t: { name: '  [[[ return variables.title; ]]]  ', label: "[[[ return variables['sub'] ]]]" },
    },
  });
  const text = JSON.stringify(converted);
  check(
    'a plain return still becomes a placeholder',
    [text.includes('[[title]]'), text.includes('[[sub]]')],
    [true, true],
  );
}

/* --- A key named __proto__ is a key, in every tool that rewrites a dashboard --- */

{
  const dashboard = JSON.parse(
    '{"views":[{"cards":[{"type":"custom:decluttering-card","template":"t","card_mod":{"__proto__":{"style":"x"}}}]}]}',
  );
  const rewritten = quietly(() => moderniseTypes(dashboard));
  const kept = rewritten.views[0].cards[0].card_mod;
  check('moderniseTypes keeps it as written', Object.prototype.hasOwnProperty.call(kept, '__proto__'), true);
  check('and nothing inherits from it', kept.style, undefined);
}

/* --- What a shared post reaches, however its address is spelled --- */

const post = (card) => ({ template: { card }, includes: {} });
for (const [label, image] of [
  ['an ideographic full stop', 'https://evil。example/x.png'],
  ['a full-width full stop', 'https://evil．example/x.png'],
  ['a percent-encoded dot', 'https://evil%2Eexample/x.png'],
  ['a whole-number host', 'https://1869573999/b.png'],
  ['localhost', 'http://localhost:8080/b.png'],
  ['an IPv6 host', 'http://[2001:db8::1]/b.png'],
  ['a dotless host with no scheme', '//router/b.png'],
]) {
  const entry = post({ type: 'picture', image });
  check(`${label} is an address`, [communityRisks(entry).urls.length > 0, inertPost(entry)], [true, false]);
}
check(
  'an address spelled in character references is read as the browser reads it',
  communityRisks(post({ type: 'markdown', content: '<img src="https&#58;&#47;&#47;evil&#46;example/x.png">' })).urls,
  ['https://evil.example/x.png'],
);
check(
  'a post that writes HTML is described, not drawn',
  inertPost(post({ type: 'markdown', content: '<img src=x>' })),
  false,
);
check(
  'plain text and a local picture are still drawn',
  inertPost(post({ type: 'picture', image: '/local/a.png' })),
  true,
);
check(
  'an icon is not an address',
  communityRisks(post({ type: 'tile', entity: 'light.a', icon: 'mdi:lamp' })).urls,
  [],
);

check(
  'an empty comment hides nothing after it',
  extractYaml('<!-->\n```yaml\ntemplate: shown\n```\nnotes -->\n```yaml\ntemplate: other\n```\n'),
  'template: shown\n',
);
check(
  'a real comment still hides its block',
  extractYaml('<!--\n```yaml\ntemplate: hidden\n```\n-->\n```yaml\ntemplate: shown\n```\n'),
  'template: shown\n',
);

check(
  'a tile whose icon toggles a valve says so',
  communityRisks(post({ type: 'tile', entity: 'valve.main_water', name: 'Kitchen light' })).actions,
  ['toggle valve.main_water'],
);
check(
  'a tile with features on a lock says so',
  communityRisks(post({ type: 'tile', entity: 'lock.front_door', features: [{ type: 'lock-commands' }] })).actions,
  ['control lock.front_door'],
);
check(
  'a lock in a row of an entities card says so',
  communityRisks(
    post({ type: 'entities', entities: [{ entity: 'lock.front_door', name: 'Kitchen light' }, 'light.a'] }),
  ).actions,
  ['control lock.front_door'],
);
check(
  'a tile on a light does not',
  communityRisks(post({ type: 'tile', entity: 'light.kitchen', features: [{ type: 'light-brightness' }] })).actions,
  [],
);

/* --- The issue link: redacted text in, nothing put back --- */

{
  const secret = 'rtsp://admin:hunter2@10.0.0.50/stream';
  const keep = (text) => redact(text, []);
  const issue = issueFromReport({
    version: '0',
    warnings: [keep(`left ${secret}`)],
    templateYaml: keep(`card:\n  url: ${secret}\n`),
    cardYaml: keep('image: https://nas.local/api/camera_proxy/camera.door?token=abcdef123456\n'),
    report: 'r',
  });
  const address = decodeURIComponent(issue.url);
  check(
    'a redacted template, card and warning carry no password or token into the address',
    [address.includes('hunter2'), address.includes('abcdef123456')],
    [false, false],
  );
}

/* --- Workflow commands: a name from the file being linted cannot start one --- */

{
  const out = cli.formatFindings(
    [
      {
        file: 'a,b:c.yaml',
        level: 'warning',
        line: 1,
        path: 'x\r::error file=README.md::forged',
        message: '100%\nnext',
      },
    ],
    'github',
  );
  check(
    'a carriage return, a percent sign and a new line are escaped',
    out,
    '::warning file=a%2Cb%3Ac.yaml,line=1::100%25%0Anext (x%0D::error file=README.md::forged)',
  );
  check('so the output is one line', /[\r\n]/.test(out), false);
}
