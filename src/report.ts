import { localize } from './localize';
import {
  asText,
  BuildTrace,
  describeSection,
  headline,
  ItemTrace,
  itemTitle,
  itemValueRows,
  withoutBaseValues,
  TraceReport,
} from './trace';
import { cleanedVariable, withoutBaseNames } from './variables';
import { toYaml } from './yaml';
import { OutlineNode, outlineTags, reportOutline } from './report-outline';
import { changesText, clockTime } from './rebuild';
import type { PassedCheck } from './checks';

/* eslint-disable @typescript-eslint/no-explicit-any */

/*
 * `debug: report` (#207). The console entries `debug: console` writes read well in the
 * developer tools and badly anywhere else: the tables and the unfoldable objects do not
 * survive a copy and paste into an issue. This is the same account as one Markdown text,
 * with the versions somebody helping will ask for first, so it can be pasted whole.
 */

/** What the report says about where it was made, ahead of the builds themselves. */
export interface ReportContext {
  version: string;
  haVersion?: string;
  dashboard?: string;
  language?: string;
  browser?: string;
}

export interface ReportInput {
  context: ReportContext;
  /** The card's own build first, then each card inside it as it built. */
  reports: TraceReport[];
  /** The whole card with the cards inside it built, when it has any. */
  full?: unknown;
  /** What the card built, when it has no cards inside it to build as well. */
  built?: unknown;
  /** `redact: false`: everything is left as the card has it. */
  unredacted?: boolean;
  /** Where cards inside it sit that never built. */
  neverBuilt?: string[];
  /** What the card refused with, if it did. */
  error?: string;
  /** The cards inside that refused their config (#463), each as `type: message`. */
  cardErrors?: string[];
}

/*
 * Anything that says where somebody's house is or lets somebody in. Checked against what a
 * dashboard config actually holds - camera URLs, image links, the odd token pasted into a
 * card - not a promise: the report says to read it before posting, and means it. Order
 * matters: a password in a URL has to go before the address after it reads as an email.
 */

// A name is parts joined by `_` or `-`, and counts as a secret when one of its parts is one
// of these: `password`, `api_token`, `client_secret`, `x-api-key`. Not `tokens` or `secretary`.
const SECRET_WORDS =
  'token|secret|password|passwd|pwd|pass|pin|passcode|code|auth|authorization|credentials?|api[_-]?key|apikey|webhook[_-]?id|private[_-]?key|signature|lat|latitude|lon|lng|longitude|gps';
// The parts either side are counted: unbounded, a long word made of secret words - `pass_pass_pass_...` -
// was tried every way round from every place it could start, the cube of its length (review 2026-11-27).
// A part is bounded as well, so a long run with no separator in it is not walked once per letter.
const MOST_PARTS = 16;
const PART = '[a-z0-9]{1,256}';
const SECRET_KEY = `(?:${PART}[_-]){0,${MOST_PARTS}}(?:${SECRET_WORDS})(?:[_-]${PART}){0,${MOST_PARTS}}`;
export const SECRET_NAME = new RegExp(`^${SECRET_KEY}$`, 'i');
// More count in a query string: `?key=` and `?sig=` mean plenty of other things as config keys.
const URL_KEYS = `${SECRET_KEY}|sig|key`;
// Paths that carry a token as a segment: a Home Assistant or Discord webhook, a Telegram bot,
// a Slack incoming webhook. The segment after is the secret, whatever the host was.
const TOKEN_PATHS = /(\/api\/webhooks?\/(?:\d+\/)?|\/bot\d+:|\/services\/)[A-Za-z0-9_~./-]+/g;
// A scheme is short and starts a word; bounding it keeps one long word from being scanned once per letter.
// What may not come before it is in `notAfterLink`: none of these patterns use lookbehind,
// which Safari before 16.4 (iOS 15) refuses at parse time, taking the whole card with it.
const SCHEME = '[a-z][a-z0-9+.-]{0,31}://';
// `//host` on its own, where it is not the tail of `://` or a doubled slash in a path.
const BARE_SLASHES = '//';
// Hosts that are somebody's, with nothing in front of them: `host: nas.local`. A `.home` only
// counts with a port, because `zone.home` is an entity.
const HOME_DOMAINS = 'duckdns\\.org|tplinkdns\\.com|nabu\\.casa|local|lan';

/*
 * A secret written as a YAML block scalar is the indicator line and every line indented
 * further than its key; a `- ` in front of the key counts towards the indent.
 */
