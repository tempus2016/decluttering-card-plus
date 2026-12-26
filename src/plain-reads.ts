import { closingBracket } from './placeholder-text';
import { isBuiltinStep } from './variables';

/*
 * #646: everything a value is worked out from, when that can be told from how it is written.
 *
 * A card with item templates in it is built from many lists of variables that differ by the
 * few values each copy sets, and every one of them worked the same values out again: one
 * camera card asked whether the same sensor exists 815 times. An answer can be given again
 * under another list when every name it reads, and every name those read in turn, holds the
 * same there. That is only known for a value whose placeholders name what they read:
 * a plain name, with built-in steps. Anything else - a name with a placeholder in it, an item
 * template, a function, quoted text, a bracket left over - is not judged, and is worked out
 * under each list as before.
 */

// Steps that fill a body in from the list around it, and the one that writes a line each time it runs.
const NOT_JUDGED = /^(?:with|repeat|as|log|clean)(?::|$)/;
const PLAIN_HEAD = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\??$/;
const WORD = /[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?/g;

// What each text names, or undefined for one that is not judged. A text always reads the same.
const NAMED = new Map<string, readonly string[] | undefined>();
const MAX_TEXTS_KEPT = 4000;
const NOTHING: readonly string[] = [];

function addInside(inside: string, names: Set<string>): boolean {
  const parts: string[] = [];
  let part = '';
  for (let at = 0; at < inside.length; at += 1) {
    if (inside.startsWith('[[', at)) {
      const close = closingBracket(inside, at);
      if (close === -1 || !addInside(inside.slice(at + 2, close), names)) return false;
      // Which name is read is only known once the inner one is in: not in a head, nor for a name joined to it.
      if (!parts.length) return false;
      part += '\u0000';
      at = close + 1;
    } else if (inside[at] === '[' || inside[at] === ']') {
      return false;
    } else if (inside[at] === '|') {
      parts.push(part);
      part = '';
    } else part += inside[at];
  }
  parts.push(part);
  if (!PLAIN_HEAD.test(parts[0].trim())) return false;
  for (const word of parts[0].match(WORD) ?? []) names.add(word);
  for (const step of parts.slice(1)) {
    const written = step.trim();
    if (NOT_JUDGED.test(written) || !isBuiltinStep(written.replace(/\?$/, ''))) return false;
    // A step that reads a variable by name, handed one a placeholder works out.
    if (written.includes('\u0000') && /^(?:or|if|unless|merge):/.test(written)) return false;
    // Every word of an argument, though most steps take theirs as text: one too many only costs a match.
    const colon = written.indexOf(':');
    if (colon !== -1) for (const word of written.slice(colon + 1).match(WORD) ?? []) names.add(word);
  }
  return true;
}

function namesIn(text: string): readonly string[] | undefined {
  if (!text.includes('[') && !text.includes(']')) return NOTHING;
  if (NAMED.has(text)) return NAMED.get(text);
  const names = new Set<string>();
  let plain = true;
  for (let at = 0; plain && at < text.length; at += 1) {
    if (text.startsWith('[[', at)) {
      const close = closingBracket(text, at);
      plain = close !== -1 && addInside(text.slice(at + 2, close), names);
      at = close + 1;
    } else if (text[at] === '[' || text[at] === ']') plain = false;
  }
  const found = plain ? [...names] : undefined;
  if (NAMED.size >= MAX_TEXTS_KEPT) NAMED.clear();
  NAMED.set(text, found);
  return found;
}

// Whether every text in a value is judged, each one's names handed to `add`.
function eachName(value: unknown, add: (name: string) => void, seen: Set<object>): boolean {
  if (typeof value === 'string') {
    const names = namesIn(value);
    names?.forEach(add);
    return !!names;
  }
  if (!value || typeof value !== 'object') return true;
  if (seen.has(value)) return true;
  seen.add(value);
  return Object.entries(value).every(([key, item]) => eachName(key, add, seen) && eachName(item, add, seen));
}

/**
 * Every name `raw` reads, directly or by way of another, with the value it has in `values` -
 * undefined for one with none - or undefined when that cannot be told from how it is written.
 * `own` says whether a name stands for something other than its value, such as an item template.
 */
export function plainReads(
  raw: unknown,
  values: Record<string, unknown>,
  own: (name: string) => boolean,
): Map<string, unknown> | undefined {
  const reads = new Map<string, unknown>();
  const seen = new Set<object>();
  const waiting: string[] = [];
  const add = (word: string): void => {
    // `a.b.c` reads whatever of `a.b.c`, `a.b` and `a` there is.
    for (let name = word; name; name = name.slice(0, Math.max(0, name.lastIndexOf('.')))) {
      if (reads.has(name)) continue;
      reads.set(name, Object.prototype.hasOwnProperty.call(values, name) ? values[name] : undefined);
      waiting.push(name);
    }
  };
  if (!eachName(raw, add, seen)) return undefined;
  for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
    if (own(name) || !eachName(reads.get(name), add, seen)) return undefined;
  }
  return reads;
}

/** Whether every name read holds the same in `values`. */
export function readsTheSame(reads: Map<string, unknown>, values: Record<string, unknown>): boolean {
  for (const [name, value] of reads) {
    if ((Object.prototype.hasOwnProperty.call(values, name) ? values[name] : undefined) !== value) return false;
  }
  return true;
}
