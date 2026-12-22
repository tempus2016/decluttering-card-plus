/*
 * The lint module and the health checks, run against a dashboard read from a file rather
 * than from Home Assistant (idea 57). Everything here is pure: text or a parsed dashboard
 * in, findings out. bin/dcp-lint.js is the file reader and printer around it.
 *
 * There is no hass, so messages are English from the bundled locale, and nothing here can
 * know which entities, areas or labels exist. It checks what the files alone can tell:
 * placeholders, declarations, template names, unused templates, extends: loops and
 * deprecated templates still in use.
 */
import { CORE_SCHEMA, defineScalarTag, load, NOT_RESOLVED } from 'js-yaml';
import { LovelaceConfig } from 'custom-card-helpers';
import { LintFinding, lintTemplateCounted, missingDashSpaces } from './lint';
import { functionNamesOf, isFunctionTemplate } from './functions';
import { isItemTemplate } from './structure';
import {
  checkDashboard,
  collectDefaults,
  ignoredCodesOf,
  collectSharedDeclarations,
  collectRawTemplates,
  collectTemplates,
  deprecatedInUse,
  extendsLoops,
  templateNameOf,
  byDomainOf,
} from './templates';
import { THING_TYPE_KEYS } from './build';
import { CONSUMER_TYPES } from './variables';
import { TemplateConfig } from './types';
import { checkUnreadTemplateDefaults, checkUnreadVariables } from './unread';
import { localize } from './localize';
import { loopNames } from './variables';
import { placeholderJson } from './placeholder-text';
import {
  DASHBOARD_LINT_IGNORE_KEY,
  dashboardIgnoreCodes,
  isIgnoredFinding,
  unknownIgnoreFindings,
  dashboardWrittenCodes,
} from './lint-ignore';

export type CliLevel = 'error' | 'warning' | 'info';

export interface CliFinding {
  file: string;
  level: CliLevel;
  /** 1-based line the finding points at, when the text was available; 0 when it was not. */
  line: number;
  /** 1-based column on that line where the key it points at starts, when one is known. */
  column?: number;
  /** Where in the dashboard, written the way a person would point at it. */
  path: string;
  message: string;
  template?: string;
}

// The dashboard's shared defaults, and the findings about whose names a template reads.
const DEFAULTS_KEY = 'decluttering_defaults';
const NAME_FINDINGS = ['lint.undeclared', 'lint.undeclared_item', 'lint.target_unknown'];
const lineOrNone = (where: { line: number; column: number }): { line: number; column?: number } =>
  where.line ? where : { line: 0 };

// The CLI speaks English: there is no viewer whose language it could follow.
const EN = { language: 'en' };
const say = (key: string, params?: Record<string, unknown>): string => localize(key, params, EN);

/*
 * Home Assistant's own YAML tags. A dashboard file can carry `!include` and `!secret`, which
 * js-yaml rejects as unknown; here they stand in for themselves as text, so the rest of the
 * file is still checked. What an include would have brought in is not seen, and the summary
 * says so once when one was met.
 */
const HA_TAGS = [
  '!include',
  '!secret',
  '!include_dir_list',
  '!include_dir_named',
  '!include_dir_merge_list',
  '!include_dir_merge_named',
  '!env_var',
  '!input',
];
// The tags the parse in hand has met. Noted as each is resolved, so a `!include` that is only
// mentioned - in a comment, in a card's text - is not taken for one that brought something in.
let tagsMet = new Set<string>();
const HA_SCHEMA = CORE_SCHEMA.withTags(
  ...HA_TAGS.map((tag) =>
    defineScalarTag<string>(tag, {
      resolve: (source, isExplicit) => {
        if (!isExplicit) return NOT_RESOLVED;
        tagsMet.add(tag);
        return `${tag} ${source ?? ''}`.trim();
      },
      identify: () => false,
    }),
  ),
);

export interface ParsedDashboard {
  config: LovelaceConfig | null;
  /** The tags met while parsing, `!include` and friends, each once. */
  tags: string[];
  error?: string;
  /** Where the parser stopped, 1-based, when it said. */
  errorAt?: { line: number; column: number };
}

const isTagText = (value: unknown): boolean =>
  typeof value === 'string' && HA_TAGS.some((tag) => value === tag || value.startsWith(`${tag} `));

/*
 * What an `!include` stood for is not in the file, so the text standing in for it is taken
 * out again: a `views: !include views.yaml` must not be walked as if it were a list. Mappings
 * lose the key, lists lose the entry.
 */
function withoutTags(node: unknown): unknown {
  if (Array.isArray(node)) return node.filter((item) => !isTagText(item)).map(withoutTags);
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (!isTagText(value)) out[key] = withoutTags(value);
    }
    return out;
  }
  return node;
}

