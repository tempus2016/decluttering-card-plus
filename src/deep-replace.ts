import { closingBracket, findAcross, placeholderJson, setKey } from './placeholder-text';
import { plainReads, Reads, readsTheSame } from './plain-reads';
import { applyListEdits, LIST_EDIT_KEY } from './list-edits';
import { VariablesConfig, TemplateConfig } from './types';
import { localize } from './localize';
import { BuildTrace, ItemTrace, SkipTrace, newTrace, withoutBaseValues } from './trace';
import { compile, inText, Piece, SITE_SOURCE } from './compiled';
import { hoistInlineBodies, INLINE_PREFIX, restoreInlineBodies } from './inline-body';
import { warn, WarningKind } from './warnings';
import { isRegistrySource, resolveRegistryItems, SourceContext } from './registry';
import {
  forEachItems,
  unwrapNestedOr,
  answersUnset,
  applyTransform,
  isEmptyMapping,
  forEachVariables,
  HA_MARK,
  isIfExistsStep,
  isStructureStep,
  normaliseVariables,
  FLAT_STEP,
  REPEAT_STEP,
  WITH_STEP,
  SLOT_STEP,
  stepName,
  CONSUMER_TYPES,
  ESCAPE,
  gateOpen,
  hasCondition,
  JSON_STEP,
  RAW_STEP,
  YAML_STEP,
  resolveFallback,
  takesStructure,
  variableValues,
  addVariableValues,
  withoutOptional,
  isOptional,
  OPTIONAL,
  hasEscape,
  isFallback,
  neverFilled,
  orTarget,
  quotedText,
  isJsonNumber,
  PLACEHOLDER,
  insideButtonCardJs,
  resolveVariables,
  withCleanedValues,
  withoutBaseNames,
  withoutCleanNames,
  isHiddenName,
  BASE_PREFIX,
  selfReadSteps,
  jsonWithoutCleanNames,
  sayingThis,
  getDeclarations,
  bareRead,
  isBareTemplate,
  readsState,
  restoreHaText,
  stateScope,
  unlistedState,
  unescapePlaceholders,
  withoutConditions,
  yieldsBoolean,
  yieldsList,
  yieldsNumber,
  templatePlaceholders,
  activeFunctionHost,
  isBuiltinStep,
  isFunctionStep,
  withFunctionHost,
  mappingItems,
  PICK_STEP,
  MERGE_STEP,
  pickArgs,
  AFTER_REPEAT_STEPS,
  EMPTY_STEP,
  AS_STEP,
  loopNameProblem,
  ENTRIES_STEP,
  REGISTRY_STEP,
  conditionHolds,
  isCondition,
  splitCopyConditions,
  yieldsMapping,
  dottedEntries,
  KNOWN_PARAM_STEPS,
  firstStep,
  isLogStep,
  onlyLogSteps,
  withoutLogSteps,
  activeLogContext,
  clearBuildLogs,
  withLogContext,
  activeStepWarnings,
  withStepWarnings,
} from './variables';
import { closestStep, knownStep } from './closest';
import { FUNCTION_KEY, functionTemplatesOf, insideFunction, makeFunctionHost } from './functions';
import { hassLanguage, isTranslationName, translationEntries } from './translations';

/* eslint-disable @typescript-eslint/no-explicit-any */

// What a refusal says, and which way it happened: a transform was handed something it
// cannot shape, Home Assistant had nothing to give, an `if:` did not hold, `json` was
// written somewhere other than first, `state` was asked of an entity the card does not
// rebuild on, a `map:` had no pair for the value, or a `with:` or `repeat:` could not fill
// in. The reason carries the difference so the wording never has to - the wording is
// translated.
type RefusalReason =
  'shape' | 'missing' | 'closed' | 'json' | 'raw' | 'yaml' | 'unlisted' | 'map' | 'pick' | 'structure' | 'function';

// The lookup step, whose "no pair for this value" is told apart from Home Assistant having nothing.
const MAP_STEP = 'map';

interface Refusal {
  text: string;
  reason: RefusalReason;
}

/*
 * How deep a condition's own value is worked out. `if:` reads a variable as it will end up,
 * not as it was written - a `let:` value built from the others is still `[[...]]` text until
 * it is substituted - so a condition settles that value first, with the same variables.
 * The settling can meet conditions of its own; past this depth they are read as written,
 * and the build says so. Counted apart from how deep `with:` fills nest, which used to eat
 * into it: a chain of defaults inside an item template ran out after two (#235).
 */
const MAX_CONDITION_DEPTH = 8;

// A variable's value can itself contain placeholders, so substitution runs repeatedly
// until nothing changes. The cap only matters for a variable that refers to itself,
// which would otherwise never settle.
const MAX_PASSES = 10;

// How many times the passes go over what a `default:` or `or:` stand-in brought in (#235).
const MAX_FALLBACK_ROUNDS = 3;

/*
 * What the card hands substitution beyond the variables (#227): the dashboard's item
 * templates - a `decluttering_templates:` entry with an `item:` body rather than a card -
 * for `with:` and `repeat:` to fill in by name, and the context a `repeat:` over a registry
 * source reads, as a card's `for_each_from:` does.
 */
export interface BuildExtras {
  itemTemplates?: Record<string, TemplateConfig>;
  context?: SourceContext;
  /*
   * The variables whose values are Home Assistant's rather than the author's - a registry
   * copy's name, area and the rest - so a style can shield them as it shields what a
   * resolver brings in (review 2026-10-25).
   */
  haNames?: Set<string>;
  /*
   * How much the substituted text may still grow, shared by every fill a build makes: a
   * `repeat:` inside a `repeat:` otherwise did all its work against a fresh ceiling of its
   * own before the outer one threw the result away (review 2026-10-25).
   */
  budget?: { left: number; fills: number };
  // How many values deep a condition or a step is reading, and the names it gave up on
  // past MAX_CONDITION_DEPTH, shared by every read of one build so the build can say so (#235) -
  // each with the path of reads that led to it, outermost first, so the warning can show it (#569).
  readDepth?: number;
  tooDeep?: Map<string, string[]>;
  // The values being read on the way to this one, outermost first (#569).
  readChain?: string[];
  /*
   * The item templates and mapping variables a `with:` or `repeat:` is filling in on the way
   * to this build, outermost first (#569): a refusal at MAX_EXPAND_DEPTH tells a body that
   * fills itself in from one that is only nested deep, and shows the path either way.
   */
  fillChain?: string[];
  // The item templates whose `default:` and `let:` a build too deep to fill them in left out,
  // each with its fill chain, shared so the outermost build says so once (#569).
  skippedDefaults?: Map<string, string[]>;
  // The mappings used although one they lead to was past MAX_EXPAND_DEPTH, each with the dotted
  // names it gave, shared so the outermost build can look into them once (#666).
  skippedMappings?: Map<string, VariablesConfig[]>;
  // The item templates being filled in for their dotted names on the way to this build (#569).
  exposing?: string[];
  /*
   * The values being worked out right now, by name and text, all the way out. One that reads
   * itself - `n: '[[n|or:other]] x'` - is read as written the second time round: worked out
   * again inside itself at every level, each level put the one below in ten times over, and
   * a card's name came out a megabyte long.
   */
  reading?: Set<string>;
  /*
   * Told every warning the build says, even one the console has already heard, so a card's
   * `strict: {warnings: ...}` (#390) knows what this build had to say. Not told about a
   * placeholder left standing: that is an error to `strict:`, and is reported as one.
   */
  onWarning?: (message: string) => void;
  /*
   * Told when a quiet build used a mapping something was left out of (#666). It can look finished, so
   * a card kept quiet while the dashboard's library loads would not know to build again and say so.
   */
  onLeftShort?: () => void;
  // The templates whose cards this one sits inside, outermost first, for `__template_path__`
  // and the names beside it (#391).
  templateChain?: string[];
  // The item template a `with:` or `repeat:` is filling in, so what it warns about names the
  // template the placeholder is written in rather than only the card's (#456).
  itemTemplate?: string;
  // The placeholders a fill inside this build has already warned about as left standing, so
  // the build around it does not say the same again under its own name (#456).
  unsetSaid?: Set<string>;
}

/*
 * How many bodies a build may fill in altogether, across every `with:` and `repeat:` at every
 * level. The size ceiling stops the text growing, but a `repeat:` inside a `repeat:` over a
 * long list does its work before anything measures the result - two hundred copies of two
 * hundred copies is forty thousand builds for a card nobody could read (review 2026-10-25).
 */
const MAX_FILLS = 2000;

