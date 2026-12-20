import { closestTemplate } from './closest';

/* eslint-disable @typescript-eslint/no-explicit-any */

/*
 * Kinds of finding switched off on purpose (#586). Some findings are right in general and wrong
 * for one setup: a dashboard that only keeps templates for others to borrow has every one of
 * them "unused", and an author may leave variables undeclared on purpose. A template's own
 * `lint_ignore:` and the dashboard's `decluttering_lint_ignore:` name the kinds not to report.
 *
 * Only what is reported changes, never how a card builds. Errors - a missing template or
 * parent, an extends: loop, a template that is not a mapping, a file that cannot be read -
 * have no code here, so they can never be switched off.
 */

/** The template key: codes for findings about this template. Not inherited through extends:. */
export const LINT_IGNORE_KEY = 'lint_ignore';

/** The dashboard key, next to decluttering_templates: codes for every template the dashboard defines. */
export const DASHBOARD_LINT_IGNORE_KEY = 'decluttering_lint_ignore';

/** The health checks that can be switched off, by code. */
export const HEALTH_IGNORE_CODES: readonly string[] = ['unused', 'unset', 'unread', 'unknown_key', 'deprecated'];

/** Every finding lintTemplate gives, by its locale key without `lint.`. */
export const LINT_IGNORE_CODES: readonly string[] = [
  'after_default',
  'check_condition_malformed',
  'check_key_unknown',
  'check_level_unknown',
  'check_no_condition',
  'check_not_mapping',
  'checks_not_list',
  'condition_malformed',
  'condition_reads_itself',
  'default_not_list',
  'editor_hide_unknown',
  'function_shadowed',
  'group_not_mapping',
  'group_unused',
  'groups_not_mapping',
  'language_entry_not_mapping',
  'language_not_mapping',
  'mixed_repeat_source',
  'parameters_without_function',
  'stray_close',
  'strict_unknown',
  'target_unknown',
  'translation_missing_in',
  'translation_unknown',
  'unclosed',
  'undeclared',
  'undeclared_item',
  'unknown_step',
  'unknown_type',
  'variable_missing_dash_space',
];

/** Every code either key can name. */
export const IGNORE_CODES: readonly string[] = [...HEALTH_IGNORE_CODES, ...LINT_IGNORE_CODES];

/** The warning for a code nobody knows. It is never switched off itself. */
export const IGNORE_UNKNOWN_KEY = 'lint.ignore_unknown';

/** Whether a lint finding is one the codes switch off. The warning about an unknown code never is. */
export function isIgnoredFinding(finding: { key: string }, codes: ReadonlySet<string> | readonly string[]): boolean {
  if (finding.key === IGNORE_UNKNOWN_KEY || !finding.key.startsWith('lint.')) return false;
  const code = finding.key.slice('lint.'.length);
  const has = (one: string): boolean =>
    Array.isArray(codes) ? codes.includes(one) : (codes as ReadonlySet<string>).has(one);
  // `undeclared` covers an item template's own wording of the same finding (#593).
  return has(code) || (code === 'undeclared_item' && has('undeclared'));
}

/** The codes a key gives: one text or a list of them; anything else gives none. */
export function ignoreCodes(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return list.filter((each): each is string => typeof each === 'string').map((each) => each.trim());
}

/*
 * Everything a key holds, as text, for the warning about codes nobody knows: a number, true, a
 * mapping or a list inside the list switches nothing off, so it is said rather than dropped.
 */
export function writtenIgnoreCodes(value: unknown): string[] {
  const list = Array.isArray(value) ? value : value === undefined || value === null ? [] : [value];
  return list
    .filter((each) => each !== undefined && each !== null)
    .map((each) => (typeof each === 'string' ? each.trim() : (JSON.stringify(each) ?? String(each))));
}

/** Everything a dashboard's `decluttering_lint_ignore:` holds, as text, for the unknown-code warning. */
export function dashboardWrittenCodes(ll: unknown): string[] {
  return ll && typeof ll === 'object' ? writtenIgnoreCodes((ll as any)[DASHBOARD_LINT_IGNORE_KEY]) : [];
}

/** The codes a template's own `lint_ignore:` names. */
export function templateIgnoreCodes(template: unknown): string[] {
  return template && typeof template === 'object' ? ignoreCodes((template as any)[LINT_IGNORE_KEY]) : [];
}

/** The codes a dashboard's `decluttering_lint_ignore:` names. */
export function dashboardIgnoreCodes(ll: unknown): string[] {
  return ll && typeof ll === 'object' ? ignoreCodes((ll as any)[DASHBOARD_LINT_IGNORE_KEY]) : [];
}

export interface UnknownIgnoreCode {
  code: string;
  closest?: string;
}

/** The codes in a list that are not a kind of finding that can be switched off, each once. */
export function unknownIgnoreCodes(codes: string[]): UnknownIgnoreCode[] {
  const seen = new Set<string>();
  const found: UnknownIgnoreCode[] = [];
  for (const code of codes) {
    if (IGNORE_CODES.includes(code) || seen.has(code)) continue;
    seen.add(code);
    const closest = closestTemplate(code, [...IGNORE_CODES]);
    found.push(closest ? { code, closest } : { code });
  }
  return found;
}

/** The lint warnings for the unknown codes in a key: `lint_ignore` or `decluttering_lint_ignore`. */
export function unknownIgnoreFindings(
  codes: string[],
  key: string,
): { level: 'warning'; key: string; params: Record<string, string>; path: string }[] {
  return unknownIgnoreCodes(codes).map((unknown) => ({
    level: 'warning',
    key: IGNORE_UNKNOWN_KEY,
    params: {
      key,
      code: unknown.code,
      codes: IGNORE_CODES.join(', '),
      ...(unknown.closest ? { closest: unknown.closest } : {}),
    },
    path: key,
  }));
}