export function parseDashboard(text: string): ParsedDashboard {
  tagsMet = new Set();
  try {
    const config = load(text, { schema: HA_SCHEMA }) as LovelaceConfig | null;
    const tags = HA_TAGS.filter((tag) => tagsMet.has(tag));
    if (config === null || typeof config !== 'object' || Array.isArray(config)) {
      return { config: null, tags, error: 'not a mapping' };
    }
    return { config: (tags.length ? withoutTags(config) : config) as LovelaceConfig, tags };
  } catch (err) {
    const mark = (err as { mark?: { line?: unknown; column?: unknown } }).mark;
    const errorAt =
      mark && typeof mark.line === 'number' && typeof mark.column === 'number'
        ? { line: mark.line + 1, column: mark.column + 1 }
        : undefined;
    return { config: null, tags: [], error: (err as Error).message.split('\n')[0], ...(errorAt ? { errorAt } : {}) };
  }
}

/*
 * Where a template is in the text. Best effort, all of it: a finding without a line still says
 * its path. The text is read line by line rather than parsed again, so a line is only ever one
 * the file has.
 */
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const indentOf = (line: string): number => /^\s*/.exec(line)![0].length;
// Lines that say nothing about the shape: blank ones and comments.
const isFiller = (line: string): boolean => /^\s*(#|$)/.test(line);

/*
 * The 0-based line of `  name:` under `decluttering_templates:`, or -1. A comment or a blank
 * line at the left edge does not end the block (#579); the next top-level key does. Only the
 * keys at the block's own indent are templates - a `card:` inside one is not a template `card`.
 */
function definitionIndex(lines: string[], template: string): number {
  const asKey = new RegExp(`^(['"]?)${escapeRegExp(template)}\\1\\s*:(\\s|$)`);
  let inTemplates = false;
  let indent = -1;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^decluttering_templates\s*:/.test(line)) {
      inTemplates = true;
      indent = -1;
      continue;
    }
    if (isFiller(line)) continue;
    if (/^\S/.test(line)) {
      inTemplates = false;
      continue;
    }
    if (!inTemplates) continue;
    if (indent < 0) indent = indentOf(line);
    if (indentOf(line) === indent && asKey.test(line.slice(indentOf(line)))) return i;
  }
  return -1;
}

// The 0-based line of the first `template: name`, for a template the file does not define.
function cardIndex(lines: string[], template: string): number {
  const asCard = new RegExp(`^\\s*(-\\s+)?template:\\s*['"]?${escapeRegExp(template)}['"]?\\s*$`);
  return lines.findIndex((line) => asCard.test(line));
}

/*
 * The 1-based line a template is defined on: `  name:` under `decluttering_templates:`, or,
 * when the file defines it nowhere, the first `template: name` of a card. 0 when neither.
 */
export function lineOf(text: string | undefined, template: string): number {
  return lineOfPath(text, template, '').line;
}

/*
 * A flow collection on one line - `{ type: markdown, content: a }` or `[{ message: x }, ...]` -
 * read from `from` on: the column of `key:` in it, or of the start of the n-th list item.
 * -1 when it is not there.
 */
function flowKey(line: string, from: number, key: string): number {
  const match = new RegExp(`[{,]\\s*((['"]?)${escapeRegExp(key)}\\2\\s*:)`).exec(line.slice(from));
  return match ? from + match.index + match[0].length - match[1].length : -1;
}

function flowItem(line: string, from: number, index: number): number {
  const open = line.indexOf('[', from);
  if (open < 0) return -1;
  let depth = 0;
  let count = 0;
  let quote = '';
  for (let i = open + 1; i < line.length; i++) {
    const char = line[i];
    if (quote) {
      if (char === quote) quote = '';
      continue;
    }
    if (depth === 0) {
      if (char === ']') return -1;
      if (char === ',') {
        count++;
        continue;
      }
      if (count === index && !/\s/.test(char)) return i;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === '[' || char === '{') depth++;
    else if (char === ']' || char === '}') depth--;
  }
  return -1;
}

function segmentsOf(path: string): (string | number)[] {
  const segments: (string | number)[] = [];
  const pattern = /\[(\d+)\]|([^.[\]]+)/g;
  for (let match = pattern.exec(path); match; match = pattern.exec(path)) {
    segments.push(match[1] !== undefined ? Number(match[1]) : match[2]);
  }
  return segments;
}

/**
 * The line and column a path inside a template points at (#579): `card.entities[0].name` is
 * walked down from the template's own line, one key or list item at a time. Where a step
 * cannot be found, the deepest line found so far stands - at least the template's. The
 * column is 1-based, where the key starts (after any `- `); 1 when there is no line.
 */
