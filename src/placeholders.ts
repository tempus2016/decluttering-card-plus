/* eslint-disable @typescript-eslint/no-explicit-any */

/*
 * The placeholders a template writes, each once, as written - `[[name|default:x]]`,
 * nesting included - for the Try a placeholder tool (idea 28) to offer in its dropdown.
 */

import { placeholderJson } from './placeholder-text';

// The parts of a template that are substituted into; a description mentioning `[[name]]` is prose.
const CONTENT_KEYS = [
  'card',
  'badge',
  'row',
  'element',
  'group',
  'style',
  'let',
  'default',
  'defaults',
  'grid_options',
  'name',
  // A page template's whole dashboard (idea 33).
  'dashboard',
  // A function template's result (#307).
  'function',
];

// A placeholder, with up to two levels of placeholder nested inside it. Each level takes one
// character at a time (never `[^[\]]*` inside `*`): a nested quantifier backtracks
// exponentially when a stray `[` has no closing `]]`, as in button-card JavaScript (#403).
const CHAR = '[^[\\]]';
const ONE = `\\[\\[${CHAR}*\\]\\]`;
const TWO = `\\[\\[(?:${CHAR}|${ONE})*\\]\\]`;
const PLACEHOLDER_ANY = new RegExp(`\\[\\[(?:${CHAR}|${TWO})*\\]\\]`, 'g');

/** Every distinct placeholder in `text`, outermost ones, in order of first appearance. */
export function placeholdersIn(text: string): string[] {
  const out: string[] = [];
  for (const match of text.match(PLACEHOLDER_ANY) ?? []) {
    // Escaped placeholders are meant to be seen, not substituted.
    if (match.startsWith('[[!')) continue;
    if (!out.includes(match)) out.push(match);
  }
  return out;
}

/** Every distinct placeholder a template's content writes. */
export function listPlaceholders(template: unknown): string[] {
  if (!template || typeof template !== 'object') return [];
  const out: string[] = [];
  for (const key of CONTENT_KEYS) {
    const value = (template as any)[key];
    if (value === undefined) continue;
    const text = typeof value === 'string' ? value : placeholderJson(value);
    for (const each of placeholdersIn(text)) if (!out.includes(each)) out.push(each);
  }
  return out;
}

const PLAIN_NAME = /^\[\[([\p{L}\p{N}_-]+)\]\]$/u;

/** The variables among some placeholders: those that are one name in brackets and nothing more. */
export function plainNames(placeholders: string[]): string[] {
  return placeholders.map((each) => PLAIN_NAME.exec(each)?.[1]).filter((name): name is string => name !== undefined);
}

function balanced(text: string): boolean {
  let depth = 0;
  for (const each of text.match(/\[\[|\]\]/g) ?? []) {
    depth += each === '[[' ? 1 : -1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/*
 * What was typed into a placeholder box, with its brackets put on when they were left out
 * (#667): `cam` is the variable, not the word. Text that holds a placeholder further along is
 * one itself only when it starts the way one does - `cam|default:[[x]]`, or `my_map.[[key]]`
 * when `my_map` is a variable. `sensor.[[room]]` and `is [[x]]` are text, and left as typed.
 */
export function asPlaceholder(typed: string, names: string[]): string {
  const text = typed.trim();
  if (!text) return '';
  if (!text.includes('[[') && !text.includes(']]')) return `[[${text}]]`;
  const start = /^([\p{L}\p{N}_-]+)([|.])/u.exec(text);
  if (!start || !balanced(text)) return typed;
  return start[2] === '|' || names.includes(start[1]) ? `[[${text}]]` : typed;
}
