import { withInlineBodies } from './inline-body';
import { placeholderJson } from './placeholder-text';
import { TemplateConfig, VariablesConfig } from './types';
import {
  FLAT_STEP,
  ENTRIES_STEP,
  REGISTRY_STEP,
  normaliseVariables,
  POSITION_NAMES,
  REPEAT_STEP,
  resolveVariables,
  variableValues,
  WITH_STEP,
  mappingItems,
  EMPTY_STEP,
  emptyFallbackNames,
  AS_STEP,
  loopNameProblem,
} from './variables';
import { isRegistrySource, registryNames } from './registry';

/*
 * What the checks need to know about `with:` and `repeat:` (#227), which deep-replace.ts
 * works out at build time: the names a body is given when it is filled in. A body reads
 * `[[entity]]` and nothing in the template sets `entity` - the repeat does, one copy at a
 * time - so a health check or a lint that did not know would call it missing on every
 * template that repeats anything.
 */

// A `with:` or `repeat:` placeholder: the name it fills in, which step, and the argument -
// a `repeat:` may end in `|flat` (#311).
// Either may stand bare (#314), which gives the argument as "".
// After it may come `|entries` or `|registry`, and the copy's own `if:` and `unless:` (#429),
// and a repeat's `|empty:` stand-in (#563) and `|as:` name for its entry (#630).
const STRUCTURE_PLACEHOLDER = `\\[\\[([^|[\\]?]+)\\|(${WITH_STEP}|${REPEAT_STEP})(?::([^|\\]]*?))?((?:\\|(?:${FLAT_STEP}|${ENTRIES_STEP}|${REGISTRY_STEP}|${EMPTY_STEP}:[A-Za-z0-9_.-]+|${AS_STEP}:[^|[\\]?]*|(?:if|unless):[^|[\\]]*))*)\\??\\]\\]`;

/** The names the items of a written-out list set: a mapping's keys, or `item` and `entity`. */
function itemNames(items: unknown[]): string[] {
  const names = new Set<string>();
  for (const item of items) {
    if (item && typeof item === 'object') {
      for (const entry of normaliseVariables(item)) names.add(Object.keys(entry)[0]);
    } else {
      names.add('item');
      if (typeof item === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(item)) names.add('entity');
    }
  }
  return [...names];
}

/**
 * The names a template's `with:` and `repeat:` placeholders give the bodies they fill in.
 * A `with:` gives its pairs, or the keys of the mapping it names; a `repeat:` gives the
 * copy's place and whatever its source supplies - the registry's set for a source, the
 * items' own keys for a list. The mapping or source is looked up among the template's own
 * values, with `extra` - the card's variables, say - looked in first.
 */
