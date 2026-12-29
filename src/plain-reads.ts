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
 * a plain name, with built-in steps, or
 *
 * - a `with:` or `repeat:` of an item template. Its body and its own values are read as part of
 *   the value, so every name in them counts, even one each copy sets for itself: one too many
 *   only costs a match. Without this a list made by repeats inside repeats was made from
 *   nothing again by every layer of the card that asked for it.
 * - a function template's step, which sees its value and its argument and nothing else.
 * - `icons.[[type]]`, where any `icons.` name may be the one that is read, so all of them count.
 *
 * Anything else - a name made some other way, quoted text, a bracket left over - is not judged,
 * and is worked out under each list as before.
 */

// The steps that write a line each time they run, or read a value by a name not written here.
const NOT_JUDGED = /^(?:log|clean)(?::|$)/;
// What goes with a `with:` or `repeat:` and is no step of its own.
const FILL_WORDS = /^(?:with|repeat|flat|entries|registry)$|^(?:with|repeat|as|empty):/;
const PLAIN_HEAD = /^[A-Za-z0-9_][A-Za-z0-9_.-]*\??$/;
// A mapping's name, and a key that is a placeholder and nothing else.
const KEYED_HEAD = /^([A-Za-z0-9_][A-Za-z0-9_-]*\.)\u0000\??$/;
const WORD = /[A-Za-z0-9_](?:[A-Za-z0-9_.-]*[A-Za-z0-9_])?/g;

/** What a text names: names, the start of names (`icons.`), and steps that are not built in. */
interface Named {
  names: readonly string[];
  starts: readonly string[];
  steps: readonly string[];
}

// What each text names, or undefined for one that is not judged. A text always reads the same.
const NAMED = new Map<string, Named | undefined>();
const MAX_TEXTS_KEPT = 4000;
const NOTHING: Named = { names: [], starts: [], steps: [] };

interface Found {
  names: Set<string>;
  starts: Set<string>;
  steps: Set<string>;
}