export function lineOfPath(text: string | undefined, template: string, path: string): { line: number; column: number } {
  if (!text) return { line: 0, column: 1 };
  const lines = text.split('\n');
  const defined = definitionIndex(lines, template);
  if (defined < 0) {
    const card = cardIndex(lines, template);
    if (card < 0) return { line: 0, column: 1 };
    return { line: card + 1, column: lines[card].indexOf('template') + 1 };
  }
  return descend(lines, defined, path);
}

/**
 * The line and column of a path that starts at a key of the dashboard itself:
 * `decluttering_defaults.shade`. The key's own line when the rest cannot be followed; line 0
 * when the file has no such key.
 */
export function lineOfTopPath(text: string | undefined, path: string): { line: number; column: number } {
  if (!text) return { line: 0, column: 1 };
  const [top, ...rest] = segmentsOf(path);
  if (typeof top !== 'string') return { line: 0, column: 1 };
  const lines = text.split('\n');
  const asKey = new RegExp(`^(['"]?)${escapeRegExp(top)}\\1\\s*:(\\s|$)`);
  const defined = lines.findIndex((line) => asKey.test(line));
  if (defined < 0) return { line: 0, column: 1 };
  return descend(
    lines,
    defined,
    rest.map((segment) => (typeof segment === 'number' ? `[${segment}]` : segment)).join('.'),
  );
}