export function structureNames(written: TemplateConfig | undefined, extra?: VariablesConfig[]): string[] {
  // A quoted with:/repeat: body (#498) gives its copies the same names the two-line form does.
  const template = withInlineBodies(written);
  const json = placeholderJson(template ?? {});
  if (typeof json !== 'string' || (!json.includes(`|${WITH_STEP}`) && !json.includes(`|${REPEAT_STEP}`))) return [];
  const values = variableValues([...normaliseVariables(extra), ...resolveVariables(undefined, template)]);
  const names = new Set<string>();
  const pattern = new RegExp(STRUCTURE_PLACEHOLDER, 'g');
  for (let match = pattern.exec(json); match !== null; match = pattern.exec(json)) {
    const [, , step, arg = '', after = ''] = match;
    const tail = after.split('|');
    if (step === WITH_STEP) {
      if (arg.includes('=')) {
        for (const pair of arg.split(',')) {
          const equals = pair.indexOf('=');
          if (equals > 0) names.add(pair.slice(0, equals).trim());
        }
      } else {
        // normaliseVariables gives nothing for anything but a mapping, which is right here.
        for (const entry of normaliseVariables(values[arg])) names.add(Object.keys(entry)[0]);
      }
      continue;
    }
    // Every copy may carry these; `key` and `value` come with a mapping repeated entry by entry (#429).
    for (const name of [...POSITION_NAMES, ...REPEAT_COPY_NAMES]) names.add(name);
    // `|as:room` gives each copy its entry as `room` too (#630).
    for (const part of tail) {
      if (!part.startsWith(`${AS_STEP}:`)) continue;
      const loop = part.slice(AS_STEP.length + 1).trim();
      if (!loopNameProblem(loop)) names.add(loop);
    }
    const source = values[arg];
    const asSource = tail.includes(REGISTRY_STEP)
      ? !!source && typeof source === 'object' && !Array.isArray(source)
      : !tail.includes(ENTRIES_STEP) && isRegistrySource(source);
    if (asSource) for (const name of registryNames(source)) names.add(name);
    else if (Array.isArray(source)) {
      for (const name of itemNames(source)) {
        names.add(name);
        // A mapping entry is `item` as a whole too, so `[[item.name]]` reads its field (#454).
        if (source.some((entry) => entry && typeof entry === 'object' && !Array.isArray(entry))) {
          names.add(`item.${name}`);
        }
      }
    }
    // A plain mapping repeats once per key, each copy given `key`, `value` and its value's own keys (#429).
    else if (source && typeof source === 'object') {
      for (const name of itemNames(mappingItems(source))) names.add(name);
    }
  }
  // A variable holding a fill offers the fill's own values by dotted name too (#235).
  for (const [name, value] of Object.entries(values)) {
    if (typeof value !== 'string' || !new RegExp(`^\\[\\[[A-Za-z0-9_-]+\\|${WITH_STEP}:`).test(value)) continue;
    const dotted = new RegExp(
      `(?:\\[\\[!?|\\|(?:if:!?|or:))${name.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}\\.([A-Za-z0-9_-]+)`,
      'g',
    );
    for (let match = dotted.exec(json); match !== null; match = dotted.exec(json)) names.add(`${name}.${match[1]}`);
  }
  return [...names];
}

/**
 * The names a `repeat:` gives each copy besides its position: the entry, its entity id, and
 * `key` and `value` for a mapping repeated entry by entry (#429). An item template is filled
 * in by such a copy, so it may read them without declaring them (#590).
 */
export const REPEAT_COPY_NAMES: readonly string[] = ['item', 'entity', 'key', 'value'];

/** Whether a template is an item template - an `item:` body and no card, badge or the like to show. */
export function isItemTemplate(template: TemplateConfig | undefined): boolean {
  return !!template && typeof template === 'object' && 'item' in template;
}

/**
 * Every name a placeholder anywhere in `node` starts with, however it goes on. An item
 * template is used through one of these - `[[camera_entry|with:...]]` - rather than through
 * a card's `template:`, so this is how a sweep tells a used item template from an unused one.
 */
export function placeholderHeads(node: unknown): Set<string> {
  const heads = new Set<string>();
  const json = placeholderJson(node ?? null);
  if (typeof json !== 'string') return heads;
  const pattern = /\[\[!?([A-Za-z0-9_.-]+)(?=[|?\]])/g;
  for (let match = pattern.exec(json); match !== null; match = pattern.exec(json)) heads.add(match[1]);
  // The item template a repeat's `|empty:` names (#563) is filled in by name too.
  for (const name of emptyFallbackNames(json)) heads.add(name);
  return heads;
}

/**
 * Every step name a placeholder anywhere in `node` uses, however its chain goes on - how a sweep
 * tells a function template (#307), used as `[[room|occ_sens]]`, from one nothing calls.
 */
export function placeholderSteps(node: unknown): Set<string> {
  const steps = new Set<string>();
  const json = placeholderJson(node ?? null);
  if (typeof json !== 'string') return steps;
  const pattern = /\|([A-Za-z_][A-Za-z0-9_-]*)(?=[|:?\]])/g;
  for (let match = pattern.exec(json); match !== null; match = pattern.exec(json)) steps.add(match[1]);
  return steps;
}