function blankBlock(_: string, indent: string, dash: string | undefined, key: string, rest: string): string {
  const width = indent.length + (dash ?? '').length;
  const lines = rest.split('\n').slice(1);
  let inside = 0;
  while (inside < lines.length && (!lines[inside].trim() || /^[ \t]*/.exec(lines[inside])![0].length > width)) inside++;
  while (inside > 0 && !lines[inside - 1].trim()) inside--;
  return `${indent}${dash ?? ''}${key} <redacted>${lines
    .slice(inside)
    .map((line) => `\n${line}`)
    .join('')}`;
}

/*
 * A match is dropped, and looked for again one place further on, when the text before it
 * ends in one of these. That is what a lookbehind at the start of the pattern did.
 */
type NotAfter = (before: string, match: string) => boolean;
const after =
  (chars: RegExp): NotAfter =>
  (before) =>
    chars.test(before.slice(-1));
// A scheme starts a word; a bare `//` is not the tail of `://` or a doubled slash in a path.
const notAfterLink: NotAfter = (before, match) => (match[0] === '/' ? /[:\w/>]/ : /[\w.+-]/).test(before.slice(-1));
// The same, and no scheme ending in `media-source://`, whose host is always `media_source`.
const notAfterLinkOrMedia: NotAfter = (before, match) =>
  notAfterLink(before, match) || /^[a-z0-9+.-]*media-source:\/\//i.test(match);

type Redaction = [RegExp, string | ((...groups: any[]) => string), NotAfter?];