// Whether a build has any use for the template's own names, so one that does not is not given four
// variables to carry through every pass.
const TEMPLATE_NAME_USE = /\[\[__(?:parent_|root_)?template_(?:name|path)__/;

// How far a `with:` or `repeat:` may nest inside another before it is refused - a body that
// fills itself in would otherwise never settle. MAX_FILLS and the growth ceilings bound the
// work long before a real loop reaches it, so it leaves room for libraries that nest (#569).
const MAX_EXPAND_DEPTH = 8;
// The limit of the build being made: a deeper one while a card is being checked (see sayLeftShort).
let expandDepth = MAX_EXPAND_DEPTH;

/*
 * How deep a filled-in body may nest, lists and mappings together. No card comes near it, but a
 * `repeat:` that leads back to itself holds a copy of itself on every pass of every level, each
 * nine times as deep as the last: thirty thousand levels in a text well inside the size
 * ceiling, and the first thing to walk it ran out of stack.
 */
const MAX_NESTING = 100;
// The placeholders found to do that in the build now running, so every level leaves one as written.
const endless = new Set<string>();
function nestsPast(node: unknown, left: number): boolean {
  if (!node || typeof node !== 'object') return false;
  if (left <= 0) return true;
  for (const key in node) if (nestsPast((node as Record<string, unknown>)[key], left - 1)) return true;
  return false;
}
// A chain of names as the warnings show it: `a → b → c`.
const showChain = (chain: string[]): string => chain.join(' → ');

/*
 * A list a `repeat:` built, wrapped so that the pass at the end can splice it into the list
 * it sits in rather than leaving a list inside a list - `cameras:` can then mix fixed
 * entries with repeated ones. A whole value that is not in a list is unwrapped to the list
 * itself. The key is only ever written here and read here, on the same build.
 */
const SPLICE_KEY = '__dcp_splice__';

/** What a structural step produced, or why it would not. */
// `closed`: a `with:` whose own condition, read against its values, did not hold (#429).
type Expansion = { value: unknown; splice?: boolean } | { refused: string } | { closed: true };

// What a `with:` or `repeat:` fills in: an item template's `item:`, or a mapping variable's value.
type Body = { body: unknown; template: TemplateConfig; source: 'item' | 'variable'; name?: string };

function isSplice(node: any): boolean {
  return (
    !!node &&
    typeof node === 'object' &&
    !Array.isArray(node) &&
    Object.prototype.hasOwnProperty.call(node, SPLICE_KEY) &&
    Array.isArray(node[SPLICE_KEY])
  );
}

/** Every spliced list put into the list it sits in, or unwrapped where it stands alone. */
function unsplice(node: any): any {
  if (Array.isArray(node)) {
    const out: any[] = [];
    for (const each of node) {
      if (isSplice(each)) out.push(...each[SPLICE_KEY].map(unsplice));
      else out.push(unsplice(each));
    }
    return out;
  }
  if (node && typeof node === 'object') {
    if (isSplice(node)) return node[SPLICE_KEY].map(unsplice);
    const out: Record<string, any> = {};
    for (const [key, value] of Object.entries(node)) setKey(out, key, unsplice(value));
    return out;
  }
  return node;
}

/*
 * One item of a list to repeat over, as the mapping of variables its copy is given. A
 * mapping is its own variables, as in a `for_each`, and `item` as a whole. A plain value is `item`, and an entity
 * id is `entity` as well, so a list of ids reads the way a registry repeat does.
 */
// The entries scalarAsItem gave an `item` of their own, so `if:item.x` still reads the copy's
// `x` - including one its item template works out - rather than only the entry's field.
const wholeItems = new WeakSet<object>();
const isWholeItem = (value: unknown): boolean => !!value && typeof value === 'object' && wholeItems.has(value);
function scalarAsItem(item: unknown, fromHa = false): unknown {
  // A mapping is also `item` as a whole (#454), so a copy can pass its entry on untouched -
  // `[[item]]` - or read `[[item.name]]`. An entry with an `item` key of its own keeps it. A copy
  // from Home Assistant does not get one: its text is shielded value by value, and a whole
  // mapping would carry a name with `[[` in it past that.
  if (item && typeof item === 'object' && !Array.isArray(item) && !fromHa) {
    if (Object.prototype.hasOwnProperty.call(item, 'item')) return item;
    wholeItems.add(item);
    return { ...item, item };
  }
  if (item && typeof item === 'object') return item;
  const entityLike = typeof item === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(item);
  return entityLike ? { item, entity: item } : { item };
}

/*
 * The entry under the name an `|as:` gives it (#630), first among the copy's values so nothing
 * of the entry's own hides it: the entry itself, a mapping one included, so `[[name.field]]`
 * reads a field - even one whose own `item` key makes `item` something else. A registry copy's fields are Home Assistant's and are
 * shielded one by one, so it is given them as `name.field` - never as one mapping, which would
 * carry their text past the shield - and `name` alone is its entity id, when it has one.
 */
function loopNameValues(loopName: string | undefined, item: unknown, own: unknown, fromHa: boolean): VariablesConfig[] {
  if (!loopName) return [];
  if (!fromHa) return [{ [loopName]: item }];
  if (!own || typeof own !== 'object') return [{ [loopName]: own }];
  const fields = Object.entries(own as Record<string, unknown>).map(([field, value]) => ({
    [`${loopName}.${field}`]: value,
  }));
  const id = (own as Record<string, unknown>).entity;
  return id === undefined ? fields : [{ [loopName]: id }, ...fields];
}

// A ceiling on the substituted text, so a chain of variables that each expand into two of
// the next - `v0: "[[v1]][[v1]]"`, `v1: "[[v2]][[v2]]"`, ... - cannot double its way to a
// gigabyte and take the browser tab with it. The whole expansion happens within a single
// pass, so the guard is inside substitutePass rather than around it: once the text passes
// the ceiling, the remaining variables are left unsubstituted and the placeholders that
// stay are reported like any others. A megabyte, or fifty times the original config,
// whichever is larger - far past anything a real template produces.
const MAX_OUTPUT_LENGTH = 1_000_000;
function outputLimit(originalLength: number): number {
  return Math.max(MAX_OUTPUT_LENGTH, originalLength * 50);
}

/*
 * The room a build of `content` starts with, made the way the build makes its own: a caller
 * that hands it in can tell afterwards whether the build ran out of it (#646).
 */
export function budgetFor(content: unknown): { left: number; fills: number } {
  const json =
    content && typeof content === 'object' ? compile(content).json : unwrapNestedOr(placeholderJson(content));
  return { left: outputLimit(json.length) - json.length, fills: 0 };
}

/** Whether a build ran out of the room or the fills it had, and left placeholders standing for that alone (#646). */
export function budgetSpent(budget: { left: number; fills: number }): boolean {
  return budget.left <= 0 || budget.fills >= MAX_FILLS;
}

/*
 * What every build inside one outermost build may add between them. A value read on the way -
 * what an `if:` asks about, a step's input - is built against a ceiling of its own, and values
 * that lead back to each other through a mapping had each of those builds fill its megabyte,
 * level after level: two minutes for four short variables. A few times the outermost build's
 * own ceiling is far past what any card's reads add up to, and ends that in good time.
 */
const GROWTH_SHARE = 4;
let growthLeft = Infinity;
// How many times that room was too small for something.
let growthRefused = 0;

// Substitution is string surgery on JSON text, so anything inserted into a JSON string
// has to be escaped for one. Without this a value containing a newline, a double quote
// or a backslash produces invalid JSON and the card dies with "Bad control character"
// or "Unexpected token" from JSON.parse - which is what happens to multi-line values
// and to Jinja templates written with a YAML block scalar.
function escapeForJsonString(value: string): string {
  const quoted = JSON.stringify(value);
  return quoted.slice(1, quoted.length - 1);
}

/** Whether a value - text, or a mapping or list with text in it - still has a placeholder to fill. */
function holdsPlaceholder(value: unknown): boolean {
  if (typeof value === 'string') return PLACEHOLDER.test(value);
  return !!value && typeof value === 'object' && PLACEHOLDER.test(placeholderJson(value));
}

// A placeholder standing as the whole JSON value takes the place of its quotes too, so it
// can become any JSON. A string is the exception: it is left for the pass below to put
// inside the quotes that are already there.
function asWholeValue(value: any, match: string): string {
  // `typeof null` is 'object', and JSON.stringify(null) is 'null', which is what a bare
  // `"[[name]]"` should become - so null belongs here rather than with the strings.
  if (typeof value === 'object') return placeholderJson(value);
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return match;
}

// Inside a longer string an object cannot be injected as JSON structure, so it goes in as
// its JSON text. That is what issue #83 asked for. A null is the exception: inside text it
// reads as nothing, as an empty value does, rather than as the word "null".
function asPartOfString(value: any): string {
  if (value === null) return '';
  if (typeof value === 'object') return escapeForJsonString(JSON.stringify(value));
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return escapeForJsonString(String(value));
}

// A shaped whole value is a JSON string, unless its chain ends in `bool` - then it is the
// bare true or false, which is the only way a card's on/off option can be given one. Only
// exactly those two words go in bare: this is text being spliced into JSON, and anything
// else would be read as structure. A chain ending in arithmetic is the same with a number:
// it goes in bare only when what came out is written exactly as JSON writes a number.
function asShapedWholeValue(text: string, chain: string): string {
  if (yieldsBoolean(chain) && (text === 'true' || text === 'false')) return text;
  // A list is only ever the JSON applyTransform wrote for it, read back to be sure.
  // A `merge:` (#454) may make either, so a list chain that did not end in one is still asked about a mapping.
  if (yieldsList(chain) && isJsonList(text)) return text;
  // A mapping `to_map` wrote (#429); Home Assistant's braces wear markers, so its text never parses as one.
  if (yieldsMapping(chain)) return isJsonMapping(text) ? text : JSON.stringify(text);
  if (yieldsList(chain)) return JSON.stringify(text);
  if (yieldsNumber(chain) && isJsonNumber(text)) return text;
  return JSON.stringify(text);
}

function isJsonMapping(text: string): boolean {
  if (!text.startsWith('{')) return false;
  try {
    const parsed = JSON.parse(text);
    return !!parsed && typeof parsed === 'object' && !Array.isArray(parsed);
  } catch {
    return false;
  }
}

function isJsonList(text: string): boolean {
  if (!text.startsWith('[')) return false;
  try {
    return Array.isArray(JSON.parse(text));
  } catch {
    return false;
  }
}

/*
 * What a style does to text Home Assistant gives it. A name is written into a declaration's
 * value, and these are the characters that would let it end that declaration and start
 * another, escape its way to one, open a `url(` that sends the rest of the value somewhere,
 * or comment the rest of the sheet out. The brackets go too: this runs after the text had
 * its `[[` escaped, and a name of `[{[x]}]` losing its braces here would otherwise come out
 * the other side as a placeholder (review 2026-10-18). Nothing a colour, a size or a name
 * needs is among them.
 */
export function cssSafe(text: string): string {
  return text.replace(/[{}()[\];\\@"'/\u2060]/g, '');
}

/*
 * A card's `for_each_from:` filled in from its own variables and its template's, before it is
 * looked up - the same as a `repeat:` source is (#309). A source with no placeholders is
 * handed back as it was.
 */
export function fillSource(
  source: unknown,
  variables: VariablesConfig[] | undefined,
  templateConfig: TemplateConfig | undefined,
  hass?: any,
): unknown {
  if (!isRegistrySource(source) || !PLACEHOLDER.test(placeholderJson(source))) return source;
  return deepReplace(variables, templateConfig ?? ({} as TemplateConfig), source, undefined, hass, true);
}

/*
 * Every escape written out, except inside a card that will substitute again: what is handed
 * to a nested decluttering card - its `variables:` - is read as template code by that card,
 * and an escape unwrapped here would be live there. A friendly name of `[[zz?]]` passed down
 * as a label would delete the key it lands in, one card further in (review 2026-10-18). The
 * nested card unwraps what reaches it when its own build is done.
 */
function unescapeOutsideConsumers(node: any): any {
  if (typeof node === 'string') return restoreHaText(unescapePlaceholders(node));
  if (Array.isArray(node)) return node.map(unescapeOutsideConsumers);
  if (!node || typeof node !== 'object') return node;
  if (CONSUMER_TYPES.includes(node.type)) return node;
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    setKey(out, restoreHaText(unescapePlaceholders(key)), unescapeOutsideConsumers(value));
  }
  return out;
}

/*
 * The keys under which a card carries a stylesheet: card-mod's, button-card's, and the
 * `style:` card-mod used to read and a picture element still does. Text Home Assistant
 * supplies is shielded inside these the way it is in the template's own `style:`, so a name
 * cannot end a declaration and start its own (review 2026-10-25). The template's `style:` is
 * built by the card separately and does not pass through here.
 */
const STYLE_KEYS = ['card_mod', 'styles', 'style'];

function hasStyleKey(node: any): boolean {
  if (Array.isArray(node)) return node.some(hasStyleKey);
  if (!node || typeof node !== 'object') return false;
  return Object.keys(node).some((key) => STYLE_KEYS.includes(key) || hasStyleKey(node[key]));
}

/** Whether a mapping or a list has `[[` in any of its text - a placeholder, or an escape. */
function holdsBrackets(value: object): boolean {
  return placeholderJson(value).includes('[[');
}

// Whether a content object has a style to build, asked once per object: a template's content
// is the same object on every build, and most have no stylesheet with a placeholder in it.
const STYLE_TO_BUILD = new WeakMap<object, boolean>();
function hasStyleToBuild(content: unknown): boolean {
  if (!content || typeof content !== 'object') return false;
  let known = STYLE_TO_BUILD.get(content);
  if (known === undefined) {
    known = hasStyleKey(content) && holdsBrackets(content);
    STYLE_TO_BUILD.set(content, known);
  }
  return known;
}

// A value as a warning names it: text past a few lines is cut, since a message is read, and
// one built around a megabyte of text for every placeholder left standing held the build.
const BRIEF = 300;
function brief(value: unknown): unknown {
  return typeof value === 'string' && value.length > BRIEF ? `${value.slice(0, BRIEF)}\u2026` : value;
}

/** How to describe a value that a transform cannot shape, in a sentence about it. */
function kindOf(value: unknown): string {
  return localize(Array.isArray(value) ? 'warn.kind_list' : 'warn.kind_mapping');
}

/*
 * For `debug: console`: what a placeholder became, read back out of the JSON text it was
 * turned into. One left as it was is not noted here - why it stayed is only known once every
 * pass is done, so the end of deepReplace says.
 */
function noted(trace: BuildTrace | undefined, placeholder: string, out: string, whole: boolean): string {
  if (!trace || trace.placeholders.has(placeholder)) return out;
  const unchanged = whole ? out === `"${placeholder}"` : out === placeholder;
  if (unchanged) return out;
  try {
    // A list laid into the list around it is recorded as that list, not the wrapper it travels in.
    trace.placeholders.set(placeholder, unsplice(JSON.parse(whole ? out : `"${out}"`)));
  } catch {
    trace.placeholders.set(placeholder, out);
  }
  return out;
}

/*
 * Every site a placeholder can stand at, found by one expression: a quote before and one
 * after mean it is a whole value of its own, otherwise it is part of a longer string. The
 * chain grammar is the closed one from variables.ts, so a chain with a step nobody knows
 * matches nothing and the placeholder stays visible, exactly as before. Global, so it is
 * only ever used through String.replace, which resets lastIndex for itself.
 */
const SITE = new RegExp(SITE_SOURCE, 'g');

// A placeholder whose name is in quotes, as a template's JSON spells it (#398).
const QUOTED_HEAD = /\[\[(?:\\"|')/;

// A placeholder as its author wrote it, for saying so: the template's JSON spells a quote `\"`.
function shown(inside: string): string {
  // A self-read's hidden fallback name (#594) is said as the name its author wrote.
  return withoutBaseNames(inside.replace(/\\"/g, '"'));
}

/** What one scan of the text finds at a site, as String.replace hands it over. */
type SiteMatch = [
  match: string,
  lead: string | undefined,
  name: string,
  chain: string | undefined,
  optional: string | undefined,
  trail: string | undefined,
];

function substitutePass(
  jsonConfig: string,
  variableArray: VariablesConfig[],
  refused: Map<string, Refusal>,
  read: (name: string) => unknown,
  values: Record<string, any>,
  hass?: any,
  limit?: number,
  trace?: BuildTrace,
  shield?: (text: string) => string,
  settle: (name: string) => unknown = (name) => values[name],
  // How a `with:` or `repeat:` chain is worked out (#227).
  expand?: (name: string, chain: string) => Expansion | undefined,
  // The text already split at its sites, when this is the first pass over a compiled template (idea 3).
  pieces?: Piece[],
  // The variables whose values are Home Assistant's, for the shield.
  haNames?: Set<string>,
  // What the text may still grow by, shared with every fill this build makes.
  budget?: { left: number },
): string {
  /*
   * One scan of the text, each placeholder looked up by name (idea 2). Building two regular
   * expressions per variable and scanning the whole text with each of them, as this used
   * to, cost a 15-variable template thirty scans a pass; a name is compared as a string, so
   * one with regex metacharacters in it needs no escaping either.
   */
  const byName = new Map<string, unknown>();
  for (const variable of variableArray) byName.set(Object.keys(variable)[0], Object.values(variable)[0]);
  const host = activeFunctionHost();
  const isFunction = (step: string): boolean => {
    if (!host) return false;
    const colon = step.indexOf(':');
    // A trailing `?` the argument swallowed is the optional marker, not part of the name.
    const name = colon === -1 ? step.replace(/\?$/, '') : step.slice(0, colon);
    return host.has(name);
  };
  // A ceiling on growth, checked inside each replacement: one variable whose value holds two
  // hundred placeholders grows the text two hundredfold in a single step, not twofold. Once
  // what has been added would pass the ceiling, the sites still to come are left as written.
  // With a budget, the room is the build's as a whole, shared with every fill it makes.
  if (budget && budget.left <= 0) return jsonConfig;
  let room = limit === undefined ? Infinity : limit - jsonConfig.length;
  const within = (match: string, out: string): string => {
    const growth = out.length - match.length;
    if (budget) {
      /*
       * The first site that does not fit ends the build's filling altogether: nothing is left
       * to spend. Left a little room, the passes and the rounds after them went on over a
       * megabyte of text - seconds of it - shrinking one site to grow another.
       */
      if (growth > budget.left || growth > growthLeft) {
        guardsMet += 1;
        if (growth > growthLeft) growthRefused += 1;
        budget.left = 0;
        return match;
      }
      budget.left -= growth;
      if (growth > 0) growthLeft -= growth;
      return out;
    }
    if (growth > room) return match;
    room -= growth;
    return out;
  };

  // `asText`: the quotes around the site are not a whole value's (see inText in compiled.ts).
  const site = (found: SiteMatch, asText = false): string => {
    const [match, lead, name, rawTransform, rawOptional, trail] = found;
    // Nothing left to spend: the sites still to come are left as written, without working out
    // what would have gone in - a megabyte of text escaped for each one, only to be refused.
    if (budget && budget.left <= 0) return match;
    /*
     * A quoted name is its own value (#398): `[["sensor.hall"|if_exists]]` needs no variable.
     * The text here is JSON, where somebody's double quote is `\"` - a bare `"` is JSON's own,
     * as in the list of lists `[["a"]]`, and is never read as one.
     */
    const literal = name.startsWith('"') ? undefined : quotedText(name);
    if (literal === undefined && !byName.has(name)) return match;
    /*
     * The grammar takes any name as a step, for the templates used as steps (#307). One that
     * is neither a built-in step nor a function this build has leaves the placeholder as it
     * was written, as the grammar did when it knew no such step - to be reported unknown.
     */
    if (rawTransform && rawTransform.split('|').some((step) => !isBuiltinStep(step) && !isFunction(step))) {
      return match;
    }
    const value = literal ?? byName.get(name);
    // A registry copy's value is Home Assistant's; a style shields it as it does a resolver's.
    const fromHa = !!haNames?.has(name);
    // The placeholder itself, without whichever quotes the scan took with it.
    const inner = match.slice(lead ? 1 : 0, trail ? -1 : undefined);
    // Brackets opened in one value and closed in a later one, with a name or a step's argument
    // that happens to read as one across the JSON between them: not a placeholder.
    if (inner.includes('"') && acrossStrings(inner)) return match;
    const whole = !!lead && !!trail && !asText;

    // Every replacement goes through a function so that `$&`, `$1` and friends in a
    // variable's value are inserted literally rather than read as replacement patterns.
    // A transform shapes text, so it only applies to a scalar: slugging or uppercasing a
    // mapping's JSON garbles its keys, so the placeholder is left visible instead - the
    // same treatment an unrecognised transform gets.
    // Every transform but a few shapes text and refuses anything else. `json` wants the
    // mapping itself, `bool` asks whether there is anything in it, and the list steps read
    // a list as one - so a chain starting with any of those is allowed through.
    const isScalar = value === null || typeof value !== 'object';
    const pointsAtStructure = (): boolean => {
      if (typeof value !== 'string' || !PLACEHOLDER.test(value)) return false;
      const settled = settle(name);
      return settled !== null && typeof settled === 'object';
    };
    const transformable = (transform?: string): boolean => isScalar || takesStructure(firstStep(transform), value);
    // A placeholder left visible is the deliberate signal that something is wrong, but on
    // its own it does not say what - so each refusal is noted, to be reported once at the
    // end rather than on every pass over the same text.
    const refuse = (match: string, transform: string, why?: string, reason: RefusalReason = 'shape'): string => {
      refused.set(`${name}|${transform}`, { text: why ?? kindOf(value), reason });
      return match;
    };

    /*
     * A chain can ask Home Assistant for something it does not have - an entity that is
     * not there, an attribute it does not carry - and there is no sensible value to put
     * in its place, so the placeholder stays visible and says why, exactly as a transform
     * refusing a mapping does.
     */
    const shaped = (
      match: string,
      transform: string,
      wrap: (text: string) => string,
      written = transform,
      optional?: string,
    ): string => {
      /*
       * Asked first, before a `default:` further along can paper over it: a state the card
       * does not rebuild on would be right once and then never change, which is worse than
       * the brackets staying until the entity is listed.
       */
      /*
       * A value built from other placeholders - `light.[[room|slug]]` - is shaped as it will
       * end up, not as written: a resolver asked about the text with the brackets still in
       * it finds no such entity, and `exists` says no.
       */
      // `raw` is the one that wants the value exactly as written, placeholders and all (#391).
      const head = firstStep(transform);
      const input =
        head !== RAW_STEP &&
        ((typeof value === 'string' && PLACEHOLDER.test(value)) || (head === YAML_STEP && holdsPlaceholder(value)))
          ? settle(name)
          : value;
      // Asked again a step at a time below; a `log` (#557) says its piece once, in the build itself.
      const unlisted = withLogContext(undefined, () => unlistedState(transform, input, hass, values, read));
      if (unlisted !== undefined) {
        return refuse(match, written, localize('warn.state_unlisted', { entity: brief(unlisted) }), 'unlisted');
      }
      const text = applyTransform(transform, input, hass, values, read, shield, fromHa);
      if (text !== undefined) return wrap(text);
      // A gap that an `or:` could not fill is still just a gap - nothing gives it a value -
      // so it is left to be reported as unset rather than blamed on Home Assistant.
      if (gap && transform.split('|').some(isFallback)) return match;
      return withLogContext(undefined, () => gaveUp(match, transform, written, optional, input));
    };

    // Which step of a chain gave nothing, run again a step at a time - without its `log` lines.
    const gaveUp = (
      match: string,
      transform: string,
      written: string,
      optional: string | undefined,
      input: unknown,
    ): string => {
      /*
       * A `map:` with no pair for the value gives nothing too, and that is not Home
       * Assistant's doing. Which step gave up is found by running the chain a step at a
       * time - only on this path, where the placeholder is already being left.
       */
      const steps = transform.split('|');
      for (let upTo = 1; upTo <= steps.length; upTo += 1) {
        if (applyTransform(steps.slice(0, upTo).join('|'), input, hass, values, read, shield, fromHa) !== undefined) {
          continue;
        }
        /*
         * An `if_exists` that found no such entity is a gap the way a closed `if:` is (#313):
         * an optional placeholder drops out quietly, and one that stays names the entity id
         * it looked for rather than the variable it started from.
         */
        if (isIfExistsStep(steps[upTo - 1])) {
          if (optional) return match;
          const id = upTo === 1 ? input : applyTransform(steps.slice(0, upTo - 1).join('|'), input, hass, values, read);
          return refuse(match, written, localize('warn.nothing_for', { value: brief(id) }), 'missing');
        }
        /*
         * A function that gave nothing (#307) is a gap of its own making, like `if_exists`: an
         * optional placeholder drops out, and one that stays says which function it was.
         */
        if (isFunctionStep(steps[upTo - 1])) {
          /*
           * Arguments the function does not take (#451) are the author's to fix, not a gap: the
           * placeholder stays, with the reason, and without advice about `?` and `default:`.
           */
          const step = steps[upTo - 1];
          const colon = step.indexOf(':');
          const wrongArgs = activeFunctionHost()?.refusal?.(
            stepName(step),
            colon === -1 ? undefined : step.slice(colon + 1),
          );
          if (wrongArgs) {
            return refuse(
              match,
              written,
              localize('warn.function_failed', { name: stepName(step), why: wrongArgs }),
              'structure',
            );
          }
          if (optional) return match;
          const given =
            upTo === 1 ? input : applyTransform(steps.slice(0, upTo - 1).join('|'), input, hass, values, read);
          return refuse(
            match,
            written,
            // A mapping or a list goes in whole (#548), so it is named by its JSON.
            localize('warn.function_nothing', {
              name: stepName(steps[upTo - 1]),
              value: brief(given !== null && typeof given === 'object' ? JSON.stringify(given) : given),
            }),
            'function',
          );
        }
        /*
         * A `pick:` that found no entry is a gap too (#429): an optional placeholder drops out,
         * and one that stays says which entry it looked for.
         */
        if (stepName(steps[upTo - 1]) === PICK_STEP) {
          if (optional) return match;
          const asked = pickArgs(steps[upTo - 1].slice(PICK_STEP.length + 1));
          // Written without field=value it has nothing to look for, and a default: would not fix that.
          if (!asked) return refuse(match, written, localize('warn.pick_written'), 'structure');
          /*
           * pick: looks through the value itself, or a list a step before it made. Text - what
           * `first`, `join` or `upper` leave - has no entries, and saying none matched would send
           * the author looking at the list; a default: would not fix it either.
           */
          if (upTo === 1 && !gap && (input === null || typeof input !== 'object')) {
            return refuse(match, written, localize('warn.pick_not_list', { value: brief(input) }), 'structure');
          }
          const stepsBefore = steps.slice(0, upTo - 1).join('|');
          if (upTo > 1 && !yieldsList(stepsBefore)) {
            const before = applyTransform(stepsBefore, input, hass, values, read);
            return refuse(
              match,
              written,
              localize('warn.pick_not_list_after', { step: stepName(steps[upTo - 2]), value: brief(before) }),
              'structure',
            );
          }
          return refuse(
            match,
            written,
            localize('warn.no_pick_match', { field: asked.field, value: asked.wanted }),
            'pick',
          );
        }
        // Two values `merge:` cannot join (#454): a list with a mapping, or text with either.
        if (stepName(steps[upTo - 1]) === MERGE_STEP) {
          return refuse(match, written, localize('warn.merge_shapes'), 'structure');
        }
        if (stepName(steps[upTo - 1]) !== MAP_STEP) break;
        const before =
          upTo === 1 ? input : applyTransform(steps.slice(0, upTo - 1).join('|'), input, hass, values, read);
        // A placeholder that filled in a mapping or a list is refused as a written-out one is, not quoted as text.
        if (before !== null && typeof before === 'object') return refuse(match, written, kindOf(before));
        return refuse(match, written, localize('warn.no_map_match', { value: brief(before) }), 'map');
      }
      return refuse(match, written, localize('warn.nothing_for', { value: brief(value) }), 'missing');
    };

    /*
     * An optional placeholder given nothing to say is left exactly as it was written, so
     * that the pass at the end can take the whole option out. Empty means unset, null or
     * the empty string - a zero and a false are values, and stay. An empty mapping is empty
     * too, for `?` alone: an object field left blank saves `{}`, and the key should go just
     * as it does for a blank text field (#346).
     */
    const gap = value === undefined || value === null || value === '';
    /*
     * A value that is only a placeholder of its own, which nothing could fill (#560): a default
     * of `'[[camera|object_id]]'` with no camera. Put in as it is, it lost the `?` it was asked
     * for with and never let an `or:` or `default:` stand in, so it is a gap to both, as it is to
     * `if:` (#429). Asked only of a placeholder that has one of those, and once per site.
     */
    let hollowFound: boolean | undefined;
    const hollow = (): boolean => {
      if (hollowFound === undefined) {
        hollowFound = typeof value === 'string' && value.includes('[[') && neverFilled(settle(name));
      }
      return hollowFound;
    };
    /*
     * A hollow value whose chain has a stand-in waits for hollowStandIn, which gives it its turn.
     * The body of a `with:` or `repeat:` is not hollow: its placeholders are filled in each copy
     * (`return: '[[title|slug]]'` repeated over a list of titles), so it is never a gap here.
     */
    const emptyOptional = (optional?: string, chain?: string): boolean =>
      !!optional &&
      (gap ||
        isEmptyMapping(value) ||
        (!(chain && chain.split('|').some(isFallback)) &&
          !(chain && isStructureStep(firstStep(withoutLogSteps(chain)))) &&
          hollow()));
    // The stand-in a chain with a `default:` or `or:` gives a hollow value, or undefined to carry on as ever.
    const hollowStandIn = (chain: string, optional: string | undefined, whole: boolean): string | undefined => {
      if (!chain.split('|').some(isFallback) || isStructureStep(firstStep(withoutLogSteps(chain)))) return undefined;
      if (!hollow()) return undefined;
      const structure = whole ? structureStandIn(chain, undefined, values, hass, read, shield) : undefined;
      if (structure !== undefined) return structure;
      const text = applyTransform(chain, undefined, hass, values, read, shield, fromHa);
      /*
       * Nothing stood in: anything but an optional one goes on as before. An optional one is
       * left as the bare optional placeholder, for pruning to take out - left as written, the
       * fallback pass would read the value's text again and put that in.
       */
      if (text === undefined || text === '') {
        if (!optional) return undefined;
        const bare = `[[${name}${OPTIONAL}]]`;
        return whole ? JSON.stringify(bare) : bare;
      }
      return whole ? asShapedWholeValue(text, chain) : escapeForJsonString(text);
    };

    /*
     * A transform argument runs to the closing brackets, so it swallows a trailing `?`
     * that was meant as the optional marker - and the pruning pass reads that `?` as the
     * marker regardless. One reading has to win, and it is the marker's: `?` against the
     * brackets means optional, everywhere.
     */
    const marked = (transform?: string, optional?: string): [string | undefined, string | undefined] =>
      !optional && transform?.endsWith(OPTIONAL) ? [transform.slice(0, -1), OPTIONAL] : [transform, optional];

    /*
     * An `if:` that does not hold makes the value a gap, read exactly as an unset variable
     * is: an optional placeholder is left for the pruning pass to take out, a `default:`
     * or `or:` further along still supplies its stand-in, and anything else stays visible -
     * saying why, because the variable is set and the brackets alone would suggest not.
     */
    const closed = (match: string, chain: string, optional: string | undefined, whole: boolean): string => {
      const structure = whole ? structureStandIn(chain, undefined, values, hass, read, shield) : undefined;
      if (structure !== undefined) return structure;
      const text = applyTransform(chain, undefined, hass, values, read, shield);
      // An optional one with nothing to stand in is left for the pruning pass. One with a
      // stand-in gets it here: the fallback pass after would not, as it leaves a mapping-valued
      // variable alone without asking whether a condition closed it (#346).
      if (optional) {
        if (text === undefined || text === '') return match;
        return whole ? asShapedWholeValue(text, chain) : escapeForJsonString(text);
      }
      if (text === undefined) return refuse(match, chain, localize('warn.condition_closed'), 'closed');
      return whole ? asShapedWholeValue(text, chain) : escapeForJsonString(text);
    };
    // A `with:` or `repeat:` an `if:` closed is one the outline lists as not built (#428).
    const closedStructure = (chain: string, gate: string): void => {
      const step = firstStep(withoutConditions(chain));
      if (!trace || !isStructureStep(step) || stepName(step) === SLOT_STEP) return;
      const condition = gate;
      const placeholder = `[[${name}|${chain}]]`;
      noteSkipped(trace, { placeholder, name, step: stepName(step) as 'with' | 'repeat', reason: 'closed', condition });
    };

    const substitute = (
      match: string,
      rawTransform: string | undefined,
      rawOptional: string | undefined,
      whole: boolean,
    ) => {
      const [written, optional] = marked(rawTransform, rawOptional);
      if (emptyOptional(optional, written)) return match;
      // A condition decides whether there is a value at all, and once it holds it has
      // nothing more to say - so it comes out of the chain, and a mapping gated by nothing
      // but conditions goes in whole like any other.
      // The conditions after a `with:` or `repeat:` stay in its chain: they are read for each copy (#429).
      let transform = written;
      if (written && hasCondition(written)) {
        const { gate, rest } = splitCopyConditions(written);
        if (gate && !gateOpen(gate, read)) {
          closedStructure(written, gate);
          return closed(match, written, optional, whole);
        }
        transform = rest;
      }
      if (transform) {
        const standIn = hollowStandIn(transform, optional, whole);
        if (standIn !== undefined) return standIn;
      }
      // A mapping or list is a value, so a `default:` or `or:` before anything else has
      // nothing to fill and comes off: `[[room|default:x]]` is the room, as `[[room]]` is.
      // A value that only points at one - `one: '[[obj]]'` - is the mapping too, once it is
      // settled, so the same goes for it rather than `or:` turning it into its JSON (#346).
      if (transform && (!isScalar || pointsAtStructure())) {
        // A `log` in front of them (#557) leaves them in front all the same.
        let leading = true;
        transform = transform
          .split('|')
          .filter((step) => {
            if (isLogStep(step)) return true;
            if (leading && isFallback(step)) return false;
            leading = false;
            return true;
          })
          .join('|');
      }
      if (!transform || onlyLogSteps(transform)) {
        const plain = fromHa && shield && typeof value === 'string' ? shield(value) : value;
        const out = whole ? asWholeValue(plain, match) : asPartOfString(plain);
        // Nothing but `log` steps (#557): the value goes in as it would bare, and each says it once -
        // when it goes in, not when a whole value turns it down for the reading in quotes.
        if (transform && activeLogContext() && (!whole || out !== match)) {
          const input = typeof value === 'string' && PLACEHOLDER.test(value) ? settle(name) : value;
          applyTransform(transform, input, hass, values, read, shield, fromHa);
        }
        return out;
      }
      // `with:` and `repeat:` build their answer from the variables rather than shaping
      // text, so they are settled here, before the chain machinery would refuse a mapping.
      if (expand && isStructureStep(firstStep(transform))) {
        // A `log` in a `with:` or `repeat:` chain (#557) has nothing of its own to show, and comes off.
        const outcome = expand(name, withoutLogSteps(transform));
        if (outcome === undefined) return match;
        if ('refused' in outcome) return refuse(match, written as string, outcome.refused, 'structure');
        // A `with:` its own condition closed is a gap, as one an outer `if:` closed is.
        if ('closed' in outcome) {
          if (optional) return match;
          return refuse(match, written as string, localize('warn.condition_closed'), 'closed');
        }
        const out = outcome.value === undefined ? null : outcome.value;
        // A fill that came out as nothing - its body an option that dropped - is a gap like
        // any other, so `[[row|with:...?]]` leaves its list rather than putting "" in (#235).
        if (optional && (out === null || out === '')) return match;
        if (!whole) return asPartOfString(out);
        return placeholderJson(outcome.splice ? { [SPLICE_KEY]: out } : out);
      }
      const chain = transform;
      // `json` reads the variable's own value, so anywhere but first it has nothing to
      // work on - and without this it would be blamed on Home Assistant.
      if (chain.split('|').includes(FLAT_STEP)) {
        return refuse(match, written as string, localize('warn.flat_after_repeat'), 'shape');
      }
      if (chain.split('|').some((step) => stepName(step) === EMPTY_STEP)) {
        return refuse(match, written as string, localize('warn.empty_after_repeat'), 'shape');
      }
      if (chain.split('|').some((step) => stepName(step) === AS_STEP)) {
        return refuse(match, written as string, localize('warn.as_after_repeat'), 'shape');
      }
      const sourceStep = chain.split('|').find((step) => step === ENTRIES_STEP || step === REGISTRY_STEP);
      if (sourceStep) {
        return refuse(
          match,
          written as string,
          localize('warn.source_step_after_repeat', { step: sourceStep }),
          'shape',
        );
      }
      // A `log` in front of `json` (#557) leaves it first.
      const shape = withoutLogSteps(chain).split('|');
      if (shape.lastIndexOf(JSON_STEP) > 0) {
        return refuse(match, written as string, localize('warn.json_not_first'), 'json');
      }
      if (shape.lastIndexOf(RAW_STEP) > 0) {
        return refuse(match, written as string, localize('warn.raw_not_first'), 'raw');
      }
      if (shape.lastIndexOf(YAML_STEP) > 0) {
        return refuse(match, written as string, localize('warn.yaml_not_first'), 'yaml');
      }
      if (!transformable(chain)) return refuse(match, written as string);
      if (whole) {
        const input =
          typeof value === 'string' && PLACEHOLDER.test(value) && firstStep(chain) !== RAW_STEP ? settle(name) : value;
        const standIn = structureStandIn(chain, input, values, hass, read, shield);
        if (standIn !== undefined) return standIn;
      }
      return shaped(
        match,
        chain,
        whole ? (text) => asShapedWholeValue(text, chain) : escapeForJsonString,
        written as string,
        optional,
      );
    };

    /*
     * A whole value first - a mapping, a number, a yes or a no goes in bare - and when that
     * leaves it as written (a plain text value, or nothing to put there) the same site is
     * read as part of a string, inside its quotes, as the second expression used to.
     */
    if (whole) {
      const out = substitute(match, rawTransform, rawOptional, true);
      if (out !== match) return within(match, noted(trace, inner, out, true));
    }
    const part = substitute(inner, rawTransform, rawOptional, false);
    if (part === inner) return match;
    return within(match, `${lead ?? ''}${noted(trace, inner, part, false)}${trail ?? ''}`);
  };

  if (pieces) {
    // Already split: no scan at all, only the sites to fill.
    let out = '';
    for (const piece of pieces) {
      out +=
        typeof piece === 'string'
          ? piece
          : site([piece.text, piece.lead, piece.name, piece.chain, piece.optional, piece.trail], piece.inText);
    }
    return out;
  }
  return jsonConfig.replace(SITE, (...found) =>
    site(found.slice(0, 6) as SiteMatch, inText(jsonConfig, found[6] as number, found[0], found[1], found[5])),
  );
}

/*
 * The names a value brings in, read from its placeholders as written - escaped ones are
 * text, so they bring nothing in.
 */
function headsIn(value: unknown): string[] {
  const text = typeof value === 'string' ? value : value && typeof value === 'object' ? placeholderJson(value) : '';
  const heads: string[] = [];
  const every = new RegExp(PLACEHOLDER.source, 'g');
  for (let match = every.exec(text); match !== null; match = every.exec(text)) {
    if (match[1].startsWith(ESCAPE)) continue;
    heads.push(withoutOptional(match[1]).split('|')[0]);
  }
  return heads;
}

/**
 * The way back to `start` through the values variables are given, `[a, b, a]`, or undefined
 * when no value leads back to it (#443). Only names something gives a value to are followed.
 */
export function findLoop(start: string, values: Record<string, unknown>): string[] | undefined {
  const given = (name: string): boolean => Object.prototype.hasOwnProperty.call(values, name);
  const seen = new Set<string>();
  const walk = (name: string, path: string[]): string[] | undefined => {
    for (const next of headsIn(values[name])) {
      if (next === start) return [...path, next];
      if (!given(next) || seen.has(next)) continue;
      seen.add(next);
      const found = walk(next, [...path, next]);
      if (found) return found;
    }
    return undefined;
  };
  return given(start) ? walk(start, [start]) : undefined;
}

/*
 * The placeholders still standing once substitution has done all it can, which are the
 * ones no variable defines. An escaped `[[!name]]` is not one of them - it is meant to be
 * there - and neither is a placeholder a transform deliberately refused, which says so
 * for itself in a message of its own.
 */
function unresolvedPlaceholders(json: string, refused: Map<string, Refusal>): string[] {
  const names = new Set<string>();
  const everyPlaceholder = new RegExp(PLACEHOLDER.source, 'g');
  let match = everyPlaceholder.exec(json);
  while (match) {
    const inside = match[1];
    // An optional one having no value is the point of it, not a mistake worth reporting.
    const reported = !inside.startsWith(ESCAPE) && !refused.has(inside) && !isOptional(inside);
    if (reported && !insideButtonCardJs(json, match.index)) names.add(inside);
    match = everyPlaceholder.exec(json);
  }
  return [...names];
}

/** Whether this text is nothing but one optional placeholder that found no value. */
// Neither keeps a place between uses: one is not global, the other only ever goes through
// String.replace, which starts from the beginning for itself.
const ONLY_PLACEHOLDER = new RegExp(`^${PLACEHOLDER.source}$`);
const ANY_PLACEHOLDER = new RegExp(PLACEHOLDER.source, 'g');

function isEmptyOption(value: unknown): boolean {
  if (typeof value !== 'string' || !value.startsWith('[[')) return false;
  const match = ONLY_PLACEHOLDER.exec(value);
  return !!match && !match[1].startsWith(ESCAPE) && isOptional(match[1]);
}

/*
 * Taking the empty options out. An option that is only an unresolved optional placeholder
 * goes altogether - the key with it, so the card is configured as though it had never been
 * written - and one sitting inside a longer piece of text just leaves quietly.
 *
 * Done on the parsed config rather than on its JSON text, because removing a key from JSON
 * by hand means getting its commas right, and getting them wrong means a card that will
 * not parse at all.
 *
 * A block left with nothing in it once its options have gone goes too, and so on upward:
 * `features: [{ type: '[[light_type?]]' }]` with no `light_type` loses the `type`, then the
 * item that only held it, then `features` itself - which is the only way to make a whole
 * block depend on one variable (discussion #141). A block that was written empty, a `[]`
 * or `{}` in the template, never had an option in it and is left exactly as it was.
 */
const GONE = Symbol('gone');

function pruneBlock(value: any, path = '', dropped?: string[]): any {
  if (isEmptyOption(value)) {
    dropped?.push(localize('trace.dropped_option', { path: path || '/', placeholder: value }));
    return GONE;
  }
  if (Array.isArray(value)) {
    if (!value.length) return value;
    // A dropped item leaves no hole: a list of cards with one missing is a shorter list,
    // not a list with a gap in it.
    const kept = value
      .map((item, index) => pruneBlock(item, `${path}[${index}]`, dropped))
      .filter((item) => item !== GONE);
    if (kept.length) return kept;
    if (path) dropped?.push(localize('trace.dropped_block', { path }));
    return GONE;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    // Set through setKey, so a config key of `__proto__` is a plain own property here rather
    // than reparenting the object it is copied into. The object keeps its ordinary prototype:
    // this is the config the card is handed, and a card may call `config.hasOwnProperty`.
    const out: Record<string, any> = {};
    if (!entries.length) return out;
    for (const [written, entry] of entries) {
      // A key that is only an option nothing set takes its entry with it, and one inside a
      // longer key leaves quietly, as in a value.
      if (isEmptyOption(written)) {
        dropped?.push(
          localize('trace.dropped_option', { path: path ? `${path}.${written}` : written, placeholder: written }),
        );
        continue;
      }
      const key = written.includes('[[') ? (pruneEmptyOptions(written) as string) : written;
      const pruned = pruneBlock(entry, path ? `${path}.${key}` : key, dropped);
      if (pruned !== GONE) setKey(out, key, pruned);
    }
    if (Object.keys(out).length) return out;
    if (path) dropped?.push(localize('trace.dropped_block', { path }));
    return GONE;
  }
  return pruneEmptyOptions(value);
}

function pruneEmptyOptions(value: any, dropped?: string[]): any {
  if (Array.isArray(value) || (value && typeof value === 'object')) {
    // The card itself is never taken away, however little is left of it: an empty one is
    // still the card that was asked for, and says so more clearly than nothing at all.
    const pruned = pruneBlock(value, '', dropped);
    if (pruned !== GONE) return pruned;
    return Array.isArray(value) ? [] : {};
  }
  if (typeof value === 'string') {
    if (!value.includes('[[')) return value;
    return value.replace(ANY_PLACEHOLDER, (match, inside: string) =>
      !inside.startsWith(ESCAPE) && isOptional(inside) ? '' : match,
    );
  }
  return value;
}

/*
 * An `or:` naming a mapping or a list, at the end of a placeholder that is the whole value,
 * stands in with it whole: the placeholder becomes that variable's own, which the next pass
 * puts in as the structure it is. Inside a string a mapping still cannot stand in as words,
 * so only the whole-value callers ask. Undefined when anything before the `or:` gives a value.
 */
function structureStandIn(
  chain: string,
  value: unknown,
  values: Record<string, any>,
  hass?: any,
  read?: (name: string) => unknown,
  shield?: (text: string) => string,
): string | undefined {
  const steps = withoutLogSteps(chain).split('|');
  const or = orTarget(steps[steps.length - 1]);
  if (or === undefined) return undefined;
  const target = values[or];
  if (!target || typeof target !== 'object') return undefined;
  const before = applyTransform(steps.slice(0, -1).join('|') || undefined, value, hass, values, read, shield);
  return before === undefined || before === '' ? JSON.stringify(`[[${or}]]`) : undefined;
}

/*
 * Placeholders that say what to do when nothing sets them. Ordinary substitution only ever
 * looks at variables that exist, so `[[room|default:Somewhere]]` with no `room` anywhere is
 * never even reached by it - this pass is what gives those their turn, once everything that
 * could be substituted has been.
 */
/*
 * Whether what stands between two pairs of brackets runs from one string of the JSON into
 * another: a `[[` somebody wrote in one value and a `]]` in a later one, with only the JSON's
 * own quotes, colons and braces between them. That is no placeholder, and filling or blanking
 * it takes the structure between the two strings with it. Inside a string a quote is always
 * written `\"`, so a bare one is the JSON's.
 */
function acrossStrings(inside: string): boolean {
  for (let at = inside.indexOf('"'); at !== -1; at = inside.indexOf('"', at + 1)) {
    let slashes = 0;
    while (inside[at - 1 - slashes] === '\\') slashes += 1;
    if (slashes % 2 === 0) return true;
  }
  return false;
}

function fallbackPass(
  jsonConfig: string,
  values: Record<string, any>,
  read: (name: string) => unknown,
  hass?: any,
  trace?: BuildTrace,
  shield?: (text: string) => string,
): string {
  // An empty stand-in is still a gap, so an optional placeholder that ends up with one is
  // left for the pruning pass to take out - `[[name|default:?]]` drops the key, as
  // `[[name?]]` would (discussion #155).
  const standIn = (inside: string): string | undefined => {
    if (acrossStrings(inside)) return undefined;
    // A state the card does not rebuild on keeps its brackets here too, a `default:` or
    // not. Unset, the name is the entity - `[[sensor.x|state|default:off]]`.
    const [name, ...steps] = withoutOptional(inside).split('|');
    if (steps.some(readsState) && unlistedState(steps.join('|'), values[name] ?? name, hass, values, read)) {
      return undefined;
    }
    const text = resolveFallback(inside, values, hass, read, shield);
    return text === '' && isOptional(inside) ? undefined : text;
  };
  let json = jsonConfig;
  // The whole value first, so a stand-in replaces the quotes around it too rather than
  // landing inside them twice.
  json = json.replace(/"\[\[([^[\]]+)\]\]"/g, (match: string, inside: string, offset: number, all: string) => {
    // A quote somebody wrote, or a mapping's key: left for the pass below to fill as text.
    if (inText(all, offset, match, '"', '"') || acrossStrings(inside)) return match;
    const [name, ...steps] = withoutOptional(inside).split('|');
    const structure = steps.length
      ? structureStandIn(steps.join('|'), values[name], values, hass, read, shield)
      : undefined;
    if (structure !== undefined) return noted(trace, `[[${inside}]]`, structure, true);
    const text = standIn(inside);
    if (text === undefined) return match;
    return noted(
      trace,
      `[[${inside}]]`,
      asShapedWholeValue(text, withoutOptional(inside).split('|').slice(1).join('|')),
      true,
    );
  });
  return json.replace(/\[\[([^[\]]+)\]\]/g, (match: string, inside: string) => {
    const text = standIn(inside);
    return text === undefined ? match : noted(trace, match, escapeForJsonString(text), false);
  });
}

/*
 * An optional placeholder still standing once the passes are done has nothing to give, and
 * the pruning at the end takes it out of the text. Inside another placeholder that is too
 * late: `[[block|with:ar=[[ratio?]]]]` keeps its inner brackets through every pass, so the
 * fill around it never runs, and once pruning blanks the inner one the outer is left in the
 * card as text. Only one inside another is taken out here - on its own, a whole value still
 * waits for pruning to drop its key.
 */
function blankNestedOptionals(json: string, trace?: BuildTrace): string {
  const opens = (text: string): number => (text.match(/\[\[/g) ?? []).length - (text.match(/\]\]/g) ?? []).length;
  let depth = 0;
  let from = 0;
  return json.replace(/\[\[([^[\]]+)\]\]/g, (match: string, inside: string, offset: number) => {
    depth += opens(json.slice(from, offset));
    from = offset + match.length;
    if (depth <= 0 || inside.startsWith(ESCAPE) || !isOptional(inside) || acrossStrings(inside)) return match;
    if (trace && !trace.placeholders.has(match)) trace.placeholders.set(match, '');
    return '';
  });
}

/*
 * A placeholder inside a step's argument that nothing sets leaves that step nothing to work
 * with - `[[l|pick:k=[[who]],n|default:zz]]` with no `who` cannot look anything up - and the
 * outer placeholder's brackets never match the fallback pass, which reads one level only. So
 * once the passes are done, an outer one whose chain goes on to a `default:` or `or:` gets
 * that stand-in, the steps after the gap applied to nothing, exactly as for an unset variable:
 * and as there, nothing is said about the name the default covered. One with no fallback after
 * the gap is left as written, to be reported unset as before.
 */
/*
 * Where the placeholder opening at `open` ends when it holds at least one placeholder of its
 * own and nothing else in brackets - a bracket alone, or one nested two deep, is no such
 * placeholder - or -1. Read a character at a time, never going back: the expression this
 * used to be tried every way of sharing the inner placeholders out before giving up on one
 * that never closed, a second and a half for sixteen thousand of them.
 */
function aroundEnd(json: string, open: number): number {
  let inner = 0;
  let at = open + 2;
  while (at < json.length) {
    const char = json[at];
    if (char === ']') return inner > 0 && json[at + 1] === ']' ? at + 2 : -1;
    if (char !== '[') {
      at += 1;
      continue;
    }
    if (json[at + 1] !== '[') return -1;
    at += 2;
    while (at < json.length && json[at] !== '[' && json[at] !== ']') at += 1;
    if (json[at] !== ']' || json[at + 1] !== ']') return -1;
    at += 2;
    inner += 1;
  }
  return -1;
}

/**
 * Every placeholder with a placeholder inside it put through `replace`, left to right - with
 * `whole`, only one standing in quotes as a value of its own, quotes included.
 */
export function replaceAround(
  json: string,
  whole: boolean,
  replace: (match: string, inside: string, offset: number) => string,
): string {
  let out = '';
  let kept = 0;
  let from = 0;
  for (let open = json.indexOf('[[', from); open !== -1; open = json.indexOf('[[', from)) {
    const end = aroundEnd(json, open);
    const quoted = end !== -1 && whole && json[open - 1] === '"' && json[end] === '"' && open - 1 >= kept;
    if (end === -1 || (whole && !quoted)) {
      from = open + 1;
      continue;
    }
    const start = whole ? open - 1 : open;
    const stop = whole ? end + 1 : end;
    out += json.slice(kept, start) + replace(json.slice(start, stop), json.slice(open + 2, end - 2), start);
    kept = stop;
    from = stop;
  }
  return kept ? out + json.slice(kept) : json;
}

/** A chain split at the bars outside any placeholder in it. */
function splitOutside(chain: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let at = 0; at < chain.length; at += 1) {
    if (chain.startsWith('[[', at)) {
      depth += 1;
      at += 1;
    } else if (chain.startsWith(']]', at)) {
      depth -= 1;
      at += 1;
    } else if (chain[at] === '|' && depth === 0) {
      parts.push(chain.slice(from, at));
      from = at + 1;
    }
  }
  parts.push(chain.slice(from));
  return parts;
}

function fillAroundUnset(
  json: string,
  values: Record<string, any>,
  read: (name: string) => unknown,
  hass?: any,
  trace?: BuildTrace,
  shield?: (text: string) => string,
): string {
  const unset = (inner: string): boolean => {
    if (inner.startsWith(ESCAPE)) return false;
    const head = withoutOptional(inner).split('|')[0];
    if (quotedText(head) !== undefined) return false;
    return !Object.prototype.hasOwnProperty.call(values, head) || read(head) === undefined;
  };
  const standIn = (inside: string): string | undefined => {
    if (inside.startsWith(ESCAPE) || acrossStrings(inside)) return undefined;
    const [head, ...steps] = splitOutside(withoutOptional(inside));
    if (head.includes('[[')) return undefined;
    let gap = -1;
    for (let index = 0; index < steps.length; index += 1) {
      const inners: string[] = steps[index].match(/\[\[[^[\]]*\]\]/g) ?? [];
      if (inners.some((inner) => unset(inner.slice(2, -2)))) gap = index;
    }
    if (gap === -1) return undefined;
    const rest = steps.slice(gap + 1);
    if (!rest.some(isFallback) || isFallback(steps[gap])) return undefined;
    const text = applyTransform(rest.join('|'), undefined, hass, values, read, shield);
    return text === '' && isOptional(inside) ? undefined : text;
  };
  const whole = replaceAround(json, true, (match, inside, offset) => {
    if (inText(json, offset, match, '"', '"')) return match;
    const text = standIn(inside);
    if (text === undefined) return match;
    const rest = splitOutside(withoutOptional(inside)).slice(1);
    return noted(trace, `[[${inside}]]`, asShapedWholeValue(text, rest.join('|')), true);
  });
  return replaceAround(whole, false, (match, inside) => {
    const text = standIn(inside);
    return text === undefined ? match : noted(trace, match, escapeForJsonString(text), false);
  });
}

/** Whether anything here says what to do when nothing sets it. */
function hasFallback(jsonConfig: string): boolean {
  const pattern = /\[\[([^[\]]+)\]\]/g;
  let match = pattern.exec(jsonConfig);
  while (match !== null) {
    if (withoutOptional(match[1]).split('|').slice(1).some(answersUnset)) return true;
    match = pattern.exec(jsonConfig);
  }
  return false;
}

/*
 * A `with:` or `repeat:` whose name is neither an item template nor a variable here (#349).
 * Left standing it looks like any unset name, but what is missing is the template, and
 * saying so sends the author to the right place: the name, the `item:` body, the dashboard.
 */
function missingItemTemplate(inside: string, known: (name: string) => boolean): string | undefined {
  const [head, step] = withoutOptional(inside).split('|');
  // A slot is the card's own to fill (idea 35): left empty it is unset, not a missing item template.
  if (step === undefined || stepName(step) === SLOT_STEP || !isStructureStep(step) || known(head)) return undefined;
  return head;
}

// Each skipped fill once, however many passes meet it.
function noteSkipped(trace: BuildTrace, skip: SkipTrace): void {
  const list = (trace.skipped ??= []);
  const same = (known: SkipTrace) => known.placeholder === skip.placeholder && known.copy?.number === skip.copy?.number;
  if (!list.some(same)) list.push(skip);
}

// The template of each card of ours in what a fill built, in order; a nested card's own content is its own.
function consumerTemplates(node: unknown): string[] {
  const found: string[] = [];
  const walk = (value: any): void => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      if (CONSUMER_TYPES.includes(value.type)) found.push(typeof value.template === 'string' ? value.template : '');
      else Object.values(value).forEach(walk);
    }
  };
  walk(node);
  return found;
}

/*
 * The placeholders still standing once every pass is done, and why: an optional one found
 * nothing and is about to be taken out, a refused one says what refused it, and anything else
 * is a name nothing sets. Escaped ones are meant to be there, so they are not mentioned.
 */
function noteLeftStanding(
  trace: BuildTrace,
  json: string,
  refused: Map<string, Refusal>,
  known: (name: string) => boolean,
): void {
  const everyPlaceholder = new RegExp(PLACEHOLDER.source, 'g');
  let match = everyPlaceholder.exec(json);
  while (match) {
    const placeholder = match[0];
    const inside = match[1];
    if (!inside.startsWith(ESCAPE) && !trace.placeholders.has(placeholder) && !insideButtonCardJs(json, match.index)) {
      const refusal = refused.get(inside) ?? refused.get(withoutOptional(inside));
      const missing = refusal ? undefined : missingItemTemplate(inside, known);
      const why = refusal
        ? localize('trace.left_refused', { why: refusal.text })
        : missing !== undefined
          ? localize('trace.left_no_item_template', { name: missing })
          : localize(isOptional(inside) ? 'trace.left_empty' : 'trace.left_unset');
      if (missing !== undefined) {
        const step = stepName(withoutOptional(inside).split('|')[1]) as 'with' | 'repeat';
        noteSkipped(trace, { placeholder, name: missing, step, reason: 'missing' });
      }
      // Why it stayed is our own message, which names a refused argument bare (#662).
      trace.placeholders.set(placeholder, sayingThis(why));
      (trace.left ??= new Set()).add(placeholder);
      const unset = !refusal && missing === undefined && !isOptional(inside);
      const bare = refusal?.text ?? (unset ? localize('placeholder_tool.from_unset') : why);
      (trace.reasons ??= new Map()).set(placeholder, sayingThis(bare));
    }
    match = everyPlaceholder.exec(json);
  }
}

/*
 * A variable whose value is a fill - `thing: '[[camera_entry|with:entity=camera.front]]'` -
 * also offers the item template's own values, as they ended up for that fill:
 * `[[thing.ent_exists]]`, or `if:thing.ent_exists`. The fill does its working out and the
 * caller decides what to do with it (#235). Only the names something here asks for are
 * worked out, each with the item template's body swapped for that one value.
 */
const FILL_VALUE = /^\[\[([A-Za-z0-9_-]+)\|with:(.*)\]\]$/;

/** The item template and the `with:` argument of a value that is one fill and nothing else. */
function fillValue(raw: string): RegExpExecArray | null {
  const fill = FILL_VALUE.exec(raw);
  if (!fill) return null;
  // The brackets that open the value must be the ones that close it: `[[a|with:x]] and [[b]]`
  // starts and ends with brackets too, and its argument is not `x]] and [[b`.
  let depth = 0;
  for (let at = 2; at < raw.length - 2; at += 1) {
    if (raw.startsWith('[[', at)) {
      depth += 1;
      at += 1;
    } else if (raw.startsWith(']]', at)) {
      if (depth === 0) return null;
      depth -= 1;
      at += 1;
    }
  }
  return fill;
}
const DOTTED_ASK = /(?:\[\[!?|\|(?:if:!?|or:))([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)/g;
/*
 * The same, and a name whose key is itself a placeholder - `[[m3.[[pet]]]]` (#489) - which
 * reads as `m3.[[`: which key is wanted is only known once the inner one is in, so every key
 * of the mapping is given. An `unless:` reads a dotted name as an `if:` does (#666).
 */
const DOTTED_OR_PLACEHOLDER_ASK = /(?:\[\[!?|\|(?:(?:if|unless):!?|or:))([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+|\[\[)/g;

function exposeFillValues(
  variableArray: VariablesConfig[],
  content: unknown,
  itemTemplates: Record<string, TemplateConfig>,
  build: (variables: VariablesConfig[], template: TemplateConfig, key: string, name: string) => unknown,
  // The with: arguments filled in here first, as the pass that fills the fill would have.
  settleText: (text: string) => unknown,
  // The list's values when they are already worked out and shared (#471): copied before anything is added.
  shared?: () => Record<string, any>,
  // The list itself while nothing has been added to it (#646), so it is searched once.
  untouched?: VariablesConfig[],
): Record<string, any> | undefined {
  // Hands back what variableValues gives for the list as it ends up, when it had to work
  // that out, so the build does not read the whole list over again (#456).
  if (!Object.keys(itemTemplates).length) return undefined;
  const asked = new Set(findAcross(content, variableArray, DOTTED_ASK, untouched));
  if (!asked.size) return undefined;
  let values = shared ? shared() : variableValues(variableArray);
  let own = !shared;
  /*
   * What this build can read, when that can be told from how it is written: the names above are
   * those anything in the list asks for. Each is a build of its own that asked for all the rest
   * again inside itself, so seven keys of one cleaned mapping were filled in two thousand times
   * over (#646). One left out here is worked out by the build that does read it.
   */
  let reads: Reads | undefined;
  let told = false;
  for (const dotted of asked) {
    if (Object.prototype.hasOwnProperty.call(values, dotted)) continue;
    const [name, key] = dotted.split('.');
    const raw = values[name];
    const fill = typeof raw === 'string' ? fillValue(raw) : null;
    if (!fill || !Object.prototype.hasOwnProperty.call(itemTemplates, fill[1])) continue;
    if (!told) {
      told = true;
      reads = plainReads(content, values, itemTemplates);
    }
    // `[[room.[[key]]]]` could come to any key of it.
    if (reads && !reads.names.has(dotted) && !reads.starts.has(`${name}.`)) continue;
    const arg = fill[2].includes('[[') ? settleText(fill[2]) : fill[2];
    if (typeof arg !== 'string' || arg.includes('[[')) continue;
    const overlay = fillOverlay(
      arg,
      values,
      (_name, value) => settleText(value),
      (name) => settleText(values[name]),
    );
    if (!overlay) continue;
    const value = build([...overlay, ...variableArray], itemTemplates[fill[1]], key, fill[1]);
    // Nothing in the fill sets it: left alone, so it reads as unset like any other name.
    if (value === undefined || value === `[[${key}]]`) continue;
    variableArray.push({ [dotted]: value });
    if (!own) {
      values = Object.assign(Object.create(null), values);
      own = true;
    }
    addVariableValues(values, { [dotted]: value });
  }
  return values;
}

/*
 * The variables being filled in for their dotted names right now, by name and value (#493).
 * Filling one in builds it again, and that build asks the same dotted names of the same list,
 * so without this it filled the same variable in again inside itself, one level deeper each
 * time, until the depth limit - doubling at every level when other values on the way needed
 * filling too, which held a camera card's build for 15 seconds. A build is synchronous, so a
 * set for the whole module is enough; each entry goes as soon as its own fill is done.
 */
const SETTLING = new Set<string>();

/*
 * What filling a variable in gave, by name and value, for as long as the outermost build runs
 * (#497). Builds further in - every item template's, every `with:` - fill it in again when a
 * dotted name asked of it is one the mapping does not have, to look for it: ten milliseconds
 * a time, 29 seconds for a camera card asking `show.ha_cam` of a mapping that has `cam_ha`.
 * A build with the same values for the names written in the variable's value gets what the
 * last fill gave. One that sets one of them itself - a `with:` that hands in its own `debug`
 * for `[[_show|merge:debug]]` - fills it in again with its own. A name found by a fill further
 * out is handed down as it was found, whatever a build further in sets, so a name not found
 * is taken the same way.
 *
 * A fill made while a name it reads was itself still being worked out (#666) found that name
 * not there yet, and so may hold a wrong value for it. `waited` names those: the fill is what
 * a build around the same unfinished names would get, and is no use once one of them is done.
 *
 * One made so deep that a name it reads was left out at MAX_EXPAND_DEPTH may be wrong the same
 * way (#666). `skipped` names those, and `depth` is where it was made: a build as deep or deeper
 * would leave out at least as much and takes it as it is, one further out makes it again (see
 * worthMakingAgain).
 */
interface Filled {
  entries: VariablesConfig[];
  reads: Map<string, unknown>;
  waited: Set<string>;
  skipped: Set<string>;
  depth: number;
  /** Set once making it again took too much, so it is not tried again. */
  final?: boolean;
  /** How deep it went, as an answer worked out on the way notes it (#646). */
  fillsDeep: number;
}
const FILLED = new Map<string, Filled[]>();
// The fills kept for one variable: builds that each set what it reads would each add one.
const MAX_FILLS_KEPT = 16;
let building = 0;
let keeping = 0;

/** What was worked out on the way goes once the outermost build is done, unless builds that follow share it. */
function forgetFills(): void {
  if (building || keeping) return;
  FILLED.clear();
  workedOut = new WeakMap();
  workedOutAnywhere.clear();
}

/*
 * Several builds in a row out of the same variables, templates and hass: a lookup in the debug
 * report builds a placeholder, the same in the middle of a text, and names it reads (#646). Each
 * filled in every mapping the card has all over again, which was most of the time it took. What
 * one works out is kept for the next, with the same checks as inside one build. Nothing they are
 * made from may change while `run` runs, so it must not wait for anything.
 */
export function sharingFills<T>(run: () => T): T {
  keeping += 1;
  try {
    return run();
  } finally {
    keeping -= 1;
    forgetFills();
  }
}
/*
 * How much of the build's shared room went on fills that are kept (#646). Only the first to ask
 * pays for one, so it is no part of what an answer that needed it costs the next time.
 */
let spentOnKept = 0;

/*
 * What a value worked out on the way gave, for as long as the outermost build runs (#646).
 * Each build remembers what its own `if:` reads and step inputs came to, but a build further
 * in started with nothing: two values reading the same third value worked it out twice, and
 * every layer of such values doubled the work again. Kept per list of variables, so a `with:`
 * or `repeat:` copy, which has a list of its own, never gets another's answer.
 *
 * An answer is handed on only where working it out again could give nothing else: `where`
 * holds everything it is worked out from, `asked` the values that were being looked at on
 * the way - none of them may be in progress around the build that asks - and `growth` what
 * it spent of the room the whole build shares, which is spent again. Read-only, like the
 * lists of variables themselves.
 */
interface WorkedOut {
  raw: unknown;
  where: unknown[];
  value: unknown;
  asked: Set<string>;
  growth: number;
  /** Where it was worked out, which any limit it met depends on. */
  depth: number;
  readDepth: number;
  /** How much further in it filled something, and read a value, as those stop at a limit. */
  fillsDeep: number;
  readsDeep: number;
}
let workedOut = new WeakMap<VariablesConfig[], Map<string, WorkedOut[]>>();
/*
 * The same answers by name alone, each with every name it was worked out from: the lists of
 * two copies differ, but most of what they work out reads nothing the copies set. Only for a
 * value whose reads can be told from how it is written (see plainReads).
 */
const workedOutAnywhere = new Map<string, (WorkedOut & { reads: Reads })[]>();
// The answers kept for one name: a name each copy sets for itself would add one a copy.
const MAX_ANSWERS_KEPT = 32;
/*
 * How many times a guard has stopped something - a depth limit, a value already in progress,
 * no room left. What was worked out around one depends on where it was asked, so it is not kept.
 */
let guardsMet = 0;
/*
 * The deepest anything that stops at a depth limit was done since the value now being worked
 * out was started. An answer may be given at another depth as long as the same steps in meet
 * no limit from either.
 */
let deepestFill = 0;
let deepestRead = 0;
/*
 * The names met while they were still being worked out further out, since the value now being
 * worked out was started. Such a name reads as not there yet, which only matters to an answer
 * that reads it.
 */
let waitedOn: Set<string> | undefined;
/*
 * The same for the variable now being filled in (#666), less those whose own fill has ended on
 * the way: that wait is over, and counting it would have the fill made again in every build
 * further out.
 */
let fillWaitsOn: Set<string> | undefined;
function waitOn(name: string): void {
  waitedOn?.add(name);
  fillWaitsOn?.add(name);
}
// The names left out at the depth limit since the variable now being filled in was started (#666).
let fillSkips: Set<string> | undefined;
const nameOf = (key: string): string => key.slice(0, key.indexOf('\u0000'));
// The values looked at since the one now being worked out was started, by name and value.
let askedFor: Set<string> | undefined;
// Told apart from a value a build reads, which is noted by name and value as well.
const SETTLING_MARK = '\u0001';

/** `run`'s answer, or the one it gave before in this build under the same key and with nothing different around it. */
function workedOutOnce(
  list: VariablesConfig[],
  key: string,
  depth: number,
  readDepth: number,
  raw: unknown,
  where: unknown[],
  reading: Set<string>,
  values: Record<string, any>,
  itemTemplates: Record<string, TemplateConfig>,
  run: () => unknown,
): unknown {
  // Inside a function's body the calls made so far count towards a limit (#307), so nothing is skipped.
  if (insideFunction()) return run();
  let kept = workedOut.get(list);
  if (!kept) workedOut.set(list, (kept = new Map()));
  // A list may have grown since, by what was found for a dotted name, so its length counts.
  const inList = `${list.length}\u0000${depth}\u0000${readDepth}\u0000${key}`;
  const same = kept.get(inList) ?? [];
  const alike = (each: WorkedOut): boolean =>
    each.raw === raw && each.where.every((item, index) => item === where[index]);
  const anywhere = workedOutAnywhere.get(key) ?? [];
  const give = (found: WorkedOut): unknown => {
    growthLeft -= found.growth;
    if (askedFor) for (const name of found.asked) askedFor.add(name);
    deepestFill = Math.max(deepestFill, depth + found.fillsDeep);
    deepestRead = Math.max(deepestRead, readDepth + found.readsDeep);
    return found.value;
  };
  const known = same.find(alike);
  if (
    known &&
    known.growth <= growthLeft &&
    ![...reading].some((name) => known.asked.has(name)) &&
    ![...SETTLING].some((name) => known.asked.has(SETTLING_MARK + name))
  ) {
    return give(known);
  }
  // Nothing it reads may be in progress: it would read as not there yet.
  const elsewhere = anywhere.find(
    (each) =>
      alike(each) &&
      each.growth <= growthLeft &&
      (each.depth === depth || Math.max(depth, each.depth) + each.fillsDeep < expandDepth) &&
      (each.readDepth === readDepth || Math.max(readDepth, each.readDepth) + each.readsDeep <= MAX_CONDITION_DEPTH) &&
      readsTheSame(each.reads, values) &&
      ![...reading, ...SETTLING].some((inProgress) => each.reads.names.has(nameOf(inProgress))),
  );
  if (elsewhere) return give(elsewhere);
  const around = askedFor;
  const waitedAround = waitedOn;
  const asked = new Set<string>();
  const waited = new Set<string>();
  const guards = guardsMet;
  const room = growthLeft;
  const keptBefore = spentOnKept;
  const fillAround = deepestFill;
  const readAround = deepestRead;
  askedFor = asked;
  waitedOn = waited;
  deepestFill = depth;
  deepestRead = readDepth;
  let fillsDeep = 0;
  let readsDeep = 0;
  let value: unknown;
  try {
    value = run();
  } finally {
    fillsDeep = deepestFill - depth;
    readsDeep = deepestRead - readDepth;
    deepestFill = Math.max(deepestFill, fillAround);
    deepestRead = Math.max(deepestRead, readAround);
    askedFor = around;
    waitedOn = waitedAround;
    if (around) for (const name of asked) around.add(name);
    if (waitedAround) for (const name of waited) waitedAround.add(name);
  }
  if (guards === guardsMet) {
    const growth = room - growthLeft - (spentOnKept - keptBefore);
    const answer = { raw, where, value, asked, growth, depth, readDepth, fillsDeep, readsDeep };
    if (!known && !waited.size) {
      same.push(answer);
      kept.set(inList, same);
    }
    const reads = anywhere.length < MAX_ANSWERS_KEPT ? plainReads(raw, values, itemTemplates) : undefined;
    if (reads && ![...waited, ...[...reading].map(nameOf)].some((name) => reads.names.has(name))) {
      anywhere.push({ ...answer, reads });
      workedOutAnywhere.set(key, anywhere);
    }
  }
  return value;
}

const NAME_IN_PLACEHOLDER = /[A-Za-z_][\w.-]*/g;

/*
 * The built-in steps whose argument is text, not a variable (#527): `is:icon` compares with
 * the word icon, whatever a variable called icon holds. Only `or:`, `if:`, `unless:`,
 * `merge:`, `with:` and `repeat:` read a variable by the name after their colon; a function
 * template's step is not built in, so its argument still counts.
 */
const NAME_ARG_STEPS = new Set(['or', 'if', 'unless', 'merge', 'with', 'repeat']);
const TEXT_ARG_STEPS = new Set(KNOWN_PARAM_STEPS.filter((step) => !NAME_ARG_STEPS.has(step)));

// The text of a value's placeholders that can name a variable: the only place a name is read.
function placeholderText(text: string): string {
  let out = '';
  for (let at = text.indexOf('[['); at !== -1; at = text.indexOf('[[', at)) {
    const close = closingBracket(text, at);
    // One that never closes is read whole, rather than risk missing a name in it.
    if (close === -1) return `${out} ${text.slice(at + 2).replace(/\[\[|\]\]/g, ' ')}`;
    out += ` ${readableInside(text.slice(at + 2, close))} `;
    at = close + 2;
  }
  return out;
}

// One placeholder's inside: its head and steps, a text-taking step's argument left out but
// any placeholder inside that argument kept.
function readableInside(inside: string): string {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let at = 0; at < inside.length; at += 1) {
    if (inside.startsWith('[[', at)) {
      depth += 1;
      at += 1;
    } else if (depth && inside.startsWith(']]', at)) {
      depth -= 1;
      at += 1;
    } else if (!depth && inside[at] === '|') {
      parts.push(inside.slice(start, at));
      start = at + 1;
    }
  }
  parts.push(inside.slice(start));
  return parts
    .map((part, index) => {
      const colon = part.indexOf(':');
      if (index && colon > 0 && TEXT_ARG_STEPS.has(part.slice(0, colon))) return placeholderText(part.slice(colon + 1));
      if (!part.includes('[[')) return part;
      // The words outside the placeholders inside this part, and what those placeholders read.
      let plain = '';
      for (let at = 0, nested = 0; at < part.length; at += 1) {
        if (part.startsWith('[[', at)) {
          nested += 1;
          at += 1;
          plain += ' ';
        } else if (nested && part.startsWith(']]', at)) {
          nested -= 1;
          at += 1;
          plain += ' ';
        } else if (!nested) plain += part[at];
      }
      return `${plain} ${placeholderText(part)}`;
    })
    .join(' ');
}

/*
 * The names written in a value's placeholders, steps and all, and the values they had - and
 * the names those values read in turn: with `m: '[[a]]'` and `a: '[[b]]'`, what `m` fills to
 * depends on `b`, and a copy that sets its own `b` must not be handed the last copy's.
 *
 * Not into an item template's body, though (#527): the names a body uses are the template's
 * own - `return`, `enabled`, a `repeat:` entry's keys - and every copy sets them for itself,
 * so following them, no copy ever matched the last fill and each filled the variable in
 * again. Nor the variable's own dotted names: they are there only once it is filled in, nor
 * the text a step takes - `is:icon` - which no copy's `icon` changes.
 */
function readsOf(
  own: string,
  raw: string,
  values: Record<string, any>,
  itemTemplates: Record<string, TemplateConfig>,
): Map<string, unknown> {
  const reads = new Map<string, unknown>();
  const follow = (text: string): void => {
    for (const word of placeholderText(text).match(NAME_IN_PLACEHOLDER) ?? []) {
      for (const name of word.includes('.') ? [word, word.split('.')[0]] : [word]) {
        if (reads.has(name) || name === own || name.startsWith(`${own}.`)) continue;
        const value = values[name];
        reads.set(name, value);
        const template = Object.prototype.hasOwnProperty.call(itemTemplates, name) ? itemTemplates[name] : undefined;
        if (template && typeof template === 'object' && value === (template as any).item) continue;
        if (typeof value === 'string') {
          if (value.includes('[[')) follow(value);
        } else if (value && typeof value === 'object') {
          const json = placeholderJson(value);
          if (json.includes('[[')) follow(json);
        }
      }
    }
  };
  follow(raw);
  return reads;
}

function sameReads(filled: Filled, values: Record<string, any>): boolean {
  for (const [name, value] of filled.reads) if (values[name] !== value) return false;
  return true;
}

// The names being worked out around what is being built now.
const inProgress = (reading: Set<string> | undefined): Set<string> =>
  new Set([...SETTLING, ...(reading ?? [])].map(nameOf));

// Whether every name the fill waited on is still being worked out, so it would wait on them again (#666).
function stillWaiting(filled: Filled, reading: Set<string> | undefined): boolean {
  if (!filled.waited.size) return true;
  const names = inProgress(reading);
  return [...filled.waited].every((name) => names.has(name));
}

// The steps that read a name whether it has a value yet or not, besides the ones answersUnset knows.
const CONDITION_STEP = /^(?:if|unless):/;
const FILL_STEP = /^(?:with|repeat)(?::|$)/;

// How many keys deep a dotted name goes at most: three, and the `chosen` of the last one.
const MAX_KEYS_DEEP = 4;

// A value's placeholders, each with whatever is nested in it, less its own brackets.
function wholePlaceholders(text: string): string[] {
  const found: string[] = [];
  for (let at = text.indexOf('[['); at !== -1; at = text.indexOf('[[', at)) {
    const close = closingBracket(text, at);
    if (close === -1) break;
    found.push(text.slice(at + 2, close));
    at = close + 2;
  }
  return found;
}

/*
 * How many times the variable `own` has to be filled in again because its fill answered for one
 * of its own dotted names too soon (#666): once for each key on the longest way from one to
 * another, and none when nothing was. Inside its fill `m.a` is not there yet. A plain `[[m.a]]`
 * waits for the build around it, but `[[m.a|is:both]]`, `[[x|if:m.a]]` and `[[m.a?]]` have an
 * answer for a name with no value, and gave it - by way of other variables too. Keys that lead
 * back to themselves have no one answer to settle on, so those keep what the first fill gave.
 *
 * Names are followed key by key: with `m: '[[_m|merge:extra]]'`, `m.a` is what `_m.a` and
 * `extra.a` read, not what the rest of those mappings does. An item template is read whole. One
 * of the mapping's names handed straight to a `with:` or `repeat:` counts, as the body may ask
 * anything of it; one only somewhere in the list or body they bring in does not, or a mapping
 * that reaches a menu's entries would be filled in twice for every card (#527).
 */
function refillsNeeded(
  own: string,
  raw: string,
  values: Record<string, any>,
  itemTemplates: Record<string, TemplateConfig>,
): number {
  const isOwn = (path: string): boolean => path.startsWith(`${own}.`);
  // Each name met: the names it reads, those whose value it takes on, and those read by a step that answers.
  const met = new Map<string, { reads: string[]; takes: string[]; answers: string[] }>();
  const waiting = [own];
  for (let path = waiting.pop(); path !== undefined; path = waiting.pop()) {
    if (met.has(path)) continue;
    const reads: string[] = [];
    const takes: string[] = [];
    const answers: string[] = [];
    met.set(path, { reads, takes, answers });
    let name = isOwn(path) ? own : path;
    while (name && !Object.prototype.hasOwnProperty.call(values, name)) {
      name = name.slice(0, Math.max(0, name.lastIndexOf('.')));
    }
    if (!name) continue;
    const isTemplate =
      Object.prototype.hasOwnProperty.call(itemTemplates, name) && (itemTemplates[name] as any)?.item === values[name];
    const value = name === own ? raw : isTemplate ? itemTemplates[name] : values[name];
    // The part of the name still to be found in what the value fills to. A written-out mapping without it has none.
    const key = isTemplate ? '' : path.slice(name.length);
    if (!value || (typeof value !== 'string' && (typeof value !== 'object' || key))) continue;
    // `x: '[[y.a]]'` and `y: '[[x.b]]'` add a key each way round, for ever: past this there is no such name.
    if (key.split('.').length - 1 > MAX_KEYS_DEEP) continue;
    for (const inside of wholePlaceholders(typeof value === 'string' ? value : placeholderJson(value))) {
      const steps = inside.split(/\||\]\]/);
      const fills = steps.some((step) => FILL_STEP.test(step));
      const answering = steps.some((step) => isOptional(step) || answersUnset(step) || CONDITION_STEP.test(step));
      for (const word of readableInside(inside).match(NAME_IN_PLACEHOLDER) ?? []) {
        const read = word + key;
        reads.push(read);
        waiting.push(read);
        if (!fills) takes.push(read);
        if (fills ? isOwn(read) : answering) answers.push(read);
      }
    }
  }
  // The names that lead back to one of the mapping's own.
  const leadsBack = new Set([...met.keys()].filter(isOwn));
  for (let before = 0; before !== leadsBack.size;) {
    before = leadsBack.size;
    for (const [path, { takes }] of met) if (takes.some((each) => leadsBack.has(each))) leadsBack.add(path);
  }
  if (![...met.values()].some(({ answers }) => answers.some((each) => leadsBack.has(each)))) return 0;
  // How many of the own names are on the longest way on from each name.
  const ahead = new Map<string, number>();
  const open = new Set<string>();
  let circular = false;
  const count = (path: string): number => {
    const known = ahead.get(path);
    if (known !== undefined) return known;
    // Round to a name it came from: a loop only when one of the mapping's own is in it.
    if (open.has(path)) {
      const loop = [...open].slice([...open].indexOf(path));
      if (loop.some(isOwn)) circular = true;
      return 0;
    }
    open.add(path);
    let most = 0;
    for (const each of met.get(path)?.reads ?? []) most = Math.max(most, count(each) + (isOwn(each) ? 1 : 0));
    open.delete(path);
    ahead.set(path, most);
    return most;
  };
  let needed = 0;
  for (const path of met.keys()) if (isOwn(path)) needed = Math.max(needed, count(path) + 1);
  if (circular) return 0;
  // Which key `m.[[pet]]` reads is not known here, so it is filled in until nothing changes.
  return met.has(`${own}.`) ? Infinity : needed;
}

// The most a mapping is filled in again, and all the mappings of one build between them: ones that
// read each other are filled in inside each other's fills, so what each takes multiplies.
const MAX_REFILLS = 8;
const MAX_BUILD_REFILLS = 128;
let refillsLeft = MAX_BUILD_REFILLS;
/*
 * What those may add to the text between them. Kept apart from the room the build shares (see
 * growthLeft), so filling a big mapping in again never leaves less of it for the rest.
 */
let refillRoom = 0;
/*
 * How many fills one build may make because a name was left out at the depth limit (#666), and
 * how many making one mapping again may take: itself and every one made inside it. Those are what
 * multiplies, where mappings lead back to each other. A mapping takes a few and a big template a
 * few hundred. One that takes more is given up on, and the fill there was does as it is.
 */
const MAX_DEPTH_REFILLS = 512;
const MAX_FILLS_A_REPEAT = 32;
let depthRefillsLeft = MAX_DEPTH_REFILLS;
// What is left to the repeat being made now. Outside one, nothing is counted.
let repeatFillsLeft = Infinity;
// Thrown by the fill that is one too many, and caught where the repeat was started.
const REPEAT_TOO_BIG = new Error('repeat too big');
function countRepeatFill(): void {
  if (repeatFillsLeft === Infinity) return;
  if (repeatFillsLeft <= 0 || depthRefillsLeft <= 0) throw REPEAT_TOO_BIG;
  repeatFillsLeft -= 1;
  depthRefillsLeft -= 1;
}
/*
 * Whether a fill that left a name out is made again at `depth`: anywhere further out than it was
 * made, once none of the names it left out is being worked out around it. Before that it would
 * only wait on them, and so would every fill made with it: no build further out could use those,
 * and mappings that lead back to each other would be filled in once for every way between them.
 */
const worthMakingAgain = (partial: Filled, depth: number, reading: Set<string> | undefined): boolean => {
  if (partial.final || partial.waited.size || depth >= partial.depth) return false;
  if (Math.min(depthRefillsLeft, repeatFillsLeft, refillRoom) <= 0) return false;
  const names = inProgress(reading);
  return ![...partial.skipped].some((name) => names.has(name));
};

/*
 * A variable whose value is a placeholder - `alert: '[[mdi|merge:fr]]'`, or just `'[[mdi]]'` -
 * is a mapping only once it is filled in, so the dotted names a written-out mapping gives
 * were never there for it (#458). Each one something here asks for is worked out by filling
 * the variable in once, and its dotted names go in under everything already set. A fill an
 * item template answers is left to exposeFillValues: its dotted names are the template's own.
 */
function exposeSettledMappings(
  variableArray: VariablesConfig[],
  content: unknown,
  values: Record<string, any>,
  itemTemplates: Record<string, TemplateConfig>,
  // Fills a text in, with dotted names of its own to go under everything already set.
  settleText: (text: string, under?: VariablesConfig[]) => unknown,
  // Whether values are shared with other builds (#471), to be copied before anything is added.
  shared = false,
  untouched?: VariablesConfig[],
  // The values being worked out around this build, by name and value.
  reading?: Set<string>,
  depth = 0,
  // Told of each mapping a build uses, and whether a name it leads to was left out of it.
  used?: (name: string, entries: VariablesConfig[], short: boolean) => void,
): Record<string, any> {
  // Most builds have no variable that is a placeholder and something reaching into it: said without reading the config.
  const candidates = placeholderNames(values, shared);
  if (!candidates.size) return values;
  let own = !shared;
  const asked = new Set(findAcross(content, variableArray, DOTTED_OR_PLACEHOLDER_ASK, untouched));
  const settled = new Set<string>();
  for (const dotted of asked) {
    if (Object.prototype.hasOwnProperty.call(values, dotted)) continue;
    const name = dotted.split('.')[0];
    if (!candidates.has(name) || settled.has(name)) continue;
    settled.add(name);
    const raw = values[name];
    if (typeof raw !== 'string' || !PLACEHOLDER.test(raw)) continue;
    const fill = fillValue(raw);
    if (fill && Object.prototype.hasOwnProperty.call(itemTemplates, fill[1])) continue;
    deepestFill = Math.max(deepestFill, depth);
    // Too deep to fill it in: what is asked of it stays unset here, and the fills around this note its name.
    if (depth >= expandDepth) {
      if (fillSkips) fillSkips.add(name);
      else used?.(name, [], true);
      continue;
    }
    // Already being filled in further out: what that fill finds is what this one would.
    const settling = `${name}\u0000${raw}`;
    askedFor?.add(SETTLING_MARK + settling);
    if (SETTLING.has(settling)) {
      waitOn(name);
      continue;
    }
    // Filled in already from the same values: what it gave, without filling it in again.
    const kept = FILLED.get(settling);
    const alike = kept?.filter((each) => sameReads(each, values) && stillWaiting(each, reading)) ?? [];
    let known = alike.find((each) => !each.skipped.size || depth >= each.depth);
    // One made further in, where a name it reads was left out: made again here, or used as it is.
    // One that waits on nothing first: it is the one that can be made again.
    const partial = known ? undefined : (alike.find((each) => !each.waited.size) ?? alike[0]);
    if (partial && !worthMakingAgain(partial, depth, reading)) known = partial;
    let entries = known?.entries;
    let lacks = known?.skipped;
    // What it waited on or left out, whatever is worked out with it did too.
    known?.waited.forEach(waitOn);
    known?.skipped.forEach((each) => fillSkips?.add(each));
    if (known) deepestFill = Math.max(deepestFill, depth + known.fillsDeep);
    if (!entries) {
      const repeatAround = repeatFillsLeft;
      if (partial) repeatFillsLeft = Math.min(repeatAround, MAX_FILLS_A_REPEAT);
      const repeatGiven = repeatFillsLeft;
      countRepeatFill();
      SETTLING.add(settling);
      const roomBefore = growthLeft;
      const refusedBefore = growthRefused;
      const guardsBefore = guardsMet;
      const refillsBefore = refillsLeft;
      let gaveUp = false;
      if (partial) {
        // Made again in the room kept for that, not in what the rest of the card needs.
        growthLeft = Math.min(growthLeft, refillRoom);
      }
      const room = growthLeft;
      const spentBefore = spentOnKept;
      const fillAround = deepestFill;
      deepestFill = depth;
      let fillsDeep = 0;
      const waitedAround = fillWaitsOn;
      const waited = new Set<string>();
      fillWaitsOn = waited;
      const skipsAround = fillSkips;
      const skips = new Set<string>();
      fillSkips = skips;
      try {
        entries = dottedEntries(name, settleText(raw));
        /*
         * A key that reads another of the same mapping through a step was answered before that
         * one was there (#666). So the mapping is filled in again with what the last fill gave
         * it. One that does not settle keeps what the first fill gave.
         */
        const cost = room - growthLeft;
        const needed = entries.length ? refillsNeeded(name, raw, values, itemTemplates) : 0;
        let last = entries;
        for (let refill = 1; refill <= Math.min(needed, MAX_REFILLS); refill += 1) {
          if (refillsLeft <= 0 || refillRoom < cost) break;
          countRepeatFill();
          refillsLeft -= 1;
          const roomAround = growthLeft;
          const keptAround = spentOnKept;
          const refused = growthRefused;
          const given = Math.min(roomAround, refillRoom);
          growthLeft = given;
          let next: VariablesConfig[];
          try {
            next = dottedEntries(name, settleText(raw, last));
          } finally {
            refillRoom -= given - growthLeft;
            growthLeft = roomAround;
            spentOnKept = keptAround;
          }
          if (growthRefused !== refused) break;
          const settled = JSON.stringify(next) === JSON.stringify(last);
          if (settled || refill === needed) entries = next;
          if (settled) break;
          last = next;
        }
        // Cut short for want of room, it is no better than the one there was.
        gaveUp = !!partial && growthRefused !== refusedBefore;
      } catch (error) {
        if (!partial || error !== REPEAT_TOO_BIG) throw error;
        gaveUp = true;
        entries = partial.entries;
      } finally {
        SETTLING.delete(settling);
        fillsDeep = deepestFill - depth;
        deepestFill = Math.max(deepestFill, fillAround);
        fillWaitsOn = waitedAround;
        // The wait on its own name ends here, unless that is being worked out further out as well.
        if (waited.has(name) && !inProgress(reading).has(name)) waited.delete(name);
        fillSkips = skipsAround;
        if (partial) {
          repeatFillsLeft = repeatAround - (repeatGiven - repeatFillsLeft);
          refillsLeft = refillsBefore;
          refillRoom -= room - growthLeft;
          growthLeft = roomBefore;
          spentOnKept = spentBefore;
        }
      }
      if (partial && gaveUp) {
        // Given up on: the one there was does, here and wherever else it is asked for - unless what
        // ran out was the repeat around it, which says nothing about this one.
        partial.final = repeatGiven === MAX_FILLS_A_REPEAT;
        partial.skipped.forEach((each) => skipsAround?.add(each));
        guardsMet = guardsBefore;
        entries = partial.entries;
        lacks = partial.skipped;
      } else {
        // Filled in here: what it waited on or left out, whatever is worked out with it did too.
        if (waitedAround) for (const each of waited) waitedAround.add(each);
        if (skipsAround) for (const each of skips) skipsAround.add(each);
        const reads = readsOf(name, raw, values, itemTemplates);
        const readOf = (names: Set<string>): Set<string> => new Set([...names].filter((each) => reads.has(each)));
        const fill = { entries, reads, waited: readOf(waited), skipped: readOf(skips), depth, fillsDeep };
        lacks = fill.skipped;
        if (kept && partial && !fill.waited.size) {
          // In its place, so the better one is the one found. One that waits goes beside it, as few builds can use that.
          kept[kept.indexOf(partial)] = fill;
        } else if (!kept || kept.length < MAX_FILLS_KEPT) {
          if (kept) kept.push(fill);
          else FILLED.set(settling, [fill]);
          // What was kept on the way to it is part of this one's cost. One made again gave its room back.
          if (!partial) spentOnKept = spentBefore + room - growthLeft;
        }
      }
    }
    // Inside another fill it is not known yet: the one further out may make it again (#666).
    if (!fillSkips) used?.(name, entries, !!lacks?.size);
    for (const entry of entries) {
      const key = Object.keys(entry)[0];
      if (Object.prototype.hasOwnProperty.call(values, key)) continue;
      variableArray.push(entry);
      if (!own) {
        values = Object.assign(Object.create(null), values);
        own = true;
      }
      values[key] = entry[key];
    }
  }
  return values;
}

// The names whose values are placeholders, worked out once for values shared between builds (#471).
const PLACEHOLDER_NAMES = new WeakMap<Record<string, any>, Set<string>>();
function placeholderNames(values: Record<string, any>, shared: boolean): Set<string> {
  const known = shared ? PLACEHOLDER_NAMES.get(values) : undefined;
  if (known) return known;
  const names = new Set<string>();
  for (const name in values) {
    const raw = values[name];
    if (typeof raw === 'string' && raw.includes('[[') && !name.includes('.')) names.add(name);
  }
  if (shared) PLACEHOLDER_NAMES.set(values, names);
  return names;
}

// The values a `with:` lays over - `a=1,b=2` pairs read as text, or a mapping variable - read
// one way by the fill itself and by the dotted names worked out from it beforehand.
function fillOverlay(
  arg: string,
  values: Record<string, any>,
  // An entry's own value worked out from the variables out here.
  fromOutside: (name: string, value: string) => unknown,
  // A whole variable filled in, for one written as a placeholder that makes a mapping (#548).
  settleWhole: (name: string) => unknown,
): VariablesConfig[] | undefined {
  if (!arg) return [];
  if (arg.includes('=')) {
    const pairs: VariablesConfig[] = [];
    for (const pair of arg.split(',')) {
      const equals = pair.indexOf('=');
      if (equals === -1) return undefined;
      pairs.push({ [pair.slice(0, equals).trim()]: pair.slice(equals + 1) });
    }
    return pairs;
  }
  /*
   * A variable written as a placeholder - `'[[a|merge:b]]'`, `'[[x|to_map]]'`, another fill - is
   * a mapping only once it is filled in, the way a `repeat:` source is (#430).
   */
  const written = values[arg];
  const mapping = typeof written === 'string' && PLACEHOLDER.test(written) ? settleWhole(arg) : written;
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) return undefined;
  /*
   * An entry that names itself - `ent_exists: '[[ent_exists]]'` - can only mean the value
   * out here: inside the fill it would be its own value, and never settle. So it is filled
   * in from these variables first (#235).
   */
  return normaliseVariables(mapping).map((entry) => {
    const [name, value] = Object.entries(entry)[0] ?? [];
    if (typeof value !== 'string' || !value.includes(`[[${name}`)) return entry;
    return { [name]: fromOutside(name, value) };
  });
}

// Who a warning is about: the item template the placeholder is written in when a fill is
// being built, with the card's template beside it, else the card's template alone (#456).
function whoseText(templateName: string | undefined, itemTemplate: string | undefined): string {
  if (itemTemplate) {
    return templateName
      ? localize('warn.unresolved_item_in', { item: itemTemplate, name: templateName })
      : localize('warn.unresolved_item', { item: itemTemplate });
  }
  return templateName ? localize('warn.unresolved_template', { name: templateName }) : localize('warn.unresolved_this');
}

/*
 * A loop as the author wrote it: a self-read's step through its hidden fallback (#594) is said
 * as the name its author wrote, so `[[a]] → [[a]]` - one name read twice in a row - is one step.
 */
function loopAsWritten(loop: string[]): string[] {
  return loop.map(withoutBaseNames).filter((name, index, all) => index === 0 || name !== all[index - 1]);
}

function deepReplaceBody(
  variables: VariablesConfig[] | undefined,
  templateConfig: TemplateConfig,
  content: any,
  templateName?: string,
  hass?: any,
  // true says nothing in the console. A set says each thing once: what has been said is
  // kept in it, so a card building again - on every change of what it rebuilds on - does
  // not repeat itself.
  quiet?: boolean | Set<string>,
  onUnresolved?: (names: string[]) => void,
  depth = 0,
  trace?: BuildTrace,
  // What to do to text Home Assistant supplies before it goes in; a style passes cssSafe.
  shield?: (text: string) => string,
  // Leave every escape in place: the output is itself going to be substituted, as the
  // variables handed down to a nested card are.
  keepEscapes = false,
  // The item templates and registry context `with:` and `repeat:` read (#227).
  extras?: BuildExtras,
  // For a fill being traced, the names whose values `debug:` shows as they ended up (#235).
  noteValues?: string[],
): any {
  if (content === undefined) return content;
  // What the console is told is also noted on the trace, for `debug: report` (#207) -
  // once per build, so a card building again still has the warning in its report even
  // when the set it keeps has heard it before.
  const say = (said: string, kind: WarningKind = 'other', standing = false): void => {
    if (quiet === true) return;
    // A `clean:` text's hidden name (#524) is said as the `__this__` its author wrote.
    const message = withoutBaseNames(sayingThis(restoreInlineBodies(said)));
    trace?.warnings.push(message);
    if (!standing) extras?.onWarning?.(message);
    if (quiet instanceof Set) {
      if (quiet.has(message)) return;
      quiet.add(message);
    }
    warn({ kind, message, template: templateName, expansion: trace?.expansion });
  };
  // A value read inside a build is built from that build's own list (#471): worked out once.
  const bare = Array.isArray(variables) && isBareTemplate(templateConfig) ? bareRead(variables) : undefined;
  // A declaration's `clean:` (#524) is put over the value it is set to, for the build alone.
  let variableArray = bare
    ? bare.list
    : withCleanedValues(resolveVariables(variables, templateConfig), getDeclarations(templateConfig));
  /*
   * A `with:` or `repeat:` body written in place, in quotes (#498), is taken out into a hidden
   * variable before anything is filled, so the rest of the build sees the two-line form.
   */
  const inline = hoistInlineBodies(content, variableArray, bare?.canonical);
  if (inline.added.length || inline.variables !== variableArray) {
    content = inline.content;
    variableArray = [...inline.variables, ...inline.added];
  }
  const resolvedLength = bare && variableArray !== bare.list ? -1 : variableArray.length;
  /*
   * An entity the card rebuilds on can be written straight into a placeholder -
   * `[[input_select.layout|state]]` - with no variable to carry it. It stands for itself,
   * after everything the card and template set, so a variable of the same name still wins.
   */
  const scope = stateScope(hass);
  if (scope.length) {
    // A set of the names already given, so a long scope - the try page lets every state be
    // read - is one pass, not a search of every variable for every entity.
    const given = new Set(variableArray.map((entry) => Object.keys(entry)[0]));
    for (const entity of scope) {
      if (!given.has(entity)) {
        given.add(entity);
        variableArray.push({ [entity]: entity });
      }
    }
  }
  /*
   * A template's own texts (#392) stand as variables named `$key`, in the viewer's language,
   * so `[[$vars.fb.name|upper]]` takes steps and a text with placeholders in it fills like any
   * value. They win over the same keys handed down from the template this one is filled into:
   * an item template's own wording is the one its author meant for it.
   */
  const texts = translationEntries(templateConfig, hassLanguage(hass));
  if (texts.length) {
    const own = new Map(texts.map((entry) => [Object.keys(entry)[0], entry]));
    for (let index = variableArray.length - 1; index >= 0; index -= 1) {
      const name = Object.keys(variableArray[index])[0];
      if (isTranslationName(name) && own.has(name)) variableArray.splice(index, 1);
    }
    variableArray.push(...texts);
  }
  /*
   * An item template stands as a variable too, its body as the value, so
   * `[[camera_entry|with:...]]` is reached by the same pass as any placeholder - and a bare
   * `[[camera_entry]]` is the body filled in with nothing but the card's own variables.
   * A variable of the same name wins, as it does over an entity.
   */
  const itemTemplates = extras?.itemTemplates ?? {};
  // The names already set, once, rather than searching the whole list for each template (#456).
  const named = new Set(variableArray.map((entry) => Object.keys(entry)[0]));
  for (const [name, template] of Object.entries(itemTemplates)) {
    // A function template (#307) is a step, not a value: only one with an `item:` stands as one.
    if (!template || typeof template !== 'object' || !('item' in template)) continue;
    if (!named.has(name)) {
      named.add(name);
      variableArray.push({ [name]: (template as any)?.item });
      if (trace) (trace.itemNames ??= new Set()).add(name);
    }
  }
  /*
   * The variables a build further in is handed under a bare template (#646): the canonical
   * list while nothing has been added to this build's copy of it, so that build, and every
   * one inside it, finds the list worked out already. Asked at each call, as entries are added.
   */
  const untouched = (): VariablesConfig[] | undefined =>
    bare && variableArray.length === resolvedLength ? bare.canonical : undefined;
  const handed = (): VariablesConfig[] => untouched() ?? variableArray;
  // The template's own names, under everything else (#391), when anything here asks for them.
  if (findAcross(content, variableArray, TEMPLATE_NAME_USE, untouched()).length) {
    for (const entry of templatePlaceholders(templateName, extras?.templateChain)) {
      const name = Object.keys(entry)[0];
      if (!variableArray.some((each) => Object.keys(each)[0] === name)) variableArray.push(entry);
    }
  }
  // Nothing added to the list since: its values are the ones worked out for it already.
  const shared = bare && variableArray.length === resolvedLength ? bare.values : undefined;
  // The fills this build sits inside, and the defaults left out for depth, said once (#569).
  const fillChain = extras?.fillChain ?? [];
  const skippedDefaults = extras?.skippedDefaults ?? new Map<string, string[]>();
  const skippedMappings = extras?.skippedMappings ?? new Map<string, VariablesConfig[]>();
  const exposed = exposeFillValues(
    variableArray,
    content,
    itemTemplates,
    (vars, template, key, name) => {
      deepestFill = Math.max(deepestFill, depth);
      if (depth >= expandDepth) {
        guardsMet += 1;
        /*
         * Said (#569) unless this build is itself one filling the same template in for its
         * dotted names: that one asks them again inside itself until the limit, and the one
         * further out has the value already.
         */
        if (!extras?.exposing?.includes(name) && !skippedDefaults.has(name)) {
          skippedDefaults.set(name, [...fillChain, name]);
        }
        return undefined;
      }
      return forThisBuild(() =>
        deepReplace(
          vars,
          template,
          `[[${key}]]`,
          templateName,
          hass,
          true,
          undefined,
          depth + 1,
          undefined,
          shield,
          true,
          {
            ...extras,
            tooDeep: extras?.tooDeep,
            skippedDefaults,
            skippedMappings,
            exposing: [...(extras?.exposing ?? []), name],
          },
        ),
      );
    },
    (text) =>
      forThisBuild(() =>
        deepReplace(handed(), {}, text, templateName, hass, true, undefined, depth + 1, undefined, shield, true),
      ),
    shared,
    untouched(),
  );
  let values = exposed ?? (shared ? shared() : variableValues(variableArray));
  values = exposeSettledMappings(
    variableArray,
    content,
    values,
    itemTemplates,
    (text, under) =>
      forThisBuild(() =>
        deepReplace(
          under ? [...handed(), ...under] : handed(),
          {},
          text,
          templateName,
          hass,
          true,
          undefined,
          depth + 1,
          undefined,
          shield,
          true,
          { ...extras, tooDeep: extras?.tooDeep, skippedDefaults, skippedMappings },
        ),
      ),
    !!shared && values === shared(),
    untouched(),
    extras?.reading,
    depth,
    (name, entries, short) => {
      if (short && !skippedMappings.has(name)) skippedMappings.set(name, entries);
      if (deeperFills && !deeperFills.has(name)) deeperFills.set(name, entries);
    },
  );

  /*
   * `with:` and `repeat:` (#227) fill a body in again with values of their own: the same
   * block of config used twice with different entities, or once per thing a list or the
   * registry holds, inside a card's own list - a camera card's `cameras:` - where a nested
   * card cannot go. The body is an item template's `item:`, with the template itself for
   * its `default:` and `let:`, or a plain mapping variable's value.
   */
  const bodyOf = (name: unknown): Body | undefined => {
    if (typeof name !== 'string' || !name) return undefined;
    const template = Object.prototype.hasOwnProperty.call(itemTemplates, name) ? itemTemplates[name] : undefined;
    if (template && typeof template === 'object' && 'item' in template) {
      return { body: (template as any).item, template, source: 'item', name };
    }
    if (Object.prototype.hasOwnProperty.call(values, name))
      return { body: values[name], template: {} as TemplateConfig, source: 'variable' };
    return undefined;
  };
  // The body filled in once: these values first, then everything the card already has -
  // which includes the dashboard's shared values - and the item template's own defaults
  // under both, as any template's are.
  const fill = (
    found: Body,
    own: VariablesConfig[],
    // The names among `own` whose values are Home Assistant's, when the copy is a registry's.
    fromHa?: Set<string>,
    // What filled it in, and which copy, when this build is traced.
    from?: { placeholder: string; name: string; step: 'with' | 'repeat'; copy?: { number: number; count: number } },
  ): unknown => {
    budget.fills += 1;
    let itemTrace: BuildTrace | undefined;
    let entry: ItemTrace | undefined;
    let names: string[] | undefined;
    if (trace && from) {
      itemTrace = { placeholders: new Map(), dropped: [], warnings: [] };
      names = [
        ...new Set([
          ...own.map((entry) => Object.keys(entry)[0]),
          ...resolveVariables([], found.template).map((entry) => Object.keys(entry)[0]),
        ]),
      ].filter((name) => name !== undefined && !name.includes('.') && !isHiddenName(name));
      entry = { ...from, source: found.source, trace: itemTrace };
      (trace.items ??= []).push(entry);
    }
    // The copy is part of the build that fills it, so its `log` steps speak when that build's do (#631).
    bodyOfFill = true;
    const filled = deepReplace(
      [...own, ...variableArray],
      found.template,
      found.body,
      templateName,
      hass,
      quiet,
      onUnresolved,
      depth + 1,
      itemTrace,
      shield,
      /*
       * Always kept: the copy goes back into this build's text, which is substituted again. A
       * copy that unwrapped its own escapes and joiners would hand a friendly name of
       * `[[secret]]` to the next pass as a live placeholder. This build unwraps them at its end.
       */
      true,
      {
        ...extras,
        budget,
        tooDeep,
        skippedDefaults,
        fillChain: [...fillChain, found.name ?? from?.name ?? '?'],
        haNames: fromHa ? new Set([...(haNames ?? []), ...fromHa]) : haNames,
        unsetSaid,
        ...(found.source === 'item' && found.name ? { itemTemplate: found.name } : {}),
      },
      names,
    );
    // What the outline needs of what it built (#428): the cards of ours in it, and whether it was anything.
    if (entry) {
      const cards = consumerTemplates(filled);
      if (cards.length) entry.cards = cards;
      if (filled === undefined || filled === null || filled === '') entry.empty = true;
    }
    return filled;
  };
  // The list a `repeat:` runs over: a list variable, or what a registry source finds - the
  // second being Home Assistant's words, which a style shields - or a plain mapping's entries,
  // one copy per key (#429). A mapping with any of a registry source's keys is a source first.
  // `|entries` or `|registry` after the `repeat:` says which a mapping is, whatever its keys.
  const itemsOf = (
    name: string,
    reading?: 'entries' | 'registry',
  ): { items: unknown[]; fromHa: boolean } | undefined => {
    /*
     * A source written as a placeholder - `default: '[[detections|with]]'` - is a list only
     * once it is filled in (#430). It is filled the way a list step reads one, escapes kept,
     * so text Home Assistant supplied stays inert in the copies.
     */
    const written = values[name];
    const source = typeof written === 'string' && PLACEHOLDER.test(written) ? settle(name) : written;
    if (Array.isArray(source)) return { items: source, fromHa: false };
    const mapping = !!source && typeof source === 'object';
    if (reading === 'registry' ? mapping : reading !== 'entries' && isRegistrySource(source)) {
      return { items: resolveRegistryItems(hass, filledSource(name, source), extras?.context), fromHa: true };
    }
    if (mapping) return { items: mappingItems(source as Record<string, unknown>), fromHa: false };
    return undefined;
  };
  /*
   * What a bare `[[row|repeat]]` runs over (#314): the item template's own `for_each` - a list,
   * or a placeholder that fills to one - or its `for_each_from`, filled in from the variables
   * and its own defaults the way a named source is.
   */
  const ownItemsOf = (
    name: string,
    template: TemplateConfig,
    reading?: 'entries' | 'registry',
  ): { items: unknown[]; fromHa: boolean } | undefined => {
    const own = (raw: unknown): unknown => {
      const below = deeper(name, placeholderJson(raw));
      if (!below) return raw;
      return forThisBuild(() =>
        deepReplace(
          variableArray,
          template,
          raw,
          templateName,
          hass,
          true,
          undefined,
          depth,
          undefined,
          undefined,
          false,
          below,
        ),
      );
    };
    if (template.for_each_from !== undefined) {
      const source = own(template.for_each_from);
      if (!isRegistrySource(source)) return undefined;
      return { items: resolveRegistryItems(hass, source, extras?.context), fromHa: true };
    }
    if (template.for_each === undefined) return undefined;
    const written = own(template.for_each);
    // A `for_each` mapping is one copy, unless `|entries` asks for one per key (#429).
    if (reading === 'entries' && written && typeof written === 'object' && !Array.isArray(written)) {
      return { items: mappingItems(written as Record<string, unknown>), fromHa: false };
    }
    const items = forEachItems(written);
    return items ? { items, fromHa: false } : undefined;
  };
  /*
   * A registry source is filled in from the variables before it is looked up, so a filter
   * can be built from them - `entities: binary_sensor.[[name]]_*` - and a repeat inside
   * another repeat's copy can filter by that copy's values (#309).
   */
  const filledSource = (name: string, source: unknown): unknown => {
    const below = deeper(name, placeholderJson(source));
    if (!below) return source;
    return forThisBuild(() =>
      deepReplace(handed(), {}, source, templateName, hass, true, undefined, depth, undefined, undefined, false, below),
    );
  };
  // What a `with:` lays over the variables: `a=1,b=2` pairs read as text, or a mapping variable.
  const overlayOf = (arg: string): VariablesConfig[] | undefined =>
    fillOverlay(
      arg,
      values,
      (name, value) => {
        const below = deeper(name, value);
        if (!below) return value;
        return forThisBuild(() =>
          deepReplace(handed(), {}, value, templateName, hass, true, undefined, depth, undefined, shield, true, below),
        );
      },
      settle,
    );
  /*
   * Whether a copy's own conditions hold (#429): `if:enabled` after a `repeat:` or `with:` reads
   * the copy's values - its entry's fields, the item template's defaults, then the card's - each
   * filled in as the copy would fill it. `item.enabled` reads `enabled` too, unless the copy has
   * an `item` of its own to reach into.
   */
  const copyPasses = (found: Body, own: VariablesConfig[], conditions: string[]): boolean => {
    if (!conditions.length) return true;
    const scope = [...own, ...variableArray];
    const mine = variableValues(own);
    const cache = new Map<string, unknown>();
    const readCopy = (asked: string): unknown => {
      const name =
        asked.startsWith('item.') && (!Object.prototype.hasOwnProperty.call(mine, 'item') || isWholeItem(mine.item))
          ? asked.slice(5)
          : asked;
      if (cache.has(name)) return cache.get(name);
      const text = `[[${name}]]`;
      const below = deeper(name, text);
      const value = below
        ? forThisBuild(() =>
            deepReplace(
              scope,
              found.template,
              text,
              templateName,
              hass,
              true,
              undefined,
              depth,
              undefined,
              shield,
              false,
              below,
            ),
          )
        : undefined;
      cache.set(name, value);
      return value;
    };
    return conditions.every((condition) => conditionHolds(condition, readCopy));
  };
  // One copy per item, each given its item's values and its place, as a `for_each` copy is.
  const repeatOver = (
    found: Body,
    items: unknown[],
    fromHa: boolean,
    placeholder: string,
    name: string,
    loopName?: string,
  ) =>
    items.map((item, index) => {
      const own = scalarAsItem(item, fromHa);
      const named = loopNameValues(loopName, item, own, fromHa);
      return fill(
        found,
        [...named, ...forEachVariables(own, undefined, index, items.length)],
        fromHa ? new Set([...Object.keys(own as object), ...named.map((entry) => Object.keys(entry)[0])]) : undefined,
        { placeholder, name, step: 'repeat', copy: { number: index + 1, count: items.length } },
      );
    });
  // Each placeholder is expanded once per build: the variables do not change between
  // passes, and a body that refers to itself would otherwise be filled in again on every
  // pass of every level - ten to the power of the depth, which hangs the tab.
  const expansions = new Map<string, Expansion | undefined>();
  const expand = (name: string, chain: string): Expansion | undefined => {
    const key = `${name}|${chain}`;
    if (expansions.has(key)) return expansions.get(key);
    const outcome = ((): Expansion | undefined => {
      const [step, ...rest] = chain.split('|');
      /*
       * After a `repeat:` may come `|flat`, `|entries` or `|registry`, and after it or a `with:`
       * the copy's own conditions (#429), in any order. Anything else is a step too many.
       */
      const conditions = rest.filter(isCondition);
      const others = rest.filter((part) => !isCondition(part));
      const flat = others.includes(FLAT_STEP);
      const reading = others.includes(ENTRIES_STEP)
        ? 'entries'
        : others.includes(REGISTRY_STEP)
          ? 'registry'
          : undefined;
      const structural = stepName(step) === REPEAT_STEP || stepName(step) === WITH_STEP;
      if (flat && stepName(step) !== REPEAT_STEP) return { refused: localize('warn.flat_after_repeat') };
      if (reading && stepName(step) !== REPEAT_STEP) {
        return { refused: localize('warn.source_step_after_repeat', { step: reading }) };
      }
      if (others.includes(ENTRIES_STEP) && others.includes(REGISTRY_STEP)) {
        return { refused: localize('warn.entries_or_registry') };
      }
      // `|empty:name` (#563): the item template a repeat with no copies gives instead, once.
      const fallbacks = others.filter((part) => stepName(part) === EMPTY_STEP);
      if (fallbacks.length && stepName(step) !== REPEAT_STEP) return { refused: localize('warn.empty_after_repeat') };
      if (fallbacks.length > 1) return { refused: localize('warn.empty_twice') };
      // `|as:name` (#630): the name each copy is given its entry under, as well as `item`.
      const loopNamed = others.filter((part) => stepName(part) === AS_STEP);
      if (loopNamed.length && stepName(step) !== REPEAT_STEP) return { refused: localize('warn.as_after_repeat') };
      if (loopNamed.length > 1) return { refused: localize('warn.as_twice') };
      const loopName = loopNamed.length ? loopNamed[0].slice(AS_STEP.length + 1).trim() : undefined;
      if (loopName !== undefined) {
        const problem = loopNameProblem(loopName);
        if (problem) return { refused: localize(`warn.as_${problem}`, { name: loopName }) };
      }
      if (
        others.some(
          (part) => !AFTER_REPEAT_STEPS.includes(part) && stepName(part) !== EMPTY_STEP && stepName(part) !== AS_STEP,
        ) ||
        (conditions.length && !structural)
      ) {
        // with: takes only a condition after it; flat, entries and registry belong to repeat:.
        if (stepName(step) === WITH_STEP) return { refused: localize('warn.with_not_alone') };
        return { refused: localize('warn.step_not_alone', { step: `${stepName(step)}:` }) };
      }
      deepestFill = Math.max(deepestFill, depth);
      if (depth >= expandDepth) {
        guardsMet += 1;
        /*
         * Only a name already being filled in further out fills itself in (#569): the loop is
         * shown from its last start. Anything else is nested deep, and said so with its path.
         */
        const start = fillChain.lastIndexOf(name);
        if (start >= 0) {
          return {
            refused: localize('warn.fills_itself', { name, chain: showChain([...fillChain.slice(start), name]) }),
          };
        }
        return {
          refused: localize('warn.nested_too_deep', {
            name,
            depth: MAX_EXPAND_DEPTH,
            chain: showChain([...fillChain, name]),
          }),
        };
      }
      /*
       * `slot` (idea 35) puts the variable's own value into the list it sits in: a list of
       * cards entry for entry, a mapping as one. Nothing to fill in, so nothing is looked up
       * beyond the value - and a name nothing sets is left standing, to be reported unset.
       */
      if (stepName(step) === SLOT_STEP) {
        if (!Object.prototype.hasOwnProperty.call(values, name)) return undefined;
        const held = values[name];
        return { value: held, splice: Array.isArray(held) };
      }
      const found = bodyOf(name);
      if (!found) return undefined;
      const kind = stepName(step);
      const arg = step.slice(kind.length + 1);
      if (kind === REPEAT_STEP) {
        const emptyName = fallbacks.length ? fallbacks[0].slice(EMPTY_STEP.length + 1).trim() : undefined;
        const fallback = emptyName === undefined ? undefined : bodyOf(emptyName);
        if (emptyName !== undefined && !fallback) {
          return { refused: localize('warn.empty_not_found', { name: emptyName || '""' }) };
        }
        // A copy whose body dropped out - an item template gated on its own `if:...?` - leaves
        // the list rather than putting "" in its place, so a repeat can decide copy by copy (#235).
        const kept = (copy: unknown) => copy !== undefined && copy !== null && copy !== '';
        /*
         * No copies at all - nothing in the list, nothing its conditions kept, nothing a copy
         * gave - and an `|empty:` names what goes in instead (#563): filled once, from the
         * card's own values, with no entry and no place of its own.
         */
        const orFallback = (copies: unknown[]): Expansion => {
          if (copies.length || !fallback || emptyName === undefined) return { value: copies, splice: true };
          if (budget.fills >= MAX_FILLS) return { refused: localize('warn.too_many_fills', { max: MAX_FILLS }) };
          trace?.dropped.push(
            localize('trace.repeat_empty_used', { placeholder: `[[${key}]]`, name: sayingThis(emptyName) }),
          );
          const filled = fill(fallback, [], undefined, { placeholder: `[[${key}]]`, name: emptyName, step: 'with' });
          // A stand-in that fills itself in again is stopped here, as a `with:` that does is.
          if (placeholderJson(filled)?.includes(`[[${emptyName}|`)) {
            return { refused: localize('warn.fills_itself', { name: emptyName }) };
          }
          if (!kept(filled)) return { value: [], splice: true };
          if (flat && Array.isArray(filled)) return { value: filled.filter(kept), splice: true };
          return { value: [filled], splice: true };
        };
        // `|registry` on a mapping with none of a registry source's keys would ask Home
        // Assistant for nothing and quietly give no copies: say so instead.
        if (reading === 'registry' && arg) {
          const written = values[arg];
          const held = typeof written === 'string' && PLACEHOLDER.test(written) ? settle(arg) : written;
          if (held && typeof held === 'object' && !Array.isArray(held) && !isRegistrySource(held)) {
            return { refused: localize('warn.registry_no_keys', { arg }) };
          }
        }
        /*
         * Inside a copy, a list its item does not have - `zones:` on one detection but not the
         * next - is no copies rather than a placeholder left in the list (#311). At the card's
         * own level a missing name is still a mistake worth showing.
         */
        if (arg && depth > 0 && values[arg] === undefined) {
          trace?.dropped.push(localize('trace.repeat_missing', { placeholder: `[[${key}]]`, arg: sayingThis(arg) }));
          return orFallback([]);
        }
        const listed = arg ? itemsOf(arg, reading) : ownItemsOf(name, found.template, reading);
        if (!listed) return { refused: localize('warn.not_a_list_source', { arg: arg || '""' }) };
        if (budget.fills + listed.items.length > MAX_FILLS) {
          return { refused: localize('warn.too_many_fills', { max: MAX_FILLS }) };
        }
        /*
         * The copy's own conditions pick the entries first (#429), each read in its place in the
         * whole list. The copies are then made from the ones kept, so their `index`, `count`,
         * `first` and `last` count only what is shown.
         */
        let items = listed.items;
        if (conditions.length) {
          const left: number[] = [];
          items = listed.items.filter((item, index) => {
            const entry = scalarAsItem(item, listed.fromHa);
            const own = [
              ...loopNameValues(loopName, item, entry, listed.fromHa),
              ...forEachVariables(entry, undefined, index, listed.items.length),
            ];
            const pass = copyPasses(found, own, conditions);
            if (!pass) left.push(index);
            return pass;
          });
          if (trace && left.length) {
            const condition = conditions.join('|');
            trace.dropped.push(
              localize('trace.repeat_filtered', {
                placeholder: `[[${key}]]`,
                left: left.length,
                count: listed.items.length,
                condition: sayingThis(condition),
              }),
            );
            for (const index of left) {
              noteSkipped(trace, {
                placeholder: `[[${key}]]`,
                name,
                step: 'repeat',
                reason: 'filtered',
                condition,
                copy: { number: index + 1, count: listed.items.length },
              });
            }
          }
        }
        const copies = repeatOver(found, items, listed.fromHa, `[[${key}]]`, name, loopName).filter(kept);
        // `|flat` lays a copy that is a list out in the outer list, one level deep (#311).
        if (flat) {
          const laid: unknown[] = [];
          for (const copy of copies) {
            if (Array.isArray(copy)) laid.push(...copy.filter(kept));
            else laid.push(copy);
          }
          return orFallback(laid);
        }
        return orFallback(copies);
      }
      if (budget.fills >= MAX_FILLS) return { refused: localize('warn.too_many_fills', { max: MAX_FILLS }) };
      const overlay = overlayOf(arg);
      if (!overlay) {
        // A list is the common mix-up, and has a step of its own (#662).
        const written = values[arg];
        const held = typeof written === 'string' && PLACEHOLDER.test(written) ? settle(arg) : written;
        return { refused: localize(Array.isArray(held) ? 'warn.list_not_mapping' : 'warn.not_a_mapping', { arg }) };
      }
      // Its own condition reads the values it lays over the card's (#429): no fill when it does not hold.
      if (!copyPasses(found, overlay, conditions)) {
        if (trace) {
          noteSkipped(trace, {
            placeholder: `[[${key}]]`,
            name,
            step: 'with',
            reason: 'closed',
            condition: conditions.join('|'),
          });
        }
        return { closed: true };
      }
      const value = fill(found, overlay, undefined, { placeholder: `[[${key}]]`, name, step: 'with' });
      // A body still carrying a structural placeholder of its own name is one that fills
      // itself in: refused here, so every level says so rather than inserting another copy
      // of it on every pass until the size ceiling stops it.
      if (placeholderJson(value)?.includes(`[[${name}|`)) {
        return { refused: localize('warn.fills_itself', { name, chain: showChain([name, name]) }) };
      }
      return { value };
    })();
    if (
      outcome &&
      'value' in outcome &&
      (nestsPast(outcome.value, MAX_NESTING) ||
        (endless.has(key) && placeholderJson(outcome.value)?.includes(`[[${key}`)))
    ) {
      endless.add(key);
      guardsMet += 1;
      // Its loop from the last start further out, or the name alone when this is where it starts.
      const start = fillChain.lastIndexOf(name);
      const chain = showChain([...(start >= 0 ? fillChain.slice(start) : [name]), name]);
      const refusal = { refused: localize('warn.fills_itself', { name, chain }) };
      expansions.set(key, refusal);
      return refusal;
    }
    expansions.set(key, outcome);
    return outcome;
  };

  // The template's content is the same object on every build, so its text and the sites in
  // it come from the compiled form (idea 3); anything else - a value, a style string - is
  // stringified here as it always was.
  const built = content && typeof content === 'object' ? compile(content) : undefined;
  let jsonConfig = built ? built.json : unwrapNestedOr(placeholderJson(content));
  let pieces = built?.pieces;
  const haNames = extras?.haNames;
  // How much the text may still grow, counted across every fill this build makes.
  const limit = outputLimit(jsonConfig.length);
  const budget = extras?.budget ?? { left: limit - jsonConfig.length, fills: 0 };
  // The outermost build says how much there is; the builds it started on the way here have
  // been counted against the smallest ceiling there is.
  if (building === 1) growthLeft += GROWTH_SHARE * (limit - MAX_OUTPUT_LENGTH);
  const unsetSaid = extras?.unsetSaid ?? new Set<string>();

  /*
   * A stylesheet inside the card - card-mod's, button-card's - is built first, with the shield
   * on, and put back for the pass over the rest to find already written. Escapes and markers
   * stay in until the end like everything else's; a nested template card inside is left for
   * its own build. A build that is itself a style has the shield already and skips this.
   */
  // A style with no placeholder in it has nothing to fill and nothing to shield.
  const toBuild = (value: unknown): boolean =>
    typeof value === 'string' ? value.includes('[[') : !!value && typeof value === 'object' && holdsBrackets(value);
  const styleValues: unknown[] = [];
  const collectStyles = (node: any): void => {
    if (Array.isArray(node)) return node.forEach(collectStyles);
    if (!node || typeof node !== 'object' || CONSUMER_TYPES.includes(node.type)) return;
    for (const [key, value] of Object.entries(node)) {
      if (!STYLE_KEYS.includes(key)) collectStyles(value);
      else if (toBuild(value)) styleValues.push(value);
    }
  };
  if (shield === undefined && hasStyleToBuild(content)) collectStyles(content);
  if (styleValues.length) {
    /*
     * Built inside a wrapper, so a style that is nothing but options nobody set is taken out
     * of the wrapper rather than left as an empty string - and is then put back as written
     * here, for the pass over the whole card to take out along with whatever held it. Every
     * style of the card goes in the one wrapper: a build each was a picture's hundred
     * elements each working the template's variables out again.
     */
    const wrapper: Record<string, unknown> = {};
    styleValues.forEach((value, index) => (wrapper[`s${index}`] = value));
    // With the quoted bodies taken out of this content (#498), which the wrapper's own build
    // cannot find again: without them a body in a style was left for the pass with no shield.
    const written = Array.isArray(variables) ? variables : variables ? [variables] : [];
    const styled = deepReplace(
      inline.added.length ? [...written, ...inline.added] : variables,
      templateConfig,
      wrapper,
      templateName,
      hass,
      true,
      undefined,
      depth,
      trace,
      cssSafe,
      true,
      { ...extras, budget },
    );
    let next = 0;
    const shieldStyles = (node: any): any => {
      if (Array.isArray(node)) return node.map(shieldStyles);
      if (!node || typeof node !== 'object') return node;
      if (CONSUMER_TYPES.includes(node.type)) return node;
      const out: Record<string, any> = {};
      for (const [key, value] of Object.entries(node)) {
        if (!STYLE_KEYS.includes(key)) {
          setKey(out, key, shieldStyles(value));
          continue;
        }
        if (!toBuild(value)) {
          out[key] = value;
          continue;
        }
        const slot = `s${next}`;
        next += 1;
        const built = styled && typeof styled === 'object' && Object.prototype.hasOwnProperty.call(styled, slot);
        out[key] = built ? styled[slot] : value;
      }
      return out;
    };
    jsonConfig = unwrapNestedOr(placeholderJson(shieldStyles(content)));
    // The compiled sites belong to the text as written, not to this one.
    pieces = undefined;
  }

  // What an `if:` reads: a variable's value as it will end up, worked out once per name.
  const readDepth = extras?.readDepth ?? 0;
  deepestRead = Math.max(deepestRead, readDepth);
  const tooDeep = extras?.tooDeep ?? new Map<string, string[]>();
  const readChain = extras?.readChain ?? [];
  // What a value read below this one is handed: one level further down, and the same note
  // of what was given up on.
  const deeper = (name: string, raw: unknown): BuildExtras | undefined => {
    if (typeof raw !== 'string' || !PLACEHOLDER.test(raw)) return undefined;
    if (readDepth >= MAX_CONDITION_DEPTH) {
      guardsMet += 1;
      if (!tooDeep.has(name)) tooDeep.set(name, [...readChain, name]);
      return undefined;
    }
    // With the dashboard's item templates and context, so a value written as
    // `[[detections|with]]` fills the way the card fills it (#430). Its own budget, as before.
    return {
      itemTemplates: extras?.itemTemplates,
      context: extras?.context,
      templateChain: extras?.templateChain,
      readDepth: readDepth + 1,
      tooDeep,
      readChain: [...readChain, name],
      fillChain,
      skippedDefaults,
      skippedMappings,
      reading,
    };
  };
  const reading = extras?.reading ?? new Set<string>();
  // A value worked out below this build, unless it is already being worked out further out.
  const once = (name: string, raw: unknown, run: () => unknown): unknown => {
    const key = `${name}\u0000${typeof raw === 'string' ? raw : ''}`;
    askedFor?.add(key);
    if (reading.has(key)) {
      waitOn(name);
      return raw;
    }
    reading.add(key);
    try {
      return run();
    } finally {
      reading.delete(key);
    }
  };
  // The same, but kept for the builds further in and beside this one as well (#646).
  const onceABuild = (kind: 'read' | 'settle', name: string, raw: unknown, run: () => unknown): unknown => {
    const list = handed();
    return once(name, raw, () =>
      workedOutOnce(
        list,
        `${kind}\u0000${name}`,
        depth,
        readDepth,
        raw,
        [
          shield,
          templateName,
          extras?.itemTemplates,
          extras?.context,
          extras?.templateChain,
          hass,
          // A build handed no item templates of its own calls the functions of the one around it.
          extras?.itemTemplates ? undefined : activeFunctionHost(),
          // A step's warning is noted, and a `log` line written, once for each of these.
          activeStepWarnings(),
          activeLogContext()?.card,
        ],
        reading,
        values,
        itemTemplates,
        run,
      ),
    );
  };
  const settled = new Map<string, unknown>();
  const read = (name: string): unknown => {
    if (settled.has(name)) return settled.get(name);
    const raw = values[name];
    const below = deeper(name, raw);
    const value = below
      ? onceABuild('read', name, raw, () =>
          forThisBuild(() =>
            deepReplace(
              handed(),
              {},
              raw,
              templateName,
              hass,
              true,
              undefined,
              depth,
              undefined,
              undefined,
              false,
              below,
            ),
          ),
        )
      : raw;
    settled.set(name, value);
    return value;
  };
  /*
   * What a transform reads: the same, but with every escape kept, so that text Home
   * Assistant supplied is still wearing its bang when a step shapes it and cannot turn
   * into a placeholder on the next pass. Quiet, because the card says what is wrong
   * about the outer placeholders itself.
   */
  const shapedInputs = new Map<string, unknown>();
  const settle = (name: string): unknown => {
    if (shapedInputs.has(name)) return shapedInputs.get(name);
    const raw = values[name];
    // A mapping is settled too, for `yaml` (#391): its lines are written once, from the
    // values as they end up, rather than filled in afterwards around the YAML's own quotes.
    const below = deeper(name, holdsPlaceholder(raw) && typeof raw === 'object' ? placeholderJson(raw) : raw);
    const value = below
      ? onceABuild('settle', name, raw, () =>
          forThisBuild(() =>
            deepReplace(handed(), {}, raw, templateName, hass, true, undefined, depth, undefined, shield, true, below),
          ),
        )
      : raw;
    shapedInputs.set(name, value);
    return value;
  };
  // Each placeholder a transform refused, and what its value turned out to be.
  const refused = new Map<string, Refusal>();
  // How many passes the substitution gave up after, said once the placeholders left are known (#443).
  let gaveUp = 0;
  /*
   * A value that reads its own name reads the one below it through a hidden name (#594), which
   * is one more step than the author wrote: each such step is free, so a chain that settled
   * before a self-read was added still settles. Never more than doubles the passes. Counted
   * only by a build that has used up the usual passes: counting reads every value, which on
   * a large dashboard cost more than the build.
   */
  let maxPasses = MAX_PASSES;
  let freeCounted = false;
  const passesLeft = (passes: number): boolean => {
    if (passes < maxPasses) return true;
    if (freeCounted) return false;
    freeCounted = true;
    maxPasses = MAX_PASSES + Math.min(MAX_PASSES, selfReadSteps(variableArray));
    return passes < maxPasses;
  };
  const substituteAll = (): void => {
    let passes = 0;
    let settled = false;
    while (PLACEHOLDER.test(jsonConfig) && passesLeft(passes) && budget.left > 0) {
      const before = jsonConfig;
      jsonConfig = substitutePass(
        jsonConfig,
        variableArray,
        refused,
        read,
        values,
        hass,
        limit,
        trace,
        shield,
        settle,
        expand,
        pieces,
        haNames,
        budget,
      );
      // The compiled sites describe the text as written, so only the very first pass can use
      // them: a later pass, or a round after a fallback brought text in, has to scan (#235).
      pieces = undefined;
      // A value brought in may hold an `or:[[name]]` of its own.
      jsonConfig = unwrapNestedOr(jsonConfig);
      passes += 1;
      // Every remaining placeholder is one no variable defines, so further passes cannot help.
      if (jsonConfig === before) {
        settled = true;
        break;
      }
      // A chain that keeps growing has been stopped mid-expansion; carrying on would only
      // grow it further, so give up here and let the placeholders left standing be reported.
      if (jsonConfig.length > limit || budget.left <= 0) {
        gaveUp = Math.max(gaveUp, passes);
        break;
      }
    }
    if (!settled && passes === maxPasses && PLACEHOLDER.test(jsonConfig)) gaveUp = maxPasses;
  };
  /*
   * Anything still saying `default:`, `or:` or `bool` gets its turn after the passes, whether
   * or not there were any variables to substitute in the first place. What it puts in can
   * carry placeholders of its own - `or:` hands over the other variable as it was written -
   * so the passes go over that again (#235). Inside a value a condition reads, nothing comes
   * after this build to finish them, and `exists` was asked about half an entity id.
   */
  // A quoted name is a value of its own (#398), so a template with no variables at all
  // still has something to substitute when it has one.
  const substitutes = variableArray.length > 0 || QUOTED_HEAD.test(jsonConfig);
  let fallbacks = false;
  for (let blanking = 0; ; blanking += 1) {
    for (let round = 0; ; round += 1) {
      if (substitutes) substituteAll();
      if (!hasFallback(jsonConfig)) break;
      fallbacks = true;
      const before = jsonConfig;
      jsonConfig = fallbackPass(jsonConfig, values, read, hass, trace, shield);
      if (jsonConfig === before || !substitutes || round >= MAX_FALLBACK_ROUNDS) break;
      if (!PLACEHOLDER.test(jsonConfig) || budget.left <= 0) break;
    }
    // An empty optional inside another placeholder is nothing, now rather than at the end,
    // so the placeholder around it can still be filled - then the passes go over it again.
    if (blanking >= MAX_FALLBACK_ROUNDS || budget.left <= 0) break;
    // So is one nothing sets inside a step's argument, when a default: after it can stand in.
    const blanked = fillAroundUnset(blankNestedOptionals(jsonConfig, trace), values, read, hass, trace, shield);
    if (blanked === jsonConfig) break;
    jsonConfig = blanked;
  }

  if (substitutes && refused.size) {
    const each = [...refused].map(([placeholder, refusal]) => `[[${shown(placeholder)}]] (${refusal.text})`);
    // The ways a chain gives up read differently, so say whichever apply rather than a
    // sentence that only half fits.
    const reasons = new Set([...refused.values()].map((refusal) => refusal.reason));
    const why = [
      reasons.has('shape') ? localize('warn.refused_transform') : '',
      reasons.has('missing') ? localize('warn.refused_resolver') : '',
      reasons.has('closed') ? localize('warn.refused_condition') : '',
      reasons.has('json') ? localize('warn.refused_json') : '',
      reasons.has('raw') ? localize('warn.refused_raw') : '',
      reasons.has('yaml') ? localize('warn.refused_yaml') : '',
      reasons.has('unlisted') ? localize('warn.refused_unlisted') : '',
      reasons.has('map') ? localize('warn.refused_map') : '',
      reasons.has('function') ? localize('warn.refused_function') : '',
      reasons.has('pick') ? localize('warn.refused_pick') : '',
      // A `with:` or `repeat:` refusal already says in its own words what was wrong.
    ]
      .filter(Boolean)
      .join(' ');
    say(localize('warn.refused', { which: each.join(', '), why }).replace(/\s+$/, ''), 'refused');
  }

  // Said once, by the build that started the reading, however many fills and reads met it.
  if (!extras?.tooDeep && tooDeep.size) {
    const names = [...tooDeep].map(([name, chain]) => `${name} (${showChain(chain)})`).join(', ');
    say(localize('warn.read_too_deep', { names, depth: MAX_CONDITION_DEPTH }));
  }
  // The same for item templates whose defaults a build too deep left out (#569), each on its own.
  if (!extras?.skippedDefaults) {
    for (const [name, chain] of skippedDefaults) {
      say(localize('warn.defaults_too_deep', { name, depth: MAX_EXPAND_DEPTH, chain: showChain(chain) }));
    }
  }
  // And mappings one they lead to was left out of (#666): looked into once this build is done.
  if (!extras?.skippedMappings && skippedMappings.size && building === 1) {
    if (quiet === true) extras?.onLeftShort?.();
    else suspected = { mappings: skippedMappings, say, heard: quiet || undefined };
  }
  const known = (name: string): boolean => Object.prototype.hasOwnProperty.call(values, name);
  if (trace) noteLeftStanding(trace, jsonConfig, refused, known);
  // A traced fill notes its values as they ended up, `exists` and `if:` answers and all.
  if (trace && noteValues) {
    trace.values = new Map();
    for (const name of noteValues) {
      // As its author wrote them: a fill inside a build keeps a self-read's hidden name (#594).
      if (Object.prototype.hasOwnProperty.call(values, name)) trace.values.set(name, withoutBaseValues(read(name)));
    }
  }

  /*
   * A variable nobody set renders as the literal `[[name]]` on the card. The editors
   * already say so while you are editing, but a dashboard that was saved with one missing
   * just shows the brackets and gives no clue where they came from - so say it here too,
   * where it is the running card talking rather than the editor.
   */
  const unresolved = unresolvedPlaceholders(jsonConfig, refused);
  /*
   * Reported here rather than worked out from the result, because by the time the result
   * exists an escaped `[[!name]]` has become the text `[[name]]` and is indistinguishable
   * from a variable nobody set. This is the only place that still knows the difference.
   */
  if (onUnresolved && unresolved.length) onUnresolved(unresolved.map((name) => sayingThis(withoutBaseNames(name))));
  /*
   * `[[sensor.x|state]]` with nothing called sensor.x is an entity the card does not
   * rebuild on, rather than a variable somebody forgot - so it says that instead.
   */
  const asksState = (inside: string): boolean => withoutOptional(inside).split('|').slice(1).some(readsState);
  const unlistedNames = unresolved.filter(asksState);
  if (unlistedNames.length) {
    const which = unlistedNames.map((name) => `[[${name}]]`).join(', ');
    say(localize('warn.state_unlisted_unset', { which }), 'state_unlisted', true);
  }
  /*
   * A chain with a word in it that is not a step never matches the placeholder grammar, so
   * it is left standing however set its variable is. When the variable does have a value -
   * or a `default:` or `or:` would give it one - the step is the thing to fix, and calling
   * the variable unset sends the author looking in the wrong place.
   */
  const unknownSteps = new Map<string, string>();
  // The functions this build could call (#307), and none it could not.
  const functionNames = activeFunctionHost()?.names() ?? [];
  for (const inside of unresolved) {
    if (asksState(inside)) continue;
    const [head, ...steps] = withoutOptional(inside).split('|');
    const unknown = steps.find((step) => !knownStep(step, functionNames));
    if (unknown === undefined) continue;
    // A quoted name is a value of its own (#398), so it is always given.
    const given =
      quotedText(head) !== undefined ||
      (Object.prototype.hasOwnProperty.call(values, head) && read(head) !== undefined);
    if (given || steps.some(isFallback)) unknownSteps.set(inside, unknown);
  }
  if (unknownSteps.size) {
    const which = [...unknownSteps]
      .map(([inside, step]) => {
        const closest = closestStep(step, functionNames);
        const text =
          localize('warn.unknown_step_one', { placeholder: `[[${shown(inside)}]]`, step: shown(step) }) +
          (closest ? localize('error.did_you_mean', { closest }) : '');
        // Not that nothing sets it, which is all that is known before this (#662).
        if (trace?.reasons?.has(`[[${inside}]]`)) trace.reasons.set(`[[${inside}]]`, sayingThis(text));
        return text;
      })
      .join(' ');
    say(localize('warn.unknown_step', { which }), 'other', true);
  }
  /*
   * A placeholder still standing although its variable has a value is one whose value keeps
   * bringing placeholders back - a variable that refers to itself, a pair that refer to each
   * other, or a chain deeper than the passes go. Calling it unset sends the author looking
   * for a value that is already there, and "gave up" alone gave no clue which one (#443).
   */
  /*
   * A placeholder a fill inside this build already warned about, naming the item template it
   * is written in, is not said again here under the card's name (#456). Only what was said
   * counts: a quiet build tells nobody, so the build around it still does.
   */
  const told = (inside: string): boolean => unsetSaid.has(inside);
  const tell = (names: string[]): void => {
    if (quiet !== true) for (const name of names) unsetSaid.add(name);
  };
  /*
   * A value that came out empty, with an `or:` that falls back to a variable nothing sets,
   * is stuck on that variable, not on a chain: `[[n|or:O]]` with `n: ''` and no `O`. It is
   * said as such, naming the variable, rather than as more than ten deep.
   */
  const orUnsetTarget = (inside: string): string | undefined => {
    const [head, ...steps] = withoutOptional(inside).split('|');
    if (!Object.prototype.hasOwnProperty.call(values, head) || values[head] === undefined) return undefined;
    return steps
      .map(orTarget)
      .find((target) => target !== undefined && !target.includes('[[') && values[target] === undefined);
  };
  const orUnset = unresolved.filter(
    (inside) => !asksState(inside) && !unknownSteps.has(inside) && !told(inside) && orUnsetTarget(inside) !== undefined,
  );
  if (orUnset.length) {
    const whose = whoseText(templateName, extras?.itemTemplate);
    for (const inside of orUnset) {
      const target = orUnsetTarget(inside) as string;
      const why = localize('warn.or_target_unset', { target: `[[${shown(target)}]]`, text: `or:"${shown(target)}"` });
      say(localize('warn.gave_up_names', { whose, which: `[[${shown(inside)}]]`, why }), 'unset', true);
    }
    tell(orUnset);
  }
  const looping = unresolved.filter((inside) => {
    if (asksState(inside) || unknownSteps.has(inside) || told(inside) || orUnset.includes(inside)) return false;
    const head = withoutOptional(inside).split('|')[0];
    return Object.prototype.hasOwnProperty.call(values, head) && values[head] !== undefined;
  });
  if (looping.length) {
    // A self-read's hidden fallback (#594) is said as the name its author wrote, which may then be there twice.
    const which = [...new Set(looping.map((name) => `[[${shown(name)}]]`))].join(', ');
    const whose = whoseText(templateName, extras?.itemTemplate);
    let loop: string[] | undefined;
    for (const inside of looping) {
      loop = findLoop(withoutOptional(inside).split('|')[0], values);
      if (loop) break;
    }
    const written = loop && loopAsWritten(loop);
    const why =
      written && written.length <= 2
        ? localize('warn.gave_up_self', { name: `[[${written[0]}]]` })
        : written
          ? localize('warn.gave_up_loop', { loop: written.map((name) => `[[${name}]]`).join(' → ') })
          : localize('warn.gave_up_deep', { passes: MAX_PASSES });
    say(localize('warn.gave_up_names', { whose, which, why }));
    tell(looping);
  } else if (gaveUp) {
    say(localize('warn.gave_up', { passes: gaveUp }));
  }
  const noTemplate = unresolved.filter(
    (inside) =>
      !asksState(inside) &&
      !unknownSteps.has(inside) &&
      !told(inside) &&
      missingItemTemplate(inside, known) !== undefined,
  );
  if (noTemplate.length) {
    const which = noTemplate.map((name) => `[[${name}]]`).join(', ');
    const names = [...new Set(noTemplate.map((inside) => missingItemTemplate(inside, known)))].join(', ');
    const whose = whoseText(templateName, extras?.itemTemplate);
    say(localize('warn.no_item_template', { whose, which, names }), 'unset', true);
    tell(noTemplate);
  }
  /*
   * A `$` key no language of the template has (#392) is a text missing from the template, not
   * a variable a card forgot to set, so it is said as one and named as the key.
   */
  const lookupKey = (inside: string): string | undefined => {
    const head = withoutOptional(inside).split('|')[0];
    return isTranslationName(head) ? head.slice(1) : undefined;
  };
  const untranslated = unresolved.filter(
    (inside) => !unknownSteps.has(inside) && !noTemplate.includes(inside) && lookupKey(inside) !== undefined,
  );
  if (untranslated.length) {
    const keys = [...new Set(untranslated.map(lookupKey))].join(', ');
    const whose = whoseText(templateName, extras?.itemTemplate);
    say(localize('warn.translation_missing', { whose, keys }), 'unset', true);
  }
  const unset = unresolved.filter(
    (inside) =>
      !asksState(inside) &&
      !told(inside) &&
      !looping.includes(inside) &&
      !orUnset.includes(inside) &&
      !unknownSteps.has(inside) &&
      !noTemplate.includes(inside) &&
      !untranslated.includes(inside),
  );
  if (unset.length) {
    const which = unset.map((name) => `[[${shown(name)}]]`).join(', ');
    const whose = whoseText(templateName, extras?.itemTemplate);
    const said = localize('warn.unresolved', { whose, which, escape: `${ESCAPE}${shown(unset[0])}` });
    say(said, 'unset', true);
    tell(unset);
    // The same warning taken apart for the report (#553): each placeholder with why it has no value.
    if (trace && quiet !== true) {
      (trace.unset ??= []).push({
        whose,
        message: sayingThis(restoreInlineBodies(said)),
        placeholders: unset.map((inside) => ({
          text: sayingThis(restoreInlineBodies(`[[${shown(inside)}]]`)),
          reason: unsetReason(withoutOptional(inside).split('|')[0], values),
        })),
      });
    }
  }

  // Escapes are unwrapped only once every substitution is done, so `[[!name]]` cannot be
  // turned back into a placeholder and then substituted on a later pass. Nothing to do
  // and nothing substituted means the content is already what it should be.
  /*
   * Empty options come out before the escapes are unwrapped, and not after: `[[!name?]]`
   * becomes the text `[[name?]]`, which is indistinguishable from an option that found no
   * value once it has been unwrapped. Doing it in this order, the escaped one is still
   * wearing its bang and is left alone.
   */
  /*
   * Asked of the text as substitution left it, not as it was written: `[[colours.[[level]]?]]`
   * has brackets inside it, so it only reads as one optional placeholder once `[[level]]` is
   * in - and one whose key the mapping does not have still has to drop out (#192).
   */
  /*
   * A self-read's hidden fallback (#594) left standing is shown as the placeholder its author
   * wrote - by the outermost build only. A build inside another hands its text back to be
   * substituted again, where the name its author wrote has a value: `[[nm|default:x]]` over
   * `nm: '[[nm]]!'` with nothing below came out `[[nm]]!!`.
   */
  if (building === 1 && jsonConfig.includes(BASE_PREFIX)) jsonConfig = withoutBaseNames(jsonConfig);
  /*
   * And a `clean:` text left standing as the `__this__` its author wrote (#662), by the
   * outermost build alone for the same reason, and not in values handed to a nested card.
   */
  const outermost = building === 1 && !keepEscapes;
  if (outermost) jsonConfig = jsonWithoutCleanNames(jsonConfig);
  const hasOptional = new RegExp(`\\[\\[[^[\\]]*\\${'?'}\\]\\]`).test(jsonConfig);
  const marked = jsonConfig.includes(HA_MARK);
  const listEdits = jsonConfig.includes(`"${LIST_EDIT_KEY}"`);
  const nothingToDo = !substitutes && !hasOptional && !fallbacks && !hasEscape(jsonConfig) && !marked && !listEdits;
  if (nothingToDo) return content;

  const parsed = hasOptional ? pruneEmptyOptions(JSON.parse(jsonConfig), trace?.dropped) : JSON.parse(jsonConfig);
  // The lists a `repeat:` built go into the lists they sit in.
  const spliced = jsonConfig.includes(`"${SPLICE_KEY}"`) ? unsplice(parsed) : parsed;
  // The list edits `extends:` had to leave until the lists were filled in (#453).
  const pruned = listEdits ? applyListEdits(spliced) : spliced;
  if (keepEscapes || (!hasEscape(jsonConfig) && !marked))
    return keepEscapes ? pruned : shownAsWritten(pruned, outermost);
  return shownAsWritten(unescapeOutsideConsumers(pruned), outermost);
}

/*
 * Why a placeholder has no value, for the report (#553), from the same values that left it
 * unset: a dotted name whose mapping is there says which key the mapping has not got, and
 * anything else is said as not set.
 */
function unsetReason(head: string, values: Record<string, unknown>): string {
  const name = sayingThis(restoreInlineBodies(shown(head)));
  const parts = name.split('.');
  for (let at = parts.length - 1; at > 0; at--) {
    const root = parts.slice(0, at).join('.');
    if (Object.prototype.hasOwnProperty.call(values, root) && values[root] !== undefined) {
      return localize('report.unset_no_key', { name: root, key: parts.slice(at).join('.') });
    }
  }
  return localize('report.unset_not_set', { name });
}

// A quoted body that could not be filled (#498) is left in the card as its author wrote it, which in a
// `clean:` text can read `__this__` too (#662).
function shownAsWritten(value: any, outermost: boolean): any {
  if (typeof value === 'string') {
    const text = restoreInlineBodies(value);
    return outermost && text !== value ? withoutCleanNames(text) : text;
  }
  if (!value || typeof value !== 'object') return value;
  const json = JSON.stringify(value);
  if (!json.includes(INLINE_PREFIX)) return value;
  const restored = restoreInlineBodies(json, true);
  return JSON.parse(outermost ? jsonWithoutCleanNames(restored) : restored);
}

// Set just before a function template's body is built (#557), and read and cleared by that build alone.
let bodyOfCall = false;

// Set just before a `with:` or `repeat:` copy is built (#631), and read and cleared by that build alone.
let bodyOfFill = false;

/*
 * Where a value worked out on the way logs: under the card around it, each line once a build.
 * A `let:` entry read by three placeholders is worked out three times, and said once.
 */
function settledLogContext(): ReturnType<typeof activeLogContext> {
  const around = activeLogContext();
  return around && !around.settled ? { ...around, settled: true } : around;
}

// Set just before a value the build reads is worked out on the way (#587), and read and cleared by that build alone.
let settleOfBuild = false;

/*
 * Works a value out for the build in hand - a `let:` or `default:` entry, a declaration's
 * default - so a `log` step inside it writes for the card that build writes for (#587). It
 * only keeps what is there: with no card around it, it says nothing still.
 */
function forThisBuild<T>(build: () => T): T {
  settleOfBuild = true;
  try {
    return build();
  } finally {
    settleOfBuild = false;
  }
}

/*
 * Mappings past MAX_EXPAND_DEPTH (#666). One is left out where it is met too deep and usually
 * filled in all the same by a build further out, so that it was left out says little: nearly
 * every card it happens in comes out right. So a card it happened in is built once more, with
 * room to go deeper, and only what comes out different then is said.
 */
interface Suspected {
  mappings: Map<string, VariablesConfig[]>;
  say: (message: string) => void;
  heard?: Set<string>;
}
let suspected: Suspected | undefined;
// What each mapping gave in the deeper build, while one is being made.
let deeperFills: Map<string, VariablesConfig[]> | undefined;
const DEEPER = 64;
// The most builds the deeper one may take. A card that needs more is not checked.
const MAX_DEEPER_BUILDS = 1000;
let buildsLeft = Infinity;
const TOO_MANY_BUILDS = new Error('too many builds');
const MAX_NAMES_SAID = 5;
/*
 * What was found, by what a card has already been told (see `quiet`) and the mappings left out:
 * a card building again on every change of a sensor is not checked each time.
 */
const LOOKED_INTO = new WeakMap<Set<string>, Map<string, string>>();

function sayLeftShort({ mappings, say, heard }: Suspected, result: unknown, deeper: () => unknown): void {
  const which = [...mappings.keys()].sort().join();
  let message = heard && LOOKED_INTO.get(heard)?.get(which);
  if (message === undefined) {
    const names = leftShort(mappings, result, deeper);
    const some = names.slice(0, MAX_NAMES_SAID).map((name) => `[[${name}]]`);
    if (names.length > some.length) some.push('…');
    message = names.length
      ? localize('warn.mapping_too_deep', { names: some.join(', '), depth: MAX_EXPAND_DEPTH })
      : '';
    if (heard) LOOKED_INTO.set(heard, (LOOKED_INTO.get(heard) ?? new Map<string, string>()).set(which, message));
  }
  if (message) say(message);
}

// The dotted names that come out different in a deeper build, when the card does too.
function leftShort(mappings: Map<string, VariablesConfig[]>, result: unknown, deeper: () => unknown): string[] {
  const fills = new Map<string, VariablesConfig[]>();
  deeperFills = fills;
  expandDepth = DEEPER;
  buildsLeft = MAX_DEEPER_BUILDS;
  try {
    if (JSON.stringify(deeper()) === JSON.stringify(result)) return [];
  } catch {
    return [];
  } finally {
    deeperFills = undefined;
    expandDepth = MAX_EXPAND_DEPTH;
    buildsLeft = Infinity;
  }
  const names: string[] = [];
  for (const [name, entries] of mappings) {
    const given = Object.assign({}, ...entries);
    for (const [key, value] of Object.entries(Object.assign({}, ...(fills.get(name) ?? [])))) {
      if (JSON.stringify(value) !== JSON.stringify(given[key])) names.push(key);
    }
  }
  return names;
}

/*
 * A build with the dashboard's function templates to hand (#307). The host is set for as long
 * as the build runs, so every chain in it - in a value, a condition, a fallback - can call one.
 * A build handed no templates keeps the host around it: a condition's value settled on the
 * way, say, belongs to the same card.
 */
function deepReplace(
  variables: VariablesConfig[] | undefined,
  templateConfig: TemplateConfig,
  content: any,
  templateName?: string,
  hass?: any,
  quiet?: boolean | Set<string>,
  onUnresolved?: (names: string[]) => void,
  depth = 0,
  trace?: BuildTrace,
  shield?: (text: string) => string,
  keepEscapes = false,
  extras?: BuildExtras,
  noteValues?: string[],
): any {
  const body = (): any =>
    deepReplaceBody(
      variables,
      templateConfig,
      content,
      templateName,
      hass,
      quiet,
      onUnresolved,
      depth,
      trace,
      shield,
      keepEscapes,
      extras,
      noteValues,
    );
  if (buildsLeft <= 0) throw TOO_MANY_BUILDS;
  buildsLeft -= 1;
  // The fills remembered for builds further in go when the outermost one is done.
  building += 1;
  if (building === 1) {
    suspected = undefined;
    endless.clear();
    growthLeft = GROWTH_SHARE * MAX_OUTPUT_LENGTH;
    refillsLeft = MAX_BUILD_REFILLS;
    depthRefillsLeft = MAX_DEPTH_REFILLS;
    refillRoom = MAX_OUTPUT_LENGTH;
  }
  /*
   * Where its `log` steps write (#557): a card with `debug:` set hands its name in on the trace -
   * even for a build it keeps quiet while the dashboard's library loads, which is still the card's
   * own build. A quiet build with no name of its own - the editor checking a template, a lint, a
   * health check, a value settled ahead of the build - says nothing. Any other build keeps the
   * one around it, and so does a function's body, quiet or not: it logs for the card that called it,
   * and so does a value the build reads worked out on the way (#587), and an item template's copy
   * filled in by `with:` or `repeat:` - inside such a value too (#631).
   */
  const call = bodyOfCall || bodyOfFill;
  bodyOfCall = false;
  bodyOfFill = false;
  // A value this build reads, worked out on the way (#587), belongs to it as a function's body does.
  const settling = settleOfBuild;
  settleOfBuild = false;
  const logging =
    trace?.logAs !== undefined
      ? { card: trace.logAs }
      : settling
        ? settledLogContext()
        : quiet === true && !call
          ? undefined
          : activeLogContext();
  /*
   * Where a step's warning is noted (#584): a traced build notes it for `debug: report` - even one
   * kept quiet while the dashboard's library loads, which is still the card's own build. A quiet
   * build with no trace of its own - the editor's checks, a lint, a value settled ahead - notes
   * nothing. Any other build keeps the one around it, and so do a function's body and a value the
   * build reads worked out on the way - a `let:` or `default:` entry read through a step.
   */
  const stepsSay = trace ? trace.warnings : quiet === true && !call && !settling ? undefined : activeStepWarnings();
  let result: any;
  try {
    result = withLogContext(logging, () =>
      withStepWarnings(stepsSay, () => hostedBuild(body, depth, hass, quiet, trace, templateName, extras, content)),
    );
  } finally {
    building -= 1;
    if (!building) {
      forgetFills();
      clearBuildLogs();
    }
  }
  if (!building && suspected) {
    const found = suspected;
    suspected = undefined;
    sayLeftShort(found, result, () =>
      deepReplace(
        variables,
        templateConfig,
        content,
        templateName,
        hass,
        true,
        undefined,
        depth,
        undefined,
        shield,
        keepEscapes,
        extras && { ...extras, onWarning: undefined, onLeftShort: undefined },
      ),
    );
  }
  return result;
}

function hostedBuild(
  body: () => any,
  depth: number,
  hass: any,
  quiet: boolean | Set<string> | undefined,
  trace: BuildTrace | undefined,
  templateName: string | undefined,
  extras: BuildExtras | undefined,
  content: any,
): any {
  const itemTemplates = extras?.itemTemplates;
  if (!itemTemplates || content === undefined) return body();
  // Said once per message, as a build says its own warnings.
  const say = (message: string): void => {
    if (quiet === true) return;
    trace?.warnings.push(message);
    extras?.onWarning?.(message);
    if (quiet instanceof Set) {
      if (quiet.has(message)) return;
      quiet.add(message);
    }
    warn({ kind: 'other', message, template: templateName, expansion: trace?.expansion });
  };
  const functions = functionTemplatesOf(itemTemplates, say);
  if (!functions.size) return withFunctionHost(undefined, body);
  const host = makeFunctionHost(
    functions,
    // Only the value, the arguments and the function's own default: and let: - none of the
    // card's variables - and the dashboard's templates, so one function can call another.
    (name, template, own) => {
      // The body is part of the chain that called it, so its `log` steps (#557) speak when that chain's do.
      bodyOfCall = true;
      /*
       * What the function's own build warns about - a placeholder in it that nothing filled -
       * goes on the calling build's trace as well (#560), so `debug: report` says why the
       * function gave nothing and not only that it did. Answers are kept per build, so each
       * function's warnings arrive once.
       */
      const inner = trace ? newTrace() : undefined;
      const out = deepReplace(
        own,
        template,
        (template as any)[FUNCTION_KEY],
        name,
        hass,
        quiet,
        undefined,
        depth + 1,
        inner,
        undefined,
        true,
        {
          itemTemplates,
          context: extras?.context,
          budget: extras?.budget,
          onWarning: extras?.onWarning,
          templateChain: extras?.templateChain,
        },
      );
      if (trace && inner) {
        for (const message of inner.warnings) if (!trace.warnings.includes(message)) trace.warnings.push(message);
        for (const group of inner.unset ?? []) {
          if (!(trace.unset ??= []).some((had) => had.message === group.message)) trace.unset.push(group);
        }
      }
      return out;
    },
    say,
  );
  return withFunctionHost(host, body);
}

export default deepReplace;