/* The walk both of those make: down from the line a key is on, one key or list item at a time. */
function descend(lines: string[], defined: number, path: string): { line: number; column: number } {
  // Where the walk is: a line, the column its node starts at, and the indent its children
  // must be deeper than - a key's own, or a list item's `- `.
  let row = defined;
  let column = indentOf(lines[defined]);
  let floor = column;
  let item = false;
  // On a line with a flow collection, the rest of the path is read along that line.
  let flow = -1;
  for (const segment of segmentsOf(path)) {
    if (flow < 0 && !item) {
      const value = /^(['"]?)[^'"]*\1\s*:\s*(?=[[{])/.exec(lines[row].slice(column));
      if (value) flow = column + value[0].length;
    }
    if (flow >= 0) {
      const next =
        typeof segment === 'number' ? flowItem(lines[row], flow, segment) : flowKey(lines[row], flow, segment);
      if (next < 0) break;
      column = next;
      flow = next;
      continue;
    }
    if (typeof segment === 'number') {
      // The n-th `- ` below a key, at the indent of the first one; a list may sit at the key's
      // own indent.
      if (item) break;
      let dash = -1;
      let count = -1;
      let hit = -1;
      for (let i = row + 1; i < lines.length; i++) {
        const line = lines[i];
        if (isFiller(line)) continue;
        const indent = indentOf(line);
        const isDash = /^-(\s|$)/.test(line.slice(indent));
        if (indent < column || (indent === column && !isDash)) break;
        if (dash < 0) {
          if (!isDash) break;
          dash = indent;
        }
        if (indent < dash) break;
        if (indent === dash && isDash && ++count === segment) {
          hit = i;
          break;
        }
      }
      if (hit < 0) break;
      row = hit;
      floor = dash;
      column = dash + (/^-\s*/.exec(lines[hit].slice(dash))?.[0].length ?? 1);
      item = true;
      continue;
    }
    const asKey = new RegExp(`^(['"]?)${escapeRegExp(segment)}\\1\\s*:(\\s|$)`);
    // A list item's first key can share its line: `- message: x`.
    const sameLine = item && lines[row].slice(column).trim() !== '';
    if (sameLine && asKey.test(lines[row].slice(column))) {
      item = false;
      floor = column;
      continue;
    }
    // The children sit at one indent: the first child's, or the item's content column.
    let child = sameLine ? column : -1;
    let hit = -1;
    for (let i = row + 1; i < lines.length; i++) {
      const line = lines[i];
      if (isFiller(line)) continue;
      const indent = indentOf(line);
      if (indent <= floor) break;
      if (child < 0) child = indent;
      if (indent === child && asKey.test(line.slice(indent))) {
        hit = i;
        break;
      }
    }
    if (hit < 0) break;
    row = hit;
    column = floor = indentOf(lines[hit]);
    item = false;
  }
  return { line: row + 1, column: column + 1 };
}

/**
 * Every finding for one dashboard. `text` is only used to point at lines. With `partial`,
 * something was brought in from another file and not seen, so nothing is said about what
 * is used or unused: a template may be used in the part that was not read.
 *
 * `borrowed` are templates the dashboard uses without defining them - from the dashboards in
 * decluttering_templates_from, or the library dashboard - read from the files that define
 * them (#597). A card naming one, or an extends: parent among them, is not missing, and an
 * item or function template among them may head a placeholder.
 */
export function lintDashboard(
  config: LovelaceConfig | null | undefined,
  file: string,
  text?: string,
  partial = false,
  borrowed: Record<string, TemplateConfig> = {},
): CliFinding[] {
  return lintDashboardCounted(config, file, text, partial, borrowed).findings;
}

/** lintDashboard, with how many findings lint_ignore and decluttering_lint_ignore left out (#586). */
export function lintDashboardCounted(
  config: LovelaceConfig | null | undefined,
  file: string,
  text?: string,
  partial = false,
  borrowed: Record<string, TemplateConfig> = {},
): { findings: CliFinding[]; ignored: number } {
  const findings: CliFinding[] = [];
  // What lint_ignore and decluttering_lint_ignore switch off (#586) is left out, and counted.
  let ignored = 0;
  const dashboardIgnore = dashboardIgnoreCodes(config);
  const quiet = ignoredCodesOf(config, borrowed);
  const off = (code: string, template: string, count = 1): boolean => {
    if (!quiet(template).has(code)) return false;
    ignored += count;
    return true;
  };
  // The template's line and the column its key starts at, for the findings about a whole template.
  const at = (template: string | undefined): { line: number; column?: number } => {
    if (!template) return { line: 0 };
    const where = lineOfPath(text, template, '');
    return where.line ? where : { line: 0 };
  };
  // Shapes nothing below can read. Said, rather than passed over as a dashboard with no views or
  // a template with nothing wrong in it.
  const views = (config as { views?: unknown } | null | undefined)?.views;
  if (views !== undefined && views !== null && !Array.isArray(views)) {
    findings.push({ file, level: 'error', line: 0, path: 'views', message: 'views: should be a list of views' });
    config = { ...(config as LovelaceConfig), views: [] };
  }
  const templates = collectTemplates(config);
  for (const name of Object.keys(templates).sort()) {
    const template = templates[name] as unknown;
    if (template !== null && template !== undefined && (typeof template !== 'object' || Array.isArray(template))) {
      findings.push({
        file,
        level: 'error',
        ...at(name),
        path: name,
        message: `The template "${name}" should be a mapping with a card:, row:, badge: or element: in it`,
        template: name,
      });
    } else if (template !== null && template !== undefined) {
      // `card:` with nothing under it - the key is there, the content is not.
      const written = THING_TYPE_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(template, key));
      const empty = written.filter((key) => (template as Record<string, unknown>)[key] == null);
      if (empty.length && empty.length === written.length) {
        findings.push({
          file,
          level: 'error',
          ...at(name),
          path: `${name}.${empty[0]}`,
          message: `The template "${name}" has ${empty[0]}: with nothing under it, so there is nothing to build`,
          template: name,
        });
      }
    }
  }
  // An extends: entry that is not a name - a number, a mapping, an empty line - is passed over.
  for (const [name, definition] of Object.entries(collectRawTemplates(config))) {
    const parents = (definition as { extends?: unknown } | null)?.extends;
    if (parents === undefined) continue;
    const entries = Array.isArray(parents) ? parents : [parents];
    entries.forEach((entry, index) => {
      if (typeof entry === 'string' && entry) return;
      findings.push({
        file,
        level: 'warning',
        ...lineOrNone(lineOfPath(text, name, Array.isArray(parents) ? `extends[${index}]` : 'extends')),
        path: `${name}.extends`,
        message: `extends: ${JSON.stringify(entry) ?? 'null'} is not a template name, so it is skipped`,
        template: name,
      });
    });
  }
  // A card's template: that names nothing: left out, empty, or a list or mapping.
  const cardTemplates = (node: unknown, path: string): void => {
    if (Array.isArray(node)) {
      node.forEach((item, index) => cardTemplates(item, `${path}[${index}]`));
      return;
    }
    if (!node || typeof node !== 'object') return;
    const card = node as Record<string, unknown>;
    if (typeof card.type === 'string' && CONSUMER_TYPES.includes(card.type) && byDomainOf(card) === undefined) {
      if (!templateNameOf(card.template)) {
        const where = lineOfTopPath(text, `${path}.template`);
        findings.push({
          file,
          level: 'error',
          ...lineOrNone(where.line ? where : lineOfTopPath(text, path)),
          path: `${path}.template`,
          message:
            card.template === undefined || card.template === null || card.template === ''
              ? 'This card has no template: to build from'
              : `template: should be one template's name, not ${JSON.stringify(card.template)}`,
        });
      }
    }
    for (const [key, value] of Object.entries(card)) cardTemplates(value, `${path}.${key}`);
  };
  cardTemplates((config as { views?: unknown } | null | undefined)?.views, 'views');
  const shared = collectSharedDeclarations(config).map((declaration) => declaration.name);
  // A code decluttering_lint_ignore does not know is said at its own line, with its near miss.
  for (const unknown of unknownIgnoreFindings(dashboardWrittenCodes(config), DASHBOARD_LINT_IGNORE_KEY)) {
    findings.push({
      file,
      level: 'warning',
      ...lineOrNone(lineOfTopPath(text, DASHBOARD_LINT_IGNORE_KEY)),
      path: DASHBOARD_LINT_IGNORE_KEY,
      message:
        say(unknown.key, unknown.params) +
        (unknown.params.closest ? say('error.did_you_mean', { closest: unknown.params.closest }) : ''),
    });
  }

  // The dashboard's own template wins a name it shares with a borrowed one.
  const reachable = { ...borrowed, ...templates };
  const functions = functionNamesOf(reachable);
  // Item and function templates are reached by name through a placeholder head -
  // `[[row_item|with]]` - so that name is not a variable nobody declared (#590). The editor
  // passes the same names.
  const known = [
    ...shared,
    ...Object.keys(reachable).filter((name) => isItemTemplate(reachable[name]) || isFunctionTemplate(reachable[name])),
  ];
  /*
   * The dashboard's decluttering_defaults are folded into every template's `default:` for a
   * build. Linted that way, a slip in one of them was said once for each template, at a
   * `default[5]` the template never wrote. So each template is linted with its own defaults,
   * the shared names counted as given, and the shared block is linted once below, where it is.
   */
  const sharedDefaults = collectDefaults(config);
  const written = sharedDefaults.length
    ? collectTemplates({ ...(config as LovelaceConfig), [DEFAULTS_KEY]: undefined } as LovelaceConfig)
    : templates;
  for (const entry of sharedDefaults) known.push(...Object.keys(entry));
  // Resolved templates hold variables: as a list, so a key written `-name:` (#590) is looked for as written.
  const raw = collectRawTemplates(config);
  // What the dashboard's `|as:` steps name a repeat's entry (#630): an item template may read those.
  const loops = loopNames(placeholderJson([reachable, config]) ?? '');
  for (const name of Object.keys(templates).sort()) {
    const linted = lintTemplateCounted(written[name] ?? templates[name], known, {
      name,
      functions,
      ignore: dashboardIgnore,
      loopNames: loops,
    });
    const all = [...linted.findings, ...linted.ignored];
    const dashes = missingDashSpaces(raw[name]).filter((one) => !all.some((seen) => seen.path === one.path));
    const dashesKept = dashes.filter((one) => !isIgnoredFinding(one, quiet(name)));
    // Counted as they would have been shown: one for each name of an undeclared list (#579).
    for (const each of [...linted.ignored, ...dashes.filter((one) => !dashesKept.includes(one))]) {
      ignored += each.names && each.names.length > 1 ? each.names.length : 1;
    }
    for (const finding of [...linted.findings, ...dashesKept]) {
      // A code lint_ignore does not know (#586) names its near miss, as the editor does.
      const hint =
        finding.params.closest && finding.key === 'lint.ignore_unknown'
          ? say('error.did_you_mean', { closest: finding.params.closest })
          : '';
      // Several variables read but not declared: one finding each, at the place it is read,
      // so a long list is not one line nobody can act on (#579). The editor keeps the one.
      const parts =
        finding.names && finding.names.length > 1
          ? finding.names.map((one) => ({ path: one.path, message: say(finding.key, { names: one.name }) }))
          : [{ path: finding.path, message: say(finding.key, finding.params) + hint }];
      for (const part of parts) {
        const where = lineOfPath(text, name, part.path);
        findings.push({
          file,
          level: finding.level,
          ...(where.line ? where : { line: 0 }),
          path: part.path ? `${name}.${part.path}` : name,
          message: part.message,
          template: name,
        });
      }
    }
  }

  // The shared block itself: how its placeholders are written. Whose names they read is each template's affair.
  const sharedBlock = (config as unknown as Record<string, unknown> | null | undefined)?.[DEFAULTS_KEY];
  if (sharedBlock && typeof sharedBlock === 'object') {
    // The shared block is the dashboard's own, so its decluttering_lint_ignore covers it (#586).
    const linted = lintTemplateCounted({ default: sharedBlock } as TemplateConfig, known, {
      functions,
      ignore: dashboardIgnore,
    });
    const counts = (finding: LintFinding): boolean =>
      !NAME_FINDINGS.includes(finding.key) && finding.path.startsWith('default');
    ignored += linted.ignored.filter(counts).length;
    for (const finding of linted.findings) {
      if (!counts(finding)) continue;
      const path = DEFAULTS_KEY + finding.path.slice('default'.length);
      const where = lineOfTopPath(text, path);
      findings.push({
        file,
        level: finding.level,
        ...(where.line ? where : { line: 0 }),
        path,
        message: say(finding.key, finding.params),
      });
    }
  }

  const health = partial
    ? {
        missingTemplates: [],
        missingParents: [],
        unsetVariables: [],
        unusedTemplates: [],
        unknownKeys: [],
        unknownTemplateDefaults: [],
      }
    : checkDashboard(config, Object.keys(borrowed), { keepIgnored: true });
  for (const missing of health.missingParents) {
    findings.push({
      file,
      level: 'error',
      ...at(missing.template),
      path: `${missing.template}.extends`,
      message:
        say('tools.health_missing_parent', { template: missing.template, parent: missing.parent }) +
        (missing.closest ? say('error.did_you_mean', { closest: missing.closest }) : ''),
      template: missing.template,
    });
  }
  for (const missing of health.missingTemplates) {
    // `name:` with nothing under it is there, but empty: said so, rather than "doesn't exist".
    // One nothing uses is only unused, below.
    if (Object.prototype.hasOwnProperty.call(templates, missing.template)) {
      if (templates[missing.template] == null) {
        findings.push({
          file,
          level: 'error',
          ...at(missing.template),
          path: missing.template,
          message: `The template "${missing.template}" is empty. Give it a card:, row:, badge: or element:, or take it out`,
          template: missing.template,
        });
      }
      continue;
    }
    findings.push({
      file,
      level: 'error',
      ...at(missing.template),
      path: `template: ${missing.template}`,
      message:
        say('error.template_missing', { template: missing.template }) +
        (missing.closest ? say('error.did_you_mean', { closest: missing.closest }) : ''),
      template: missing.template,
    });
  }
  // A borrowed item or function template heads a placeholder rather than waiting for a card to
  // set it, but the sweep only knows the dashboard's own (#597).
  const unsetVariables = health.unsetVariables
    .map((unset) => ({
      ...unset,
      names: unset.names.filter(
        (name) => !(Object.prototype.hasOwnProperty.call(borrowed, name) && known.includes(name)),
      ),
    }))
    .filter((unset) => unset.names.length);
  for (const unset of unsetVariables) {
    if (off('unset', unset.template)) continue;
    findings.push({
      file,
      level: 'warning',
      ...at(unset.template),
      path: `template: ${unset.template}`,
      message: say('tools.health_unset', {
        template: unset.template,
        names: unset.names.join(', '),
        count: unset.count,
      }),
      template: unset.template,
    });
  }
  for (const unused of health.unusedTemplates) {
    if (off('unused', unused)) continue;
    findings.push({
      file,
      level: 'warning',
      ...at(unused),
      path: unused,
      message: say('tools.health_unused', { names: unused }),
      template: unused,
    });
  }

  for (const unknown of health.unknownKeys) {
    if (off('unknown_key', unknown.template)) continue;
    findings.push({
      file,
      level: 'warning',
      ...at(unknown.template),
      path: `${unknown.template}.${unknown.key}`,
      message:
        say('tools.health_unknown_key', { template: unknown.template, key: unknown.key }) +
        (unknown.closest ? say('error.did_you_mean', { closest: unknown.closest }) : ''),
      template: unknown.template,
    });
  }
  for (const unknown of health.unknownTemplateDefaults) {
    findings.push({
      file,
      level: 'warning',
      ...lineOrNone(lineOfTopPath(text, `decluttering_template_defaults.${unknown.template}`)),
      path: `decluttering_template_defaults.${unknown.template}`,
      message:
        say('tools.health_unknown_template_defaults', { template: unknown.template }) +
        (unknown.closest ? say('error.did_you_mean', { closest: unknown.closest }) : ''),
    });
  }
  for (const unread of partial ? [] : checkUnreadTemplateDefaults(templates)) {
    if (off('unread', unread.template)) continue;
    const path = `decluttering_template_defaults.${unread.template}.${unread.name}`;
    findings.push({
      file,
      level: 'warning',
      ...lineOrNone(lineOfTopPath(text, path)),
      path,
      message:
        say('tools.health_unread_template_defaults', { template: unread.template, name: unread.name }) +
        (unread.closest ? say('error.did_you_mean', { closest: unread.closest }) : ''),
      template: unread.template,
    });
  }
  for (const unread of partial ? [] : checkUnreadVariables(config, templates)) {
    if (off('unread', unread.template)) continue;
    const extra =
      unread.where === 'for_each'
        ? say('tools.health_unread_for_each')
        : unread.where === 'overrides'
          ? say('tools.health_unread_overrides')
          : '';
    findings.push({
      file,
      level: 'warning',
      ...at(unread.template),
      path: `template: ${unread.template}`,
      message:
        say('tools.health_unread', {
          template: unread.template,
          view: unread.view.title,
          name: unread.name,
          count: unread.count,
        }) + extra,
      template: unread.template,
    });
  }

  for (const loop of extendsLoops(config)) {
    findings.push({
      file,
      level: 'error',
      ...at(loop[0]),
      path: loop[0],
      message: say('tools.health_extends_loop', { path: loop.join(' → ') }),
      template: loop[0],
    });
  }

  for (const retired of partial ? [] : deprecatedInUse(config)) {
    if (off('deprecated', retired.template)) continue;
    const uses = [
      ...retired.views.map((view) => say('tools.health_view_uses', { view: view.title, count: view.count })),
      ...retired.templates.map((name) => say('tools.health_template_uses', { name })),
    ].join(', ');
    findings.push({
      file,
      level: 'info',
      ...at(retired.template),
      path: retired.template,
      message: retired.message
        ? say('tools.health_deprecated_because', { template: retired.template, message: retired.message, uses })
        : say('tools.health_deprecated', { template: retired.template, uses }),
      template: retired.template,
    });
  }

  const order: Record<CliLevel, number> = { error: 0, warning: 1, info: 2 };
  findings.sort(
    (a, b) =>
      a.line - b.line ||
      (a.column ?? 0) - (b.column ?? 0) ||
      order[a.level] - order[b.level] ||
      a.path.localeCompare(b.path),
  );
  return { findings, ignored };
}

// The keys one of which makes a mapping a template: something to build, or a parent to build it from.
const TEMPLATE_BODY_KEYS = ['card', 'row', 'badge', 'element', 'group', 'item', 'function', 'dashboard', 'extends'];

/**
 * Whether a file is the templates themselves rather than a dashboard: what
 * `decluttering_templates: !include templates.yaml` brings in, each top-level key a template's
 * name. No dashboard key in it, every entry a mapping, and at least one with something to build.
 */
export function isBareTemplates(config: unknown): boolean {
  if (!config || typeof config !== 'object' || Array.isArray(config)) return false;
  const entries = Object.entries(config as Record<string, unknown>);
  if (!entries.length) return false;
  if (
    entries.some(([key]) => key === 'views' || key === 'strategy' || key === 'title' || key.startsWith('decluttering_'))
  ) {
    return false;
  }
  const mappings = entries.every(([, value]) => !!value && typeof value === 'object' && !Array.isArray(value));
  return (
    mappings && entries.some(([, value]) => TEMPLATE_BODY_KEYS.some((key) => key in (value as Record<string, unknown>)))
  );
}

/**
 * The templates a file defines, in decluttering_templates and in custom:decluttering-template
 * cards, for --templates= (#597). Nothing in the file is linted; one that will not parse
 * gives none.
 */
export function templatesFromText(text: string): Record<string, TemplateConfig> {
  const parsed = parseDashboard(text);
  if (!parsed.config) return {};
  try {
    // A file of templates and nothing else gives every one of them.
    if (isBareTemplates(parsed.config)) {
      return collectTemplates({ decluttering_templates: parsed.config } as unknown as LovelaceConfig);
    }
    return collectTemplates(parsed.config);
  } catch {
    return {};
  }
}

/*
 * A file of templates and nothing else: each template is linted as a dashboard's would be.
 * What uses them is in another file, so nothing is said about a template nobody uses or a
 * variable no card sets. Lines are found by reading the text as the block it would be under
 * `decluttering_templates:`, and counted back to the file's own.
 */
function lintBare(
  config: LovelaceConfig | null,
  file: string,
  text: string,
  borrowed: Record<string, TemplateConfig>,
): { findings: CliFinding[]; ignored: number } {
  const asBlock = `decluttering_templates:\n${text
    .split('\n')
    .map((line) => (line.trim() ? `  ${line}` : line))
    .join('\n')}`;
  const wrapped = { decluttering_templates: config } as unknown as LovelaceConfig;
  const { findings, ignored } = lintDashboardCounted(wrapped, file, asBlock, true, borrowed);
  return {
    ignored,
    findings: findings.map((finding) =>
      finding.line > 0
        ? {
            ...finding,
            line: finding.line - 1,
            ...(finding.column !== undefined ? { column: Math.max(1, finding.column - 2) } : {}),
          }
        : finding,
    ),
  };
}

/** Parse and lint one file's text. A file that will not parse is one error. */
export function lintText(
  text: string,
  file: string,
  borrowed: Record<string, TemplateConfig> = {},
): { findings: CliFinding[]; tags: string[]; ignored: number } {
  const parsed = parseDashboard(text);
  if (parsed.error !== undefined) {
    return {
      findings: [
        {
          file,
          level: 'error',
          // At the place the parser stopped, so an editor opens on the line to fix.
          ...(parsed.errorAt ?? { line: 0 }),
          path: '',
          message: `could not read the file as a dashboard: ${parsed.error}`,
        },
      ],
      tags: parsed.tags,
      ignored: 0,
    };
  }
  try {
    if (isBareTemplates(parsed.config)) return { ...lintBare(parsed.config, file, text, borrowed), tags: parsed.tags };
    return {
      ...lintDashboardCounted(parsed.config, file, text, parsed.tags.length > 0, borrowed),
      tags: parsed.tags,
    };
  } catch (err) {
    // A shape no check expected: one finding for the file, and the files after it are still read.
    return {
      findings: [
        {
          file,
          level: 'error',
          line: 0,
          path: '',
          message: `could not check the file: ${(err as Error).message.split('\n')[0]}`,
        },
      ],
      tags: parsed.tags,
      ignored: 0,
    };
  }
}

export interface Summary {
  errors: number;
  warnings: number;
  infos: number;
  files: number;
  /** Findings lint_ignore and decluttering_lint_ignore left out (#586), when there were any. */
  ignored?: number;
}

export function summarise(findings: CliFinding[], files: number, ignored = 0): Summary {
  return {
    errors: findings.filter((finding) => finding.level === 'error').length,
    warnings: findings.filter((finding) => finding.level === 'warning').length,
    infos: findings.filter((finding) => finding.level === 'info').length,
    files,
    ...(ignored > 0 ? { ignored } : {}),
  };
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`;

export function summaryLine(summary: Summary, ms?: number): string {
  const parts = [plural(summary.errors, 'error'), plural(summary.warnings, 'warning'), `${summary.infos} info`];
  // What was left out on purpose is still counted, so nothing disappears quietly (#586).
  const ignored = summary.ignored ? `, ${say('cli.ignored', { count: summary.ignored })}` : '';
  return `${parts.join(', ')} in ${plural(summary.files, 'file')}${ignored}${ms !== undefined ? ` · ${(ms / 1000).toFixed(1)} s` : ''}`;
}

export type CliFormat = 'text' | 'github' | 'vscode' | 'json';

/**
 * The findings as the terminal shows them, grouped by file, as GitHub workflow annotations,
 * or one `file:line:column: level: message` line each for a VS Code problem matcher.
 */
export function formatFindings(findings: CliFinding[], format: CliFormat = 'text'): string {
  if (format === 'json') return JSON.stringify(findings, null, 2);
  if (format === 'vscode') {
    // A finding with no line points at the top of the file, and one with no column at the start
    // of its line. A line break in a message or path would split one problem into two, so each
    // becomes a space.
    const flat = (text: string): string => text.replace(/\r\n|\r|\n/g, ' ');
    return findings
      .map((finding) => {
        const message = flat(`${finding.message}${finding.path ? ` (${finding.path})` : ''}`);
        return `${finding.file}:${finding.line || 1}:${finding.column || 1}: ${finding.level}: ${message}`;
      })
      .join('\n');
  }
  if (format === 'github') {
    return findings
      .map((finding) => {
        const kind = finding.level === 'info' ? 'notice' : finding.level;
        const where = finding.line ? `,line=${finding.line}${finding.column ? `,col=${finding.column}` : ''}` : '';
        // Escaped the way the runner reads a workflow command: a template's name or a path
        // comes from the file being linted, and a carriage return in one started a command of
        // its own - an annotation on any file, or `::add-mask::` (review 2026-11-29).
        const data = (text: string): string => text.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
        const property = (text: string): string => data(text).replace(/:/g, '%3A').replace(/,/g, '%2C');
        const message = data(`${finding.message}${finding.path ? ` (${finding.path})` : ''}`);
        return `::${kind} file=${property(finding.file)}${where}::${message}`;
      })
      .join('\n');
  }
  const lines: string[] = [];
  let current: string | undefined;
  for (const finding of findings) {
    if (finding.file !== current) {
      current = finding.file;
      lines.push(current);
    }
    const where = finding.line ? `${finding.line}` : '-';
    lines.push(
      `  ${finding.level.padEnd(7)} ${where.padStart(4)}  ${finding.message}${finding.path ? `  [${finding.path}]` : ''}`,
    );
  }
  return lines.join('\n');
}

/** 1 when anything is an error, else 0. Usage and unreadable files are the caller's 2. */
export function exitCodeFor(findings: CliFinding[]): 0 | 1 {
  return findings.some((finding) => finding.level === 'error') ? 1 : 0;
}