const REDACTIONS: Redaction[] = [
  [new RegExp(`(${SCHEME}|${BARE_SLASHES})[^\\s@"'\\\\<>|]{1,256}@`, 'gi'), '$1<redacted-credentials>@', notAfterLink],
  [new RegExp(`([?&;](?:${URL_KEYS})=)[^&\\s"'\\\\|]+`, 'gi'), '$1<redacted>'],
  [new RegExp(`("${SECRET_KEY}"\\s*:\\s*)(?:"(?:[^"\\\\]|\\\\.)*"|[^,}\\]\\s]+)`, 'gi'), '$1"<redacted>"'],
  [
    new RegExp(
      `^([ \\t]*)(-[ \\t]+)?((?:${SECRET_KEY}):)[ \\t]*[|>][-+0-9]*[ \\t]*$((?:\\n[ \\t]+.*|\\n[ \\t]*(?=\\n))*)`,
      'gim',
    ),
    blankBlock,
  ],
  [new RegExp(`^([ \\t]*(?:-[ \\t]+)?(?:${SECRET_KEY}):[ \\t]+)\\S.*$`, 'gim'), '$1<redacted>'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]+/g, '$1<redacted>'],
  [/\b(Basic\s+)[A-Za-z0-9+/=_-]{8,}/g, '$1<redacted>'],
  // `password=x` or `token = x` inside a longer line, where the key is not the line's own.
  [new RegExp(`((?:${SECRET_KEY})\\s*[=]\\s*)[^\\s,;&"'|]+`, 'gi'), '$1<redacted>', after(/[\w"'-]/)],
  [TOKEN_PATHS, '$1<redacted>'],
  [/(?:[0-9a-f]{2}[:-]){5}[0-9a-f]{2}(?![\w:])/gi, '<redacted-mac>', after(/[\w:]/)],
  [/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '<redacted-token>'],
  // Tokens that announce themselves: GitHub, OpenAI-style `sk-`, Slack.
  [
    /\b(?:gh[opsur]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{16,}|xox[abprs]-[A-Za-z0-9-]{10,})/g,
    '<redacted-token>',
  ],
  [/[A-Za-z0-9._%+-]{1,256}@[A-Za-z0-9.-]{1,256}\.[A-Za-z]{2,}/g, '<redacted-email>'],
  // Not after `Chrome/`: a four-part version reads exactly like an address.
  [
    /(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}(?![\w.])/g,
    '<redacted-ip>',
    (before) => /[\w.]$|[A-Za-z]\/$/.test(before.slice(-2)),
  ],
  [/(?:[0-9a-f]{1,4}:){7}[0-9a-f]{1,4}(?![\w:])/gi, '<redacted-ip>', after(/[\w:]/)],
  [/(?:[0-9a-f]{1,4}:){1,6}(?::[0-9a-f]{1,4}){1,6}(?![\w:])/gi, '<redacted-ip>', after(/[\w:]/)],
  // Any scheme but `media-source://`.
  [
    new RegExp(
      `(${SCHEME}(?:<redacted-credentials>@)?|${BARE_SLASHES}(?:<redacted-credentials>@)?)[^\\s/:"'\\\\<>|?#]+`,
      'gi',
    ),
    '$1<redacted-host>',
    notAfterLinkOrMedia,
  ],
  [
    new RegExp(`(?:[a-z0-9-]+\\.)+(?:(?:${HOME_DOMAINS})(?![\\w.-])|home(?=:\\d))`, 'gi'),
    '<redacted-host>',
    after(/[\w.-]/),
  ],
];

/*
 * One word longer than this is cut to its two ends before anything looks at it. Nothing
 * anybody wants to read is that long, and the rules above would otherwise take time
 * proportional to its square on it.
 */
const LONGEST_RUN = 4096;
const LONG_RUN = new RegExp(`\\S{${LONGEST_RUN + 1},}`, 'g');

/**
 * The text with addresses, hosts and anything that looks like a password or token replaced,
 * and each of `secrets` - values known to be one, wherever they turn up - along with them.
 */
export function redact(text: string, secrets: readonly string[] = []): string {
  const half = LONGEST_RUN / 2;
  // The known secrets first, so a long one is taken out whole rather than cut to its ends
  // with the middle gone and each end still readable (review 2026-10-25).
  let out = text;
  for (const secret of secrets) out = out.split(secret).join('<redacted>');
  // Looked for only when there is one: the pattern itself tries every place a run starts,
  // which on a long line of JSON cost more than the rest of the report (#456).
  if (out.length > LONGEST_RUN && out.split(/\s+/).some((word) => word.length > LONGEST_RUN)) {
    out = out.replace(LONG_RUN, (run) => `${run.slice(0, half)} … ${run.slice(-half)}`);
  }
  return REDACTIONS.reduce(
    (done, [pattern, replacement, notAfter]) =>
      notAfter
        ? replaceNotAfter(done, pattern, replacement as string, notAfter)
        : done.replace(pattern, replacement as string),
    out,
  );
}

/*
 * `text.replace(pattern, replacement)` for a global pattern, skipping each match whose text
 * before it `notAfter` refuses and trying again one place on, as a lookbehind would.
 */
function replaceNotAfter(text: string, pattern: RegExp, replacement: string, notAfter: NotAfter): string {
  pattern.lastIndex = 0;
  let out = '';
  let kept = 0;
  let found: RegExpExecArray | null;
  while ((found = pattern.exec(text))) {
    const at = found.index;
    const groups = found;
    if (notAfter(text.slice(Math.max(0, at - 2), at), found[0])) {
      pattern.lastIndex = at + 1;
      continue;
    }
    out += text.slice(kept, at) + replacement.replace(/\$(\d)/g, (_, n: string) => groups[Number(n)] ?? '');
    kept = at + found[0].length;
    if (!found[0]) pattern.lastIndex++;
  }
  pattern.lastIndex = 0;
  return out + text.slice(kept);
}

/*
 * A value shorter than this is not hunted down by value, only blanked where its name gives
 * it away: a password of `on` or `123` is not much of a secret, and taking every `on` out of
 * the report would leave nothing to read.
 */
const SHORTEST_SECRET = 4;

/*
 * Values nobody would call a secret whatever they are named: `show_code: false`, `code_format:
 * none`, `pin_entity: light`. Hunted down by value they took every `false`, `none` and `light`
 * out of the report, entity ids included. The value at the secret-named key is still blanked
 * where it sits; it is only not looked for anywhere else.
 */
const EVERYDAY_WORDS = new Set(
  (
    'true false none null on off yes no auto unknown unavailable ' +
    // Entity domains: a `pin_entity: light` must not take `light.` off every entity id.
    'alarm_control_panel automation binary_sensor button calendar camera climate conversation counter cover ' +
    'date datetime device_tracker event fan group humidifier image input_boolean input_button input_datetime ' +
    'input_number input_select input_text lawn_mower light lock media_player notify number person remote scene ' +
    'schedule script select sensor siren switch text time timer todo update vacuum valve water_heater weather zone'
  ).split(' '),
);
// A number with fewer than four digits in it: `-12.5`, `0.25`.
const SHORT_NUMBER = /^[-+]?(?:\d+\.?\d*|\.\d+)$/;

function isEverydayValue(text: string): boolean {
  if (EVERYDAY_WORDS.has(text.toLowerCase())) return true;
  return SHORT_NUMBER.test(text) && text.replace(/\D/g, '').length < 4;
}

/*
 * The values of every variable named like a secret, however it got its value - the card, a
 * `let:`, a declared or listed default - and of every secret-named key inside a variable's
 * mapping. A transform's copy of one is in the placeholders. Longest first, so a secret that
 * contains another is taken out whole.
 */
/** Every value held under a secret-looking name, longest first, for redacting wherever it recurs. */
export function secretValues(reports: TraceReport[]): string[] {
  // The Markdown, the tree and the outline of one report each ask, so the walk is kept for
  // as long as the list holds the same builds. A card that builds late adds one, and is read again.
  const kept = secretsFound.get(reports);
  if (kept && kept.of.length === reports.length && kept.of.every((report, index) => report === reports[index])) {
    return kept.secrets;
  }
  const secrets = findSecretValues(reports);
  secretsFound.set(reports, { of: [...reports], secrets });
  return secrets;
}

const secretsFound = new WeakMap<TraceReport[], { of: TraceReport[]; secrets: string[] }>();

function findSecretValues(reports: TraceReport[]): string[] {
  const found = new Set<string>();
  const add = (value: unknown, secret: boolean): void => {
    if (value !== null && typeof value === 'object') {
      for (const [key, inner] of Object.entries(value)) add(inner, secret || SECRET_NAME.test(key));
    } else if (secret && value !== undefined && value !== null && typeof value !== 'boolean') {
      const text = String(value);
      for (const piece of [text, ...text.split(/\r?\n/)]) {
        if (piece.trim().length >= SHORTEST_SECRET && !isEverydayValue(piece.trim())) found.add(piece.trim());
      }
    }
  };
  // An item template's fill has values and placeholders of its own, and fills of its own (#235).
  const addTrace = (trace: BuildTrace): void => {
    for (const [placeholder, became] of trace.placeholders) add(became, SECRET_NAME.test(placeholderName(placeholder)));
    for (const [name, value] of trace.values ?? []) add(value, isSecretName(name));
    for (const item of trace.items ?? []) addTrace(item.trace);
  };
  for (const report of reports) {
    for (const section of report.sections) {
      for (const row of section.variables) {
        add(row.value, isSecretName(row.variable));
        add(row.worked?.value, isSecretName(row.variable));
        for (const [placeholder, became] of row.worked?.steps ?? []) {
          add(became, SECRET_NAME.test(placeholderName(placeholder)));
        }
      }
      addTrace(section.trace);
    }
  }
  return [...found].sort((a, b) => b.length - a.length);
}

/** Whether a variable, or a key of one, is named like a secret: `pin`, `pin.a`, `door.pin`. */
function isSecretName(name: string): boolean {
  return cleanedVariable(name.trim())
    .split('.')
    .some((part) => SECRET_NAME.test(part.trim()));
}

// Every variable a piece of text asks for by name, in a nested placeholder too.
const ASKED_FOR = /\[\[\s*([^[\]|?]+)/g;
// And every one a step reads: `or:password`, `if:token=x`, `unless:!pin`, `merge:credentials`.
const STEP_READS = /\|\s*(?:or|if|unless|merge):\s*!?([^[\]|?=!<>]+)/g;

/** Whether the expression reads a variable named like a secret, as a name, a key of one, or a step's target. */
export function asksForSecret(expression: string): boolean {
  const names: string[] = [];
  for (const pattern of [ASKED_FOR, STEP_READS]) {
    pattern.lastIndex = 0;
    for (let found = pattern.exec(expression); found; found = pattern.exec(expression)) names.push(found[1]);
  }
  return names.some((name) => isSecretName(name));
}

// `[[password?|upper]]` is a placeholder for the variable `password`, and so is one that reads
// the value set for it under a `clean:` (#662).
function placeholderName(placeholder: string): string {
  const name = placeholder
    .replace(/^\[\[|\]\]$/g, '')
    .split('|')[0]
    .trim()
    .replace(/\?$/, '');
  return cleanedVariable(name);
}

// What redact() puts in. escapeInline() puts these in a code span: as bare text GitHub would
// read <redacted-ip> as an unknown HTML tag and drop it, so nobody could see something was taken out.
const MARKERS = /(<redacted(?:-(?:credentials|ip|host|email|token|mac))?>)/;

/*
 * One line of Markdown that reads as the text it was given. A newline would end a heading,
 * a list item or a table row, a pipe would start the next cell, and brackets, emphasis and
 * HTML tags would format or hide what somebody wrote into a variable.
 */
function escapeInline(text: string): string {
  return text
    .replace(/\r?\n|\r/g, ' ')
    .split(MARKERS)
    .map((part, index) =>
      index % 2
        ? `\`${part}\``
        : part
            // `@` would notify whoever a variable happens to name; `www.` would link.
            .replace(/[\\`*_[\]<>|!#@]/g, '\\$&')
            .replace(/\b(www)\./gi, '$1\\.'),
    )
    .join('');
}

function table(rows: Record<string, unknown>[], line: (value: unknown) => string): string[] {
  const columns = Object.keys(rows[0]);
  return [
    `| ${columns.join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map((row) => `| ${columns.map((column) => line(row[column])).join(' | ')} |`),
  ];
}

// Fenced with more backticks than the text holds, so a config with a code block in it cannot end the fence.
function fenced(text: string, language = 'yaml'): string[] {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run: string) => run.length));
  const fence = '`'.repeat(longest + 1);
  return [`${fence}${language}`, text.replace(/\n$/, ''), fence];
}

/*
 * Everything the report writes out goes through one of these: `line` for a heading, a list
 * item or a table cell, `block` for a fenced config, `title` for the line a folded section
 * shows. All redact first and shape after, so the rules see the text as it was written
 * rather than with Markdown escapes in it.
 */
interface Writer {
  line: (value: unknown) => string;
  block: (value: unknown, language?: string) => string[];
  title: (value: unknown) => string;
  redacting: boolean;
}

function writer(secrets: readonly string[], redacting: boolean): Writer {
  const clean = (text: string): string => (redacting ? redact(text, secrets) : text);
  return {
    line: (value) => escapeInline(clean(asText(value))),
    block: (value, language) => fenced(clean(typeof value === 'string' ? value : toYaml(value)), language),
    // A summary is HTML, where Markdown escapes would show as backslashes.
    title: (value) =>
      clean(asText(value))
        .replace(/\r?\n|\r/g, ' ')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;'),
    redacting,
  };
}

/*
 * A section folded away under its title, so somebody reading can skip to the part they want.
 * GitHub only reads the Markdown inside as Markdown with a blank line after the summary.
 */
function folded(title: string, body: string[], open = false): string[] {
  const end = body[body.length - 1] === '' ? [] : [''];
  return [
    `<details${open ? ' open' : ''}>`,
    `<summary><b>${title}</b></summary>`,
    '',
    ...body,
    ...end,
    '</details>',
    '',
  ];
}

/** One item template a `with:` or `repeat:` filled in, as the report's tables show it (#235). */
export interface ItemTables {
  title: string;
  values: Record<string, unknown>[];
  placeholders: Record<string, unknown>[];
  items: ItemTables[];
}

/** One section of a build, as the report's tables show it. */
export interface SectionTables {
  label?: string;
  variables: Record<string, unknown>[];
  placeholders: Record<string, unknown>[];
  dropped: string[];
  items: ItemTables[];
  built: unknown;
}

/*
 * The rows of every table a build's report shows, with the secret-named values taken out
 * when redacting. The Markdown report and the tree view both draw from this, so a column one
 * of them has the other has too (#412).
 */
export function sectionTables(report: TraceReport, redacting: boolean, hass?: any): SectionTables[] {
  const hidden = (name: string, value: unknown): unknown => (redacting && isSecretName(name) ? '<redacted>' : value);
  const placeholdersOf = (trace: BuildTrace): Map<string, unknown> => {
    const out = new Map<string, unknown>();
    for (const [placeholder, became] of trace.placeholders) {
      /*
       * A self-read's hidden fallback (#594) is said as the name its author wrote; the first of
       * two alike stays. A `clean:` text's hidden name is kept here: redaction goes by it, and
       * the table that is drawn says it as `__this__` (#662).
       */
      const shown = withoutBaseNames(placeholder);
      if (!out.has(shown)) {
        out.set(shown, redacting && asksForSecret(shown) ? '<redacted>' : withoutBaseValues(became));
      }
    }
    return out;
  };
  /*
   * Each item template a `with:` or `repeat:` filled in, and each fill inside another: its
   * values as they ended up - so an `exists` or an `if:` that gave the wrong answer shows what
   * it was asked about - and its own placeholders (#235).
   */
  const items = (list: ItemTrace[] | undefined): ItemTables[] =>
    (list ?? []).map((item) => {
      const values = new Map([...(item.trace.values ?? [])].map(([name, value]) => [name, hidden(name, value)]));
      const described = describeSection(
        { variables: [], trace: { ...item.trace, placeholders: placeholdersOf(item.trace) }, built: undefined },
        hass,
      );
      return {
        title: itemTitle(item, hass),
        values: itemValueRows({ ...item.trace, values }, hass),
        placeholders: described.placeholders,
        items: items(item.trace.items),
      };
    });
  return report.sections.map((section) => {
    // A variable called `password` is the likeliest place for one, and its value sits in a
    // table cell of its own - as does what each of its placeholders became.
    // What one worked out to says the secret again, and so does a step through one (#376).
    const variables = section.variables.map((row) => {
      if (!redacting) return row;
      if (isSecretName(row.variable)) {
        return { ...row, value: '<redacted>', ...(row.worked ? { worked: { value: '<redacted>', steps: [] } } : {}) };
      }
      if (!row.worked) return row;
      const steps = row.worked.steps.map(([placeholder, became]): [string, string] => [
        placeholder,
        asksForSecret(placeholder) ? '<redacted>' : became,
      ]);
      return { ...row, worked: { ...row.worked, steps } };
    });
    const placeholders = placeholdersOf(section.trace);
    const described = describeSection({ ...section, variables, trace: { ...section.trace, placeholders } }, hass);
    return {
      label: section.label,
      variables: described.variables,
      placeholders: described.placeholders,
      dropped: described.dropped,
      items: items(section.trace.items),
      built: section.built,
    };
  });
}

/*
 * Where the outline's links land (#428). Home Assistant's Markdown takes an `id` out and leaves
 * a `title`, so the card finds the anchor by its title; GitHub keeps both, and its links go by the id.
 */
export const anchorId = (id: string): string => `dcp-${id}`;
const anchor = (id: string): string[] => [`<a id="${anchorId(id)}" title="${anchorId(id)}"></a>`, ''];

/*
 * The outline as a nested list, each line a link to its part of the report. A repeat whose
 * copies have nothing under them lists the copies on its own line, so ten copies are one line.
 */
function outlineSection(nodes: OutlineNode[], { line }: Writer, hass?: any): string[] {
  const out: string[] = [];
  const link = (text: string, node: OutlineNode): string =>
    node.target ? `[${text}](#${anchorId(node.target)})` : text;
  const walk = (list: OutlineNode[], depth: number): void => {
    for (const node of list) {
      const name = line(node.copy ? `${node.name} ${node.copy}` : node.name);
      const tags = outlineTags(node, hass).map((tag) => line(tag));
      let text = `${'  '.repeat(depth)}- ${node.skipped && !node.target ? `~~${name}~~` : link(name, node)}`;
      if (tags.length) text += ` · ${tags.join(' · ')}`;
      if (node.skipped) text += ` · *${line(node.skipped)}*`;
      const flat = node.copies !== undefined && node.children.every((child) => child.copy && !child.children.length);
      if (flat) {
        // A copy with a name of its own says it; the rest say which copy they are.
        const copy = (child: OutlineNode): string =>
          link(line(child.name === node.name ? child.copy : `${child.name} ${child.copy}`), child) +
          (child.skipped ? ` (${line(child.skipped)})` : '');
        text += `: ${node.children.map(copy).join(', ')}`;
      }
      out.push(text);
      if (!flat) walk(node.children, depth + 1);
    }
  };
  walk(nodes, 0);
  return out;
}

function buildSection(
  report: TraceReport,
  index: number,
  { line, block, title, redacting }: Writer,
  hass?: any,
): string[] {
  const t = (key: string, params?: Record<string, unknown>): string => localize(key, params, hass);
  const lines: string[] = [];
  const items = (list: ItemTables[], level: number, base: string): void => {
    for (const [i, item] of list.entries()) {
      lines.push(...anchor(`${base}-i${i}`));
      /*
       * #526: a heading one level deeper per fill came out as h5/h6, smaller than the text
       * under it. Every fill is an h4, and one inside another says how deep it is with a ›.
       */
      lines.push(`#### ${'› '.repeat(level - 4)}${line(item.title)}`, '');
      lines.push(`**${t('trace.item_values')}**`, '');
      lines.push(...(item.values.length ? table(item.values, line) : [t('trace.none')]), '');
      lines.push(`**${t('trace.placeholders')}**`, '');
      lines.push(...(item.placeholders.length ? table(item.placeholders, line) : [t('trace.none')]), '');
      items(item.items, level + 1, `${base}-i${i}`);
    }
  };
  // The card as written, ahead of the template it calls (#474): its variables, its rebuild_on.
  if (report.card !== undefined) lines.push(`### ${line(t('report.card'))}`, '', ...block(report.card), '');
  if (report.template) {
    lines.push(`### ${line(t('report.template', { template: report.template.name }))}`, '');
    lines.push(...block(report.template.config), '');
  }
  if (report.rebuilds?.length) {
    lines.push(
      `**${t('report.rebuilds')}**`,
      '',
      ...report.rebuilds.map((rebuild) => `- \`${clockTime(rebuild.at)}\` ${line(changesText(rebuild.changes, hass))}`),
      '',
    );
  }
  for (const [s, section] of sectionTables(report, redacting, hass).entries()) {
    if (section.label) lines.push(...anchor(`r${index}-s${s}`), `### ${line(section.label)}`, '');
    lines.push(`**${t('trace.variables')}**`, '');
    lines.push(...(section.variables.length ? table(section.variables, line) : [t('trace.none')]), '');
    lines.push(`**${t('trace.placeholders')}**`, '');
    lines.push(...(section.placeholders.length ? table(section.placeholders, line) : [t('trace.none')]), '');
    if (section.dropped.length) {
      lines.push(`**${t('trace.removed')}**`, '', ...section.dropped.map((path) => `- ${line(path)}`), '');
    }
    items(section.items, 4, `r${index}-s${s}`);
    lines.push(`**${t('trace.result')}**`, '', ...block(section.built), '');
  }
  return [...anchor(`r${index}`), ...folded(title(headline(report, hass)), lines)];
}

/*
 * Every warning any build in the report gave, in the order they came, each with the build it
 * came from (#391). They used to sit inside each build's folded section, which is the last
 * place somebody looks; up front, before anything is unfolded, nobody can miss one. A report
 * with one build and one section has nowhere else they could have come from, so it does not
 * say. A fill's warnings go with the build it is part of.
 */
export function allWarnings(reports: TraceReport[]): { where: string; warning: string }[] {
  const found: { where: string; warning: string }[] = [];
  const seen = new Set<string>();
  const add = (where: string, trace: BuildTrace): void => {
    for (const warning of trace.warnings) {
      const key = `${where}\n${warning}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ where, warning });
    }
    for (const item of trace.items ?? []) add(where, item.trace);
  };
  for (const report of reports) {
    for (const section of report.sections) {
      add(section.label ? `${report.label} › ${section.label}` : report.label, section.trace);
    }
  }
  return found;
}

/** One origin's placeholders with no value (#553): where and whose, then each placeholder and why. */
export interface UnsetGroup {
  where: string;
  whose: string;
  placeholders: { text: string; reason: string }[];
}

/*
 * The warnings as the report shows them (#553): the placeholders nothing gives a value to,
 * which can be many in one long sentence, taken out and grouped by where they come from and
 * whose they are, each placeholder once with why it has no value; every other warning as
 * allWarnings has it, in its order. `count` is allWarnings' count, the number of messages.
 */
export function groupedWarnings(reports: TraceReport[]): {
  flat: { where: string; warning: string }[];
  unset: UnsetGroup[];
  count: number;
} {
  const covered = new Set<string>();
  const groups = new Map<string, UnsetGroup>();
  const seen = new Set<string>();
  const add = (where: string, trace: BuildTrace): void => {
    for (const entry of trace.unset ?? []) {
      covered.add(`${where}\n${entry.message}`);
      const key = `${where}\n${entry.whose}`;
      let group = groups.get(key);
      if (!group) {
        group = { where, whose: entry.whose, placeholders: [] };
        groups.set(key, group);
      }
      for (const placeholder of entry.placeholders) {
        const one = `${key}\n${placeholder.text}`;
        if (seen.has(one)) continue;
        seen.add(one);
        group.placeholders.push(placeholder);
      }
    }
    for (const item of trace.items ?? []) add(where, item.trace);
  };
  for (const report of reports) {
    for (const section of report.sections) {
      add(section.label ? `${report.label} › ${section.label}` : report.label, section.trace);
    }
  }
  const all = allWarnings(reports);
  return {
    flat: all.filter(({ where, warning }) => !covered.has(`${where}\n${warning}`)),
    unset: [...groups.values()],
    count: all.length,
  };
}

/*
 * The checks that failed (#389), from this card and every card inside it, each with the build
 * it came from. An `info` check is said in the console and nowhere else (see checks.ts), so it
 * is not one of them.
 */
export function failedChecks(
  reports: TraceReport[],
): { level: string; message: string; name?: string; label: string }[] {
  const alerts: { level: string; message: string; name?: string; label: string }[] = [];
  for (const report of reports) {
    for (const alert of report.alerts ?? []) {
      if (alert.level !== 'info') alerts.push({ ...alert, label: report.label });
    }
  }
  return alerts;
}

/** The checks that passed (#474), from this card and every card inside it, each with the build it came from. */
export function passedChecks(reports: TraceReport[]): (PassedCheck & { label: string })[] {
  const passed: (PassedCheck & { label: string })[] = [];
  for (const report of reports) {
    for (const each of report.passed ?? []) passed.push({ ...each, label: report.label });
  }
  return passed;
}

/*
 * A check that passed in one line: its name, its condition, and what each placeholder the
 * condition read became - `No camera: [[camera|exists]] → true`. A value read through a
 * secret-looking name is taken out when redacting, as it is in the variable tables.
 */
export function passedText(check: PassedCheck, redacting: boolean): string {
  const shown = check.values.map(([placeholder, value]): [string, string] => [
    placeholder,
    redacting && asksForSecret(placeholder) ? '<redacted>' : asText(value),
  ]);
  const read =
    shown.length === 1 && shown[0][0] === check.condition
      ? `${check.condition} → ${shown[0][1]}`
      : `${check.condition}${shown.length ? ` (${shown.map(([p, v]) => `${p} → ${v}`).join(', ')})` : ''}`;
  return check.name ? `${check.name}: ${read}` : read;
}

/** Where a failed check came from, in words. */
export function checkWhere(alert: { name?: string; label: string }, hass?: any): string {
  return alert.name
    ? localize('report.check_named', { name: alert.name, label: alert.label }, hass)
    : localize('report.check_in', { label: alert.label }, hass);
}

/** Whether a report has one build with one section, so its warnings need not say where they came from. */
export function oneBuild(reports: TraceReport[]): boolean {
  return reports.length === 1 && reports[0].sections.length === 1;
}

/** The whole report as Markdown, redacted unless asked not to be. */
export function formatReport(input: ReportInput, hass?: any): string {
  const t = (key: string, params?: Record<string, unknown>): string => localize(key, params, hass);
  const { context } = input;
  const facts: [string, string | undefined][] = [
    ['Decluttering Card Plus', context.version],
    ['Home Assistant', context.haVersion],
    [t('report.dashboard'), context.dashboard],
    [t('report.language'), context.language],
    [t('report.browser'), context.browser],
  ];
  // The header is the card's own doing and holds nothing private; a browser's version would read as an address.
  const header = [
    `# ${t('report.title')}`,
    '',
    `> ${t(input.unredacted ? 'report.unredacted' : 'report.check')}`,
    '',
    `| | |`,
    `| --- | --- |`,
    ...facts.filter(([, value]) => value).map(([name, value]) => `| ${name} | ${escapeInline(asText(value))} |`),
    '',
  ];

  const write = writer(input.unredacted ? [] : secretValues(input.reports), !input.unredacted);
  const { line, block, title } = write;
  const label = input.reports[0]?.label ?? '';
  const body: string[] = [];
  // What built what, each line a link to its part (#428): only worth it when there is more than the one card.
  const outline = reportOutline(input.reports, hass);
  if (outline.length && outline[0].children.length) {
    body.push(...folded(title(t('report.outline')), outlineSection(outline, write, hass), true));
  }
  if (input.error) body.push(`## ${t('report.error')}`, '', ...block(input.error, ''), '');
  /*
   * The checks that failed (#389), from this card and every card inside it, ahead of the
   * builds: they are the template's own word on what is wrong, and the first thing to read.
   */
  const alerts = failedChecks(input.reports);
  if (alerts.length) {
    body.push(
      `## ${t('report.checks')}`,
      '',
      ...alerts.map((alert) => `- **${line(alert.level)}** ${line(alert.message)} (${line(checkWhere(alert, hass))})`),
      '',
    );
  }
  // The checks that passed (#474), folded: they are there to rule something out, not to read first.
  const passed = passedChecks(input.reports);
  if (passed.length) {
    body.push(
      ...folded(
        title(t('report.checks_passed')),
        passed.map(
          (check) =>
            `- ${line(passedText(check, write.redacting))} (${line(checkWhere({ label: check.label }, hass))})`,
        ),
      ),
    );
  }
  // A card the template built that refused its config (#463): the dashboard only says why in edit mode.
  if (input.cardErrors?.length) {
    // #526: the message is the other card's own words, not this card's, so the heading says so.
    body.push(
      `## ${t('report.card_errors')}`,
      '',
      line(t('report.card_errors_note')),
      '',
      ...input.cardErrors.map((each) => `- ${line(each)}`),
      '',
    );
  }
  const warnings = groupedWarnings(input.reports);
  if (warnings.count) {
    const one = oneBuild(input.reports);
    body.push(
      `## ${t('report.warnings')}`,
      '',
      ...warnings.flat.map(({ where, warning }) => `- ${one ? '' : `${line(where)}: `}${line(warning)}`),
    );
    // #553: the placeholders with no value as one list, by where they are, after the other warnings.
    if (warnings.unset.length) {
      body.push(`- **${line(t('report.unset_title'))}**: ${line(t('report.unset_note'))}`);
      for (const { where, whose, placeholders } of warnings.unset) {
        body.push(
          `  - ${one ? '' : `${line(where)}: `}${line(whose)}`,
          ...placeholders.map(({ text, reason }) => `    - ${line(text)} — ${line(reason)}`),
        );
      }
    }
    body.push('');
  }
  // What the card ended up as comes first: it is what somebody looks at to see what went wrong.
  if (input.full !== undefined) {
    body.push(...folded(title(t('trace.in_full', { label })), block(input.full), true));
  } else if (input.built !== undefined) {
    body.push(...folded(title(t('report.as_built', { label })), block(input.built), true));
  }
  if (input.neverBuilt?.length) {
    body.push(`**${t('trace.never_built')}**`, '', ...input.neverBuilt.map((path) => `- ${line(path)}`), '');
  }
  input.reports.forEach((report, index) => body.push(...buildSection(report, index, write, hass)));
  return `${header.join('\n')}\n${body.join('\n')}`;
}
