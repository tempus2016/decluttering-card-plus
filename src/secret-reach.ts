import { TemplateConfig } from './types';
import { SECRET_NAME } from './report';
import { LANGUAGE_KEY, translationEntries } from './translations';
import { cleanedVariable, getDeclarations, withoutBaseNames } from './variables';

/** What a build in the report is made from, as written: nothing in it has been filled in. */
export interface WrittenSources {
  /** Every variable with its value, the ones a higher one hides included. */
  variables: Record<string, unknown>[];
  /** The template, for what its declarations and its texts add. */
  template?: unknown;
  /** The item and function templates it can fill in, by name. */
  itemTemplates?: Record<string, unknown>;
}

// Everything a name can be made of; anything else parts one name from the next.
const NOT_NAME = /[^\p{L}\p{N}_$-]+/u;
// A body written in place is moved to a name of its own, which is written nowhere here.
const INLINE_BODY = /^__inline_/;
// A name that is worked out itself: `[[room.[[key]]]]`, `[[[[which]]]]`.
const WORKED_OUT_NAME = /(?:\[\[|\.)\s*\[\[/;

const wordsIn = (text: string): string[] =>
  withoutBaseNames(text)
    .split(NOT_NAME)
    .filter(Boolean)
    .map((word) => cleanedVariable(word));

/** The words a value could read as names, and the rest of its words, which only a worked-out name could pick. */
interface Words {
  read: Set<string>;
  plain: Set<string>;
  worksOutNames: boolean;
}

function wordsOf(value: unknown): Words {
  const words: Words = { read: new Set(), plain: new Set(), worksOutNames: false };
  const addPlain = (text: string): void => {
    // A key or a name is one run of them: a sentence is never either.
    if (!/\s/.test(text.trim())) for (const word of wordsIn(text)) words.plain.add(word);
  };
  const walk = (each: unknown): void => {
    if (typeof each === 'string') {
      const from = each.indexOf('[[');
      if (from === -1) {
        addPlain(each);
        return;
      }
      // From the first bracket to the last: more than the placeholders, never less.
      const end = each.lastIndexOf(']]');
      const inside = each.slice(from, end > from ? end : undefined);
      for (const word of wordsIn(inside)) words.read.add(word);
      if (WORKED_OUT_NAME.test(inside)) words.worksOutNames = true;
    } else if (Array.isArray(each)) {
      each.forEach(walk);
    } else if (each && typeof each === 'object') {
      for (const [key, inner] of Object.entries(each)) {
        if (key.includes('[[')) walk(key);
        else addPlain(key);
        walk(inner);
      }
    }
  };
  walk(value);
  return words;
}

/*
 * Whether a variable could be made out of one named like a secret, told from how everything is
 * written (#646). Building it is what says for certain, but that is a whole card's worth of work
 * for each name, and a mapping of forty formulas has nearly a hundred: a lookup took most of a
 * minute. This errs one way only. It follows every word that could be a name, so it may say yes
 * for one that is not made of a secret, which is then built to find out, and never no for one
 * that is.
 */
export function secretReach(sources: WrittenSources): (name: string) => boolean {
  const written = new Map<string, unknown[]>();
  const add = (name: string, value: unknown): void => {
    // `room.pin` is read by way of `room`.
    const word = wordsIn(name)[0];
    if (!word) return;
    const values = written.get(word);
    if (values) values.push(value);
    else written.set(word, [value]);
  };
  for (const entry of sources.variables) for (const [name, value] of Object.entries(entry)) add(name, value);
  for (const { name, clean } of getDeclarations((sources.template ?? {}) as TemplateConfig))
    if (clean !== undefined) add(name, clean);
  const texts = (sources.template as Record<string, unknown> | undefined)?.[LANGUAGE_KEY];
  const textNames = new Set(
    translationEntries(sources.template, 'en').map((entry) => wordsIn(Object.keys(entry)[0])[0]),
  );
  for (const name of textNames) if (name) add(name, texts);
  for (const [name, template] of Object.entries(sources.itemTemplates ?? {})) add(name, template);

  const words = new Map<string, Words[]>();
  const wordsFor = (name: string): Words[] => {
    let known = words.get(name);
    if (!known) words.set(name, (known = (written.get(name) ?? []).map(wordsOf)));
    return known;
  };
  const reaches = (start: string[], withPlain: boolean): boolean | undefined => {
    const met = new Set(start);
    // A set takes what is added while it is walked.
    for (const name of met) {
      if (SECRET_NAME.test(name) || INLINE_BODY.test(name)) return true;
      for (const each of wordsFor(name)) {
        if (each.worksOutNames && !withPlain) return undefined;
        for (const word of each.read) met.add(word);
        if (withPlain) for (const word of each.plain) met.add(word);
      }
    }
    return false;
  };
  return (name) => {
    const start = wordsIn(name);
    // Once a name is worked out on the way, any plain word there could be the one it comes to.
    return reaches(start, false) ?? reaches(start, true) ?? true;
  };
}