function addInside(inside: string, found: Found): boolean {
  const { names, starts, steps } = found;
  const parts: string[] = [];
  let part = '';
  for (let at = 0; at < inside.length; at += 1) {
    if (inside.startsWith('[[', at)) {
      const close = closingBracket(inside, at);
      if (close === -1 || !addInside(inside.slice(at + 2, close), found)) return false;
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
  const head = parts[0].trim();
  // Which name is read is only known once the inner one is in, but every one of the mapping's can be told.
  const keyed = KEYED_HEAD.exec(head);
  if (keyed) starts.add(keyed[1]);
  else if (!PLAIN_HEAD.test(head)) return false;
  for (const word of head.match(WORD) ?? []) names.add(word);
  for (const step of parts.slice(1)) {
    const written = step.trim();
    if (!written || NOT_JUDGED.test(written)) return false;
    const plain = written.replace(/\?$/, '');
    // A step that reads a variable by name, handed one a placeholder works out.
    if (written.includes('\u0000') && /^(?:or|if|unless|merge|with|repeat|as|empty):/.test(written)) return false;
    // Whether it is a function is not the text's to say.
    if (!FILL_WORDS.test(plain) && !isBuiltinStep(plain)) steps.add(plain.split(':')[0].trim());
    // Every word of an argument, though most steps take theirs as text: one too many only costs a match.
    const colon = written.indexOf(':');
    if (colon !== -1) for (const word of written.slice(colon + 1).match(WORD) ?? []) names.add(word);
  }
  return true;
}

function namesIn(text: string): Named | undefined {
  if (!text.includes('[') && !text.includes(']')) return NOTHING;
  if (NAMED.has(text)) return NAMED.get(text);
  const all: Found = { names: new Set(), starts: new Set(), steps: new Set() };
  let plain = true;
  for (let at = 0; plain && at < text.length; at += 1) {
    if (text.startsWith('[[', at)) {
      const close = closingBracket(text, at);
      plain = close !== -1 && addInside(text.slice(at + 2, close), all);
      at = close + 1;
    } else if (text[at] === '[' || text[at] === ']') plain = false;
  }
  const found = plain ? { names: [...all.names], starts: [...all.starts], steps: [...all.steps] } : undefined;
  if (NAMED.size >= MAX_TEXTS_KEPT) NAMED.clear();
  NAMED.set(text, found);
  return found;
}

// Whether every text in a value is judged, what each one names handed to `add`, which may refuse it.
function eachName(value: unknown, add: (named: Named) => boolean, seen: Set<object>): boolean {
  if (typeof value === 'string') {
    const named = namesIn(value);
    return !!named && (named === NOTHING || add(named));
  }
  if (!value || typeof value !== 'object') return true;
  if (seen.has(value)) return true;
  seen.add(value);
  return Object.entries(value).every(([key, item]) => eachName(key, add, seen) && eachName(item, add, seen));
}

/** What a value was worked out from: each name with its value, and all there was under each `icons.`. */
export interface Reads {
  names: Map<string, unknown>;
  starts: Map<string, Map<string, unknown>>;
}

const EMPTY_TEMPLATES: Record<string, unknown> = {};
const has = (object: object, name: string): boolean => Object.prototype.hasOwnProperty.call(object, name);

function under(start: string, values: Record<string, unknown>): Map<string, unknown> {
  const found = new Map<string, unknown>();
  for (const name of Object.keys(values)) if (name.startsWith(start)) found.set(name, values[name]);
  return found;
}

/*
 * An item template that is no more than a body and values of its own. A `clean:` or a type's
 * changes a value on its way in, under a name of its own; texts, sources and the rest are read
 * in ways that are not written in the template. None of those is judged.
 */
const PLAIN_KEYS = new Set(['item', 'default', 'defaults', 'let', 'variables', 'name', 'description']);
const PLAIN_TEMPLATES = new WeakMap<object, boolean>();
function isPlainTemplate(template: unknown): template is Record<string, unknown> {
  if (!template || typeof template !== 'object') return false;
  const known = PLAIN_TEMPLATES.get(template);
  if (known !== undefined) return known;
  const { variables } = template as { variables?: unknown };
  const plain =
    'item' in template &&
    Object.keys(template).every((key) => PLAIN_KEYS.has(key)) &&
    (variables === undefined || (Array.isArray(variables) && variables.every(isPlainDeclaration))) &&
    !JSON.stringify(template).includes('__this__');
  PLAIN_TEMPLATES.set(template, plain);
  return plain;
}
function isPlainDeclaration(declaration: unknown): boolean {
  return (
    !!declaration &&
    typeof declaration === 'object' &&
    Object.keys(declaration).every((key) => key === 'name' || key === 'default' || key === 'description')
  );
}

/**
 * Every name `raw` reads, directly or by way of another, with the value it has in `values` -
 * undefined for one with none - or undefined when that cannot be told from how it is written.
 * `templates` are the item and function templates the build has.
 */
export function plainReads(
  raw: unknown,
  values: Record<string, unknown>,
  templates: Record<string, unknown> = EMPTY_TEMPLATES,
): Reads | undefined {
  const reads: Reads = { names: new Map(), starts: new Map() };
  const seen = new Set<object>();
  const waiting: string[] = [];
  const addName = (word: string): void => {
    // `a.b.c` reads whatever of `a.b.c`, `a.b` and `a` there is.
    for (let name = word; name; name = name.slice(0, Math.max(0, name.lastIndexOf('.')))) {
      if (reads.names.has(name)) continue;
      reads.names.set(name, has(values, name) ? values[name] : undefined);
      waiting.push(name);
    }
  };
  const add = (named: Named): boolean => {
    // A step that is not built in is a function's, or nothing this can tell.
    for (const step of named.steps) {
      const template = has(templates, step) ? templates[step] : undefined;
      if (!template || typeof template !== 'object' || !('function' in template)) return false;
    }
    named.names.forEach(addName);
    for (const start of named.starts) {
      if (reads.starts.has(start)) continue;
      const found = under(start, values);
      reads.starts.set(start, found);
      for (const name of found.keys()) addName(name);
    }
    return true;
  };
  if (!eachName(raw, add, seen)) return undefined;
  for (let name = waiting.pop(); name !== undefined; name = waiting.pop()) {
    if (!eachName(reads.names.get(name), add, seen)) return undefined;
    // Its name stands for its body until something else takes the name, and fills in with its own values either way.
    if (!has(templates, name)) continue;
    const template = templates[name];
    if (template && typeof template === 'object' && 'function' in template && !('item' in template)) continue;
    if (!isPlainTemplate(template) || !eachName(template, add, seen)) return undefined;
  }
  return reads;
}

/** Whether every name read holds the same in `values`. */
export function readsTheSame(reads: Reads, values: Record<string, unknown>): boolean {
  for (const [name, value] of reads.names) {
    if ((has(values, name) ? values[name] : undefined) !== value) return false;
  }
  for (const [start, before] of reads.starts) {
    // What was there holds the same, or a name above would have differed: only one more could be new.
    if (under(start, values).size !== before.size) return false;
  }
  return true;
}
