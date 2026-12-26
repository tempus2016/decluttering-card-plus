import { isInlineName, withInlineBodies } from './inline-body';
import { placeholderJson, setKey } from './placeholder-text';
import { TemplateConfig, VariablesConfig } from './types';
import { labelName } from './labels';
import { registryIndex } from './registry-index';
import { localize } from './localize';
import { warn } from './warnings';
import { cardExists, iconExists, integrationExists } from './installed';
import { toYaml } from './yaml';
import { AGE_UNITS, age, formatDate, parseDate, relative } from './dates';
import {
  alphaCss,
  colourName,
  contrast,
  darken,
  lighten,
  liveColour,
  mix,
  mixCss,
  parseColour,
  toHexWithAlpha,
  toRgba,
  toRgbList,
} from './colour';

/* eslint-disable @typescript-eslint/no-explicit-any */

// A template can describe each of its variables rather than just giving it a default, so
// that the card instance editor can offer the right control instead of a box of YAML.
/**
 * Milliseconds a field's changes are held for before the preview hears of them (#567).
 * @asType integer
 * @minimum 1
 * @maximum 10000
 */
export type PreviewDelay = number;

export interface VariableDeclaration {
  name: string;
  label?: string;
  description?: string;
  /** A Home Assistant selector, in the same shape ha-form takes. */
  selector?: any;
  default?: any;
  /** `default:` spelled plural, read the same; `default:` wins when both are written. */
  defaults?: any;
  /** Whether the template is unusable without it. Warns; it never blocks a save. */
  required?: boolean;
  /**
   * Whether the card editor lets the field be left empty (#514): clearing it writes `''` on the
   * card, which beats the default, instead of taking the line out so the default comes back.
   * Reset still takes the line out. Without it, a cleared field sets nothing, as it always has.
   */
  allow_empty?: boolean;
  /** A regular expression the value must match. Warns; it never blocks a save. */
  pattern?: string;
  /**
   * The values this variable can take. Warns; it never blocks a save. An entry can be a
   * `{label, value}` mapping, as a select selector's options are, to show words in the
   * dropdown while the card is given the value (#482). In the card editor it can be one
   * placeholder that makes the list, `[[menu_choices|with]]` (#491).
   */
  allowed?: unknown[] | string;
  /** Declarations sharing a group fold into one collapsible section of the editor. */
  group?: string;
  /** What kind of value it takes - see VARIABLE_TYPES - which picks its editor control. */
  type?: string;
  /** `type: entity`: the domains it may come from, one or a list. */
  domain?: string | string[];
  /** `type: entity`: the device class it must have, one or a list. */
  device_class?: string | string[];
  /** `type: entity`: the integration it must come from (#482). Narrows the picker; not checked. */
  integration?: string;
  /** `type: entity`: the feature flags it must support, one number or a list (#482). Narrows the picker; not checked. */
  supported_features?: number | number[];
  /** `type: number`: the range, the step between values, and the unit shown beside it. */
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  /** `type: text`: a box with room for more than one line. */
  multiline?: boolean;
  /**
   * With `allowed:`, a dropdown that takes several of the values, set as a list (#491). With a
   * `type:` of your own whose selector is `object:`, whether the field takes a list of objects
   * or one (#617), so one type serves as both.
   */
  multiple?: boolean;
  /** Shows the field in the card editor only while one of these holds - `if:` conditions, written without the `if:`. */
  show_if?: string | string[];
  /** Hides the field in the card editor while any of these holds. */
  hide_if?: string | string[];
  /** A dropdown of what this source finds - the same source `for_each_from:` takes (#404). */
  options_from?: any;
  /** With `options_from:`, what each option sets the variable to, filled in per thing found. */
  option_value?: string;
  /** With `options_from:`, what each option shows; the value when unset. */
  option_label?: string;
  /**
   * When the edit dialog's preview hears about a change to this field (#510): `typing`, on
   * every keystroke, or `leave`, once the field is left - for values a slow card rebuilds on.
   * A whole number of milliseconds (#567) sends it once the field has gone that long without
   * another change - for fields clicked rather than typed in: a multi-select, a dropdown, a slider.
   */
  preview_on?: 'typing' | 'leave' | PreviewDelay;
  /**
   * A placeholder the value goes through before the template reads it (#524), with
   * `__this__` as the value as set: `clean: '[[__this__|to_hex]]'`. Every placeholder that
   * reads the variable gets what it gives; the card editor, its checks and `show_if` still
   * see the value as set. A variable nothing sets is left unset. A type can carry it too.
   */
  clean?: string;
}

/**
 * Whether a declaration takes a whole card as its value - `selector: {card: {}}` - which
 * the editor answers with a real card picker rather than a box of YAML. Substitution has
 * always injected a mapping whole; this is the editor catching up with it.
 */
export function isCardDeclaration(declaration: VariableDeclaration | undefined): boolean {
  const selector = declaration?.selector;
  return !!selector && typeof selector === 'object' && 'card' in selector;
}

/**
 * Declarations gathered by their `group:`, in order of first appearance, the ungrouped
 * ones first - they are the essentials, and the groups are the detail behind them.
 */
export function groupDeclarations<T extends VariableDeclaration | PlacedNote = VariableDeclaration>(
  declarations: T[],
): { group: string | undefined; declarations: T[] }[] {
  const buckets: { group: string | undefined; declarations: T[] }[] = [{ group: undefined, declarations: [] }];
  for (const declaration of declarations) {
    // A note (#509) goes in the group it names, as a declaration does.
    const group = declarationGroup(isPlacedNote(declaration) ? declaration.note : declaration);
    let bucket = buckets.find((each) => each.group === group);
    if (!bucket) {
      bucket = { group, declarations: [] };
      buckets.push(bucket);
    }
    bucket.declarations.push(declaration);
  }
  return buckets.filter((each) => each.declarations.length > 0);
}

/** The `group:` a declaration is in, or undefined when it names none. */
export function declarationGroup(declaration: Pick<VariableDeclaration, 'group'>): string | undefined {
  return typeof declaration.group === 'string' && declaration.group ? declaration.group : undefined;
}

/**
 * A line of text among a template's variables (#509): `- note: ...` in place of a declaration,
 * Markdown with placeholders, drawn in the card editor where it is written. It is for the
 * editor alone - it declares nothing, so the card, its build and the report never see it.
 */
export interface VariableNote {
  /** The Markdown shown, with placeholders filled from what the card is given. */
  note: string;
  /** Written only by the mapping form, whose key names the entry; nothing reads it. */
  name?: string;
  /** Shows the note only while one of these holds, as a declaration's own show_if does. */
  show_if?: string | string[];
  /** Hides the note while any of these holds. */
  hide_if?: string | string[];
  /** The group whose section the note sits in. */
  group?: string;
}

/** Everything a note may say; an entry with any other key is a declaration, as it always was. */
export const NOTE_KEYS = ['note', 'name', 'show_if', 'hide_if', 'group'];

/*
 * Whether an entry of `variables:` is a note: a text under `note:` and nothing a declaration
 * says about a value. So a declaration that happens to carry a `note:` of its own - with a
 * type, a default, a selector - stays the declaration it has always been.
 */
export function isNoteEntry(entry: unknown): entry is VariableNote {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;
  const written = entry as Record<string, unknown>;
  return typeof written.note === 'string' && Object.keys(written).every((key) => NOTE_KEYS.includes(key));
}

/** A note with the names of the declarations written after it, which say where it goes. */
export interface PlacedNote {
  note: VariableNote;
  /** Its place among the notes, which keeps it apart from the others. */
  index: number;
  /** The names written after it, nearest first. */
  before: string[];
}

/** The notes among a template's variables (#509), in the order they are written. */
export function getNotes(template: TemplateConfig | undefined): PlacedNote[] {
  const declared = declarationList(template?.variables);
  const notes: PlacedNote[] = [];
  for (const entry of declared) {
    if (isNoteEntry(entry)) notes.push({ note: entry, index: notes.length, before: [] });
    else if (entry && typeof entry.name === 'string') for (const each of notes) each.before.push(entry.name);
  }
  return notes;
}

/**
 * Declarations with notes put among them: each just before the first declaration written after
 * it that is in the list, so a note still sits above its field when a field between them is
 * hidden, and at the end when none of the fields after it is.
 */
export function withNotes<T extends { name: string }, N extends PlacedNote>(declarations: T[], notes: N[]): (T | N)[] {
  if (!notes.length) return declarations;
  const out: (T | N)[] = [...declarations];
  const position = (name: string): number => out.findIndex((each) => !isPlacedNote(each) && each.name === name);
  for (const note of notes) {
    const at = note.before.map(position).find((index) => index !== -1);
    if (at === undefined) out.push(note);
    else out.splice(at, 0, note);
  }
  return out;
}

/** Whether an entry of a list made by withNotes is a note. */
export function isPlacedNote(entry: unknown): entry is PlacedNote {
  return !!entry && typeof entry === 'object' && 'note' in entry && 'before' in entry;
}

/**
 * What a template's `groups:` says about one `group:` of its variables (#473): when the whole
 * group is worth showing, whether its section starts open, and a line under its title.
 */
export interface VariableGroupSettings {
  /** Shows every variable in the group only while one of these holds, as a variable's own show_if does. */
  show_if?: string | string[];
  /** Hides every variable in the group while any of these holds. */
  hide_if?: string | string[];
  /** Whether the group's section starts open in the card editor. */
  expanded?: boolean;
  /** A line shown under the group's title. */
  description?: string;
}

/** The template key that holds what each group of variables shares (#473). */
export const GROUPS_KEY = 'groups';

/**
 * A template's `groups:`, keyed by the name the variables' `group:` uses, with only the entries
 * that are mappings. Anything else written there is left for template lint to point out.
 */
export function templateGroups(template: unknown): Record<string, VariableGroupSettings> {
  // No prototype: a group named `__proto__` or `constructor` is an entry here, nothing more.
  const out: Record<string, VariableGroupSettings> = Object.create(null);
  const written = template && typeof template === 'object' ? (template as any)[GROUPS_KEY] : undefined;
  if (!written || typeof written !== 'object' || Array.isArray(written)) return out;
  for (const [name, settings] of Object.entries(written)) {
    if (settings && typeof settings === 'object' && !Array.isArray(settings))
      out[name] = settings as VariableGroupSettings;
  }
  return out;
}

/*
 * A declaration can say when its field is worth showing (#347): `show_if:` and `hide_if:`
 * take the conditions an `if:` step does - `name`, `!name`, `name=text`, `name!=text` -
 * one or a list. Any one `show_if` holding shows the field, any one `hide_if` holding hides
 * it: with both written, a field shows only while at least one `show_if` holds and no
 * `hide_if` does. It is the editor's business only: a hidden variable keeps its value and its
 * default, and the card builds exactly as it would. A variable whose value is written with
 * placeholders - `has_cam: '[[camera|exists]]'` - is read filled in, as the card fills it (#426).
 */
type VisibilityKey = 'show_if' | 'hide_if';

/** The conditions under one of a declaration's visibility keys, as `if:` steps. A leading `if:` is allowed and not doubled. */
export function visibilityConditions(
  declaration: Pick<VariableDeclaration, VisibilityKey>,
  key: VisibilityKey,
): string[] {
  const written = declaration[key];
  const list = Array.isArray(written) ? written : written === undefined || written === null ? [] : [written];
  return list
    .filter((each) => typeof each === 'string' || typeof each === 'number' || typeof each === 'boolean')
    .map((each) => String(each).trim())
    .filter((each) => each !== '')
    .map((each) => (isCondition(each) ? each : IF_PREFIX + each));
}

/** Whether a condition, written as an `if:` step, is one an `if:` can read. */
export function isWellFormedCondition(step: string): boolean {
  return new RegExp(`^${IF_STEP}$`).test(step);
}

/** Whether a declaration's or a group's show_if and hide_if say it shows, given a way to read the variables. */
function conditionsShow(written: Pick<VariableDeclaration, VisibilityKey>, read: (name: string) => unknown): boolean {
  // One the editor cannot read is passed over, as if it were not written - template lint says
  // what is wrong with it - so a typo never hides a field for good.
  const holds = (step: string): boolean => conditionHolds(step, read);
  const show = visibilityConditions(written, 'show_if').filter(isWellFormedCondition);
  const hide = visibilityConditions(written, 'hide_if').filter(isWellFormedCondition);
  if (show.length && !show.some(holds)) return false;
  return !hide.some(holds);
}

/**
 * Whether the card editor shows a declaration's field, given a way to read what each variable
 * will be. With the template's `groups:` (#473), the field's group has its say first: a field
 * shows only while both its group and the field itself say so.
 */
export function declarationShown(
  declaration: Pick<VariableDeclaration, 'group' | VisibilityKey>,
  read: (name: string) => unknown,
  groups?: Record<string, VariableGroupSettings>,
): boolean {
  const group = declarationGroup(declaration);
  const settings = group !== undefined && groups ? groups[group] : undefined;
  if (settings && !conditionsShow(settings, read)) return false;
  return conditionsShow(declaration, read);
}

/** Whether anything in these declarations or their groups says when it shows - nothing to read otherwise. */
export function hasVisibilityConditions(
  declarations: VariableDeclaration[],
  groups: Record<string, VariableGroupSettings> = {},
): boolean {
  const written = (each: Pick<VariableDeclaration, VisibilityKey>): boolean =>
    each.show_if !== undefined || each.hide_if !== undefined;
  return declarations.some(written) || Object.values(groups).some(written);
}

/**
 * A way to read variables for `show_if` and `hide_if` (#426): a value written with placeholders
 * is read the way the card fills it, by `fill`, and anything else as it was written. A fill that
 * fails, or finds nothing to fill the placeholder with, leaves the written value - so a value
 * that cannot be worked out reads as it always did - and each name is filled once a render.
 */
export function filledReader(
  values: Record<string, unknown>,
  fill: (content: string) => unknown,
  fillMany?: (contents: string[]) => unknown[] | undefined,
): FilledRead {
  const filled = new Map<string, unknown>();
  const written = (name: string): unknown => values[name];
  const needsFill = (name: string): boolean => {
    const value = written(name);
    return typeof value === 'string' && PLACEHOLDER.test(value);
  };
  const keep = (name: string, result: unknown): void => {
    const placeholder = `[[${name}]]`;
    filled.set(
      name,
      result !== placeholder ? (typeof result === 'string' ? stripHaMarks(result) : result) : written(name),
    );
  };
  const read = ((name: string): unknown => {
    if (!needsFill(name)) return written(name);
    if (filled.has(name)) return filled.get(name);
    try {
      keep(name, fill(`[[${name}]]`));
    } catch {
      // Left as written.
      filled.set(name, written(name));
    }
    return filled.get(name);
  }) as FilledRead;
  /*
   * #646: the names about to be read, filled in one build rather than one each. A batch that
   * fails, or a name it leaves out, is filled on its own when it is read, as before.
   */
  read.prime = (names: Iterable<string>): void => {
    if (!fillMany) return;
    const pending = [...new Set(names)].filter((name) => needsFill(name) && !filled.has(name));
    if (pending.length < 2) return;
    let results: unknown[] | undefined;
    try {
      results = fillMany(pending.map((name) => `[[${name}]]`));
    } catch {
      results = undefined;
    }
    if (!results || results.length !== pending.length) return;
    pending.forEach((name, index) => keep(name, results[index]));
  };
  return read;
}

/** A filledReader: reads a variable as show_if reads it, and can fill several names at once first (#646). */
export type FilledRead = ((name: string) => unknown) & { prime: (names: Iterable<string>) => void };

/*
 * #646: the names the show_if and hide_if of these declarations and groups read, found by
 * reading them once as written - which reads nothing filled in - so they can be filled in
 * together before the real reading. A name only the filled-in values lead to is read later.
 */
export function shownIfReads(
  declarations: Pick<VariableDeclaration, 'group' | VisibilityKey>[],
  values: Record<string, unknown>,
  groups?: Record<string, VariableGroupSettings>,
): Set<string> {
  const names = new Set<string>();
  const record = (name: string): unknown => {
    names.add(name);
    return values[name];
  };
  const asked = (written: Pick<VariableDeclaration, VisibilityKey>): void => {
    for (const step of [
      ...visibilityConditions(written, 'show_if'),
      ...visibilityConditions(written, 'hide_if'),
    ].filter(isWellFormedCondition)) {
      try {
        conditionHolds(step, record);
      } catch {
        // Read for real later, where it fails as before.
      }
    }
  };
  for (const declaration of declarations) asked(declaration);
  for (const settings of Object.values(groups ?? {})) asked(settings);
  return names;
}

/*
 * A declaration can say what kind of value it takes, which is shorter to write than the
 * Home Assistant selector it stands for and reads as what it means: `type: entity` with a
 * `domain:`, `type: number` with a range. Colours are Home Assistant's own named colours
 * (`ui_color`) - `red`, `amber`, `primary` - which is what a tile's `color:` takes.
 */
export const VARIABLE_TYPES = ['entity', 'number', 'boolean', 'icon', 'color', 'text', 'select'];

// What has already been said about a type nobody knows, so the editor does not repeat it on
// every keystroke - it re-renders on every state change Home Assistant sends.
const unknownTypesSaid = new Set<string>();

/** The things a declaration narrows an entity by, with only the ones it wrote. */
function entityFilter(declaration: VariableDeclaration): Record<string, unknown> | undefined {
  const filter: Record<string, unknown> = {};
  if (declaration.domain !== undefined) filter.domain = declaration.domain;
  if (declaration.device_class !== undefined) filter.device_class = declaration.device_class;
  // #482: the rest of what Home Assistant's entity filter takes.
  if (declaration.integration !== undefined) filter.integration = declaration.integration;
  if (declaration.supported_features !== undefined) filter.supported_features = declaration.supported_features;
  return Object.keys(filter).length ? filter : undefined;
}

/*
 * #482: an `allowed:` entry is a value, or a `{label, value}` mapping the way a select
 * selector's options are written. A mapping with no `value:` stands for nothing.
 */
const isLabelledEntry = (each: unknown): each is { label?: unknown; value?: unknown } =>
  !!each && typeof each === 'object' && !Array.isArray(each);

/** The values an `allowed:` list stands for, each with what the dropdown shows for it. */
function allowedEntries(allowed: unknown[]): { value: unknown; label: string }[] {
  const out: { value: unknown; label: string }[] = [];
  for (const each of allowed) {
    if (!isLabelledEntry(each)) {
      out.push({ value: each, label: String(each) });
      continue;
    }
    if (!('value' in each)) continue;
    const label = each.label === undefined || each.label === null ? String(each.value) : String(each.label);
    out.push({ value: each.value, label });
  }
  return out;
}

/** Whether a declaration's `allowed:` holds a `{label, value}` entry, which a comma-separated field cannot show. */
export function hasLabelledAllowed(declaration: { allowed?: unknown }): boolean {
  return Array.isArray(declaration.allowed) && declaration.allowed.some(isLabelledEntry);
}

/*
 * A variable that can only take a handful of values is offered them, rather than a text
 * box that warns afterwards.
 */
function allowedSelector(declaration: VariableDeclaration): unknown {
  if (!Array.isArray(declaration.allowed)) return undefined;
  const entries = allowedEntries(declaration.allowed);
  if (!entries.length) return undefined;
  const options = entries.map(({ value, label }) => ({ value: String(value), label }));
  return { select: { mode: 'dropdown', options, ...(declaration.multiple === true ? { multiple: true } : {}) } };
}

/*
 * #491: a written `select:` with no options of its own - there to say `multiple: true`, say -
 * takes them from `allowed:`, keeping everything else it says. Anything else written is left
 * as it is.
 */
function writtenSelector(declaration: VariableDeclaration): unknown {
  const written = declaration.selector as Record<string, unknown> | undefined;
  if (!written || typeof written !== 'object' || !('select' in written)) return written;
  const select = written.select;
  if (select !== null && (typeof select !== 'object' || Array.isArray(select))) return written;
  if (select && Array.isArray((select as Record<string, unknown>).options)) return written;
  const fromAllowed = allowedSelector(declaration) as { select: { options: unknown[] } } | undefined;
  if (!fromAllowed) return written;
  return {
    ...written,
    select: { ...((select as Record<string, unknown> | null) ?? {}), options: fromAllowed.select.options },
  };
}

/** The selector a declaration's `type:` stands for, or undefined when it has none to offer. */
function typeSelector(declaration: VariableDeclaration): unknown {
  const { type } = declaration;
  if (type === undefined) return undefined;
  switch (type) {
    case 'entity': {
      const filter = entityFilter(declaration);
      return { entity: filter ? { filter } : {} };
    }
    case 'number': {
      const number: Record<string, unknown> = {};
      // A slider needs both ends; without them a box takes any number.
      number.mode = typeof declaration.min === 'number' && typeof declaration.max === 'number' ? 'slider' : 'box';
      for (const key of ['min', 'max', 'step'] as const) {
        if (typeof declaration[key] === 'number') number[key] = declaration[key];
      }
      if (typeof declaration.unit === 'string') number.unit_of_measurement = declaration.unit;
      return { number };
    }
    case 'boolean':
      return { boolean: {} };
    case 'icon':
      return { icon: {} };
    case 'color':
      return { ui_color: {} };
    case 'text':
      return { text: declaration.multiline === true ? { multiline: true } : {} };
    case 'select':
      // Only a list of values makes a dropdown; without one it is the text box it would have been.
      return allowedSelector(declaration);
  }
  const said = `${declaration.name}\u0000${String(type)}`;
  if (!unknownTypesSaid.has(said)) {
    unknownTypesSaid.add(said);
    warn({
      kind: 'other',
      message:
        localize('warn.unknown_type', {
          name: declaration.name,
          type: String(type),
          types: VARIABLE_TYPES.join(', '),
        }) +
        // A name of somebody's own (#472) lands here when no decluttering_types or types: has it.
        localize('warn.unknown_type_own'),
      variable: declaration.name,
    });
  }
  return undefined;
}

/**
 * The control a declared variable gets in the card editor. An explicit selector still wins
 * - the template author may want something else entirely - then what `type:` stands for,
 * then a dropdown of the `allowed:` values, then a text box. A written `select:` with no
 * options takes the `allowed:` values as its options (#491).
 */
export function declarationSelector(declaration: VariableDeclaration): unknown {
  return writtenSelector(declaration) ?? typeSelector(declaration) ?? allowedSelector(declaration) ?? { text: {} };
}

// The words `bool` reads, either way. A typed boolean holding anything else is a mistake.
const BOOLEAN_WORDS = new Set(['true', 'false', 'yes', 'no', 'on', 'off', '1', '0']);

const ICON_SHAPE = /^[a-z0-9_-]+:[a-z0-9_-]+$/i;

/** A value or a list of them, as a list. */
function asList(value: string | string[] | undefined): string[] {
  if (value === undefined) return [];
  return (Array.isArray(value) ? value : [value]).map((each) => String(each));
}

/**
 * What a value was expected to be, in words, when it does not fit its declaration's type -
 * undefined when it fits, or when there is nothing to check. A device class can only be
 * read off an entity Home Assistant knows, so without one it is not judged.
 */
function typeMismatch(declaration: VariableDeclaration, value: unknown, hass?: any): string | undefined {
  switch (declaration.type) {
    case 'entity': {
      const text = String(value);
      const shape = ENTITY_ID_SHAPE.exec(text);
      const domains = asList(declaration.domain);
      if (!shape) {
        return domains.length
          ? localize('type.entity_in', { domains: domains.join(', ') }, hass)
          : localize('type.entity', undefined, hass);
      }
      if (domains.length && !domains.includes(shape[1])) {
        return localize('type.entity_in', { domains: domains.join(', ') }, hass);
      }
      const classes = asList(declaration.device_class);
      const found = hass?.states?.[text]?.attributes?.device_class;
      if (classes.length && hass?.states?.[text] && !classes.includes(String(found))) {
        return localize('type.entity_class', { device_class: classes.join(', ') }, hass);
      }
      return undefined;
    }
    case 'number': {
      const number = typeof value === 'number' ? value : String(value).trim() === '' ? NaN : Number(value);
      const { min, max } = declaration;
      const hasMin = typeof min === 'number';
      const hasMax = typeof max === 'number';
      const expected =
        hasMin && hasMax
          ? localize('type.number_range', { min, max }, hass)
          : hasMin
            ? localize('type.number_min', { min }, hass)
            : hasMax
              ? localize('type.number_max', { max }, hass)
              : localize('type.number', undefined, hass);
      if (!Number.isFinite(number)) return expected;
      if ((hasMin && number < (min as number)) || (hasMax && number > (max as number))) return expected;
      return undefined;
    }
    case 'boolean':
      if (typeof value === 'boolean') return undefined;
      return BOOLEAN_WORDS.has(String(value).trim().toLowerCase())
        ? undefined
        : localize('type.boolean', undefined, hass);
    case 'icon':
      return ICON_SHAPE.test(String(value)) ? undefined : localize('type.icon', undefined, hass);
  }
  return undefined;
}

const PLACEHOLDER_SOURCE = '\\[\\[([^[\\]]+)\\]\\]';

/*
 * A placeholder written `[[!name]]` is a literal `[[name]]` rather than a variable: the
 * bang is dropped once every substitution is done. It is the only way to write those
 * brackets and mean them, which a template holding markdown or Jinja sometimes needs.
 */
export const ESCAPE = '!';

/*
 * The escape is the opening brackets with the bang after them, closed or not. It used to
 * need its `]]` as well, which left a lone `[[` from one place free to meet a `?]]` from
 * another and read as a placeholder between them (review 2026-10-18).
 */
const ESCAPED_SOURCE = `\\[\\[${ESCAPE}`;

/** Whether anything in this text is an escaped placeholder waiting to be unwrapped. */
export function hasEscape(text: string): boolean {
  return new RegExp(ESCAPED_SOURCE).test(text);
}

/** Every `[[!name]]` written out as the `[[name]]` it stands for. */
export function unescapePlaceholders(text: string): string {
  return text.replace(new RegExp(ESCAPED_SOURCE, 'g'), '[[');
}

// The cards that consume a template, as opposed to the ones that define it. Here rather than
// with the template code because substitution has to know them: what is handed to one of
// these is going to be substituted again, by it.
export const CONSUMER_TYPES = ['custom:decluttering-card-plus', 'custom:decluttering-card'];

/*
 * Text that came from Home Assistant rather than from the template: a friendly name, an
 * attribute, a device's model, a label. It is somebody's words and is shown as written,
 * so nothing in it may be read as code - not by this card, and not by the card it ends up
 * in. Every bracket and brace in it is wrapped in a word joiner (U+2060), a character that
 * is invisible, that no bracket ever has beside it in a template, and that does not break a
 * line. `[[` is then two brackets with something between them and is not a placeholder,
 * however the text is reshaped and whatever it is written next to: a `replace:` that takes
 * the spaces out of `[ [zz?]]`, a `join:` with nothing between the items, a device named
 * `[[zz` beside an area named `?]]`, or an author's own `[` before a name that starts with
 * one (reviews 2026-10-18 and 2026-10-25). Both sides of each bracket are marked, so neither
 * neighbour can complete it. A text with none of those characters is returned as it was.
 *
 * The joiners come off again when the build is done - see restoreHaText - except where
 * taking one off would open a language another card runs: button-card's `[[[`, Jinja's
 * `{{`, `{%` and `{#`, config-template-card's `${`. One joiner stays there, so a name of
 * `[[[ return ... ]]]` reaches button-card as a label and not as a function.
 */
export const HA_MARK = '\u2060';

const HA_MARKS = new RegExp(HA_MARK, 'g');

/** The marker set around every bracket and brace that does not already have one. */
export function markHaText(text: string): string {
  if (!/[[\]{}]/.test(text)) return text;
  // The second step checks the character before by hand: Safari before 16.4 (iOS 15) cannot
  // parse a lookbehind, and one in this file stopped the whole card loading there.
  return text
    .replace(/([[\]{}])(?!\u2060)/g, `$1${HA_MARK}`)
    .replace(/[[\]{}]/g, (bracket, at: number, all: string) =>
      all[at - 1] === HA_MARK ? bracket : `${HA_MARK}${bracket}`,
    );
}

/** Whether this text carries Home Assistant's marker, which only Home Assistant's text does. */
export function isHaMarked(text: string): boolean {
  return text.includes(HA_MARK);
}

/** The text with every marker taken out, for comparing it with what somebody wrote. */
export function stripHaMarks(text: string): string {
  return text.includes(HA_MARK) ? text.replace(HA_MARKS, '') : text;
}

/*
 * The text as it is written into the finished card: markers off, bar the one that keeps a
 * language from opening. One joiner is enough, and a run of them is left as one.
 */
export function restoreHaText(text: string): string {
  if (!text.includes(HA_MARK)) return text;
  /*
   * Written a run at a time, with the last two characters written kept beside it: asking the
   * text built so far what it ends with, a character at a time, read the whole of it again
   * for every marker - two seconds for a quarter of a megabyte of an attribute's JSON.
   */
  const parts: string[] = [];
  let prev = '';
  let beforePrev = '';
  let from = 0;
  for (let at = text.indexOf(HA_MARK); at !== -1; at = text.indexOf(HA_MARK, from)) {
    if (at > from) {
      parts.push(text.slice(from, at));
      beforePrev = at - from >= 2 ? text[at - 2] : prev;
      prev = text[at - 1];
    }
    let after = at + 1;
    while (text[after] === HA_MARK) after += 1;
    const next = text[after];
    const opens =
      prev !== HA_MARK &&
      ((next === '[' && prev === '[' && beforePrev === '[') ||
        (next === '{' && (prev === '{' || prev === '$')) ||
        (prev === '{' && (next === '%' || next === '#')));
    if (opens) {
      parts.push(HA_MARK);
      beforePrev = prev;
      prev = HA_MARK;
    }
    from = after;
  }
  parts.push(text.slice(from));
  return parts.join('');
}

export function asHaText<T>(value: T): T {
  if (typeof value === 'string') return markHaText(value) as unknown as T;
  if (Array.isArray(value)) return value.map(asHaText) as unknown as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) setKey(out, key, asHaText(entry));
    return out as T;
  }
  return value;
}

/*
 * A placeholder written `[[name?]]` is one the template can do without: when nothing gives
 * it a value, the option it stands for is dropped from the card rather than left showing
 * the brackets. It is what lets one template serve a room with four lights and a room with
 * one, without a dummy entity id standing in for the lights that are not there.
 */
export const OPTIONAL = '?';

/** Matches the optional marker at the end of a placeholder, after any transform chain. */
export const OPTIONAL_SUFFIX = `(\\${OPTIONAL})?`;

const OPTIONAL_TAIL = new RegExp(`\\${OPTIONAL}$`);

/** A placeholder with its optional marker taken off, if it had one. */
export function withoutOptional(inside: string): string {
  return inside.replace(OPTIONAL_TAIL, '');
}

/** Whether this placeholder said the card can do without it. */
export function isOptional(inside: string): boolean {
  return OPTIONAL_TAIL.test(inside);
}

/**
 * The placeholder grammar, owned here so that substitution, dependency scanning and the
 * suggestion pass cannot drift apart. Fresh and non-global, so it carries no lastIndex.
 */
export const PLACEHOLDER = new RegExp(PLACEHOLDER_SOURCE);

/*
 * Whether a placeholder found at `index` is really the inside of button-card's `[[[ ... ]]]`:
 * the grammar reads `[[[ return entity.state ]]]` as `[[ return entity.state ]]` with one
 * bracket either side. That is the card's own JavaScript, not a variable nobody set, so the
 * scans that report unset variables skip it. A real `[[name]]` written inside the JavaScript
 * has a space or a quote before it, not a bracket, so it is still reported.
 */
export function insideButtonCardJs(text: string, index: number): boolean {
  return index > 0 && text[index - 1] === '[';
}

/*
 * A placeholder can ask for its value in a different shape - `[[room|slug]]` alongside
 * `[[room]]` - which is what lets one variable serve both a name and the entity id built
 * from it. The set is deliberately closed: an unrecognised word after the bar is not a
 * transform, so nothing is substituted and the mistake is visible rather than silent.
 */
export const TRANSFORMS: Record<string, (value: string) => string> = {
  slug: (value) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, ''),
  upper: (value) => value.toUpperCase(),
  lower: (value) => value.toLowerCase(),
  title: (value) => value.replace(/\S+/g, (word) => word[0].toUpperCase() + word.slice(1).toLowerCase()),
  kebab: (value) =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, ''),
  trim: (value) => value.trim(),
  // First letter only - `title` capitalises every word, which is wrong for a sentence.
  capitalize: (value) => (value ? value[0].toUpperCase() + value.slice(1) : value),
};

/*
 * The one step that takes a mapping or a list on purpose. Every other transform shapes
 * text and refuses anything else, which leaves no way to put a mapping into a markdown
 * card even when that is exactly what is wanted - `json` is that way.
 */
export const JSON_STEP = 'json';

/*
 * `raw` gives a variable's value as it was written, before its own placeholders are filled
 * (#391): with `camera_entity: camera.[[cam_name]]`, `[[camera_entity|raw]]` is the text
 * `camera.[[cam_name]]`. That is not what `[[!camera_entity]]` does - the bang only writes
 * the brackets themselves. Every `[[` in the value is escaped on the way out, so nothing
 * fills it later and the escapes come off with the others when the build is done. It reads
 * the value itself, so like `json` it can only come first; a mapping or a list is its JSON.
 */
export const RAW_STEP = 'raw';

/** Text with every `[[` in it escaped, so it ends up written exactly as it is now. */
function escapeAll(text: string): string {
  return text.replace(/\[\[/g, `[[${ESCAPE}`);
}

/*
 * `yaml` is `json` written the way a dashboard is (#391): a mapping or a list as the YAML
 * lines it would be written as, for a markdown card or a message that shows what a value
 * worked out to. Like `json` it reads the variable's own value, so it can only come first.
 */
export const YAML_STEP = 'yaml';

/** Whether a step reads the variable's value whole and writes it out as text. */
function writesWhole(step: string | undefined): boolean {
  return step === JSON_STEP || step === YAML_STEP;
}

/*
 * `bool` turns a value into a yes or a no - `enabled: '[[link|bool]]'` switches a button
 * on when the card was given a link and off when it was not (discussion #142). Two things
 * set it apart from the text transforms: it has an answer for a variable nothing sets,
 * which is "no", and when it ends the chain of a whole value it puts a real true or false
 * there rather than the words, because a card checking `enabled` reads the word "false"
 * as switched on.
 */
export const BOOL_STEP = 'bool';

// Words that mean no, as people and Home Assistant write them. Anything else with
// something in it means yes.
const FALSE_WORDS = new Set(['', 'false', 'no', 'off', '0']);

/** Whether a value counts as a yes, read the way the `bool` step reads it. */
export function truthy(value: unknown): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0 && !Number.isNaN(value);
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value).length > 0;
  return !FALSE_WORDS.has(String(value).trim().toLowerCase());
}

/*
 * Two more yes-or-no steps (#210). `exists` asks whether Home Assistant knows the entity
 * the value names - `[[motion|exists]]` - so a template can leave out a sensor some rooms
 * do not have. `contains:text` asks whether the value has that text in it, or, for a list,
 * whether one of its items is exactly that: `[[entity|labels|split|contains:Outdoor]]`.
 * Like `bool`, both have an answer for a variable nothing sets, which is no.
 */
export const EXISTS_STEP = 'exists';
const CONTAINS_STEP = 'contains';

/*
 * Two more (#499). `is:text` asks whether the value is exactly that text - `[[mode|is:off]]`,
 * `[[mode|is:[[other]]]]` - which `if:mode=off|bool` cannot, because `bool` then reads the
 * kept "off" as a no. A list or a mapping is never exactly some text, so it is a no. `not`
 * turns a yes into a no and back: `[[mode|is:off|not]]`, `[[motion|exists|not]]`, and bare,
 * `[[link|not]]`, it is `bool` turned round. Both answer an unset variable, `is:` with no and
 * `not` with yes.
 */
const IS_STEP = 'is';
const NOT_STEP = 'not';

/*
 * `pick:field=value,out` looks an entry up by one of its fields (#429). An object selector with
 * fields saves a list of mappings - `icon_map: [{name: dog, icon: mdi:dog}, ...]` - which dotted
 * names cannot reach into, so `[[icon_map|pick:name=[[detect_type]],icon]]` finds the first entry
 * whose `name` is the detection type and gives back its `icon`, as text. No such entry, or one
 * without an `icon`, is a gap, which `default:` and `or:` fill as they fill any other. A mapping
 * of mappings is looked through the same way, its values being the entries; there `key` is the
 * entry's own key unless the entry has a field of that name. Left without `,out`, it gives the
 * whole entry, written as its JSON the way a mapping reaching a text step always is.
 */
export const PICK_STEP = 'pick';

/** What a `pick:` argument asks for: the field to match, the value it must have, the field to give. */
export function pickArgs(arg: string): { field: string; wanted: string; out?: string } | undefined {
  const equals = arg.indexOf('=');
  if (equals <= 0) return undefined;
  const field = arg.slice(0, equals).trim();
  const rest = arg.slice(equals + 1);
  // A quoted value may hold a comma (#398); unquoted, the last comma is where the field to give starts.
  const quoted = new RegExp(`^\\s*(${QUOTED_ARG})\\s*(?:,(.*))?$`, 's').exec(rest);
  let wanted: string;
  let out: string | undefined;
  if (quoted) {
    wanted = argText(quoted[1]);
    out = quoted[2];
  } else {
    const comma = rest.lastIndexOf(',');
    wanted = (comma === -1 ? rest : rest.slice(0, comma)).trim();
    out = comma === -1 ? undefined : rest.slice(comma + 1);
  }
  out = out?.trim() || undefined;
  return field ? { field, wanted: stripHaMarks(wanted), out } : undefined;
}

/** A field of one entry, read the way `pick:` reads it: own fields only, `key` the entry's own key. */
function entryField(entry: Record<string, unknown>, field: string, key: string | undefined): unknown {
  if (Object.prototype.hasOwnProperty.call(entry, field)) return entry[field];
  return field === 'key' ? key : undefined;
}

/** What `pick:` finds in a list or a mapping of mappings, or undefined when nothing matches. */
export function pickFrom(source: unknown, arg: string): unknown {
  const asked = pickArgs(arg);
  if (!asked || !source || typeof source !== 'object') return undefined;
  const entries: [string | undefined, unknown][] = Array.isArray(source)
    ? source.map((entry) => [undefined, entry])
    : Object.entries(source);
  for (const [key, entry] of entries) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const has = entryField(entry as Record<string, unknown>, asked.field, key);
    if (has === undefined || has === null || typeof has === 'object') continue;
    if (stripHaMarks(String(has)) !== asked.wanted) continue;
    // The first match answers, even when it has nothing to give: a later one is not what was asked for.
    return asked.out === undefined ? entry : entryField(entry as Record<string, unknown>, asked.out, key);
  }
  return undefined;
}

/*
 * `where:` keeps every entry of a list that matches (#563), where `pick:` gives only the first:
 * `where:level=low`, `where:level!=low`, `where:enabled` (a yes, read the way `bool` reads it)
 * and `where:!enabled` (a no, or no such field). Fields are read the way `pick:` reads them, and
 * `item` on an entry that is no mapping - an entity id in a list of them - is the entry itself.
 * What comes out is a list, so `|count` says how many and a variable holding it can be repeated.
 */
export const WHERE_STEP = 'where';

/** What a `where:` argument asks: the field, and the text it must equal or not, or a yes or a no. */
export function whereArgs(arg: string): { field: string; wanted?: string; negate: boolean } | undefined {
  const equals = arg.indexOf('=');
  if (equals === -1) {
    const bare = arg.trim();
    const negate = bare.startsWith('!');
    const field = (negate ? bare.slice(1) : bare).trim();
    return field ? { field, negate } : undefined;
  }
  const negate = equals > 0 && arg[equals - 1] === '!';
  const field = arg.slice(0, negate ? equals - 1 : equals).trim();
  if (!field) return undefined;
  return { field, wanted: stripHaMarks(argText(arg.slice(equals + 1).trim())), negate };
}

/** The entries of a list, or of a mapping of mappings, that a `where:` keeps. */
export function whereFrom(source: unknown, arg: string): unknown[] {
  const asked = whereArgs(arg);
  if (!asked || !source || typeof source !== 'object') return [];
  const entries: [string | undefined, unknown][] = Array.isArray(source)
    ? source.map((entry) => [undefined, entry])
    : Object.entries(source);
  const kept: unknown[] = [];
  for (const [key, entry] of entries) {
    const mapping = !!entry && typeof entry === 'object' && !Array.isArray(entry);
    const has = mapping
      ? entryField(entry as Record<string, unknown>, asked.field, key)
      : asked.field === 'item' && (entry === null || typeof entry !== 'object')
        ? entry
        : undefined;
    let match: boolean;
    if (asked.wanted === undefined) match = truthy(has) !== asked.negate;
    else {
      const equal =
        has !== undefined && has !== null && typeof has !== 'object' && stripHaMarks(String(has)) === asked.wanted;
      match = equal !== asked.negate;
    }
    if (match) kept.push(entry);
  }
  return kept;
}

/*
 * `|empty:name` after a `repeat:` (#563): the item template filled in, once, when the repeat
 * has no copies at all. Only read straight after a `repeat:`; the name is an item template's.
 */
export const EMPTY_STEP = 'empty';

/** The item templates `|empty:` steps name in some text, so a sweep counts them as used. */
export function emptyFallbackNames(text: string): string[] {
  const names: string[] = [];
  const pattern = new RegExp(`\\|${EMPTY_STEP}:([A-Za-z0-9_.-]+)(?=[|?\\]])`, 'g');
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) names.push(match[1]);
  return names;
}

/*
 * `|as:name` after a `repeat:` (#630): each copy is given its entry under a name of its own as
 * well as `item`, so a `repeat:` inside the copy - whose own `item` is the inner entry - cannot
 * hide the outer one. `[[name]]` is the entry, `[[name.field]]` a field of a mapping entry.
 * The value is the entry itself, not text filled in later, so it means the same at any depth.
 */
export const AS_STEP = 'as';

// The names a copy already has, which `as:` may not take over: it would hide one of them.
const LOOP_NAME_TAKEN = ['item', 'entity', 'key', 'value', 'index', 'index0', 'count', 'first', 'last', 'total'];
const LOOP_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * Why a name after `as:` cannot be used, or undefined when it can: it is empty, is not a plain
 * name (letters, digits and `_`, not starting with a digit), or is one a copy has already.
 */
export function loopNameProblem(name: string): 'empty' | 'shape' | 'taken' | undefined {
  if (!name) return 'empty';
  if (!LOOP_NAME.test(name) || name.startsWith('__')) return 'shape';
  if (LOOP_NAME_TAKEN.includes(name)) return 'taken';
  return undefined;
}

/** The names `|as:` steps give the copies of a repeat in some text, so a check counts them as set. */
export function loopNames(text: string): string[] {
  const names = new Set<string>();
  const pattern = new RegExp(`\\|${AS_STEP}:([A-Za-z0-9_]+)(?=[|?\\]])`, 'g');
  for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
    if (!loopNameProblem(match[1])) names.add(match[1]);
  }
  return [...names];
}

/*
 * `to_list` and `to_map` turn a mapping into a list and back (#429). `to_list:key=type,value=entity`
 * makes `{dog: binary_sensor.a}` into `[{type: dog, entity: binary_sensor.a}]`, one entry per key in
 * the mapping's order, so a list step or a `repeat:` can work through it. A value that is itself a
 * mapping has its fields laid into the entry instead, unless `value=` names where it goes; the key's
 * name wins over a field of the same name, since it was asked for. `to_map:key=name,value=icon` is
 * the other way round: an entry per item of a list of mappings, keyed by its `name`, holding its
 * `icon` - or, without `value=`, the rest of the entry. An item without the key is passed over, and
 * a later one with the same key wins. Either is given as a real list or mapping when it is the whole
 * value. `key` and `value` are the names when the argument leaves them out.
 */
export const TO_LIST_STEP = 'to_list';
export const TO_MAP_STEP = 'to_map';
const CONVERT_STEPS = [TO_LIST_STEP, TO_MAP_STEP];

/** What a `to_list:` or `to_map:` argument names: the key's field and the value's, when given. */
export function convertArgs(arg: string | undefined): { key: string; value?: string } {
  let key = 'key';
  let value: string | undefined;
  for (const pair of (arg ?? '').split(',')) {
    const equals = pair.indexOf('=');
    if (equals === -1) continue;
    const name = pair.slice(0, equals).trim();
    const field = argText(pair.slice(equals + 1).trim()).trim();
    if (!field) continue;
    if (name === 'key') key = field;
    else if (name === 'value') value = field;
  }
  return { key, value };
}

// A field set as an own property, so a `__proto__` key is a key and never the entry's prototype.
function setField(target: Record<string, unknown>, name: string, value: unknown): void {
  Object.defineProperty(target, name, { value, enumerable: true, writable: true, configurable: true });
}

/** A mapping as a list of entries, the way `to_list` makes one; a list is left as it is. */
export function toList(source: unknown, arg?: string): unknown[] | undefined {
  if (Array.isArray(source)) return source;
  if (!source || typeof source !== 'object') return undefined;
  const { key, value } = convertArgs(arg);
  return Object.entries(source).map(([name, held]) => {
    const entry: Record<string, unknown> = {};
    setField(entry, key, name);
    if (value === undefined && held && typeof held === 'object' && !Array.isArray(held)) {
      for (const [field, inner] of Object.entries(held)) if (field !== key) setField(entry, field, inner);
    } else if ((value ?? 'value') !== key) {
      setField(entry, value ?? 'value', held);
    }
    return entry;
  });
}

/** A list of mappings as one mapping, the way `to_map` makes one; a mapping is left as it is. */
export function toMap(source: unknown, arg?: string): Record<string, unknown> | undefined {
  if (!source || typeof source !== 'object') return undefined;
  if (!Array.isArray(source)) return source as Record<string, unknown>;
  const { key, value } = convertArgs(arg);
  const out: Record<string, unknown> = {};
  for (const item of source) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (!Object.prototype.hasOwnProperty.call(item, key)) continue;
    const name = (item as Record<string, unknown>)[key];
    if (name === undefined || name === null || typeof name === 'object') continue;
    let held: unknown;
    if (value !== undefined) {
      if (!Object.prototype.hasOwnProperty.call(item, value)) continue;
      held = (item as Record<string, unknown>)[value];
    } else {
      const rest: Record<string, unknown> = {};
      for (const [field, inner] of Object.entries(item)) if (field !== key) setField(rest, field, inner);
      held = rest;
    }
    setField(out, stripHaMarks(String(name)), held);
  }
  return out;
}

/*
 * `log` (#557) writes the value as it stands at that point in the chain to the console and
 * hands it on untouched, so `[[x|log]]` builds exactly what `[[x]]` does. It only writes while
 * the build is traced (see withLogContext). Everything that reads a chain's shape - its first
 * step, its last, whether it ends in a number - reads it as though the `log` steps were not there.
 */
export const LOG_STEP = 'log';

/** Whether a step is a `log`, bare or with its label and level. */
export function isLogStep(step: string | undefined): boolean {
  return step === LOG_STEP || (!!step && step.startsWith(`${LOG_STEP}:`));
}

/** The chain with its `log` steps taken out: the chain whose shape decides what a build makes. */
export function withoutLogSteps<T extends string | undefined>(chain: T): T {
  if (!chain || !chain.includes(LOG_STEP)) return chain;
  return chain
    .split('|')
    .filter((step) => !isLogStep(step))
    .join('|') as T;
}

/** The first step of a chain that is not a `log`, or the empty string when there is none. */
export function firstStep(chain: string | undefined): string {
  if (!chain) return '';
  for (const step of chain.split('|')) if (!isLogStep(step)) return step;
  return '';
}

/** Whether a chain is nothing but `log` steps, so the value goes in as it would with no chain at all. */
export function onlyLogSteps(chain: string | undefined): boolean {
  return !!chain && chain.split('|').every(isLogStep);
}

/*
 * `merge:other` (#454) joins another variable onto this one: two lists one after the other, or two
 * mappings key by key, the other's value winning where both have a key. Only the top level is
 * merged - a key both hold as a mapping takes the other's whole. Anything else is no merge: an
 * unset other leaves the value as it was, an unset value gives the other, and a list with a
 * mapping gives nothing.
 */
export const MERGE_STEP = 'merge';

/** Two lists end to end, or two mappings with the second's keys over the first's. */
export function mergeValues(first: unknown, second: unknown): unknown[] | Record<string, unknown> | undefined {
  const gap = (value: unknown) => value === undefined || value === null || value === '';
  const shaped = (value: unknown) => !!value && typeof value === 'object';
  if (gap(second)) return shaped(first) ? (first as unknown[] | Record<string, unknown>) : undefined;
  if (gap(first)) return shaped(second) ? (second as unknown[] | Record<string, unknown>) : undefined;
  if (Array.isArray(first) && Array.isArray(second)) return [...first, ...second];
  if (!shaped(first) || !shaped(second) || Array.isArray(first) || Array.isArray(second)) return undefined;
  const out: Record<string, unknown> = {};
  for (const source of [first, second] as Record<string, unknown>[]) {
    for (const [key, value] of Object.entries(source)) setField(out, key, value);
  }
  return out;
}

/** Whether a step is `to_list` or `to_map`, bare or with its argument. */
function isConvertStep(step: string): boolean {
  return CONVERT_STEPS.includes(stepName(step));
}

/*
 * `if_exists` (#313) keeps an entity id only while Home Assistant knows the entity, and is a
 * gap otherwise - so `[[sensor|if_exists?]]` drops out and `[[sensor|if_exists|default:none]]`
 * stands in, without a second variable holding `[[sensor|exists]]` for an `if:` to read.
 */
export const IF_EXISTS_STEP = 'if_exists';

/*
 * The same pair for what is installed (#397), so a template shared with somebody else can
 * fall back on what everybody has: `integration_exists` and `if_integration_exists` read the
 * value as an integration's domain, `card_exists` and `if_card_exists` as a custom card's
 * type (`custom:` or not), `icon_exists` and `if_icon_exists` as an icon, of which only the
 * set before the colon is checked - see installed.ts.
 */
const INSTALLED_CHECKS: Record<string, (value: string, hass: any) => boolean | undefined> = {
  integration_exists: integrationExists,
  card_exists: (value) => cardExists(value),
  icon_exists: (value) => iconExists(value),
};
const INSTALLED_STEPS = Object.keys(INSTALLED_CHECKS);
const IF_INSTALLED_STEPS = INSTALLED_STEPS.map((step) => `if_${step}`);

/** Whether a step keeps the value only while it names something there, and is a gap otherwise. */
export function isIfExistsStep(step: string): boolean {
  return step === IF_EXISTS_STEP || IF_INSTALLED_STEPS.includes(step);
}

/** Whether a step asks what is installed, whose answer can change after the card has built. */
export function asksInstalled(step: string): boolean {
  return INSTALLED_STEPS.includes(step) || IF_INSTALLED_STEPS.includes(step);
}

/** Whether a step answers yes or no. */
function isYesNoStep(step: string): boolean {
  return (
    step === BOOL_STEP ||
    step === NOT_STEP ||
    step === EXISTS_STEP ||
    INSTALLED_STEPS.includes(step) ||
    stepName(step) === CONTAINS_STEP ||
    stepName(step) === IS_STEP
  );
}

/** Whether a chain ends in a yes or a no, so a whole value should become a real true or false. */
export function yieldsBoolean(chain: string | undefined): boolean {
  chain = withoutLogSteps(chain);
  if (!chain) return false;
  const last = chain.split('|').pop() as string;
  // A function's true or false goes in bare too (#307); its other answers are text.
  return isYesNoStep(last) || isFunctionStep(last);
}

/** Whether a step has an answer for a variable nothing sets. */
export function answersUnset(step: string): boolean {
  // `count` has an answer too: nothing is none of anything.
  return isFallback(step) || isYesNoStep(step) || step === COUNT_STEP;
}

/** Whether Home Assistant knows this entity, or undefined when there is no Home Assistant to ask. */
function entityExists(entityId: string, hass: any): boolean | undefined {
  if (!hass?.states) return undefined;
  const id = entityId.trim();
  return (
    Object.prototype.hasOwnProperty.call(hass.states, id) ||
    (!!hass.entities && Object.prototype.hasOwnProperty.call(hass.entities, id))
  );
}

/*
 * Arithmetic: `[[index|sub:1|mul:12|add:4]]%` places the nth picture-elements
 * icon without a helper entity or a Jinja template for each. The number comes after the
 * colon and is written as one; `round` rounds to a whole number, `round:2` to two places,
 * and `pad:3` writes a whole number zero-padded to three digits. A value that is not a
 * number is left exactly as it was - a visible clue rather than a silent zero - and the
 * console says why, once.
 */
const ARITHMETIC: Record<string, (value: number, by: number) => number | undefined> = {
  add: (value, by) => value + by,
  sub: (value, by) => value - by,
  mul: (value, by) => value * by,
  // Nothing divides by zero; the value is left as it was, the same as for a bad argument.
  div: (value, by) => (by === 0 ? undefined : value / by),
  mod: (value, by) => (by === 0 ? undefined : value % by),
};

const ROUND_STEP = 'round';
const PAD_STEP = 'pad';

// Arithmetic steps that can also be written bare, with no argument.
const NUMBER_BARE_STEPS = [ROUND_STEP];

// Steps that take an argument after a colon and are worked out here rather than in PARAM_TRANSFORMS.
const NUMBER_PARAM_STEPS = [...Object.keys(ARITHMETIC), ROUND_STEP, PAD_STEP];

/*
 * Lists. `join` writes a list as text, `split` makes one out of text, `first`,
 * `last` and `count` read one. A list variable is read as itself; text is read as a
 * comma-separated list - which is what `[[entity|labels]]` gives - so `|first` and `|count`
 * work on either. A step that shapes text, put after `split`, shapes each item:
 * `[[rooms|split|slug|join:,]]`.
 */
const JOIN_STEP = 'join';
const SPLIT_STEP = 'split';
const FIRST_STEP = 'first';
const LAST_STEP = 'last';
const COUNT_STEP = 'count';

const LIST_BARE_STEPS = [JOIN_STEP, SPLIT_STEP, FIRST_STEP, LAST_STEP, COUNT_STEP];

// `repeat:...|flat` puts a copy that came out as a list into the outer list item by item,
// so a repeat inside a repeat gives one list rather than a list of lists (#311). It is only
// read straight after a `repeat:`.
export const FLAT_STEP = 'flat';

/*
 * Which way a `repeat:` reads a mapping (#429). Left to itself it reads one with any of a registry
 * source's keys - `area`, `domain` - as a source, and any other mapping entry by entry. Written
 * after the `repeat:`, `|entries` always goes entry by entry and `|registry` always asks Home
 * Assistant, so a mapping of yours whose keys happen to be `area` and `name` means what it says.
 */
export const ENTRIES_STEP = 'entries';
export const REGISTRY_STEP = 'registry';
/** The steps that may follow a `repeat:` other than its conditions. */
export const AFTER_REPEAT_STEPS = [FLAT_STEP, ENTRIES_STEP, REGISTRY_STEP];

// The two that also take an argument: the separator.
const LIST_PARAM_STEPS = [JOIN_STEP, SPLIT_STEP];

const DEFAULT_JOIN = ', ';
const DEFAULT_SPLIT = ',';

/** Whether a step reads or makes a list, written bare or with its separator. */
function isListStep(step: string): boolean {
  const colon = step.indexOf(':');
  return colon === -1 ? LIST_BARE_STEPS.includes(step) : LIST_PARAM_STEPS.includes(step.slice(0, colon));
}

/** Text read as a list: split on the separator, each item trimmed, the empty ones left out. */
function splitText(text: string, separator: string): string[] {
  return text
    .split(separator || DEFAULT_SPLIT)
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

/** One item of a list as text - a mapping as its JSON, a gap as nothing. */
function itemText(item: unknown): string {
  if (item === undefined || item === null) return '';
  return typeof item === 'object' ? JSON.stringify(item) : String(item);
}

/** Whether a chain starting with this step takes a mapping or a list whole, rather than as text. */
export function takesStructure(step: string, value: unknown): boolean {
  // A `log` (#557) takes nothing itself: callers hand the first step that is not one (firstStep).
  if (isLogStep(step)) return false;
  if (writesWhole(step) || step === RAW_STEP || step === BOOL_STEP || step === NOT_STEP) return true;
  // A list or a mapping is read whole, so `is:` can say it is no text rather than match its JSON.
  if (stepName(step) === IS_STEP) return !!value && typeof value === 'object';
  // A list is asked whether it holds the item, a mapping whether it has the key.
  if (stepName(step) === CONTAINS_STEP) return !!value && typeof value === 'object';
  // A list or a mapping is looked through for the entry `pick:` asks for (#429).
  if (stepName(step) === PICK_STEP) return !!value && typeof value === 'object';
  // A list or a mapping of mappings is looked through for every entry `where:` keeps (#563).
  if (stepName(step) === WHERE_STEP) return !!value && typeof value === 'object';
  // A mapping becomes a list, or a list a mapping (#429).
  if (isConvertStep(step)) return !!value && typeof value === 'object';
  // A template used as a step is handed a list or a mapping as it is (#548).
  if (isFunctionStep(step)) return true;
  // Two lists or two mappings are joined (#454); an unset value takes the other's whole.
  if (stepName(step) === MERGE_STEP) return true;
  // The [r, g, b] list a color_rgb selector gives is a colour to the colour steps (#508).
  if (isColourStep(step)) return Array.isArray(value) && parseColour(JSON.stringify(value)) !== undefined;
  // A mapping has a size, and nothing else a list step reads.
  return Array.isArray(value) ? isListStep(step) : step === COUNT_STEP;
}

// The steps whose answer is a number, so a whole value they end goes in as a real one.
const NUMBER_RESULTS = new Set([...Object.keys(ARITHMETIC), ROUND_STEP, COUNT_STEP, 'find', 'age']);

// How a number is written, generously: what people type, and what a sensor reports.
const NUMBER_TEXT = /^\s*[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?\s*$/i;

// How a number is written in JSON, which is all that may go into the card's config bare.
const JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][-+]?\d+)?$/;

/** The number a piece of text writes, or undefined when it writes something else. */
function asNumber(text: string): number | undefined {
  if (!NUMBER_TEXT.test(text)) return undefined;
  const value = Number(text);
  return Number.isFinite(value) ? value : undefined;
}

/*
 * A sum written out the way a person would: 0.1 + 0.2 is 0.3, not 0.30000000000000004 -
 * fifteen significant digits is past anything a dashboard positions or shows - and minus
 * zero is zero.
 */
function numberText(value: number): string {
  const tidy = Number(value.toPrecision(15));
  return String(Object.is(tidy, -0) ? 0 : tidy);
}

// Each complaint once per page: a dashboard of copies would otherwise say it once a copy.
// The value is part of what is remembered, and a card that rebuilds on a sensor hands in a new
// one each time, so past this many the list starts over rather than growing for as long as
// the page is open.
const MAX_WARNED_ABOUT = 500;
const warnedAbout = new Set<string>();

/*
 * Where a step's warning is noted besides the console (#584): a traced build hands in its
 * trace's warnings, so `debug: report` lists what a step refused. A nested build with no trace
 * of its own keeps the one around it. Set for the length of a build, the way withLogContext is.
 * The console is told as it always was - a card's first build is often a quiet one, made while
 * the dashboard's library loads, and a refused step leaves nothing that would build it again.
 */
let stepWarnings: string[] | undefined;

/** Where the build in hand notes its steps' warnings, or undefined when nowhere. */
export function activeStepWarnings(): string[] | undefined {
  return stepWarnings;
}

/** Runs a build with its steps' warnings noted here, putting back what was there before. */
export function withStepWarnings<T>(warnings: string[] | undefined, run: () => T): T {
  if (warnings === stepWarnings) return run();
  const before = stepWarnings;
  stepWarnings = warnings;
  try {
    return run();
  } finally {
    stepWarnings = before;
  }
}

function warnOnce(key: string, step: string, value: string, hass?: any): void {
  // Shown cut short past a few lines: a message is read, not a megabyte of text.
  const shown = value.length > 300 ? `${value.slice(0, 300)}\u2026` : value;
  const message = localize(key, { step, value: shown }, hass);
  // Every traced build notes it, even when the console has heard it already this page.
  if (stepWarnings && !stepWarnings.includes(message)) stepWarnings.push(message);
  // Told apart by the start of the value: a megabyte of text is not worth keeping to compare.
  const id = `${key}|${step}|${value.length > 200 ? value.slice(0, 200) : value}`;
  if (warnedAbout.has(id)) return;
  if (warnedAbout.size >= MAX_WARNED_ABOUT) warnedAbout.clear();
  warnedAbout.add(id);
  warn({ kind: 'refused', message, step });
}

/** Rounded to so many places, written with exactly that many - `round:2` of 2.5 is 2.50. */
function rounded(value: number, places: number): string {
  if (!places) return numberText(Math.round(value));
  // Shifted by the exponent rather than multiplied, so 1.005 rounds to 1.01 as written.
  const shifted = Math.round(Number(`${value}e${places}`));
  const back = Number(`${shifted}e-${places}`);
  return (Number.isFinite(back) ? back : value).toFixed(places);
}

/**
 * One arithmetic step applied, or undefined when the step is not one. A value or argument
 * it cannot use leaves the value exactly as it was, and says so in the console.
 */
function numberStep(step: string, text: string, hass?: any): string | undefined {
  const colon = step.indexOf(':');
  const name = colon === -1 ? step : step.slice(0, colon);
  if (!NUMBER_PARAM_STEPS.includes(name) || (colon === -1 && !NUMBER_BARE_STEPS.includes(name))) return undefined;
  const arg = colon === -1 ? undefined : step.slice(colon + 1);

  if (name === PAD_STEP) {
    const width = Number(arg);
    if (!Number.isInteger(width) || width < 1 || width > 64) {
      warnOnce('warn.bad_number_argument', step, text, hass);
      return text;
    }
    const whole = text.trim();
    if (!/^[-+]?\d+$/.test(whole)) {
      warnOnce('warn.not_a_whole_number', step, text, hass);
      return text;
    }
    const sign = whole.startsWith('-') ? '-' : '';
    const digits = whole.replace(/^[-+]/, '');
    return sign + digits.padStart(width - sign.length, '0');
  }

  const value = asNumber(text);
  if (value === undefined) {
    warnOnce('warn.not_a_number', step, text, hass);
    return text;
  }

  if (name === ROUND_STEP) {
    const places = arg === undefined ? 0 : Number(arg);
    if (!Number.isInteger(places) || places < 0 || places > 15) {
      warnOnce('warn.bad_number_argument', step, text, hass);
      return text;
    }
    return rounded(value, places);
  }

  const by = arg === undefined ? undefined : asNumber(arg);
  const result = by === undefined ? undefined : ARITHMETIC[name](value, by);
  if (result === undefined || !Number.isFinite(result)) {
    warnOnce('warn.bad_number_argument', step, text, hass);
    return text;
  }
  return numberText(result);
}

/** Whether a step is one of the arithmetic ones, written bare or with its argument. */
function isNumberStep(step: string): boolean {
  const colon = step.indexOf(':');
  return colon === -1 ? NUMBER_BARE_STEPS.includes(step) : NUMBER_PARAM_STEPS.includes(step.slice(0, colon));
}

/*
 * The language and number formatting the viewer has chosen, as Home Assistant carries them
 * on hass.locale. Home Assistant lets the number format differ from the language - a German
 * speaker reading English numbers - and the steps here follow that choice the way its own
 * cards do.
 */
function languageOf(hass: any): string {
  return String(hass?.locale?.language ?? hass?.language ?? 'en');
}

function numberLocaleOf(hass: any): string | string[] | undefined {
  switch (hass?.locale?.number_format) {
    case 'comma_decimal':
      return 'en';
    case 'decimal_comma':
      return 'de';
    case 'space_comma':
      return 'fr';
    case 'quote_decimal':
      return 'de-CH';
    case 'system':
      // The browser's own: no locale named at all.
      return [];
    case 'none':
      return undefined;
    default:
      return languageOf(hass);
  }
}

/*
 * Dates and times (idea 38). `relative` says how long ago, `format:` writes to a pattern,
 * `age` and `age:unit` give a number the number steps can go on with. The moment is read
 * from an ISO string or an epoch; anything else is left as it was, and the console says why
 * once, as a number step does with a word.
 */
const RELATIVE_STEP = 'relative';
const FORMAT_STEP = 'format';
const AGE_STEP = 'age';

const DATE_BARE_STEPS = [RELATIVE_STEP, AGE_STEP];
const DATE_PARAM_STEPS = [FORMAT_STEP, AGE_STEP];

function isDateStep(step: string): boolean {
  const colon = step.indexOf(':');
  return colon === -1 ? DATE_BARE_STEPS.includes(step) : DATE_PARAM_STEPS.includes(step.slice(0, colon));
}

function dateStep(step: string, text: string, hass?: any): string | undefined {
  if (!isDateStep(step)) return undefined;
  const colon = step.indexOf(':');
  const name = colon === -1 ? step : step.slice(0, colon);
  const arg = colon === -1 ? undefined : step.slice(colon + 1);
  const date = parseDate(text);
  if (!date) {
    warnOnce('warn.not_a_date', step, text, hass);
    return text;
  }
  const now = new Date();
  if (name === RELATIVE_STEP) return relative(date, now, languageOf(hass));
  if (name === FORMAT_STEP) {
    if (!arg) {
      warnOnce('warn.bad_date_argument', step, text, hass);
      return text;
    }
    return formatDate(date, arg, languageOf(hass));
  }
  const since = age(date, now, arg ?? 'seconds');
  if (since === undefined) {
    warnOnce('warn.bad_date_argument', step, `${text} (${AGE_UNITS.join(', ')})`, hass);
    return text;
  }
  return numberText(since);
}

/*
 * Words and numbers in the viewer's language (idea 40). `plural:light,lights` picks a form
 * by the number before it, with the browser's plural rules - languages with more forms list
 * more words. `format_number` writes a number with the viewer's separators, `format_number:1`
 * to one decimal, `format_number:currency=GBP` as money.
 */
const PLURAL_STEP = 'plural';
const FORMAT_NUMBER_STEP = 'format_number';

const PLURAL_CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other'];

function isLocaleStep(step: string): boolean {
  const colon = step.indexOf(':');
  const name = colon === -1 ? step : step.slice(0, colon);
  return name === FORMAT_NUMBER_STEP || (colon !== -1 && name === PLURAL_STEP);
}

function localeStep(step: string, text: string, hass?: any): string | undefined {
  if (!isLocaleStep(step)) return undefined;
  const colon = step.indexOf(':');
  const name = colon === -1 ? step : step.slice(0, colon);
  const arg = colon === -1 ? '' : step.slice(colon + 1);
  const value = asNumber(text);
  if (value === undefined) {
    warnOnce('warn.not_a_number', step, text, hass);
    return text;
  }
  if (name === PLURAL_STEP) {
    const forms = arg.split(',').map((form) => form.trim());
    if (forms.length < 2) {
      warnOnce('warn.bad_plural_argument', step, text, hass);
      return text;
    }
    let category = 'other';
    let categories = ['one', 'other'];
    try {
      const rules = new Intl.PluralRules(languageOf(hass));
      category = rules.select(value);
      categories = rules.resolvedOptions().pluralCategories;
    } catch {
      category = value === 1 ? 'one' : 'other';
    }
    // Two forms are singular and plural. More follow the language's own categories in the
    // usual order - Polish is one, few, many, other - so `plural:światło,światła,świateł`
    // reads 1, 3 and 5 right; a category past the last form takes the last.
    if (forms.length === 2) return category === 'one' ? forms[0] : forms[1];
    const own = PLURAL_CATEGORIES.filter((each) => categories.includes(each));
    const at = Math.min(own.indexOf(category), forms.length - 1);
    return forms[at < 0 ? forms.length - 1 : at];
  }
  const locale = numberLocaleOf(hass);
  const options: Intl.NumberFormatOptions = {};
  if (/^\d+$/.test(arg)) {
    options.minimumFractionDigits = Number(arg);
    options.maximumFractionDigits = Number(arg);
  } else if (arg.startsWith('currency=')) {
    options.style = 'currency';
    options.currency = arg.slice('currency='.length).toUpperCase();
  } else if (arg) {
    warnOnce('warn.bad_step_argument', step, text, hass);
    return text;
  }
  if (locale === undefined) options.useGrouping = false;
  try {
    return new Intl.NumberFormat(locale ?? 'en', options).format(value);
  } catch {
    warnOnce('warn.bad_step_argument', step, text, hass);
    return text;
  }
}

/*
 * Colours (idea 41). `lighten:20`, `darken:20`, `alpha:0.12`, `mix:#ff9800,50` and
 * `contrast` derive from one colour; a value that is not a colour is left as it was with a
 * word in the console. A theme colour - `var(--x)`, or a bare `--x` read as one (#518) - has no
 * value until the page paints, so those four write CSS color-mix() for the browser to work out,
 * and the steps that need the value itself pass it through as a var().
 *
 * Each also reads the [r, g, b] list a color_rgb selector gives (#508), and three write a colour
 * out as it is: `to_hex` as hex (alpha kept as #rrggbbaa), `to_rgb` as that list again - a real
 * list as a whole value, so it can be another selector's default: - and `color_name` as its CSS
 * name when it is exactly one, else as hex.
 */
const CONTRAST_STEP = 'contrast';
export const TO_HEX_STEP = 'to_hex';
export const TO_RGB_STEP = 'to_rgb';
export const COLOR_NAME_STEP = 'color_name';
const COLOUR_BARE_STEPS = [CONTRAST_STEP, TO_HEX_STEP, TO_RGB_STEP, COLOR_NAME_STEP];
const COLOUR_PARAM_STEPS = ['lighten', 'darken', 'alpha', 'mix'];

function isColourStep(step: string): boolean {
  const colon = step.indexOf(':');
  return colon === -1 ? COLOUR_BARE_STEPS.includes(step) : COLOUR_PARAM_STEPS.includes(step.slice(0, colon));
}

/** The colour a colour step reads from the text, or undefined - with a word in the console - when there is none. */
function colourFor(step: string, text: string, hass?: any): ReturnType<typeof parseColour> {
  if (liveColour(text) !== undefined) {
    warnOnce('warn.colour_from_theme', step, text, hass);
    return undefined;
  }
  const colour = parseColour(text);
  if (!colour) warnOnce('warn.not_a_colour', step, text, hass);
  return colour;
}

/** What `to_rgb` makes of one value: the [r, g, b] list, or the value as it was when it is no colour. */
function rgbListFor(text: string, hass?: any): unknown {
  const colour = colourFor(TO_RGB_STEP, text, hass);
  return colour ? toRgbList(colour) : (liveColour(text) ?? text);
}

/** The percentage `lighten:`, `darken:` and `mix:` read, or undefined when it is no number. */
function stepPercent(text: string): number | undefined {
  // An argument left empty is no number: Number('') is 0.
  const percent = Number(text);
  return text.trim() && Number.isFinite(percent) ? percent : undefined;
}

/** The alpha `alpha:` reads, 0 to 1, or undefined. */
function stepAlpha(text: string): number | undefined {
  // An argument left empty is no number: Number('') is 0, which made the colour invisible.
  const alpha = Number(text);
  return text.trim() && Number.isFinite(alpha) && alpha >= 0 && alpha <= 1 ? alpha : undefined;
}

/*
 * A colour step on a theme colour (#518), already written as CSS: lighten and darken mix towards
 * white and black, alpha towards transparent, and mix towards the other colour, which may be a
 * theme colour too - each as color-mix(), so `lighten:20` is 20% white, as it is for a hex. The
 * steps that need the value itself, and a step whose argument cannot be read, pass it through.
 */
function themeColourStep(step: string, name: string, arg: string, text: string, live: string, hass?: any): string {
  if (name === 'alpha') {
    const alpha = stepAlpha(arg);
    if (alpha !== undefined) return alphaCss(live, alpha);
    warnOnce('warn.bad_step_argument', step, text, hass);
    return live;
  }
  if (name === 'mix') {
    const comma = arg.lastIndexOf(',');
    const otherText = comma === -1 ? arg : arg.slice(0, comma);
    const percent = comma === -1 ? 50 : stepPercent(arg.slice(comma + 1));
    const parsed = parseColour(otherText);
    const other = liveColour(otherText) ?? (parsed && toHexWithAlpha(parsed));
    if (other && percent !== undefined) return mixCss(live, other, percent);
    warnOnce('warn.not_a_colour', step, text, hass);
    return live;
  }
  if (name === 'lighten' || name === 'darken') {
    const percent = stepPercent(arg);
    if (percent !== undefined) return mixCss(live, name === 'lighten' ? 'white' : 'black', percent);
    warnOnce('warn.bad_step_argument', step, text, hass);
    return live;
  }
  warnOnce('warn.colour_from_theme', step, text, hass);
  return live;
}

function colourStep(step: string, text: string, hass?: any): string | undefined {
  if (!isColourStep(step)) return undefined;
  const colon = step.indexOf(':');
  const name = colon === -1 ? step : step.slice(0, colon);
  const arg = colon === -1 ? '' : step.slice(colon + 1);
  const live = liveColour(text);
  if (live !== undefined) return themeColourStep(step, name, arg, text, live, hass);
  const colour = colourFor(step, text, hass);
  if (!colour) return text;
  if (name === CONTRAST_STEP) return contrast(colour);
  if (name === TO_HEX_STEP) return toHexWithAlpha(colour);
  if (name === COLOR_NAME_STEP) return colourName(colour) ?? toHexWithAlpha(colour);
  if (name === TO_RGB_STEP) return JSON.stringify(toRgbList(colour));
  if (name === 'alpha') {
    const alpha = stepAlpha(arg);
    if (alpha === undefined) {
      warnOnce('warn.bad_step_argument', step, text, hass);
      return text;
    }
    return toRgba(colour, alpha);
  }
  if (name === 'mix') {
    // The whole argument first: `rgb(0,0,255)` and `[0,0,255]` have commas of their own.
    const whole = parseColour(arg);
    const comma = whole ? -1 : arg.lastIndexOf(',');
    const otherText = comma === -1 ? arg : arg.slice(0, comma);
    const other = whole ?? parseColour(otherText);
    const percent = stepPercent(comma === -1 ? '50' : arg.slice(comma + 1));
    // A theme colour to mix with (#518) leaves the blend to the browser.
    const otherLive = other ? undefined : liveColour(otherText);
    if (otherLive && percent !== undefined) return mixCss(toHexWithAlpha(colour), otherLive, percent);
    if (!other || percent === undefined) {
      warnOnce('warn.not_a_colour', step, text, hass);
      return text;
    }
    // Alpha kept (as #rrggbbaa) when either colour had one; a solid colour is #rrggbb as before.
    return toHexWithAlpha(mix(colour, other, percent));
  }
  const percent = stepPercent(arg);
  if (percent === undefined) {
    warnOnce('warn.bad_step_argument', step, text, hass);
    return text;
  }
  return toHexWithAlpha(name === 'lighten' ? lighten(colour, percent) : darken(colour, percent));
}

// Every new step, for the grammar and the lint: written bare, and written with an argument.
const EXTRA_BARE_STEPS = [...DATE_BARE_STEPS, FORMAT_NUMBER_STEP, ...COLOUR_BARE_STEPS];
const EXTRA_PARAM_STEPS = [...DATE_PARAM_STEPS, PLURAL_STEP, FORMAT_NUMBER_STEP, ...COLOUR_PARAM_STEPS];

/** The name a step goes by, without its argument. */
export function stepName(step: string): string {
  const colon = step.indexOf(':');
  return colon === -1 ? step : step.slice(0, colon);
}

/*
 * Whether a chain ends in a number, so a whole value it shapes goes in as a real one - the
 * way `bool` puts a real true or false there - rather than as text a card reading a number
 * would trip over. The last step that does something to the value decides: a `default:`
 * after it only stands in when there was nothing, and the text it gives is checked anyway.
 */
export function yieldsNumber(chain: string | undefined): boolean {
  chain = withoutLogSteps(chain);
  if (!chain) return false;
  const doing = chain.split('|').filter((step) => !isFallback(step) && !isCondition(step));
  const last = doing[doing.length - 1];
  // A function's number goes in as one (#307), checked against JSON's way of writing it.
  return last !== undefined && (NUMBER_RESULTS.has(stepName(last)) || isFunctionStep(last));
}

/*
 * Whether a chain ends in a list - `split`, and anything after it that shapes each item -
 * so a whole value it shapes goes in as a real list rather than its text.
 */
export function yieldsList(chain: string | undefined): boolean {
  chain = withoutLogSteps(chain);
  if (!chain) return false;
  let list = false;
  for (const step of chain.split('|')) {
    if (isFallback(step) || isCondition(step)) continue;
    if (
      stepName(step) === SPLIT_STEP ||
      stepName(step) === TO_LIST_STEP ||
      stepName(step) === WHERE_STEP ||
      stepName(step) === MERGE_STEP ||
      step === TO_RGB_STEP
    )
      list = true;
    else if (
      isListStep(step) ||
      isYesNoStep(step) ||
      writesWhole(step) ||
      step === RAW_STEP ||
      stepName(step) === PICK_STEP ||
      stepName(step) === TO_MAP_STEP
    )
      list = false;
  }
  return list;
}

/**
 * Whether a chain ends in a `to_map` (#429) or a `merge:` (#454), so a whole value it makes goes in
 * as a real mapping.
 */
export function yieldsMapping(chain: string | undefined): boolean {
  chain = withoutLogSteps(chain);
  if (!chain) return false;
  const doing = chain.split('|').filter((step) => !isFallback(step) && !isCondition(step));
  const last = doing[doing.length - 1];
  return last !== undefined && (stepName(last) === TO_MAP_STEP || stepName(last) === MERGE_STEP);
}

/** Whether a shaped value can go into the card's JSON as a bare number. */
export function isJsonNumber(text: string): boolean {
  return JSON_NUMBER.test(text);
}

/*
 * `slot` (idea 35): puts a list-valued variable into the list it sits in, entry for entry,
 * so a template can leave a place for cards a card supplies. Settled by the structural
 * expansion in deep-replace.ts rather than by a transform, like `with:` and `repeat:`.
 */
export const SLOT_STEP = 'slot';

const TRANSFORM_NAMES = [
  ...Object.keys(TRANSFORMS),
  JSON_STEP,
  RAW_STEP,
  YAML_STEP,
  SLOT_STEP,
  BOOL_STEP,
  NOT_STEP,
  IF_EXISTS_STEP,
  EXISTS_STEP,
  ...IF_INSTALLED_STEPS,
  ...INSTALLED_STEPS,
  ...NUMBER_BARE_STEPS,
  ...LIST_BARE_STEPS,
  FLAT_STEP,
  ENTRIES_STEP,
  REGISTRY_STEP,
  ...CONVERT_STEPS,
  ...EXTRA_BARE_STEPS,
  LOG_STEP,
].join('|');

/*
 * Some of what a template wants is not in the card's config at all - it is in Home
 * Assistant. Wanting a tile's name to default to the entity's own name is the single
 * most asked-for thing this card does not do, and it does not need a template engine:
 * it is the same "give me this value in a different shape" the transforms already are,
 * with the shape coming from the registry.
 *
 * The entity's state is the one exception, and a narrow one. Substitution builds the card's
 * config once, so resolving state for any entity would mean rebuilding the whole card on
 * every state change. `state` only answers for an entity the card lists in `rebuild_on:` -
 * the card watches exactly those and builds again when one of them changes - and for any
 * other entity it has nothing to give. Everything else here comes from the registry and
 * changes about as often as the dashboard does.
 */
export const RESOLVERS: Record<string, (entityId: string, hass: any) => string | undefined> = {
  state: (entityId, hass) => (stateAllowed(hass, entityId) ? hass?.states?.[entityId]?.state : undefined),
  // When the state last changed, and when it or an attribute last did (idea 38): read under
  // the same rebuild_on rule as the state, and made for `|relative`, `|format:` and `|age`.
  last_changed: (entityId, hass) => (stateAllowed(hass, entityId) ? hass?.states?.[entityId]?.last_changed : undefined),
  last_updated: (entityId, hass) => (stateAllowed(hass, entityId) ? hass?.states?.[entityId]?.last_updated : undefined),
  friendly_name: (entityId, hass) => {
    const entity = hass?.entities?.[entityId];
    return hass?.states?.[entityId]?.attributes?.friendly_name ?? entity?.name ?? entity?.original_name;
  },
  // The registry resolvers read one lookup table, built once per registry (idea 11).
  area: (entityId, hass) => areaOf(entityId, hass)?.name,
  device: (entityId, hass) => {
    const device = deviceOf(entityId, hass);
    return device?.name_by_user ?? device?.name;
  },
  floor: (entityId, hass) => floorOf(entityId, hass)?.name,
  // The ids underneath the names. A name is for showing; an id is for building another
  // entity id out of - `binary_sensor.[[entity|area_id]]_motion` - which is the other half
  // of what people template with.
  area_id: (entityId, hass) => areaOf(entityId, hass)?.area_id,
  device_id: (entityId, hass) => hass?.entities?.[entityId]?.device_id,
  // The two halves of the entity id itself, no registry needed. A value not shaped like
  // an entity id has no halves to give, so the placeholder stays visible.
  domain: (entityId) => ENTITY_ID_SHAPE.exec(entityId)?.[1],
  object_id: (entityId) => ENTITY_ID_SHAPE.exec(entityId)?.[2],
  // The names of the labels the entity carries, joined for showing. A label the registry
  // does not name keeps its id - a visible stand-in beats a silent hole in the list.
  labels: (entityId, hass) => {
    // The entity's own labels, as before - not its device's, which `labelsOf` in a repeat
    // counts for matching; a label on the device is not something the entity shows.
    const ids: string[] = hass?.entities?.[entityId]?.labels ?? [];
    if (!ids.length) return undefined;
    return ids.map((id) => labelName(hass, id)).join(', ');
  },
  /*
   * The icon the entity shows: the one set on it in the registry, else the one its state
   * carries. An entity with neither shows its domain's icon, which is not something to
   * write in - so it gives the empty string, and `|default:mdi:help` can stand in. One
   * Home Assistant does not know at all gives nothing, like every resolver here.
   */
  icon: (entityId, hass) => {
    const entity = hass?.entities?.[entityId];
    const state = hass?.states?.[entityId];
    if (!entity && !state) return undefined;
    return entity?.icon || state?.attributes?.icon || '';
  },
  // What the entity's device says about itself.
  manufacturer: (entityId, hass) => deviceOf(entityId, hass)?.manufacturer,
  model: (entityId, hass) => deviceOf(entityId, hass)?.model,
  // An area or floor with no icon chosen is still there, so it gives the empty string
  // rather than leaving the placeholder - the same as a repeat over areas does.
  area_icon: (entityId, hass) => {
    const area = areaOf(entityId, hass);
    return area ? (area.icon ?? '') : undefined;
  },
  floor_icon: (entityId, hass) => {
    const floor = floorOf(entityId, hass);
    return floor ? (floor.icon ?? '') : undefined;
  },
  /*
   * Home Assistant's own words for something, in the language the dashboard is shown in -
   * how its interface names an integration. A value with no dot is a domain and reads as
   * that integration's title, `component.<domain>.title`, as HA's own domainToName does; a
   * value with a dot is a whole translation key, `ui.card.weather.attributes.humidity`.
   * Translations not loaded, or a key nobody translates, give the value back as written -
   * never nothing - and as the card is built once, it is the language at build time.
   */
  translate: (value, hass) => {
    const key = value.includes('.') ? value : `component.${value}.title`;
    try {
      const said = typeof hass?.localize === 'function' ? hass.localize(key) : undefined;
      return typeof said === 'string' && said && said !== key ? said : value;
    } catch {
      return value;
    }
  },
  // On the state, where Home Assistant reports it - the registry's own copy only if not.
  device_class: (entityId, hass) => {
    const entity = hass?.entities?.[entityId];
    return hass?.states?.[entityId]?.attributes?.device_class ?? entity?.device_class ?? entity?.original_device_class;
  },
};

/** The device an entity belongs to, if the registry says. */
function deviceOf(entityId: string, hass: any): any {
  return registryIndex(hass).deviceOfEntity.get(entityId);
}

/** The entity's area, or its device's when it has none of its own - how `|area` finds it. */
function areaOf(entityId: string, hass: any): any {
  return registryIndex(hass).areaOfEntity.get(entityId);
}

/** The floor of the entity's area, if it has one. */
function floorOf(entityId: string, hass: any): any {
  const area = areaOf(entityId, hass);
  return area ? registryIndex(hass).floorOfArea.get(area.area_id) : undefined;
}

const ENTITY_ID_SHAPE = /^([a-z0-9_]+)\.([a-z0-9_]+)$/i;

/** The resolver that reads an entity's state, which only works for what a card rebuilds on. */
export const STATE_STEP = 'state';

/** Whether a step reads the entity's state - the state itself, or one of its attributes (idea 39). */
export function readsState(step: string): boolean {
  return step === STATE_STEP || step === 'last_changed' || step === 'last_updated' || step.startsWith(ATTRIBUTE_PREFIX);
}

/*
 * Which entities a build may read the state of: the card's `rebuild_on:` list, carried on
 * the hass the build is handed rather than threaded through every call in between. A
 * symbol, so nothing in YAML or in Home Assistant can set it, and a hass that never had it
 * set allows nothing at all.
 */
const STATE_SCOPE = Symbol('decluttering rebuild_on');

/** hass for one card's build, allowed to read the state of these entities and no others. */
export function withStateScope(hass: any, entities: string[]): any {
  if (!hass || !entities.length) return hass;
  // Read-through rather than copied: hass is large and replaced on every state change.
  const scoped = Object.create(hass);
  scoped[STATE_SCOPE] = entities;
  return scoped;
}

/*
 * The try page lets every state in its house be read, as if the card listed each one in
 * rebuild_on. Only the entities written in its boxes stand as placeholders for themselves:
 * putting the whole house there made every repeat copy carry a thousand extra variables.
 * A card never sets this.
 */
const READ_ALL = Symbol('decluttering read every state');

/** hass with every state readable, and only `standing` written straight into placeholders. */
export function withEveryStateReadable(hass: any, standing: string[]): any {
  if (!hass) return hass;
  const scoped = Object.create(hass);
  scoped[STATE_SCOPE] = standing;
  scoped[READ_ALL] = true;
  return scoped;
}

/** The entities a build may read the state of, which also stand as placeholders for themselves. */
export function stateScope(hass: any): string[] {
  const scope = hass?.[STATE_SCOPE];
  return Array.isArray(scope) ? scope : [];
}

/** Whether this build may read the state of this entity. */
export function stateAllowed(hass: any, entityId: string): boolean {
  if (hass?.[READ_ALL] === true) return true;
  const scope = stateScope(hass);
  if (scope.length < 32) return scope.includes(entityId);
  let set = scopeSets.get(scope);
  if (!set) {
    set = new Set(scope);
    scopeSets.set(scope, set);
  }
  return set.has(entityId);
}

// A long scope, as a set, kept for as long as the scope list itself lives.
const scopeSets = new WeakMap<string[], Set<string>>();

/*
 * A value can stand in for another when there is nothing to show. `default:` supplies the
 * text itself; `or:` names another variable to try. Both are how a template covers the
 * gaps without every card having to fill them in - and unlike `?`, which drops the key
 * entirely, they put something there.
 */
const DEFAULT_PREFIX = 'default:';
const OR_PREFIX = 'or:';

/*
 * A text step's argument may hold a single `[` (`replace:[:(`), but not a placeholder's `[[`:
 * `suffix:_[[type]]_occupancy` waits for `[[type]]` the same way, where it used to stop at the
 * first `]` and leave `_[[type` as the argument.
 */
const TEXT_ARG = `(?:[^|\\][]|\\[(?!\\[))*`;

/*
 * Text in quotes is that text and never a variable's name (#398). `[["sensor.hall"|if_exists]]`
 * works on the entity id itself, with no variable set to it first, and `or:"none"` stands in
 * with the word rather than looking for a variable called none. A quoted argument loses its
 * quotes everywhere else too - `default:"Living Room"`, `contains:"foo"`, `join:", "` - which
 * is also how a step's argument can start or end with a space. Single or double quotes, and
 * nothing a placeholder cannot hold: no bar, no bracket, and no `?` in a quoted name.
 *
 * Substitution reads the template as its JSON, where a double quote is written `\"`, so that
 * spelling is a quote here too, and what is between the quotes is read back from JSON.
 */
const QUOTED_ARG = `(?:\\\\"(?:(?!\\\\")[^|\\][])*\\\\"|"[^"|\\][]*"|'[^'|\\][]*')`;

function fromJsonText(inner: string): string {
  if (!inner.includes('\\')) return inner;
  try {
    const parsed = JSON.parse(`"${inner}"`);
    return typeof parsed === 'string' ? parsed : inner;
  } catch {
    return inner;
  }
}

/** The text a quoted name or argument stands for, or undefined when it is not in quotes. */
export function quotedText(text: string | undefined): string | undefined {
  if (typeof text !== 'string' || text.length < 2) return undefined;
  if (text.length >= 4 && text.startsWith('\\"') && text.endsWith('\\"')) return fromJsonText(text.slice(2, -2));
  const quote = text[0];
  if ((quote === '"' || quote === "'") && text.endsWith(quote)) return fromJsonText(text.slice(1, -1));
  return undefined;
}

/** A step's argument as text: the quotes off when it is quoted, as written when it is not. */
export function argText(arg: string): string {
  return quotedText(arg) ?? arg;
}

// Anything but a bar or a bracket, so `default:Living Room` reads as it is written.
const DEFAULT_STEP = `${DEFAULT_PREFIX}${TEXT_ARG}`;
const OR_STEP = `${OR_PREFIX}(?:[A-Za-z0-9_-]+|${QUOTED_ARG})`;

/** Whether a step supplies a value rather than reshaping one. */
export function isFallback(step: string): boolean {
  return step.startsWith(DEFAULT_PREFIX) || step.startsWith(OR_PREFIX);
}

/** The variable an `or:` step names, for counting it as used. A quoted one names none. */
export function orTarget(step: string): string | undefined {
  if (!step.startsWith(OR_PREFIX)) return undefined;
  const arg = step.slice(OR_PREFIX.length);
  return quotedText(arg) === undefined ? arg : undefined;
}

/*
 * `or:[[name]]` reads the way every other step's nested placeholder does (#398). Left alone,
 * `[[name]]` is filled first and `or:` then looks for a variable called whatever it became,
 * which is never there. So before a build reads the text, a bare name in brackets loses them -
 * `or:[[b]]` is `or:b`, falling through to the next stand-in when b is unset - and a chain in
 * brackets becomes a `default:` with that chain marked optional, so `or:[[b|upper]]` stands
 * in with b shouted, and with nothing at all (the next stand-in's turn) when b is unset.
 * Innermost first and again until nothing changes, so `or:[[b|or:[[c]]]]` unwraps too.
 */
const NESTED_OR = /\|or:\[\[([^[\]]*)\]\]/g;
const BARE_OR_NAME = /^([A-Za-z0-9_-]+)\??$/;

export function unwrapNestedOr(text: string): string {
  if (!text.includes('|or:[[')) return text;
  let out = text;
  for (let round = 0; round < 20; round += 1) {
    const next = out.replace(NESTED_OR, (_match, inside: string) => {
      const bare = BARE_OR_NAME.exec(inside);
      if (bare) return `|or:${bare[1]}`;
      return `|default:[[${inside.endsWith(OPTIONAL) ? inside : `${inside}${OPTIONAL}`}]]`;
    });
    if (next === out) break;
    out = next;
  }
  return out;
}

/** The text a step stands in with: `default:`'s own, or a quoted `or:`'s. Undefined for a bare `or:`. */
function standInText(step: string): string | undefined {
  if (step.startsWith(DEFAULT_PREFIX)) return argText(step.slice(DEFAULT_PREFIX.length));
  return quotedText(step.slice(OR_PREFIX.length));
}

/*
 * `if:` keeps a value only while another variable says so (discussion #150). Written
 * `if:name` it asks whether that variable is a yes, read the way `bool` reads one;
 * written `if:name=text` it asks whether the variable is exactly that text. Either can be
 * turned round (#210): `if:!name` holds while the variable is a no or unset, and
 * `if:name!=text` while it is anything but that text - an unset one included. A condition
 * that does not hold makes the value a gap, read exactly as though nothing had set it -
 * so `[[element|if:entity?]]` drops out of its list when the card names no entity, and a
 * `default:` after it still gets its turn. It gates the value rather than reshaping it,
 * so unlike the text transforms it lets a mapping or a list through whole.
 */
const IF_PREFIX = 'if:';

/*
 * `unless:` is `if:` turned round, spelled so that it reads (idea 36): `[[label|unless:short]]`
 * keeps the label unless `short` is set, and `unless:mode=off` holds while `mode` is
 * anything but off. The same grammar after the colon as `if:`, bang included.
 */
const UNLESS_PREFIX = 'unless:';

const CONDITION_BODY = `!?[A-Za-z0-9_.-]+(?:!?=${TEXT_ARG})?`;

const IF_STEP = `(?:${IF_PREFIX}|${UNLESS_PREFIX})${CONDITION_BODY}`;

/** An `if:` step taken apart: the variable it reads, the text it compares with, and whether it is turned round. */
function parseCondition(step: string): { name: string; text?: string; negated: boolean } {
  const unless = step.startsWith(UNLESS_PREFIX);
  let body = step.slice(unless ? UNLESS_PREFIX.length : IF_PREFIX.length);
  // `unless:` is one more turn: `unless:!x` is `if:x`.
  let not = unless;
  if (body.startsWith('!')) {
    not = !not;
    body = body.slice(1);
  }
  const equals = body.indexOf('=');
  if (equals === -1) return { name: body, negated: not };
  const unequal = body[equals - 1] === '!';
  return {
    name: body.slice(0, unequal ? equals - 1 : equals),
    text: argText(body.slice(equals + 1)),
    negated: not !== unequal,
  };
}

/** Whether a step is a condition rather than something done to the value. */
export function isCondition(step: string): boolean {
  return step.startsWith(IF_PREFIX) || step.startsWith(UNLESS_PREFIX);
}

/** The variable an `if:` step reads, for counting it as used. */
export function conditionTarget(step: string): string | undefined {
  return isCondition(step) ? parseCondition(step).name : undefined;
}

// A value that is nothing but a placeholder, left as written because it could not be filled.
const WHOLE_PLACEHOLDER = new RegExp(`^(?:${PLACEHOLDER_SOURCE})$`);

/*
 * Whether a value is a placeholder that was never filled in (#429): `[[thing|if:thing=2]]`
 * whose `if:` did not hold, or a name nothing gives a value to. Its text is kept so the card
 * shows the mistake, but an `if:` reading it as text would count it as a yes. Button-card's
 * `[[[ ... ]]]` is JavaScript, not a placeholder, and still counts as text. An escaped
 * `[[!name]]` has already been unwrapped by the time a condition reads it, so it cannot be
 * told apart and reads as not set too.
 */
function unfilled(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  return !text.startsWith('[[[') && WHOLE_PLACEHOLDER.test(text);
}

/*
 * The same question for `?`, `or:` and `default:` (#560), asked of a variable's value as it
 * settled - escapes still on. A default such as `'[[camera|object_id]]'` whose camera nothing
 * sets settles to that text, and read as text it was a value: `[[name?]]` put the brackets in
 * and `[[name|or:other]]` never fell back. Settled, an escaped `[[!name]]` still wears its bang
 * and is text written on purpose, as is Home Assistant's own (shielded the same way). A state
 * left for the card to list in `rebuild_on` keeps its brackets on purpose too, as it does when
 * written straight into the card, rather than a stand-in showing in its place for good.
 */
export function neverFilled(value: unknown): boolean {
  if (!unfilled(value)) return false;
  const inside = (value as string).trim().slice(2, -2);
  if (inside.startsWith(ESCAPE)) return false;
  return !withoutOptional(inside).split('|').slice(1).some(readsState);
}

/** Whether one `if:` step holds, given a way to read a variable's value. */
export function conditionHolds(step: string, read: (name: string) => unknown): boolean {
  const { name, text, negated } = parseCondition(step);
  // A placeholder left unfilled reads as not set, so `if:` does not hold and `if:!` does.
  const raw = read(name);
  const value = unfilled(raw) ? undefined : raw;
  if (text === undefined) return truthy(value) !== negated;
  // Compared as text, as a dropdown and YAML both hand it over - but a mapping or a list
  // has no text to compare, and an unset variable equals nothing.
  // Home Assistant's text wears its markers until the build is done; the comparison does not.
  const same =
    value !== undefined && value !== null && typeof value !== 'object' && stripHaMarks(String(value)) === text;
  return same !== negated;
}

/** Whether a chain carries any condition at all. */
export function hasCondition(chain: string | undefined): boolean {
  return !!chain && chain.split('|').some(isCondition);
}

/** Whether every condition in a chain holds. Where they sit in it makes no difference. */
export function gateOpen(chain: string, read: (name: string) => unknown): boolean {
  return chain
    .split('|')
    .filter(isCondition)
    .every((step) => conditionHolds(step, read));
}

/*
 * A `with:` or `repeat:` chain taken apart (#429): the conditions before the step gate the whole
 * placeholder, read against the variables as they are, and the ones after it are the copy's own,
 * read against each copy's values - `[[row|repeat:rows|if:enabled]]` keeps the rows that are
 * enabled. Any other chain has only the first kind, wherever its conditions sit.
 */
export function splitCopyConditions(chain: string): { gate: string; rest: string } {
  const steps = chain.split('|');
  const at = steps.findIndex((step) => !isCondition(step) && !isLogStep(step));
  if (at === -1 || !STRUCTURE_PARAM_STEPS.includes(stepName(steps[at]))) {
    return { gate: steps.filter(isCondition).join('|'), rest: withoutConditions(chain) };
  }
  return { gate: steps.slice(0, at).join('|'), rest: steps.slice(at).join('|') };
}

/** The chain with its conditions taken out, leaving what is actually done to the value. */
export function withoutConditions(chain: string): string {
  return chain
    .split('|')
    .filter((step) => !isCondition(step))
    .join('|');
}

/** `attr:brightness` asks for one named attribute of the entity's current state. */
const ATTRIBUTE_PREFIX = 'attr:';

const ATTRIBUTE_STEP = `${ATTRIBUTE_PREFIX}[a-zA-Z0-9_]+`;

// Attributes that are credentials rather than something to show. A camera's access_token
// grants an unauthenticated snapshot through /api/camera_proxy, and entity_picture already
// carries that token in its url - so a template pasted from elsewhere must never be able to
// pull either into a config it then puts in an outbound url. Blocked here, at the one place
// an attribute is read, rather than trusting every sink downstream not to leak it.
const SENSITIVE_ATTRIBUTES = new Set(['access_token', 'entity_picture', 'entity_picture_local']);

// Other attributes carry a token in their url - a media player's proxied artwork does - so
// a value that looks like one is refused whatever the attribute is called.
export const CARRIES_TOKEN = /[?&]token=/i;

const RESOLVER_NAMES = `${Object.keys(RESOLVERS)
  .sort((a, b) => b.length - a.length)
  .join('|')}|${ATTRIBUTE_STEP}`;

/** Whether a step of a chain asks Home Assistant for something rather than shaping text. */
export function isResolver(step: string): boolean {
  // Own properties only: `__proto__` is in every object, and is not a resolver.
  return Object.prototype.hasOwnProperty.call(RESOLVERS, step) || step.startsWith(ATTRIBUTE_PREFIX);
}

/**
 * One resolver applied, or undefined when Home Assistant has nothing to give - an entity
 * that does not exist, an attribute it does not carry, or no area on it. Undefined means
 * the placeholder is left alone rather than being filled with a guess.
 */
function resolve(step: string, entityId: string, hass: any): string | undefined {
  if (step.startsWith(ATTRIBUTE_PREFIX)) {
    const name = step.slice(ATTRIBUTE_PREFIX.length);
    if (SENSITIVE_ATTRIBUTES.has(name)) return undefined;
    // An attribute is part of the state, and read under the same rule (idea 39): only for an
    // entity the card rebuilds on, or a brightness read once would be wrong a minute later.
    if (!stateAllowed(hass, entityId)) return undefined;
    const attribute = hass?.states?.[entityId]?.attributes?.[name];
    if (attribute === undefined || attribute === null) return undefined;
    // A list reads as the `join` step would write it, and a mapping as its JSON - String()
    // would give "1,2" and "[object Object]".
    const text = Array.isArray(attribute)
      ? attribute.map(itemText).join(DEFAULT_JOIN)
      : typeof attribute === 'object'
        ? JSON.stringify(attribute)
        : String(attribute);
    return CARRIES_TOKEN.test(text) ? undefined : asHaText(text);
  }
  const found = RESOLVERS[step]?.(entityId, hass);
  return found === undefined || found === null ? undefined : asHaText(String(found));
}

/*
 * Transforms chain, so `[[room|slug|upper]]` is the slug of the room shouted. The chain is
 * one alternation of known names repeated, which keeps the set closed: a chain containing
 * one word that is not a transform matches nothing, so the placeholder stays visible
 * rather than being half-applied.
 */
/*
 * Transforms that take an argument, written after a colon like `attr:` does. The argument
 * runs to the end of the step, so it can hold spaces and colons of its own - `replace:_: `
 * reads as "underscores to spaces" - but never a bar or a closing bracket.
 */
export const PARAM_TRANSFORMS: Record<string, (value: string, arg: string) => string | undefined> = {
  replace: (value, arg) => {
    // A quoted first half may hold a colon of its own: `replace:": ":-` (#398).
    const quoted = new RegExp(`^(${QUOTED_ARG})(?::([\\s\\S]*))?$`).exec(arg);
    const colon = arg.indexOf(':');
    const from = quoted ? argText(quoted[1]) : colon === -1 ? arg : arg.slice(0, colon);
    const to = argText(quoted ? (quoted[2] ?? '') : colon === -1 ? '' : arg.slice(colon + 1));
    return from ? value.split(from).join(to) : value;
  },
  // Decoration, not content: a gap stays a gap, so `[[name?|suffix: room]]` still drops
  // its key and `default:` still sees nothing to stand in for.
  prefix: (value, arg) => (value === '' ? value : arg + value),
  suffix: (value, arg) => (value === '' ? value : value + arg),
  // `max:12` keeps a long name from wrapping a tile. The ellipsis takes the last kept
  // character's place, so the value never comes out longer than asked for.
  max: (value, arg) => {
    const length = Number(arg);
    if (!Number.isFinite(length) || length <= 0 || value.length <= length) return value;
    return `${value.slice(0, length - 1)}…`;
  },
  // `map:low=green,high=red` looks the value up. A value no pair names leaves the
  // placeholder visible rather than passing through as something a colour option would
  // choke on; `*=grey` is the way to say "and anything else".
  map: (value, arg) => {
    let fallback: string | undefined;
    for (const pair of arg.split(',')) {
      const equals = pair.indexOf('=');
      if (equals === -1) continue;
      const from = pair.slice(0, equals);
      const to = pair.slice(equals + 1);
      if (from === value) return to;
      if (from === '*') fallback = to;
    }
    return fallback;
  },
  // Where the text starts in the value, counting from 0, and -1 when it is not in it (#210).
  find: (value, arg) => String(value.indexOf(arg)),
  /*
   * `switch:on=green,off=grey,default=amber` (idea 36): `map:` with the fallthrough spelled
   * `default=`, which is how people reading it expect a switch to end. `*=` is taken too,
   * so a `map:` can be renamed without being rewritten. A value no arm names, with no
   * default, is a gap - reported as `map:` reports one, not silently passed through.
   */
  switch: (value, arg) => {
    let fallback: string | undefined;
    for (const pair of arg.split(',')) {
      const equals = pair.indexOf('=');
      if (equals === -1) continue;
      const from = pair.slice(0, equals);
      const to = pair.slice(equals + 1);
      if (from === value) return to;
      if (from === 'default' || from === '*') fallback = to;
    }
    return fallback;
  },
};

/*
 * Steps that build structure rather than shape text (#227). `with:` fills a mapping
 * variable or an item template in again with values of its own; `repeat:` does so once per
 * item of a list, or per thing a registry source finds. Both are settled in deep-replace.ts
 * before the chain machinery ever sees them; they are in the grammar here so the
 * placeholder is recognised, and in KNOWN_PARAM_STEPS so the lint does not call them unknown.
 */
export const WITH_STEP = 'with';
export const REPEAT_STEP = 'repeat';
export const STRUCTURE_PARAM_STEPS = [WITH_STEP, REPEAT_STEP];

/*
 * The variable a `repeat:` works through, or the mapping a `with:` lays over: read by the
 * template as surely as the name in front of them, so a card passing it has not set it for
 * nothing. `with:` pairs (`with:a=1`) name no variable, and a bare `repeat` reads the item
 * template's own list.
 */
const STRUCTURE_SOURCE = /^(?:with|repeat):([A-Za-z0-9_.-]+)$/;

/** The variable a `repeat:` or `with:` step reads, or undefined for any other step. */
export function structureSource(step: string): string | undefined {
  return STRUCTURE_SOURCE.exec(step)?.[1];
}

/** Every structural step: the two that take an argument, and `slot`, which takes none. */
export const STRUCTURE_STEPS = [...STRUCTURE_PARAM_STEPS, SLOT_STEP];

/** Whether a step is one of the structural ones above, whatever its argument. */
export function isStructureStep(step: string): boolean {
  return STRUCTURE_STEPS.includes(stepName(step));
}

const PARAM_PREFIXES = [
  ...Object.keys(PARAM_TRANSFORMS),
  ...LIST_PARAM_STEPS,
  CONTAINS_STEP,
  IS_STEP,
  PICK_STEP,
  WHERE_STEP,
  EMPTY_STEP,
  AS_STEP,
  ...CONVERT_STEPS,
  MERGE_STEP,
  LOG_STEP,
  ...EXTRA_PARAM_STEPS,
];

/*
 * An arithmetic argument stops short of an opening bracket as well, so `add:[[offset]]`
 * waits for `[[offset]]` to be substituted and then reads the number it became, rather than
 * swallowing half of it as an argument that is not one. A `with:` or `repeat:` argument
 * does too: `with:entity=light.[[which]]` was otherwise cut off at the inner brackets.
 * Those two may also stand bare (#314): a `with` laying nothing over the variables, a
 * `repeat` over the item template's own `for_each` or `for_each_from`.
 */
const PARAM_STEP = `(?:(?:${PARAM_PREFIXES.join('|')}):${TEXT_ARG}|(?:${NUMBER_PARAM_STEPS.join('|')}):[^|\\][]*|(?:${STRUCTURE_PARAM_STEPS.join('|')})(?::[^|\\][]*)?)`;

/** The parameterised transform a step asks for, or undefined when it is not one. */
function paramTransform(
  step: string,
): { fn: (value: string, arg: string) => string | undefined; arg: string } | undefined {
  const colon = step.indexOf(':');
  if (colon === -1) return undefined;
  const name = step.slice(0, colon);
  // Own properties only. The grammar already keeps the set closed, so nothing in a config
  // reaches here with `toString` or `valueOf` - but this is exported, and an inherited name
  // would answer the lookup with a function that is not a transform at all. Same reasoning
  // as the null-prototype map in variableValues.
  if (!Object.prototype.hasOwnProperty.call(PARAM_TRANSFORMS, name)) return undefined;
  // `replace:` and `map:` take their argument apart themselves, quotes and all.
  const arg = step.slice(colon + 1);
  return { fn: PARAM_TRANSFORMS[name], arg: name === 'replace' || name === 'map' ? arg : argText(arg) };
}

/*
 * Every step a placeholder chain can hold, by name, for the template editor's lint - which
 * has to tell `[[room|slgu]]` from a step it has simply never heard of. Built from the
 * registries above, so a transform or a resolver added to TRANSFORMS, RESOLVERS or
 * PARAM_TRANSFORMS is known here without being listed a second time. A step handled
 * anywhere else - special-cased the way `json` and `bool` are - has to be added by hand,
 * here, or the lint will call it unknown.
 */
export const KNOWN_STEPS: string[] = [
  ...new Set([
    ...Object.keys(TRANSFORMS),
    JSON_STEP,
    RAW_STEP,
    YAML_STEP,
    BOOL_STEP,
    NOT_STEP,
    EXISTS_STEP,
    IF_EXISTS_STEP,
    ...INSTALLED_STEPS,
    ...IF_INSTALLED_STEPS,
    STATE_STEP,
    // Bare, as `[[row|with]]` and `[[row|repeat]]` (#314); with an argument they are below.
    ...STRUCTURE_PARAM_STEPS,
    SLOT_STEP,
    ...NUMBER_BARE_STEPS,
    ...LIST_BARE_STEPS,
    FLAT_STEP,
    ENTRIES_STEP,
    REGISTRY_STEP,
    ...CONVERT_STEPS,
    ...EXTRA_BARE_STEPS,
    LOG_STEP,
    ...Object.keys(RESOLVERS),
  ]),
];

/** The steps written as a name, a colon and an argument - `default:Unnamed`, `if:other=on`. */
export const KNOWN_PARAM_STEPS: string[] = [
  ...Object.keys(PARAM_TRANSFORMS),
  ...NUMBER_PARAM_STEPS,
  ...LIST_PARAM_STEPS,
  CONTAINS_STEP,
  IS_STEP,
  PICK_STEP,
  WHERE_STEP,
  EMPTY_STEP,
  AS_STEP,
  ...CONVERT_STEPS,
  MERGE_STEP,
  LOG_STEP,
  ...STRUCTURE_PARAM_STEPS,
  ...EXTRA_PARAM_STEPS,
  ATTRIBUTE_PREFIX.slice(0, -1),
  OR_PREFIX.slice(0, -1),
  DEFAULT_PREFIX.slice(0, -1),
  IF_PREFIX.slice(0, -1),
  UNLESS_PREFIX.slice(0, -1),
];

/** Whether a step is a built-in one, by name or by its `name:` prefix - never a function (#307). */
export function isBuiltinStep(step: string): boolean {
  if (KNOWN_STEPS.includes(step)) return true;
  const colon = step.indexOf(':');
  return colon > 0 && KNOWN_PARAM_STEPS.includes(step.slice(0, colon));
}

/** Whether a name belongs to a built-in step, so a template of that name is never used as one (#307). */
export function isBuiltinStepName(name: string): boolean {
  return KNOWN_STEPS.includes(name) || KNOWN_PARAM_STEPS.includes(name);
}

/*
 * A template used as a step (#307): `[[room|occ_sens]]`, `[[room|occ_sens:cat,detected]]`.
 * Any name the built-in steps do not have, with an argument that stops at a bar or a bracket
 * the way a `with:` argument does, so `occ_sens:type=[[kind]]` waits for `[[kind]]` first.
 * The lookahead keeps a built-in name out of it altogether - one step, one reading - so a
 * chain that does not close is not tried every way round (#403). Whether the name is a
 * function at all is the build's to say: a site whose chain has a step that is neither is
 * left as written, exactly as when the grammar did not match it.
 */
const BUILTIN_NAME_ALTERNATION = [...new Set([...KNOWN_STEPS, ...KNOWN_PARAM_STEPS])]
  .sort((a, b) => b.length - a.length)
  .map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  .join('|');
const FUNCTION_STEP = `(?!(?:${BUILTIN_NAME_ALTERNATION})(?![A-Za-z0-9_-]))[A-Za-z_][A-Za-z0-9_-]*(?::[^|\\][]*)?`;

const CHAIN_STEP = `(?:${TRANSFORM_NAMES}|${RESOLVER_NAMES}|${OR_STEP}|${DEFAULT_STEP}|${IF_STEP}|${PARAM_STEP}|${FUNCTION_STEP})`;

const TRANSFORM_CHAIN = `${CHAIN_STEP}(?:\\|${CHAIN_STEP})*`;

/** Matches the optional `|transform` chain on a placeholder, capturing the whole chain. */
export const TRANSFORM_SUFFIX = `(?:\\|(${TRANSFORM_CHAIN}))?`;

const TRANSFORM_TAIL = new RegExp(`(?:\\|${CHAIN_STEP})+$`);

/*
 * Templates used as steps (#307). A build that has any hands the chain a host for them, for as
 * long as it runs: a build is synchronous, so the one in hand is the one the chain belongs to,
 * and a nested build that brings no templates of its own keeps the one around it. The host
 * says which names are functions and fills one in; undefined from it is a missing value, the
 * way a resolver with nothing to give is.
 */
export interface FunctionHost {
  has(name: string): boolean;
  names(): string[];
  call(name: string, arg: string | undefined, value: unknown): string | number | boolean | undefined;
  /** Why these arguments are refused (#451), or undefined when the function takes them. */
  refusal?(name: string, arg: string | undefined): string | undefined;
}

let functionHost: FunctionHost | undefined;

/** The function steps the build in hand can call, if it can call any (#307). */
export function activeFunctionHost(): FunctionHost | undefined {
  return functionHost;
}

/** Runs a build with these function steps to hand, putting back whatever was there before. */
export function withFunctionHost<T>(host: FunctionHost | undefined, run: () => T): T {
  const before = functionHost;
  functionHost = host;
  try {
    return run();
  } finally {
    functionHost = before;
  }
}

/*
 * Whether a `log` step writes anything (#557), and under which card's name. A traced build sets
 * it for as long as it runs, the way a build sets its function host; a nested build with no
 * trace of its own keeps the one around it, so a function template's body logs for the card
 * that called it. A quiet build with no card name - the editor's checks - sets it off for its own length.
 */
export interface LogContext {
  /** The card's name in the console, as traceLabel gives it. */
  card: string;
  /**
   * Set while a value the build reads is worked out on the way (#587). A `let:` or `default:`
   * entry is worked out again for each placeholder that reads it, and one line for the value
   * says as much as five - so such a line is written once a build.
   */
  settled?: boolean;
}

/*
 * The `log` lines one outermost build has written: the ones from values worked out on the way,
 * and the rest. A line from a worked-out value is skipped when either has it; any other line -
 * a copy of a `repeat:` saying the same as the copy before it - only when a worked-out value
 * said it already, since the same entry read plainly is that value again.
 */
const settledLogs = new Set<string>();
const plainLogs = new Set<string>();

/** Forgets them, when the outermost build is done. */
export function clearBuildLogs(): void {
  settledLogs.clear();
  plainLogs.clear();
}

let logContext: LogContext | undefined;

/** Where the build in hand logs to, or undefined when its `log` steps say nothing. */
export function activeLogContext(): LogContext | undefined {
  return logContext;
}

/** Runs a build with `log` steps writing under this card's name (or not at all), putting back what was there before. */
export function withLogContext<T>(context: LogContext | undefined, run: () => T): T {
  if (context === logContext) return run();
  const before = logContext;
  logContext = context;
  try {
    return run();
  } finally {
    logContext = before;
  }
}

const LOG_LEVELS = ['debug', 'info', 'warn', 'error'] as const;
type LogLevel = (typeof LOG_LEVELS)[number];

/*
 * `log:label,level`. The label may be quoted, commas and all (`log:"a, b",warn`); unquoted it runs
 * to the first comma. A level that is not one of the four, or none, is info - and a single
 * argument is always the label, so `log:error` is a line labelled error.
 */
function logArgs(step: string): { label?: string; level: LogLevel } {
  const arg = step.length > LOG_STEP.length ? step.slice(LOG_STEP.length + 1) : '';
  if (!arg) return { level: 'info' };
  const quoted = new RegExp(`^(${QUOTED_ARG})(?:,([\\s\\S]*))?$`).exec(arg);
  const comma = arg.indexOf(',');
  const label = quoted ? argText(quoted[1]) : comma === -1 ? arg : arg.slice(0, comma);
  const rest = quoted ? quoted[2] : comma === -1 ? undefined : arg.slice(comma + 1);
  const wanted = rest?.trim().toLowerCase() as LogLevel | undefined;
  return { ...(label ? { label } : {}), level: wanted && LOG_LEVELS.includes(wanted) ? wanted : 'info' };
}

// The local time to the millisecond, HH:MM:SS.mmm, so lines from one build can be told from the next.
function logClock(): string {
  const now = new Date();
  const two = (n: number): string => String(n).padStart(2, '0');
  return `${two(now.getHours())}:${two(now.getMinutes())}:${two(now.getSeconds())}.${String(now.getMilliseconds()).padStart(3, '0')}`;
}

/** One `log` step's line: the value handed to the console as it is, so a mapping or a list can be opened up. */
function writeLog(step: string, value: unknown, hass?: any): void {
  const context = logContext;
  if (!context) return;
  // Told apart by the step and the start of the value: the same line twice is one line.
  let text: string;
  try {
    text = typeof value === 'string' ? value : (JSON.stringify(value) ?? '');
  } catch {
    text = String(value);
  }
  const id = `${context.card}|${step}|${text.length > 500 ? text.slice(0, 500) : text}`;
  if (settledLogs.has(id) || (context.settled && plainLogs.has(id))) return;
  (context.settled ? settledLogs : plainLogs).add(id);
  const { label, level } = logArgs(step);
  const prefix = localize(
    label === undefined ? 'log.prefix' : 'log.prefix_label',
    { time: logClock(), card: context.card, label: label ?? '' },
    hass,
  );
  const shown =
    value === undefined || value === null || value === ''
      ? localize('log.no_value', undefined, hass)
      : typeof value === 'string'
        ? stripHaMarks(value)
        : value;
  // The prefix goes through %s, so a label with a % in it is never read as a format of its own.
  console[level]('%s', prefix, shown);
}

/** Whether a step is a template used as a step, in the build in hand (#307). Built-in steps always win. */
export function isFunctionStep(step: string): boolean {
  return !!functionHost && !isBuiltinStep(step) && functionHost.has(stepName(step));
}

/**
 * The value a placeholder asks for, in the shape it asks for it, with each transform of
 * the chain applied in the order it was written. Only a scalar reaches here with a text
 * transform first: substitution leaves a transformed mapping or list visible rather than
 * garbling its JSON through one - a list only comes through whole to a list step.
 */
export function applyTransform(
  transform: string | undefined,
  value: unknown,
  hass?: any,
  values?: Record<string, any>,
  read: (name: string) => unknown = (name) => values?.[name],
  // Applied to what Home Assistant gives, and only to that: the author's own values are
  // theirs to write. A style passes one that keeps a name from ending a CSS declaration.
  shield?: (text: string) => string,
  // Whether the value itself is Home Assistant's - a registry copy's name - rather than the
  // author's. What a resolver brings in is Home Assistant's whether or not this says so.
  fromHa = false,
): string | undefined {
  const steps = transform ? transform.split('|') : [];
  // The first step that is not a `log` (#557): a `log` in front reads the value and changes nothing.
  const lead = steps.findIndex((step) => !isLogStep(step));
  const head = lead === -1 ? undefined : steps[lead];
  /*
   * Whether what comes out is Home Assistant's words. Marked on the way in, a name is still
   * marked after most steps - but a `replace:` or a `join:` can take a marker off, or put two
   * brackets together that were apart, so the text is marked again on the way out (review
   * 2026-10-25). Known from the markers when the value carries any, from the caller when it
   * knows, and from any resolver that answers.
   */
  let haText = fromHa || (typeof value === 'string' && isHaMarked(value));

  // `json`, `yaml` and `raw` want the value as it was rather than as text, so they are read
  // off the front before anything turns a mapping into "[object Object]".
  const takesJson = writesWhole(head) || head === RAW_STEP;
  // A mapping or a list that reaches a text step anyway is its JSON, never "[object Object]".
  // A null is empty text, as it is inside text, unless `json` or `yaml` asked for it as it was.
  let text: string | undefined =
    value === undefined
      ? undefined
      : value === null && !writesWhole(head)
        ? ''
        : head === YAML_STEP
          ? toYaml(value)
          : (takesJson && head !== RAW_STEP) || (!!value && typeof value === 'object')
            ? JSON.stringify(value)
            : String(value);
  if (head === RAW_STEP && text !== undefined) text = escapeAll(text);
  // What the value was as text before any step, so a `log` that finds it untouched shows the value itself.
  const startText = text;

  /*
   * Whether there is anything to show, which is not the same as whether there is a value.
   * A stand-in is for gaps, and unset, null and the empty string are all gaps - while a
   * zero and a false are values and keep their place. Tracked from the value rather than
   * from the text: a null is empty text, but `json` and `yaml` still write it as null.
   */
  let empty = value === undefined || value === null || value === '';

  /*
   * The list a `split` made, or the list the steps after it have been shaping item by item.
   * Undefined while the value is text, which is nearly always.
   */
  let list: unknown[] | undefined;

  // Whether a `split` has been passed: a stand-in supplied after one is read as the list
  // text would have been, so the chain still ends in a list it built itself.
  let splitBefore = false;

  // Whether a `to_list` has been passed: a stand-in after one is one entry, never a list it spells.
  let listedBefore = false;

  // The mapping a `merge:` just made (#454), so a second `merge:` straight after joins onto it.
  let merged: Record<string, unknown> | undefined;

  // One step that shapes text, applied to one piece of it.
  const reshape = (name: string, input: string): string | undefined => {
    if (isResolver(name)) {
      // A resolver reads the value as an entity id, so it has to run before anything has
      // reshaped it - `[[entity|friendly_name|slug]]` resolves, then slugs.
      const found = resolve(name, input, hass);
      if (found !== undefined) haText = true;
      return found !== undefined && shield ? shield(found) : found;
    }
    const numeric = numberStep(name, input, hass);
    if (numeric !== undefined) return numeric;
    const dated = dateStep(name, input, hass);
    if (dated !== undefined) return dated;
    const worded = localeStep(name, input, hass);
    if (worded !== undefined) return worded;
    const coloured = colourStep(name, input, hass);
    if (coloured !== undefined) return coloured;
    const parameterised = paramTransform(name);
    if (parameterised) return parameterised.fn(input, parameterised.arg);
    return TRANSFORMS[name](input);
  };

  /*
   * Set when an `or:` found this variable already filled and kept its own value. Until the next
   * stand-in, a lookup that finds nothing for that value leaves it as it was: in
   * `[[name|or:entity|friendly_name|default:Unnamed]]` the lookup is there for the entity the
   * `or:` would have brought in, and a name passed in its own right is not an entity. A
   * value that is an entity still resolves, so `[[entity|or:other|friendly_name]]` names
   * whichever entity it ends up with.
   */
  let keptOwn = false;
  // Counts only the steps that do something: a `log` is never first in the chain to the step after it.
  let index = -1;
  for (const [at, name] of steps.entries()) {
    if (isLogStep(name)) {
      // Only while the build is traced (#557); otherwise it costs this test and nothing more.
      if (logContext) {
        const now =
          at < lead || lead === -1
            ? value
            : empty
              ? undefined
              : (list ??
                merged ??
                (text === startText && !takesJson && !!value && typeof value === 'object' ? value : text));
        writeLog(name, now, hass);
      }
      continue;
    }
    if (takesJson && at === lead) continue;
    index += 1;
    // First in the chain, a step reads the value itself rather than the text of it.
    const firstHand = index === 0 && !takesJson ? value : undefined;
    const carried = merged;
    merged = undefined;

    if (name === BOOL_STEP) {
      // First in the chain it reads the value itself, so an empty list is a no rather
      // than the text "[]"; further along it reads what the steps before it made.
      text = String(truthy(list ?? (index === 0 && !takesJson ? value : text)));
      list = undefined;
      empty = false;
      continue;
    }

    if (name === NOT_STEP) {
      // `bool` turned round, read the same way: a "false" the step before wrote is a no, so a yes.
      text = String(!truthy(list ?? (index === 0 && !takesJson ? value : empty ? undefined : text)));
      list = undefined;
      empty = false;
      continue;
    }

    if (stepName(name) === IS_STEP) {
      // Only text is ever exactly some text: a list or a mapping, and an unset value, are a no.
      const wanted = argText(name.slice(IS_STEP.length + 1));
      const whole = list !== undefined || (!!firstHand && typeof firstHand === 'object');
      text = String(!whole && !empty && text !== undefined && stripHaMarks(text) === wanted);
      list = undefined;
      empty = false;
      continue;
    }

    if (name === EXISTS_STEP) {
      // Nothing set names no entity, so it is a no - and with no Home Assistant to ask
      // there is no answer at all, which leaves the placeholder visible.
      const id = index === 0 && !takesJson ? value : text;
      const known = id === undefined || id === null || id === '' ? false : entityExists(String(id), hass);
      text = known === undefined ? undefined : String(known);
      list = undefined;
      empty = text === undefined;
      continue;
    }

    if (name === IF_EXISTS_STEP) {
      // The value stays as it was when Home Assistant has it. Anything else is a gap - nothing
      // set, a mapping, an unknown entity, and no Home Assistant yet to ask, which is built
      // again once there is one.
      const id = list ? undefined : index === 0 && !takesJson ? value : text;
      const known =
        !empty && id !== undefined && id !== null && typeof id !== 'object'
          ? entityExists(stripHaMarks(String(id)), hass)
          : false;
      if (known !== true) {
        text = undefined;
        list = undefined;
        empty = true;
      }
      continue;
    }

    if (INSTALLED_STEPS.includes(name)) {
      // Like `exists`: nothing set is a no, and nothing to ask yet leaves the placeholder.
      const asked = index === 0 && !takesJson ? value : text;
      const known =
        empty || asked === undefined || asked === null || typeof asked === 'object'
          ? false
          : INSTALLED_CHECKS[name](stripHaMarks(String(asked)), hass);
      text = known === undefined ? undefined : String(known);
      list = undefined;
      empty = text === undefined;
      continue;
    }

    if (IF_INSTALLED_STEPS.includes(name)) {
      // Like `if_exists`: the value stays while it names something installed, else a gap.
      const asked = list ? undefined : index === 0 && !takesJson ? value : text;
      const known =
        !empty && asked !== undefined && asked !== null && typeof asked !== 'object'
          ? INSTALLED_CHECKS[name.slice(3)](stripHaMarks(String(asked)), hass)
          : false;
      if (known !== true) {
        text = undefined;
        list = undefined;
        empty = true;
      }
      continue;
    }

    if (stepName(name) === CONTAINS_STEP) {
      const wanted = argText(name.slice(CONTAINS_STEP.length + 1));
      const items = list ?? (Array.isArray(firstHand) ? firstHand : undefined);
      // A mapping "contains" a key, the way a list contains an item.
      const mapping = !items && !!firstHand && typeof firstHand === 'object' ? firstHand : undefined;
      const found = items
        ? items.some((item) => stripHaMarks(itemText(item)) === wanted)
        : mapping
          ? Object.prototype.hasOwnProperty.call(mapping, wanted)
          : text !== undefined && !empty && stripHaMarks(text).includes(wanted);
      text = String(found);
      list = undefined;
      empty = false;
      continue;
    }

    if (stepName(name) === PICK_STEP) {
      // Only the value itself is looked through: text, or a list a `split` made, has no entries.
      // A list `to_list` made is looked through as well (#429).
      const picked = pickFrom(list ?? firstHand, name.slice(PICK_STEP.length + 1));
      text = picked === undefined || picked === null ? undefined : itemText(picked);
      list = undefined;
      // One entry, not a list: a stand-in after it is text.
      splitBefore = false;
      listedBefore = false;
      empty = text === undefined || text === '';
      continue;
    }

    if (stepName(name) === WHERE_STEP) {
      // The value itself, or a list a step before made (#563). Text has no entries: none are kept.
      const source = list ?? firstHand;
      if (!source || typeof source !== 'object') {
        const said = list ? undefined : (text ?? '');
        if (said) warnOnce('warn.where_not_list', name, said, hass);
      }
      const made = whereFrom(source, name.slice(WHERE_STEP.length + 1));
      list = made;
      text = undefined;
      empty = made.length === 0;
      listedBefore = true;
      continue;
    }

    if (isConvertStep(name)) {
      // The value itself, or a list a step before made; text has no keys to take apart.
      const colon = name.indexOf(':');
      const arg = colon === -1 ? undefined : name.slice(colon + 1);
      const source = list ?? firstHand;
      if (stepName(name) === TO_LIST_STEP) {
        const made = toList(source, arg);
        list = made;
        text = undefined;
        empty = !made || made.length === 0;
        // Noted whether or not it made anything, as `split` is: a stand-in after it is a list too.
        listedBefore = true;
      } else {
        const made = toMap(source, arg);
        list = undefined;
        text = made === undefined ? undefined : JSON.stringify(made);
        empty = !made || Object.keys(made).length === 0;
        listedBefore = false;
      }
      continue;
    }

    if (stepName(name) === MERGE_STEP) {
      // The value itself, a list a step before made, or a mapping a `merge:` before made.
      const other = read(argText(name.slice(MERGE_STEP.length + 1)).trim());
      const source = list ?? carried ?? (index === 0 && !takesJson ? value : empty ? undefined : text);
      const made = mergeValues(source, other);
      if (Array.isArray(made)) {
        list = made;
        text = undefined;
        empty = made.length === 0;
        listedBefore = true;
      } else {
        list = undefined;
        merged = made;
        text = made === undefined ? undefined : JSON.stringify(made);
        empty = !made || Object.keys(made).length === 0;
        listedBefore = false;
      }
      continue;
    }

    if (isCondition(name)) {
      if (!conditionHolds(name, read)) {
        text = undefined;
        list = undefined;
        empty = true;
      }
      continue;
    }

    if (isFallback(name)) {
      keptOwn = !empty && orTarget(name) !== undefined;
      if (empty) {
        const or = orTarget(name);
        const fallback = or === undefined ? standInText(name) : values?.[or];
        // A mapping cannot stand in as text; `[[a|or:b]]` supplies words, not structure. As
        // the whole value it can, and deep-replace's structureStandIn puts it in before this.
        const usable = fallback !== undefined && fallback !== null && typeof fallback !== 'object';
        text = usable ? String(fallback) : undefined;
        list = undefined;
        empty = text === undefined || text === '';
        /*
         * After a `split`, the stand-in is split the same way, so `[[rows|split|default:a,b]]`
         * is the list a and b. It also keeps a whole value honest: a chain ending in a list
         * goes into the card bare, and a stand-in that merely looked like JSON - a friendly
         * name of `[{"type":"iframe",...}]` reaching `or:name` - would otherwise be spliced
         * in as the structure it spelt (review 2026-10-18).
         */
        // After a `to_list` (#429) the same goes, so its stand-in is never the list it might spell.
        if ((splitBefore || listedBefore) && text !== undefined) {
          list = splitText(text, DEFAULT_SPLIT);
          text = undefined;
          empty = list.length === 0;
        }
      }
      continue;
    }

    if (isListStep(name)) {
      const colon = name.indexOf(':');
      const step = colon === -1 ? name : name.slice(0, colon);
      const arg = colon === -1 ? undefined : argText(name.slice(colon + 1));
      // What the step reads as a list: one already made, a list variable, or text split up -
      // where a null or an empty string is an empty list, not the word "null".
      const separator = step === SPLIT_STEP ? (arg ?? DEFAULT_SPLIT) : DEFAULT_SPLIT;
      // Noted whether or not there is anything to split yet: a stand-in further along is
      // what fills the gap, and it is read as a list because this step came first.
      if (step === SPLIT_STEP) splitBefore = true;
      // Every other list step makes one value of the list, so a stand-in after it is text.
      else {
        splitBefore = false;
        listedBefore = false;
      }
      const items =
        list ??
        (Array.isArray(firstHand)
          ? firstHand
          : text === undefined
            ? undefined
            : empty
              ? []
              : splitText(text, separator));

      if (step === COUNT_STEP) {
        // Nothing at all is none of anything, and a mapping counts its keys.
        const mapping = !list && !!firstHand && typeof firstHand === 'object' && !Array.isArray(firstHand);
        text = String(mapping ? Object.keys(firstHand as object).length : (items?.length ?? 0));
        list = undefined;
        empty = false;
        continue;
      }
      // Nothing to work on - left for a `default:` further along, as below.
      if (items === undefined) continue;
      if (step === SPLIT_STEP) {
        list = items;
        text = undefined;
        empty = items.length === 0;
        continue;
      }
      if (step === JOIN_STEP) text = items.map(itemText).join(arg ?? DEFAULT_JOIN);
      else if (!items.length) text = '';
      else text = itemText(step === FIRST_STEP ? items[0] : items[items.length - 1]);
      list = undefined;
      empty = text === '';
      continue;
    }

    // Nothing to work on. Left rather than abandoned, so a `default:` further along the
    // chain still gets its turn.
    if (text === undefined && list === undefined) continue;

    // `to_rgb` (#508) makes the colour a list, so `join:`, `first` and a whole value read it as one.
    // After a `split` each item becomes its own list. A value that is no colour is left as it was.
    if (name === TO_RGB_STEP) {
      if (list !== undefined) {
        list = list.map((item) => rgbListFor(itemText(item), hass));
        continue;
      }
      const made = rgbListFor(text as string, hass);
      if (Array.isArray(made)) {
        list = made;
        text = undefined;
        empty = false;
      } else text = made as string;
      continue;
    }

    /*
     * A template used as a step (#307): the value goes in as `[[value]]`, the argument as its
     * parameters, and what comes out carries on along the chain. Nothing coming out is a gap,
     * so a `?`, a `default:` or an `or:` after it works as it does after any step. First in
     * the chain it is handed the value itself, so a number arrives a number.
     */
    if (functionHost && isFunctionStep(name)) {
      const host = functionHost;
      const colon = name.indexOf(':');
      const arg = colon === -1 ? undefined : name.slice(colon + 1);
      const called = (input: unknown): string | undefined => {
        const out = host.call(stepName(name), arg, input);
        return out === undefined ? undefined : String(out);
      };
      if (list !== undefined) {
        const shaped = list.map((item) => called(item));
        if (shaped.some((item) => item === undefined)) {
          list = undefined;
          text = undefined;
          empty = true;
        } else {
          list = shaped;
          empty = shaped.length === 0;
        }
        continue;
      }
      // A mapping or a list goes in as itself (#548) - the one a `merge:` just made, else the
      // value first in the chain - so the function can read `[[value.key]]`, fill a `with:`
      // or a `repeat:` from it. Text and numbers go in as they always did.
      const input = carried ?? (firstHand === undefined ? text : firstHand);
      text = called(input);
      if (text !== undefined && isHaMarked(text)) haText = true;
      empty = text === undefined || text === '';
      continue;
    }

    // The grammar only ever matches known names, but the fallback pass reads any chain. An
    // unknown step has no answer: handing the raw value back would let a chain ending in
    // `bool` paste that value into the card's JSON unquoted.
    const known =
      isResolver(name) ||
      isNumberStep(name) ||
      isDateStep(name) ||
      isLocaleStep(name) ||
      isColourStep(name) ||
      !!paramTransform(name) ||
      (Object.prototype.hasOwnProperty.call(TRANSFORMS, name) && !!TRANSFORMS[name]);
    if (!known) return undefined;

    if (list !== undefined) {
      // After a `split`, a step that shapes text shapes every item; one with no answer for
      // an item has none for the list, as it would have none for a single value.
      const shaped = list.map((item) => reshape(name, itemText(item)));
      if (shaped.some((item) => item === undefined)) {
        list = undefined;
        text = undefined;
        empty = true;
      } else {
        list = shaped;
        empty = shaped.length === 0;
      }
      continue;
    }

    const shaped = reshape(name, text as string);
    if (shaped === undefined && keptOwn && isResolver(name)) continue;
    text = shaped;
    empty = text === undefined || text === '';
  }
  // Home Assistant's words go out marked whatever the steps did to them. A registry copy's
  // own value is shielded here too where a style asked for it: the shield has only seen what
  // the resolvers brought in, and an author's `prefix:rgb(` around one of those is theirs.
  const settle = (piece: unknown): unknown => {
    if (typeof piece !== 'string') return piece;
    return markHaText(fromHa && shield ? shield(piece) : piece);
  };
  if (haText) {
    if (list !== undefined) list = list.map(settle);
    else if (text !== undefined) text = settle(text) as string;
  }
  // A list still standing at the end goes out as its JSON: a whole value takes it as a real
  // list, and inside a longer string it is written out the way a list variable would be.
  if (list !== undefined) return JSON.stringify(list);
  return text;
}

/**
 * The entity a chain asks the state of when the build may not read it, or undefined when
 * it may - or when the chain asks for no state at all. A `state` that is not allowed would
 * otherwise read as Home Assistant having nothing to give, when the fix is on the card.
 */
export function unlistedState(
  chain: string | undefined,
  value: unknown,
  hass?: any,
  values?: Record<string, any>,
  read?: (name: string) => unknown,
): string | undefined {
  const steps = chain ? chain.split('|') : [];
  const at = steps.findIndex(readsState);
  if (at === -1) return undefined;
  // Whatever the steps before it make of the value is the entity it is asked of.
  const entity = applyTransform(steps.slice(0, at).join('|') || undefined, value, hass, values, read);
  if (entity === undefined) return undefined;
  return stateAllowed(hass, entity) ? undefined : entity;
}

/*
 * A placeholder naming a variable nothing sets is normally left alone - there is no value
 * to put there. One carrying `default:`, `or:` or `bool` is the exception: it says what to
 * do in exactly that case, so it is worked out separately once ordinary substitution has run out
 * of things to replace.
 */
/** A mapping with nothing in it, which is what an object field left blank saves. */
export function isEmptyMapping(value: unknown): boolean {
  return !!value && typeof value === 'object' && !Array.isArray(value) && !Object.keys(value).length;
}

export function resolveFallback(
  inside: string,
  values: Record<string, any>,
  hass?: any,
  read?: (name: string) => unknown,
  shield?: (text: string) => string,
): string | undefined {
  if (inside.startsWith(ESCAPE)) return undefined;

  const [name, ...steps] = withoutOptional(inside).split('|');
  if (!steps.some(answersUnset)) return undefined;
  // A mapping or list is set, so ordinary substitution has had its turn: whatever it left,
  // it left on purpose, and this pass would only write it out as text it was never meant to be.
  const value = values[name];
  // With `?`, a mapping with nothing in it is a blank field, missing like empty text, so a
  // `default:` or `or:` stands in for it the same way (#346).
  if (isOptional(inside) && isEmptyMapping(value)) {
    return applyTransform(steps.join('|'), undefined, hass, values, read, shield);
  }
  if (value && typeof value === 'object' && !takesStructure(firstStep(steps.join('|')), value)) return undefined;
  return applyTransform(steps.join('|'), values[name], hass, values, read, shield);
}

// The parts of a template that get substituted into, and so the only places a placeholder
// can do anything.
// A function template's result (#307) is one too. Its `name:` is filled in as well, for the
// report's label, and is read by visibilityReads as something only shown. placeholders.ts
// keeps a longer list of its own, for offering every placeholder written anywhere - `let:`
// and `default:` values included - which is a different question from what a card must set.
const CONTENT_KEYS = ['card', 'badge', 'row', 'element', 'group', 'style', 'function'];

// Substitution reads one name and one value per entry, so everything here has to agree
// with that or the warnings would describe a card nobody is rendering.
export function variableName(entry: VariablesConfig | undefined): string | undefined {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return undefined;
  return Object.keys(entry)[0];
}

const firstKey = variableName;

/**
 * Variables as a flat list of one name each, whatever shape they were written in.
 *
 * Substitution reads one name and one value per entry, so a mapping - which is how people
 * naturally write these, and how the README's own example wrote them - used to lose every
 * key after the first without saying anything. Flattening here fixes that everywhere at
 * once, since resolution, substitution and the warnings all read the result.
 */
// How far into a nested value the dotted names go. Three is past anything a card writes by
// hand, and stops a big mapping turning into a hundred names to substitute.
const MAX_FLATTEN_DEPTH = 3;

/*
 * A variable whose value is a mapping can be reached a piece at a time as well as whole:
 * `[[room]]` is the mapping, `[[room.light]]` is what is in it. That is what lets one
 * `for_each` item carry a room's light, its sensor and its icon together rather than
 * flattening all three into prefixed names by hand.
 */
function addDotted(name: string, value: unknown, entries: VariablesConfig[], depth: number): void {
  if (depth >= MAX_FLATTEN_DEPTH) return;
  // A list is reached whole or not at all: its entries have no names to speak of.
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const [key, inner] of Object.entries(value)) {
    const dotted = `${name}.${key}`;
    entries.push({ [dotted]: inner });
    addDotted(dotted, inner, entries, depth + 1);
  }
  addChosen(name, value as Record<string, unknown>, entries, depth);
}

/*
 * The dotted names under one mapping, as suffixes (`.light`, `.light.entity`) with their
 * values, in the order addDotted gives them. They depend on the value alone, not the name it
 * is set under, so they are worked out once per mapping and kept against it (#456): every
 * nested build of a card reads its whole scope again, every item template's body included,
 * and a dashboard with many item templates spent most of its build walking the same
 * mappings over and over. A WeakMap, as compiled.ts does, so a config that is replaced lets
 * its entry go.
 */
const DOTTED_SUFFIXES = new WeakMap<object, [string, unknown][]>();
function dottedSuffixes(value: object): [string, unknown][] {
  let found = DOTTED_SUFFIXES.get(value);
  if (!found) {
    const entries: VariablesConfig[] = [];
    addDotted('', value, entries, 0);
    found = entries.map((entry) => {
      const key = Object.keys(entry)[0];
      return [key, entry[key]];
    });
    DOTTED_SUFFIXES.set(value, found);
  }
  return found;
}

// Whether a value has dotted names under it at all: a mapping, not a list.
function isDottable(value: unknown): value is object {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** The dotted names one value gives under a name, one entry each; none for anything but a mapping. */
export function dottedEntries(name: string, value: unknown): VariablesConfig[] {
  if (!isDottable(value)) return [];
  return dottedSuffixes(value).map(([suffix, inner]) => ({ [name + suffix]: inner }));
}

/*
 * HA's `choose` selector saves every field the user filled in, plus `active_choice` naming
 * the one picked (discussion #346). `[[name.chosen]]` is that one's value, so a template
 * does not need an `if:` chain on active_choice to pull it out. A choice the user actually
 * called `chosen` keeps its own name; nothing is added when the picked field is missing.
 */
function addChosen(name: string, value: Record<string, unknown>, entries: VariablesConfig[], depth: number): void {
  const picked = value.active_choice;
  if (typeof picked !== 'string' || picked === 'active_choice' || 'chosen' in value) return;
  if (!Object.prototype.hasOwnProperty.call(value, picked)) return;
  const dotted = `${name}.chosen`;
  entries.push({ [dotted]: value[picked] });
  addDotted(dotted, value[picked], entries, depth + 1);
}

/**
 * The variables a card actually wrote. normaliseVariables adds a dotted name for every key
 * inside a mapping, so `[[room.light]]` can reach into `room` - right for substitution,
 * wrong for an editor, which then listed `room.light` beside `room`, warned it was never
 * used, and wrote it back into the config as if the card had set it. A card variable holds
 * a whole card, so it hit this every time.
 *
 * Dotted copies of a mapping set alongside them are left out too: earlier versions of the
 * editor saved exactly those, and they are derived, not the card's own.
 */
export function ownVariables(variables: unknown): VariablesConfig[] {
  const entries: VariablesConfig[] = [];
  const add = (entry: unknown): void => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    for (const [name, value] of Object.entries(entry)) entries.push({ [name]: value });
  };
  if (Array.isArray(variables)) variables.forEach(add);
  else add(variables);

  const isMapping = (value: unknown): boolean => !!value && typeof value === 'object' && !Array.isArray(value);
  const mappings = new Set(
    entries.filter((entry) => isMapping(Object.values(entry)[0])).map((entry) => Object.keys(entry)[0]),
  );
  return entries.filter((entry) => {
    const name = Object.keys(entry)[0];
    const dot = name.indexOf('.');
    return dot < 0 || !mappings.has(name.slice(0, dot));
  });
}

/*
 * What one entry normalises to, kept per entry object (#471). A nested build's list is the
 * outer build's list again with a few values of its own in front, so the same entries - and
 * every dotted name under each mapping in them - were read over again for every copy, every
 * fill and every value read. The entries handed out are never changed, only read and listed.
 */
const NORMALISED = new WeakMap<object, { value: unknown; out: VariablesConfig[] }>();

function normaliseEntry(entry: Record<string, unknown>): VariablesConfig[] {
  const names = Object.keys(entry);
  // Only an entry of one name is kept: those are what lists are made of. A mapping of many
  // names is what someone wrote, and is read fresh each time.
  const single = names.length === 1;
  const known = single ? NORMALISED.get(entry) : undefined;
  if (known && known.value === entry[names[0]]) return known.out;
  const out: VariablesConfig[] = [];
  for (const [name, value] of Object.entries(entry)) {
    out.push({ [name]: value });
    if (isDottable(value)) for (const [suffix, inner] of dottedSuffixes(value)) out.push({ [name + suffix]: inner });
  }
  if (!single || !out.length) return out;
  // An entry already one plain name is its own normal form, so a list read twice hands out the same objects.
  if (out.length === 1) out[0] = entry as VariablesConfig;
  NORMALISED.set(entry, { value: entry[names[0]], out });
  return out;
}

export function normaliseVariables(variables: unknown): VariablesConfig[] {
  const entries: VariablesConfig[] = [];
  const add = (entry: unknown): void => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    for (const each of normaliseEntry(entry as Record<string, unknown>)) entries.push(each);
  };

  if (Array.isArray(variables)) variables.forEach(add);
  else add(variables);
  return entries;
}

/**
 * Passed variables take precedence over the template's defaults, so only the first
 * definition of each name is kept. Order alone is not enough once substitution loops:
 * a default would otherwise win whenever the placeholder is introduced by an earlier
 * substitution rather than being present in the template from the start.
 */
export function firstDefinitionWins(variableArray: VariablesConfig[]): VariablesConfig[] {
  const seen = new Set<string>();
  return variableArray.filter((variable) => {
    const key = firstKey(variable);
    if (key === undefined || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/*
 * Declarations can be written as a mapping keyed by name as well as a list (discussion #223):
 * `colour: red` declares colour with red as its default, `colour: {selector: ...}` is the
 * whole declaration, and `colour:` with nothing declares the name alone. An object is always
 * read as the declaration, so a mapping default has to be written under `default:`. Returned
 * as the list everything else reads; a list is handed back as it is, anything else is empty.
 */
export function declarationList(variables: unknown): any[] {
  if (Array.isArray(variables)) return variables;
  if (!variables || typeof variables !== 'object') return [];
  return Object.entries(variables).map(([name, value]) =>
    value && typeof value === 'object' && !Array.isArray(value)
      ? { ...value, name }
      : value === null || value === undefined
        ? { name }
        : { name, default: value },
  );
}

/**
 * A template's `variables:` with more declarations added after its own, in the shape it was
 * written in: a mapping (#223) gains a key per name, anything else becomes a list.
 */
export function addDeclarations(variables: unknown, added: VariableDeclaration[]): any {
  if (variables && typeof variables === 'object' && !Array.isArray(variables)) {
    const out: Record<string, unknown> = { ...variables };
    for (const { name, ...rest } of added) out[name] = rest;
    return out;
  }
  return [...(Array.isArray(variables) ? variables : []), ...added];
}

/** Whether a template's `variables:` is something declarations can be read from: a list, a mapping, or nothing. */
export function isDeclarationsShape(variables: unknown): boolean {
  return variables === undefined || variables === null || typeof variables === 'object';
}

/** A template with mapping declarations turned into the list form; any other template as it was. */
export function withDeclarationList<T extends TemplateConfig>(template: T): T {
  const declared = (template as any)?.variables;
  if (!declared || typeof declared !== 'object' || Array.isArray(declared)) return template;
  return { ...template, variables: declarationList(declared) };
}

/** The variables a template declares, dropping any entry substitution could not use. */
export function getDeclarations(template: TemplateConfig | undefined): VariableDeclaration[] {
  const declared = declarationList(template?.variables);
  if (!declared.length) return [];

  const seen = new Set<string>();
  const declarations: VariableDeclaration[] = [];
  // Worked out the first time a declaration names a type of its own, which most never do.
  let types: Record<string, Record<string, unknown>> | undefined;
  const typesHere = (): Record<string, Record<string, unknown>> => (types ??= typesOf(template));
  for (const entry of declared) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    // A note (#509) is text for the editor, not a variable.
    if (isNoteEntry(entry)) continue;
    const name = entry.name;
    if (typeof name !== 'string' || !name.trim() || seen.has(name)) continue;
    seen.add(name);
    declarations.push(withSingularDefault(withNamedType(entry, typesHere, sayUnknownFieldType)));
  }
  return declarations;
}

/*
 * Named variable types (#472): a declaration shape written once and named, so a list of twenty
 * colours offered by four variables is not written four times. They live under
 * `decluttering_types:` on the dashboard (and the library dashboard) and under a template's own
 * `types:`, which wins a name the two share. A declaration saying `type: colour_picker` takes
 * the type's keys and then its own over them, top-level keys only. A type may say one of the
 * built-in types (`type: number` with a range) and that then works as it always has; it may not
 * name another type of its own, and it may not take a built-in's name - the built-in would win.
 *
 * Everything that reads declarations reads them through getDeclarations, so this is the one
 * place they are put together. The dashboard's types ride on the template copy under a symbol,
 * as the view's values do, so nothing written in YAML can reach them and an export never
 * carries them by accident.
 */
export const TYPES_KEY = 'types';
export const SHARED_TYPES = Symbol('decluttering shared types');

// The keys a field of an object selector can carry: what Home Assistant reads, and `default:`.
const FIELD_KEYS = ['label', 'required', 'selector', 'default'];

const isPlainMapping = (value: unknown): value is Record<string, any> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// What has already been said about a type, so a card rebuilding says each thing once a page.
const typeProblemsSaid = new Set<string>();

function sayOnce(key: string, params: Record<string, string>, variable?: string): void {
  const said = `${key}\u0000${JSON.stringify(params)}`;
  if (typeProblemsSaid.has(said)) return;
  typeProblemsSaid.add(said);
  warn({ kind: 'other', message: localize(key, params), variable });
}

/** Whether a name is one of the card's own types, which a type of somebody's own can never be. */
export function isBuiltinType(name: unknown): boolean {
  return typeof name === 'string' && VARIABLE_TYPES.includes(name);
}

/*
 * The types a list of type mappings gives, later ones winning a name, with any a declaration
 * could not use left out and said once: one under a built-in's name, and one that is not a
 * mapping. A type naming another type of its own keeps its other keys and loses that one.
 */
export function usableTypes(...layers: unknown[]): Record<string, Record<string, unknown>> {
  const out: Record<string, Record<string, unknown>> = Object.create(null);
  for (const layer of layers) {
    if (!isPlainMapping(layer)) continue;
    for (const [name, written] of Object.entries(layer)) {
      if (isBuiltinType(name)) {
        sayOnce('warn.type_builtin_name', { type: name });
        continue;
      }
      if (!isPlainMapping(written)) continue;
      // A type's name is the key it is under; a `name:` inside it would rename the variable.
      const rest: Record<string, unknown> = { ...written };
      delete rest.name;
      if (rest.type !== undefined && !isBuiltinType(rest.type)) {
        sayOnce('warn.type_of_type', { type: name, named: String(rest.type), types: VARIABLE_TYPES.join(', ') });
        delete rest.type;
      }
      out[name] = rest;
    }
  }
  return out;
}

/** The types a template can name: the ones it was given from its dashboard, then its own `types:` over them. */
export function typesOf(template: unknown): Record<string, Record<string, unknown>> {
  if (!isPlainMapping(template)) return Object.create(null);
  return usableTypes((template as any)[SHARED_TYPES], (template as any)[TYPES_KEY]);
}

/** Who to tell about a `type:` nobody defines: the variable, the field when it is one, and the name. */
type UnknownType = (variable: string, field: string | undefined, type: string) => void;

// A field naming a type nobody defines would lose it without a word, so it is said once.
function sayUnknownFieldType(variable: string, field: string | undefined, type: string): void {
  if (field === undefined) return;
  sayOnce('warn.unknown_field_type', { name: variable, field, type, types: VARIABLE_TYPES.join(', ') }, variable);
}

/*
 * A declaration with the type it names put underneath it. A name that is not a type is left
 * as written: the editor already says so when it draws the field, and the lint says so too.
 */
export function withNamedType<T extends Record<string, any>>(
  entry: T,
  types: () => Record<string, Record<string, unknown>>,
  unknown: UnknownType = () => undefined,
): T {
  let out: Record<string, any> = entry;
  const type = entry.type;
  if (typeof type === 'string' && !isBuiltinType(type)) {
    const base = types()[type];
    if (base) {
      out = { ...base, ...entry };
      // The declaration's own `type:` was the name, so the type's built-in one, if any, takes its place.
      if (base.type === undefined) delete out.type;
      else out.type = base.type;
      out = withOwnMultiple(out, entry);
    } else {
      unknown(String(entry.name), undefined, type);
    }
  }
  return withTypedFields(out, String(entry.name), types, unknown, 0) as T;
}

/*
 * #617: `multiple:` written beside `type:` says whether an object selector the type gives
 * takes a list of objects or one, so one type serves as both. Only an object selector from
 * the type is changed: a selector written beside it is used as written, and any other kind
 * keeps what its type says (`multiple:` with `allowed:` already makes a dropdown take several).
 */
function withOwnMultiple(merged: Record<string, any>, own: Record<string, any>): Record<string, any> {
  if (typeof own.multiple !== 'boolean' || own.selector !== undefined) return merged;
  const object = merged.selector?.object;
  if (object !== null && object !== undefined && !isPlainMapping(object)) return merged;
  if (!merged.selector || !('object' in merged.selector)) return merged;
  if ((object?.multiple === true) === own.multiple) return merged;
  return { ...merged, selector: { ...merged.selector, object: { ...(object ?? {}), multiple: own.multiple } } };
}

/*
 * The fields of an object selector may name a type too, the colour picker four fields share.
 * A field that does takes the type's keys under its own, gets its selector from a built-in
 * `type:` the way a declaration does, and keeps only the keys a field can carry - a type
 * written for variables has a description and a group a field has nowhere to put. A field
 * that names no type is left exactly as written.
 */
function withTypedFields(
  declaration: Record<string, any>,
  variable: string,
  types: () => Record<string, Record<string, unknown>>,
  unknown: UnknownType,
  depth: number,
): Record<string, any> {
  const object = declaration.selector?.object;
  // An object field can hold an object of its own; five deep is past anything anyone writes.
  if (!isPlainMapping(object) || !isPlainMapping(object.fields) || depth > 5) return declaration;
  let changed = false;
  const fields: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(object.fields)) {
    const resolved = isPlainMapping(field) ? typedField(key, field, variable, types, unknown, depth) : field;
    if (resolved !== field) changed = true;
    fields[key] = resolved;
  }
  if (!changed) return declaration;
  return { ...declaration, selector: { ...declaration.selector, object: { ...object, fields } } };
}

function typedField(
  key: string,
  field: Record<string, any>,
  variable: string,
  types: () => Record<string, Record<string, unknown>>,
  unknown: UnknownType,
  depth: number,
): Record<string, any> {
  if (!('type' in field)) return withTypedFields(field, variable, types, unknown, depth + 1);
  let merged: Record<string, any> = field;
  const type = field.type;
  if (typeof type === 'string' && !isBuiltinType(type)) {
    const own: Record<string, any> = { ...field };
    delete own.type;
    const base = types()[type];
    if (base) merged = withOwnMultiple({ ...base, ...own }, own);
    else {
      unknown(variable, key, type);
      merged = own;
    }
  }
  // Home Assistant wants a selector on every field, so one with nothing better is a text box.
  const selector =
    merged.selector ?? declarationSelector({ ...merged, name: `${variable}.${key}` } as VariableDeclaration);
  const out: Record<string, any> = {};
  for (const name of FIELD_KEYS) if (merged[name] !== undefined) out[name] = merged[name];
  out.selector = selector;
  return withTypedFields(out, variable, types, unknown, depth + 1);
}

/**
 * Every `type:` a template's declarations and their object fields name that no type answers
 * to, for the lint: the variable, the field when it is one, and the name written.
 */
export function unknownTypes(
  template: TemplateConfig | undefined,
  types: Record<string, Record<string, unknown>> = typesOf(template),
): { variable: string; field?: string; type: string; index: number }[] {
  const found: { variable: string; field?: string; type: string; index: number }[] = [];
  declarationList(template?.variables).forEach((entry, index) => {
    if (!isPlainMapping(entry) || typeof entry.name !== 'string') return;
    withNamedType(
      entry,
      () => types,
      (variable, field, type) => {
        found.push(field === undefined ? { variable, type, index } : { variable, field, type, index });
      },
    );
  });
  return found;
}

/**
 * The names of the types of its own a template's declarations use, each type's own fields
 * followed too, so an object type built on a colour type brings the colour type with it.
 */
export function typesUsed(
  template: TemplateConfig | undefined,
  types: Record<string, Record<string, unknown>> = typesOf(template),
): string[] {
  const used: string[] = [];
  const visit = (entry: unknown): void => {
    if (!isPlainMapping(entry)) return;
    const type = entry.type;
    if (typeof type === 'string' && !isBuiltinType(type) && types[type] && !used.includes(type)) {
      used.push(type);
      visit(types[type]);
    }
    const fields = entry.selector?.object?.fields;
    if (isPlainMapping(fields)) for (const field of Object.values(fields)) visit(field);
  };
  for (const entry of declarationList(template?.variables)) visit(entry);
  return used;
}

/*
 * `defaults:` is what people keep writing - the dashboard's own key is the plural
 * `decluttering_defaults` - and until it was read as well it was silently ignored
 * (discussion #175). Both spellings mean the same thing everywhere, with no warning for
 * either; written both ways, `default:` wins a name the two share.
 */
export const DEFAULTS_ALIAS = 'defaults';

/*
 * A declaration's default is one value, so there is nothing to merge: `default:` wins when
 * both are written, and `defaults:` alone is read as it. A declaration that only wrote the
 * singular is handed back as it was, so nothing that compares declarations sees a change.
 */
function withSingularDefault(entry: VariableDeclaration): VariableDeclaration {
  if (!Object.prototype.hasOwnProperty.call(entry, DEFAULTS_ALIAS)) return entry;
  const { [DEFAULTS_ALIAS]: alias, ...rest } = entry as VariableDeclaration & { defaults?: unknown };
  return 'default' in rest ? rest : { ...rest, default: alias };
}

/** A variables list as written, one entry per name, without the dotted names a mapping adds. */
function writtenEntries(variables: unknown): VariablesConfig[] {
  const entries: VariablesConfig[] = [];
  const add = (entry: unknown): void => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
    for (const [name, value] of Object.entries(entry)) entries.push({ [name]: value });
  };
  if (Array.isArray(variables)) variables.forEach(add);
  else add(variables);
  return entries;
}

/**
 * A template's `default:` list with its `defaults:` list folded in underneath, so a name
 * written in both takes the singular's value - whole, a mapping included, so `[[room]]` and
 * `[[room.light]]` never come from different lists. A template with no `defaults:` gets its
 * own `default:` back exactly as written. Everything that reads a template's defaults reads
 * them through here.
 */
export function templateDefaults(template: TemplateConfig | undefined): any {
  const alias = (template as any)?.[DEFAULTS_ALIAS];
  if (alias === undefined || alias === null) return template?.default;
  const own = writtenEntries(template?.default);
  const named = new Set(own.map((entry) => Object.keys(entry)[0]));
  return [...own, ...writtenEntries(alias).filter((entry) => !named.has(Object.keys(entry)[0]))];
}

/**
 * Where a template copy carries the values its view sets, which sit above the template's
 * own defaults. A symbol rather than a key, so nothing written in YAML can reach it and an
 * exported template never carries it.
 */
export const VIEW_VALUES = Symbol('decluttering view values');

/**
 * Where a template copy carries the values `decluttering_template_defaults:` gives that one
 * template by name (#595). They sit under the view's values and over the template's own
 * defaults, and ride on a symbol for the same reason: an exported template never carries them.
 */
export const TEMPLATE_VALUES = Symbol('decluttering template values');

/*
 * `decluttering_let:` on the dashboard, a view or a section (discussion #162): values worked
 * out per card exactly as a template's `let:` is - from that card's own variables, placeholders
 * and all - and, like it, beyond a card's reach. They ride on the template copy under a symbol,
 * as the view's values do, one layer per place they were written, nearest first, so the trace
 * can say which.
 */
export const OUTER_LET = Symbol('decluttering outer let');

/** Where a `decluttering_let:` value was written, as the trace names it. */
export type LetSource = 'section_let' | 'view_let' | 'dashboard_let';

export interface LetLayer {
  from: LetSource;
  values: VariablesConfig[];
}

/** The `decluttering_let:` layers a template copy carries, nearest first. */
export function outerLet(template: TemplateConfig | undefined): LetLayer[] {
  const layers = (template as any)?.[OUTER_LET];
  return Array.isArray(layers) ? layers : [];
}

/** The `default:` values - and `defaults:`, the same thing spelled plural - in whichever shape they were written. */
function defaultList(template: TemplateConfig | undefined): VariablesConfig[] {
  return normaliseVariables(templateDefaults(template));
}

/**
 * Every value that will be substituted, in the order that decides which wins: what the
 * instance passes, then what its view sets, then what a declaration defaults to, then the
 * older `default:` list.
 */
export function resolveVariables(
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig | undefined,
): VariablesConfig[] {
  const combined: VariablesConfig[] = [];
  // `let:` values are the template's own internals, so they come first and win even over
  // what an instance passes - a card overriding a derived value would break the template
  // from the outside, invisibly.
  combined.push(...normaliseVariables(template?.let));
  // Then the section's, the view's and the dashboard's, in that order: the template's own
  // `let:` knows the template best, and the nearer a value was written the more it means.
  for (const layer of outerLet(template)) combined.push(...normaliseVariables(layer.values));
  combined.push(...normaliseVariables(variables));
  // The view is closer to the card than the template is: a room page that says
  // `room: kitchen` means every card on it, whatever the template would have picked.
  combined.push(...normaliseVariables((template as any)?.[VIEW_VALUES]));
  // Then what the dashboard says for this template alone, over anything the template says.
  combined.push(...normaliseVariables((template as any)?.[TEMPLATE_VALUES]));
  const declarations = getDeclarations(template);
  for (const declaration of declarations) {
    // A declaration that only names a variable says nothing about its value, and must not
    // shadow a `default:` entry with undefined. A mapping default gets its dotted names too,
    // as one in the `default:` list does, so `[[colours.on]]` reads it.
    if ('default' in declaration) combined.push(...normaliseEntry({ [declaration.name]: declaration.default }));
  }
  combined.push(...defaultList(template));
  return withObjectFieldDefaults(firstDefinitionWins(withInheritedValues(combined)), declarations);
}

/*
 * #594: a value that reads its own name - `color: '[[color|default:red]]'` - reads the value
 * the name would have had without it: the next definition further down the order above. That
 * one, and its dotted names when it is a mapping, is copied under a hidden name the reads are
 * pointed at, so a template default can sit over a dashboard-wide one and still fall back to
 * its own. A lower definition that reads itself too reads the one below it, and so on. With
 * nothing below, the hidden name is unset, and `default:`, `or:` and `?` work as for any other.
 * Only a placeholder's head counts - `[[color]]`, `[[color.on|upper]]`, `[[a.[[color]]]]` - not
 * a step's argument, and not an escaped `[[!color]]`, which is text.
 */
/*
 * The hidden name is the name its author wrote behind a Unicode noncharacter, one per layer:
 * noncharacters are set aside for a program's own use, so no name, value or key a user writes
 * can look like one, and taking them out again never touches anything the user wrote.
 */
export const BASE_PREFIX = '\uFDD0';

/** Whether a variable is one only the build reads: a value set under `clean:` (#524) or one a self-read falls back to (#594). */
export function isHiddenName(name: string): boolean {
  return isCleanName(name) || name.startsWith(BASE_PREFIX);
}

const BASE_NAMES = new RegExp(BASE_PREFIX, 'g');

/** Text with every hidden fallback name (#594) said as the name its author wrote. */
export function withoutBaseNames(text: string): string {
  return text.includes(BASE_PREFIX) ? text.replace(BASE_NAMES, '') : text;
}

/** How many self-reads the variables point at a value below them (#594): each is one more step for the build. */
export function selfReadSteps(list: VariablesConfig[]): number {
  const json = JSON.stringify(list);
  if (!json.includes(BASE_PREFIX)) return 0;
  return new Set(json.match(new RegExp(`\\[\\[${BASE_PREFIX}+[^.|?\\]]*`, 'g'))).size;
}

const escapeForPattern = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/*
 * Whether a dotted name read at `path` is the value there reading itself (#658): that very
 * name, one it sits under, or one under it. Any other is another entry of the same mapping,
 * read by the usual order. A name cut short by a placeholder inside it - `m.` in
 * `[[m.[[which]]]]` - can only be told to be under the path.
 */
function isSelfRead(ref: string, path: string, cutShort: boolean): boolean {
  if (ref.startsWith(`${path}.`)) return true;
  return !cutShort && (ref === path || path.startsWith(`${ref}.`));
}

/**
 * The value with every self-read of the variable `name` made to read `to` instead; `found`
 * says whether it had any. `at` is the name the value is set under: the variable's own, or a
 * dotted one under it. Entries of a list have no names, so all of a list is read at its own.
 */
function pointedAt(
  value: unknown,
  name: string,
  to: string | undefined,
  at: string = name,
): { value: unknown; found: boolean } {
  const pattern = new RegExp(
    `\\[\\[(${escapeForPattern(name)})((?:\\.(?:[^[|?\\]]|\\[(?!\\[))*)?)(?=(\\[\\[)|[|?\\]])`,
    'g',
  );
  let found = false;
  const walk = (node: unknown, path: string, inList: boolean): unknown => {
    if (typeof node === 'string') {
      if (!node.includes('[[')) return node;
      return node.replace(pattern, (whole: string, head: string, rest: string, inner: string | undefined) => {
        if (!isSelfRead(head + rest, path, inner !== undefined)) return whole;
        found = true;
        return to === undefined ? whole : `[[${to}${rest}`;
      });
    }
    if (Array.isArray(node)) return node.map((item) => walk(item, path, true));
    if (isPlainMapping(node)) {
      const out: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(node)) out[key] = walk(item, inList ? path : `${path}.${key}`, inList);
      return out;
    }
    return node;
  };
  const out = walk(value, at, false);
  return { value: found ? out : value, found };
}

/*
 * Whether a list or mapping has a placeholder anywhere in its values, remembered per object: a
 * large list of entries - rooms, floors, devices - is read for self-reads on every build and
 * every copy, and nearly always holds none. Config is never changed in place.
 */
const HOLDS_BRACKETS = new WeakMap<object, boolean>();
function holdsBrackets(value: unknown): boolean {
  if (typeof value === 'string') return value.includes('[[');
  if (!value || typeof value !== 'object') return false;
  const known = HOLDS_BRACKETS.get(value);
  if (known !== undefined) return known;
  const items = Array.isArray(value) ? value : isPlainMapping(value) ? Object.values(value) : [];
  const found = items.some(holdsBrackets);
  HOLDS_BRACKETS.set(value, found);
  return found;
}

/** Whether some text in a value passes `test`; one with no placeholder in it never does. */
function someText(value: unknown, test: (text: string) => boolean): boolean {
  if (typeof value === 'string') return test(value);
  if (!holdsBrackets(value)) return false;
  if (Array.isArray(value)) return value.some((item) => someText(item, test));
  if (isPlainMapping(value)) return Object.values(value).some((item) => someText(item, test));
  return false;
}

/** Whether some text in a value holds `text`: a cheap look before a pattern is built for it. */
function holdsText(value: unknown, text: string): boolean {
  return someText(value, (each) => each.includes(text));
}

/**
 * Whether a value reads a name, or any dotted name under it, as a placeholder head - an entry
 * of a mapping reading another entry included, which readsItself leaves out (#658).
 */
export function readsNameWithin(value: unknown, name: string): boolean {
  if (!holdsText(value, `[[${name}`)) return false;
  const pattern = new RegExp(`\\[\\[${escapeForPattern(name)}(?=[.|?\\]])`);
  return someText(value, (each) => pattern.test(each));
}

/** Whether a value reads its own name as a placeholder head (#594). */
export function readsItself(value: unknown, name: string): boolean {
  return holdsText(value, `[[${name}`) && pointedAt(value, name, undefined).found;
}

/** A self-reading value as the build reads it, its self-reads pointed at the hidden name below (#594). */
export function asBuildReads(value: unknown, name: string): unknown {
  return pointedAt(value, name, `${BASE_PREFIX}${name}`).value;
}

/*
 * #646: whether an entry's value reads its own name, remembered per entry. A nested build
 * hands its variables down to every build inside it as the same entry objects, so each was
 * looked through again by every one of them. Config is never changed in place.
 */
const READS_ITSELF = new WeakMap<object, boolean>();
function entryReadsItself(entry: VariablesConfig, key: string): boolean {
  const known = READS_ITSELF.get(entry);
  if (known !== undefined) return known;
  const found = readsItself(entry[key], key);
  READS_ITSELF.set(entry, found);
  return found;
}

/*
 * The variables, in the order that decides which wins, with each self-read pointed at the value
 * below it (#594). In a mapping, only an entry reading its own name does: `fg: '[[m.bg]]'` in
 * `m` reads another entry, so it is left as written and reads what `m.bg` is - this mapping's
 * own `bg`, else a lower one's (#658). A value that is not a mapping sits at the variable's
 * own name, so any read of a name under it is a self-read.
 */
export function withInheritedValues(list: VariablesConfig[]): VariablesConfig[] {
  let out = list;
  const names: string[] = [];
  const seen = new Set<string>();
  for (const entry of list) {
    const key = firstKey(entry);
    if (key === undefined || seen.has(key) || isHiddenName(key)) continue;
    seen.add(key);
    /*
     * Only a name whose winning definition reads itself has anything to do, and most lists
     * have none: looking each name up again below cost a large dashboard more than the
     * build itself. Pointing one name's reads elsewhere never makes another read itself.
     */
    if (entryReadsItself(entry, key)) names.push(key);
  }
  if (!names.length) return list;
  for (const name of names) {
    let current = name;
    let from = 0;
    for (;;) {
      const at = out.findIndex((entry, index) => index >= from && firstKey(entry) === current);
      if (at < 0) break;
      const dotted = `${current}.`;
      let end = at + 1;
      while (end < out.length && firstKey(out[end])?.startsWith(dotted)) end++;
      if (!readsItself(out[at][current], name)) break;
      const hidden = `${BASE_PREFIX}${current}`;
      const next = out.slice();
      const whole = out[at][current];
      const pointed = pointedAt(whole, name, hidden).value;
      next[at] = { [current]: pointed };
      /*
       * The dotted names the mapping gave are given again by the mapping as it now is, so they
       * and it say the same: `chosen` holds the value of another entry, and is judged as that
       * one. A dotted name set on its own is judged by its own name.
       */
      const before = new Map(isDottable(whole) ? dottedSuffixes(whole) : []);
      const after = new Map(isDottable(pointed) ? dottedSuffixes(pointed) : []);
      for (let index = at + 1; index < end; index++) {
        const key = firstKey(out[index]) as string;
        const suffix = key.slice(current.length);
        const value = out[index][key];
        const derived = before.has(suffix) && before.get(suffix) === value;
        next[index] = {
          [key]: derived ? after.get(suffix) : pointedAt(value, name, hidden, name + suffix).value,
        };
      }
      // The definitions further down, under the hidden name; the originals stay, losing as before.
      const below: VariablesConfig[] = [];
      for (let index = end; index < out.length; index++) {
        const key = firstKey(out[index]);
        if (key === current || key?.startsWith(dotted))
          below.push({ [hidden + key.slice(current.length)]: out[index][key] });
      }
      out = [...next, ...below];
      if (!below.length) break;
      from = next.length;
      current = hidden;
    }
  }
  return out;
}

/*
 * #524: a declaration's `clean:` runs on its value before the template reads it. The value as
 * set - and its dotted names, when it is a mapping - moves to a hidden variable, and the
 * variable's own name gets the `clean:` text with `__this__` pointing at that hidden one, so
 * the passes fill it like any value made of placeholders. Only the build does this: the
 * editor, its checks and `show_if` read the value as set.
 */
export const CLEAN_PREFIX = '__clean_';

/** Whether a variable is one `clean:` hid a value as set under (#524). */
export function isCleanName(name: string): boolean {
  return name.startsWith(CLEAN_PREFIX);
}

/** The variable a hidden `clean:` name holds the value of: `pin` for `__clean_pin`. Any other name is itself. */
export function cleanedVariable(name: string): string {
  return isCleanName(name) ? name.slice(CLEAN_PREFIX.length) : name;
}

const CLEAN_NAME = new RegExp(`${CLEAN_PREFIX}[\\p{L}\\p{N}_-]+`, 'gu');

/** A message of ours, a condition or a name, with each hidden `clean:` name said as `__this__`, in brackets or not. */
export function sayingThis(text: string): string {
  return text.includes(CLEAN_PREFIX) ? text.replace(CLEAN_NAME, '__this__') : text;
}

// button-card's `[[[ ... ]]]` is JavaScript, not a placeholder, so it opens apart.
const tokensWith = (word: string): RegExp => new RegExp(`\\[\\[\\[(?=\\s)|\\[\\[|\\]\\]|${word}`, 'g');
const CLEAN_TOKENS = tokensWith(CLEAN_PREFIX);
const THIS_TOKENS = tokensWith('__this__(?!\\w)');
// A placeholder's own name can hold a space; one a step reads ends at anything that is not part of a word.
const HEAD_NAME = /[^.|?[\]]+/y;
const STEP_NAME = /[\p{L}\p{N}_-]+/uy;

interface NameAt {
  from: number;
  to: number;
  variable: string;
}

/*
 * Each place a word sits inside a placeholder of the text, in order. The brackets are counted,
 * so one counts once a placeholder around it has closed; the same letters in ordinary text are
 * the author's own. `nameAt` reads the rest of the name after the word, or gives undefined.
 */
function insidePlaceholders(
  text: string,
  tokens: RegExp,
  nameAt: (end: number, head: boolean) => string | undefined,
): NameAt[] {
  const found: NameAt[] = [];
  const open: { js: boolean; at: number; names: NameAt[] }[] = [];
  tokens.lastIndex = 0;
  for (let token = tokens.exec(text); token; token = tokens.exec(text)) {
    const from = token.index;
    const end = tokens.lastIndex;
    if (token[0] === ']]') {
      const closed = open.pop();
      if (closed && !closed.js) found.push(...closed.names);
    } else if (token[0].startsWith('[[')) {
      open.push({ js: token[0].length === 3, at: end, names: [] });
    } else {
      const around = open[open.length - 1];
      if (!around || /[\w.]/.test(text.charAt(from - 1))) continue;
      const variable = nameAt(end, /^!?$/.test(text.slice(around.at, from)));
      if (variable === undefined) continue;
      around.names.push({ from, to: end + variable.length, variable });
      tokens.lastIndex = end + variable.length;
    }
  }
  return found.sort((a, b) => a.from - b.from);
}

/** Each hidden `clean:` name inside a placeholder of the text (#662): where it sits and the variable it is for. */
function cleanNamesAt(text: string): NameAt[] {
  if (!text.includes(CLEAN_PREFIX)) return [];
  return insidePlaceholders(text, CLEAN_TOKENS, (end, head) => {
    const pattern = head ? HEAD_NAME : STEP_NAME;
    pattern.lastIndex = end;
    return pattern.exec(text)?.[0];
  });
}

/** The variables whose hidden `clean:` names the text's placeholders read, each once. */
export function cleanedVariablesIn(text: string): string[] {
  return [...new Set(cleanNamesAt(text).map(({ variable }) => variable))];
}

/** Text with every hidden `clean:` name inside a placeholder said as the `__this__` its author wrote (#662). */
export function withoutCleanNames(text: string): string {
  return text?.includes(CLEAN_PREFIX) ? withNames(text, cleanNamesAt(text), '__this__') : text;
}

// The text with each of the names found in it said another way.
function withNames(text: string, names: NameAt[], said: string): string {
  let out = '';
  let kept = 0;
  for (const { from, to } of names) {
    out += text.slice(kept, from) + said;
    kept = to;
  }
  return out + text.slice(kept);
}

// One string of a JSON text; unrolled, so a very long one does not run the engine out of stack.
const JSON_STRING = /"[^"\\]*(?:\\.[^"\\]*)*"/g;

/** The same for a config's JSON, string by string: the brackets of a list in a list open no placeholder. */
export function jsonWithoutCleanNames(json: string): string {
  if (!json.includes(CLEAN_PREFIX)) return json;
  return json.replace(JSON_STRING, (text) =>
    text.includes(CLEAN_PREFIX) ? JSON.stringify(withoutCleanNames(JSON.parse(text))) : text,
  );
}

/*
 * The variables with each declaration's `clean:` put over the value it is set to (#524). `__this__`
 * is that value inside a placeholder only: in ordinary text it is text, as any other name is.
 */
export function withCleanedValues(list: VariablesConfig[], declarations: VariableDeclaration[]): VariablesConfig[] {
  let out = list;
  for (const declaration of declarations) {
    const clean = declaration.clean;
    if (typeof clean !== 'string' || !clean.trim()) continue;
    const name = declaration.name;
    if (!out.some((entry) => firstKey(entry) === name)) continue;
    const hidden = `${CLEAN_PREFIX}${name}`;
    const text = withNames(
      clean,
      insidePlaceholders(clean, THIS_TOKENS, () => ''),
      hidden,
    );
    const dotted = `${name}.`;
    const next: VariablesConfig[] = [];
    for (const entry of out) {
      const key = firstKey(entry);
      if (key === name) next.push({ [name]: text }, { [hidden]: entry[key] });
      else if (key?.startsWith(dotted)) next.push({ [hidden + key.slice(name.length)]: entry[key] });
      else next.push(entry);
    }
    out = next;
  }
  return out;
}

/*
 * #482: an object selector's fields can say `default:` - often through a named type - and a
 * field the card leaves out is built with it, the way a variable's own default stands in. An
 * object the card never sets is made from the defaults alone; a list of objects has each
 * entry filled, and an unset list stays unset, having no entry to fill. A field the card
 * sets, even to nothing, is kept. Top-level fields only.
 */

/** The defaults an object selector's fields declare, by field name, or undefined when none do. */
export function fieldDefaults(declaration: VariableDeclaration): Record<string, unknown> | undefined {
  const fields = declaration.selector?.object?.fields;
  if (!isPlainMapping(fields)) return undefined;
  let out: Record<string, unknown> | undefined;
  for (const [key, field] of Object.entries(fields)) {
    if (isPlainMapping(field) && 'default' in field && field.default !== undefined) {
      (out ??= {})[key] = field.default;
    }
  }
  return out;
}

/*
 * #485: a field default can read another field of its own entry, `[[__this__.name]]` - what
 * the card set there, else that field's own default. Worked out per entry as it is filled, in
 * the order the fields read each other; a field caught in a loop, or one nothing sets, is left
 * as written, to read as an unset variable does. Everything else in the default is the
 * build's. A whole-value reference is the field's value itself, type and all; inside text a
 * plain one is the text. Steps after the reference need the value at the head of the
 * placeholder: a string becomes a quoted literal (#398). One a quote cannot hold - a bar, a
 * bracket, a `?` or a quote of its own - or a number, mapping or nothing at all goes in as a
 * variable of its own, named for the entry, so a value never changes the placeholder around
 * it: it is read exactly as the same field read by its own name would be.
 */
export const THIS_PREFIX = '__this__.';
const THIS_REF = /\[\[__this__\.([^|[\]?.]+)((?:[^\][]|\[(?!\[))*)\]\]/g;

const has = (object: object, key: string): boolean => Object.prototype.hasOwnProperty.call(object, key);

interface FieldRead {
  state: 'set' | 'unset' | 'loop';
  value?: unknown;
}

function thisDefaults(
  entry: Record<string, unknown>,
  defaults: Record<string, unknown>,
  missing: string[],
  path: string,
  extras: VariablesConfig[],
): Record<string, unknown> {
  const done = new Map<string, FieldRead>();
  const reading = new Set<string>();
  const read = (field: string): FieldRead => {
    const known = done.get(field);
    if (known) return known;
    // Own fields only: `constructor` and `toString` are in every object, and are not fields.
    if (has(entry, field)) return { state: 'set', value: entry[field] };
    if (!has(defaults, field)) return { state: 'unset' };
    if (reading.has(field)) return { state: 'loop' };
    reading.add(field);
    let loop = false;
    const fill = (text: string): unknown => {
      const one = (name: string, tail: string): string | undefined => {
        if (tail && !/^[|?]/.test(tail)) return undefined;
        const got = read(name);
        if (got.state === 'loop') loop = true;
        if (got.state !== 'set') return undefined;
        const value = got.value;
        const steps = tail.replace(/\?$/, '');
        const quotable = typeof value === 'string' && value !== '' && !/[|[\]?']/.test(value);
        if (!steps && (typeof value === 'number' || typeof value === 'boolean' || quotable)) return String(value);
        if (steps && quotable) return `[['${value}'${tail}]]`;
        const own = `${THIS_PREFIX}${path}.${name}`;
        if (!extras.some((each) => firstKey(each) === own)) extras.push({ [own]: value });
        return `[[${own}${tail}]]`;
      };
      const single = /^\[\[__this__\.([^|[\]?.]+)(\??)\]\]$/.exec(text);
      if (single) {
        const got = read(single[1]);
        if (got.state === 'loop') loop = true;
        return got.state === 'set' ? got.value : text;
      }
      return text.replace(THIS_REF, (whole, name: string, tail: string) => one(name, tail) ?? whole);
    };
    const walk = (value: unknown): unknown => {
      if (typeof value === 'string') return value.includes('[[__this__.') ? fill(value) : value;
      if (Array.isArray(value)) return value.map(walk);
      if (!isPlainMapping(value)) return value;
      const out: Record<string, unknown> = {};
      for (const [key, inner] of Object.entries(value)) setKey(out, key, walk(inner));
      return out;
    };
    const value = walk(defaults[field]);
    reading.delete(field);
    // A field that read one caught in a loop is left as written: nothing it reads settles.
    const result: FieldRead = loop ? { state: 'loop', value: defaults[field] } : { state: 'set', value };
    done.set(field, result);
    return result;
  };
  const out: Record<string, unknown> = {};
  for (const key of missing) setKey(out, key, read(key).value);
  return out;
}

/** A value with the field defaults filled in where it leaves them out, and whether any were. */
export function filledObject(
  value: unknown,
  defaults: Record<string, unknown>,
  multiple: boolean,
  // The variable's name, and where to put what a `__this__` reference needs as a variable of its own (#485).
  name = '',
  extras: VariablesConfig[] = [],
): { value: unknown; filled: boolean; extras: VariablesConfig[] } {
  const reads = Object.values(defaults).some((each) => JSON.stringify(each)?.includes('[[__this__.'));
  const fill = (entry: Record<string, unknown>, path: string): { value: unknown; filled: boolean } => {
    const missing = Object.keys(defaults).filter((key) => !has(entry, key));
    if (!missing.length) return { value: entry, filled: false };
    const out: Record<string, unknown> = { ...entry };
    const filled = reads ? thisDefaults(entry, defaults, missing, path, extras) : defaults;
    for (const key of missing) setKey(out, key, filled[key]);
    return { value: out, filled: true };
  };
  if (value === undefined || value === null || value === '') {
    return multiple ? { value, filled: false, extras } : { ...fill({}, name), extras };
  }
  if (Array.isArray(value)) {
    let filled = false;
    const out = value.map((entry, index) => {
      if (!isPlainMapping(entry)) return entry;
      const one = fill(entry, `${name}.${index}`);
      filled ||= one.filled;
      return one.value;
    });
    return filled ? { value: out, filled, extras } : { value, filled, extras };
  }
  return isPlainMapping(value) ? { ...fill(value, name), extras } : { value, filled: false, extras };
}

/** The declarations with field defaults, each with them and whether it takes a list. */
export function objectDefaults(
  declarations: VariableDeclaration[],
): { name: string; defaults: Record<string, unknown>; multiple: boolean }[] {
  const out: { name: string; defaults: Record<string, unknown>; multiple: boolean }[] = [];
  for (const declaration of declarations) {
    const defaults = fieldDefaults(declaration);
    if (defaults) {
      out.push({ name: declaration.name, defaults, multiple: declaration.selector?.object?.multiple === true });
    }
  }
  return out;
}

function withObjectFieldDefaults(resolved: VariablesConfig[], declarations: VariableDeclaration[]): VariablesConfig[] {
  const objects = objectDefaults(declarations);
  if (!objects.length) return resolved;
  for (const { name, defaults, multiple } of objects) {
    const index = resolved.findIndex((entry) => firstKey(entry) === name);
    const result = filledObject(index === -1 ? undefined : resolved[index][name], defaults, multiple, name);
    if (!result.filled) continue;
    // A new entry, never the card's own changed: the config is read, not written.
    const [whole, ...dotted] = normaliseEntry({ [name]: result.value });
    if (index === -1) resolved.push(whole);
    else resolved[index] = whole;
    // `[[my_var.size]]` reads a filled field as it reads a written one.
    const have = new Set(resolved.map((entry) => firstKey(entry)));
    for (const entry of [...dotted, ...result.extras]) if (!have.has(firstKey(entry) as string)) resolved.push(entry);
  }
  return resolved;
}

/*
 * A value read inside a build - what an `if:` asks about, a transform's input, a mapping
 * filled in to reach into - is built from the list that build already worked out, under a
 * template with nothing of its own (#471). One card can read hundreds of them, and each read
 * the whole list over again: every name, every dotted name under every mapping. The list and
 * its values are worked out once per list instead. A list only ever grows while it is in use,
 * so one that has grown since is worked out again.
 */
interface BareRead {
  list: VariablesConfig[];
  values?: Record<string, any>;
}
const BARE_READS = new WeakMap<VariablesConfig[], { length: number; held: BareRead }>();

/** Whether a template has nothing of its own: no `let:`, defaults, declarations or values laid on it. */
export function isBareTemplate(template: TemplateConfig | undefined): boolean {
  return !template || Reflect.ownKeys(template).length === 0;
}

/**
 * What resolveVariables gives for this list under a bare template, and its values, worked out
 * once. The list handed back is a copy, free to be added to. The values are shared: whoever
 * changes them copies them first.
 *
 * `canonical` is the list itself, never to be changed, for a build further in to be handed
 * (#646): a list already resolved resolves to itself, so asking about it gives this same
 * answer. Handed the copy, each level further in worked the whole list out again.
 */
export function bareRead(variables: VariablesConfig[]): {
  list: VariablesConfig[];
  canonical: VariablesConfig[];
  values: () => Record<string, any>;
} {
  let memo = BARE_READS.get(variables);
  if (!memo || memo.length !== variables.length) {
    const list = resolveVariables(variables, undefined);
    memo = { length: variables.length, held: { list } };
    BARE_READS.set(variables, memo);
    BARE_READS.set(list, { length: list.length, held: memo.held });
  }
  const { held } = memo;
  return {
    list: held.list.slice(),
    canonical: held.list,
    values: () => (held.values ??= variableValues(held.list)),
  };
}

/**
 * Where a template copy keeps its own `default:` list once the dashboard's shared values
 * have been added under it, so what a card hands down can leave the shared ones out.
 */
export const OWN_DEFAULTS = Symbol('decluttering own defaults');

/** The flag a nested card sets to be handed every variable of the card that builds it. */
export const INHERIT_FLAG = 'inherit_variables';

/** The key the variables handed down ride on, the same way the chain of open templates does. */
export const INHERITED_KEY = 'decluttering_inherited_variables';

/*
 * What a card hands down to a nested card that asks for its variables (#161): what it was
 * given, what its view sets, and what its own template defaults to. Not `let:` - those are
 * the template's own internals, and a `decluttering_let:` is worked out again by the nested
 * card wherever it sits - and not the dashboard's shared values, which the nested
 * card already reads for itself and which would otherwise beat its own template's defaults.
 * Dotted copies of mappings are left out too; the nested card works those out again.
 */
export function inheritableVariables(
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig | undefined,
): VariablesConfig[] {
  const combined: VariablesConfig[] = [];
  combined.push(...ownVariables(variables));
  combined.push(...ownVariables((template as any)?.[VIEW_VALUES]));
  combined.push(...ownVariables((template as any)?.[TEMPLATE_VALUES]));
  for (const declaration of getDeclarations(template)) {
    if ('default' in declaration) combined.push({ [declaration.name]: declaration.default });
  }
  // Checked with `in`: a template with no `default:` of its own keeps an undefined here, and
  // falling back on that would hand down the shared values after all.
  const own =
    template && typeof template === 'object' && OWN_DEFAULTS in template
      ? (template as any)[OWN_DEFAULTS]
      : templateDefaults(template);
  combined.push(...ownVariables(own));
  return firstDefinitionWins(combined);
}

/*
 * #594 with #161: a value handed down that reads its own name reads the value below it, as this
 * card's own build does - the dashboard's shared values included, though those are not handed
 * down themselves. `entries` are what is handed down, each self-read pointed at a hidden
 * fallback, and `fallbacks` are those hidden values, for the build that fills the entries in.
 * Filled in with only the card's values, a self-read read the name itself, so a template default
 * of `'[[color]] C'` over a dashboard `blue` was handed down as `blue C C`.
 */
export function handDownParts(
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig | undefined,
): { entries: VariablesConfig[]; fallbacks: VariablesConfig[] } {
  const entries = inheritableVariables(variables, template);
  const selfReading = entries.some((entry) => {
    const name = firstKey(entry);
    return name !== undefined && readsItself(entry[name], name);
  });
  if (!selfReading) return { entries, fallbacks: [] };
  // The order resolveVariables uses, less the `let:` values, which are never handed down.
  const chain: VariablesConfig[] = [
    ...normaliseVariables(variables),
    ...normaliseVariables((template as any)?.[VIEW_VALUES]),
    ...normaliseVariables((template as any)?.[TEMPLATE_VALUES]),
  ];
  for (const declaration of getDeclarations(template)) {
    if ('default' in declaration) chain.push(...normaliseEntry({ [declaration.name]: declaration.default }));
  }
  chain.push(...defaultList(template));
  const pointed = withInheritedValues(chain);
  return {
    entries: entries.map((entry) => pointed.find((each) => firstKey(each) === firstKey(entry)) ?? entry),
    fallbacks: pointed.filter((each) => isHiddenName(firstKey(each) ?? '')),
  };
}

/*
 * A card with `inherit_variables: true` and something handed down to it, as if it had
 * written those variables itself - after its own, so anything it does write still wins.
 * Everything downstream then reads them the way it reads any instance variable.
 */
export function withInheritedVariables<T extends { variables?: unknown }>(config: T): T {
  const inherited = (config as any)?.[INHERITED_KEY];
  if ((config as any)?.[INHERIT_FLAG] !== true || !Array.isArray(inherited) || !inherited.length) return config;
  return { ...config, variables: [...ownVariables(config.variables), ...ownVariables(inherited)] };
}

/** What each variable is set to, reading one name per entry as substitution does. */
export function variableValues(variableArray: VariablesConfig[] | VariablesConfig | undefined): Record<string, any> {
  // No prototype, so `key in map` answers about this dashboard's variables rather than about
  // Object.prototype - a variable legitimately named `toString`, `constructor` or `valueOf`
  // is kept like any other, and a `__proto__` key sets a plain entry instead of reparenting.
  const map: Record<string, any> = Object.create(null);
  if (Array.isArray(variableArray)) for (const entry of variableArray) addVariableValues(map, entry);
  else addVariableValues(map, variableArray);
  return map;
}

/**
 * One more entry read into what variableValues gave, as if it had been at the end of the
 * list: normaliseVariables read straight into the map, without a list of entries in between,
 * the same names in the same order, so the first of each still wins (#456).
 */
export function addVariableValues(map: Record<string, any>, entry: unknown): void {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return;
  for (const [name, value] of Object.entries(entry)) {
    if (!(name in map)) map[name] = value;
    if (!isDottable(value)) continue;
    for (const [suffix, inner] of dottedSuffixes(value)) {
      const dotted = name + suffix;
      if (!(dotted in map)) map[dotted] = inner;
    }
  }
}

function placeholdersIn(value: unknown): string[] {
  if (value === undefined) return [];
  const names: string[] = [];
  let json = placeholderJson(value);
  if (typeof json !== 'string') return names;
  // A fresh regex each time: a shared global one carries lastIndex between calls.
  const pattern = new RegExp(PLACEHOLDER_SOURCE, 'g');
  /*
   * A placeholder inside another's step argument (`[[room|default:[[light]]]]`) is filled in
   * first, and only then is the outer one read. So once a pass has found the inner ones,
   * they are blanked out and the text is read again for the outer ones.
   */
  for (let pass = 0; pass < 8; pass++) {
    const before = names.length;
    scanPlaceholders(json, pattern, names);
    const blanked = json.replace(pattern, (whole, inner: string) => (inner.startsWith(ESCAPE) ? whole : '_'));
    if (blanked === json || names.length === before) break;
    json = blanked;
  }
  return names;
}

function scanPlaceholders(json: string, pattern: RegExp, names: string[]): void {
  pattern.lastIndex = 0;
  let match = pattern.exec(json);
  while (match !== null) {
    // `[[room|slug]]` is a use of `room`, not of a variable called `room|slug`, and
    // `[[!room]]` is not a use of anything - it is the brackets, written out.
    if (!match[1].startsWith(ESCAPE) && !insideButtonCardJs(json, match.index)) {
      const inside = withoutOptional(match[1]);
      const head = inside.replace(TRANSFORM_TAIL, '');
      // A quoted name is text, not a variable (#398), and the template's own names are
      // given by every build, not set by anybody (#391).
      // A `$` lookup is one of the template's own texts (#392), set by its `language:` block.
      if (quotedText(head) === undefined && !TEMPLATE_PLACEHOLDERS.includes(head) && !head.startsWith(LOOKUP_PREFIX))
        names.push(head);
      // `[[a|or:b]]` uses b as surely as it uses a, so b is not a value set for nothing -
      // and `[[a|if:b]]` reads b to decide whether a is shown at all.
      for (const step of inside.split('|').slice(1)) {
        const other = orTarget(step) ?? conditionTarget(step) ?? structureSource(step);
        if (other) names.push(other);
      }
    }
    match = pattern.exec(json);
  }
}

function contentOf(template: TemplateConfig | undefined): unknown[] {
  return [
    ...CONTENT_KEYS.map((key) => (template as any)?.[key]).filter((part) => part !== undefined),
    ...checkReads(template),
    ...visibilityReads(template),
    // A `[[$key]]` text with placeholders in it (#392) fills them in where it is looked up.
    ...((template as any)?.language !== undefined ? [(template as any).language] : []),
  ];
}

/** The name `[[__alerts__]]` reads (#389): the template's failed checks, which every build sets. */
export const ALERTS_NAME = '__alerts__';

/** Whether a name is `__alerts__` or a key inside it, which nothing has to set. */
export function isAlertsName(name: string): boolean {
  return name === ALERTS_NAME || name.startsWith(`${ALERTS_NAME}.`);
}

/*
 * What a template's `checks:` (#389) and its `alert:` read. A check's message and a
 * condition written with placeholders read the way the card does; a condition written the
 * show_if way reads its variable as an optional placeholder would - used, and never missing,
 * since an unset one is an answer a condition can give.
 */
function checkReads(template: TemplateConfig | undefined): unknown[] {
  const written = (template as any)?.checks;
  const list = Array.isArray(written) ? written : written && typeof written === 'object' ? [written] : [];
  const reads: unknown[] = [];
  for (const check of list) {
    if (!check || typeof check !== 'object') continue;
    if (check.message !== undefined) reads.push(check.message);
    conditionReads(check.condition, reads);
  }
  const alert = (template as any)?.alert;
  if (alert !== undefined) reads.push(alert);
  return reads;
}

// What one condition written the show_if way reads, added to `reads`.
function conditionReads(condition: unknown, reads: unknown[]): void {
  if (typeof condition !== 'string') return;
  if (condition.includes('[[')) {
    reads.push(condition);
    return;
  }
  const target = conditionTarget(isCondition(condition.trim()) ? condition.trim() : IF_PREFIX + condition.trim());
  if (target && /^[A-Za-z0-9_.-]+$/.test(target)) reads.push(`[[${target}?]]`);
}

/*
 * What the `show_if` and `hide_if` of the template's variables and of its `groups:` (#473)
 * read. A variable that only decides which other fields the editor shows is still one the
 * template uses, so setting it is not a value given for nothing.
 */
function visibilityReads(template: TemplateConfig | undefined): unknown[] {
  const reads: unknown[] = [];
  const declared = (template as any)?.variables;
  // Read through declarationList, so declarations written as a mapping (#223) count too.
  const owners: Pick<VariableDeclaration, VisibilityKey>[] = [
    ...declarationList(declared).filter((each) => each && typeof each === 'object'),
    ...Object.values(templateGroups(template)),
  ];
  for (const owner of owners)
    for (const key of ['show_if', 'hide_if'] as const)
      for (const condition of visibilityConditions(owner, key)) conditionReads(condition, reads);
  // A note (#509) reads what it shows, each as optional: a note never makes a variable needed.
  for (const { note } of getNotes(template)) reads.push(...shownReads(note.note));
  // So does the template's `name:`, which a card's report is labelled with: filled in from
  // the card's variables, and never a reason to call one missing.
  const name = (template as any)?.name;
  if (typeof name === 'string') reads.push(...shownReads(name));
  return reads;
}

// The names a text only shows, each as an optional placeholder: used, and never missing.
function shownReads(text: string): string[] {
  const reads: string[] = [];
  const shown = /\[\[([A-Za-z0-9_.-]+)/g;
  for (let match = shown.exec(text); match; match = shown.exec(text)) reads.push(`[[${match[1]}?]]`);
  return reads;
}

/**
 * The variables that actually reach the rendered card: the ones written into its content,
 * and then the ones those pull in through their own values. A placeholder sitting in the
 * value of a variable nothing refers to is never substituted, so it does not count.
 */
function reachable(template: TemplateConfig | undefined, values: Record<string, any>): string[] {
  return reachableFrom(placeholdersIn(contentOf(template)), values);
}

// The names given, and then the ones their values pull in, and theirs, each once.
function reachableFrom(start: string[], values: Record<string, any>): string[] {
  const queue = [...start];
  const seen = new Set<string>();
  const used: string[] = [];
  while (queue.length) {
    const name = queue.shift() as string;
    if (seen.has(name)) continue;
    seen.add(name);
    used.push(name);
    if (name in values) queue.push(...placeholdersIn(values[name]));
  }
  return used;
}

/*
 * The names whose every placeholder has an answer for nothing set: an optional one, which
 * just goes, or one with a step that stands in - `default:`, `bool`, `count`, or an `or:`
 * whose other name has a value. The running card builds those without a word, so the
 * editor and the health panel must not call them missing either.
 */
function answeredNames(template: TemplateConfig | undefined, values: Record<string, any>, used: string[]): Set<string> {
  const answered = new Map<string, boolean>();
  const scan = (value: unknown): void => {
    const json = placeholderJson(value);
    if (typeof json !== 'string') return;
    const pattern = new RegExp(PLACEHOLDER_SOURCE, 'g');
    for (let match = pattern.exec(json); match !== null; match = pattern.exec(json)) {
      if (match[1].startsWith(ESCAPE)) continue;
      const inside = withoutOptional(match[1]);
      const name = inside.replace(TRANSFORM_TAIL, '');
      const answers =
        isOptional(match[1]) ||
        inside
          .split('|')
          .slice(1)
          .some((step) => {
            const other = orTarget(step);
            return other !== undefined ? other in values : answersUnset(step);
          });
      answered.set(name, (answered.get(name) ?? true) && answers);
    }
  };
  scan(contentOf(template));
  for (const name of used) if (name in values) scan(values[name]);
  return new Set([...answered].filter(([, answers]) => answers).map(([name]) => name));
}

/*
 * Whether any placeholder in the template has a step that answers to this - in its content,
 * and in the values that feed it: `let:`, `default:`, declarations, and the `decluttering_let`
 * of the view, section and dashboard, since a resolver in any of those ends up in the card.
 */
function usesStep(
  template: TemplateConfig | undefined,
  wanted: (step: string) => boolean,
  itemTemplates?: Record<string, TemplateConfig>,
  cardValues?: unknown,
): boolean {
  /*
   * Everything a build fills in, not only the template: the values its view or section sets
   * and the shared types ride on the copy under symbols, which JSON leaves out, and the card
   * passes values of its own. A `card_exists` in any of them is as late as one in the
   * template, and a card that never heard it asked kept its first "no" (#505).
   */
  const json = placeholderJson([
    template,
    outerLet(template).map((layer) => layer.values),
    (template as any)?.[VIEW_VALUES],
    (template as any)?.[TEMPLATE_VALUES],
    (template as any)?.[SHARED_TYPES],
    cardValues,
    ...itemTemplatesReached(template, itemTemplates),
  ]);
  if (typeof json !== 'string') return false;
  const pattern = new RegExp(PLACEHOLDER_SOURCE, 'g');
  let match = pattern.exec(json);
  while (match !== null) {
    if (!match[1].startsWith(ESCAPE) && withoutOptional(match[1]).split('|').slice(1).some(wanted)) return true;
    match = pattern.exec(json);
  }
  /*
   * The grammar only matches a placeholder with no brackets inside, so a step on the outer
   * one of `[[light|area|default:[[room]]]]` is not seen above. Any |step in the text will
   * do here: a false yes only costs a build when the registry arrives.
   */
  const unescaped = json.replace(new RegExp(`\\[\\[\\${ESCAPE}[^[\\]]*\\]\\]`, 'g'), '');
  // A step may end the chain with the optional marker after it: `|if_exists?]]`.
  const steps = /\|([a-z_]+)(?=[|\]:?])/g;
  for (let step = steps.exec(unescaped); step !== null; step = steps.exec(unescaped)) if (wanted(step[1])) return true;
  return false;
}

// Whether text uses this name as a step: `|name` ending at a bar, a colon, a `?` or the brackets.
function usesAsStep(text: string, name: string): boolean {
  let at = text.indexOf(`|${name}`);
  while (at !== -1) {
    const next = text[at + name.length + 1];
    if (next === '|' || next === ':' || next === '?' || next === ']') return true;
    at = text.indexOf(`|${name}`, at + 1);
  }
  return false;
}

/*
 * The item templates a template fills in by name - `[[camera_entry|with:...]]` - and the ones
 * those fill in, and so on. A step inside one ends up in the card as surely as one written
 * in the template itself, so whether the card has to build again reads them too (#235).
 */
export function itemTemplatesReached(
  template: TemplateConfig | undefined,
  itemTemplates: Record<string, TemplateConfig> | undefined,
): TemplateConfig[] {
  if (!itemTemplates) return [];
  const reached: TemplateConfig[] = [];
  const seen = new Set<string>();
  const names = Object.keys(itemTemplates);
  const visit = (text: string | undefined): void => {
    if (typeof text !== 'string') return;
    // A repeat's `|empty:` stand-in (#563) is filled in by name as well.
    const fallbacks = text.includes(`|${EMPTY_STEP}:`) ? emptyFallbackNames(text) : [];
    for (const name of names) {
      if (seen.has(name)) continue;
      // A function template (#307) is reached through a step: `[[room|occ_sens]]`, `|occ_sens:cat`.
      const called =
        ((itemTemplates[name] as any)?.function !== undefined && usesAsStep(text, name)) || fallbacks.includes(name);
      if (!called && !text.includes(`[[${name}|`) && !text.includes(`[[${name}]]`) && !text.includes(`[[${name}?`)) {
        continue;
      }
      seen.add(name);
      reached.push(itemTemplates[name]);
      visit(placeholderJson(itemTemplates[name]));
    }
  };
  visit(placeholderJson([template, outerLet(template).map((layer) => layer.values)]));
  return reached;
}

/**
 * Whether anything in the template asks Home Assistant for a value. Worth knowing because
 * those answers come from the registry, which can arrive after the card has first
 * rendered - a template that uses one has to be built again when it does.
 */
export function usesResolver(
  template: TemplateConfig | undefined,
  itemTemplates?: Record<string, TemplateConfig>,
  cardValues?: unknown,
): boolean {
  // `exists` asks Home Assistant too, so it is built again once there is a Home Assistant to ask.
  // A `repeat:` over a registry source reads it too, and has to follow it the same way.
  return usesStep(
    template,
    (step) =>
      isResolver(step) ||
      step === EXISTS_STEP ||
      step === IF_EXISTS_STEP ||
      asksInstalled(step) ||
      stepName(step) === REPEAT_STEP,
    itemTemplates,
    cardValues,
  );
}

/**
 * Whether the template asks what is installed (#397) - an integration, a card, an icon set -
 * whose answer can change after the card has built, without the registry moving.
 */
export function usesInstalled(
  template: TemplateConfig | undefined,
  itemTemplates?: Record<string, TemplateConfig>,
  cardValues?: unknown,
): boolean {
  return usesStep(template, asksInstalled, itemTemplates, cardValues);
}

/**
 * Whether the template shows an entity's labels (`|labels`), the one step that reads the
 * label registry DCP fetches itself. Only a card that does waits for that fetch and builds
 * again when it lands (#456): the word "label" anywhere in a config is not enough.
 */
export function usesLabels(
  template: TemplateConfig | undefined,
  itemTemplates?: Record<string, TemplateConfig>,
): boolean {
  return usesStep(template, (step) => step.trim() === 'labels', itemTemplates);
}

/** Whether the template says how long ago something was, which goes stale unless the card rebuilds (idea 38). */
export function usesTimeStep(template: TemplateConfig | undefined): boolean {
  return usesStep(template, (step) => step === RELATIVE_STEP || stepName(step) === AGE_STEP);
}

/** Whether a template reads an entity's attributes with `attr:` (idea 39), so attribute changes rebuild it. */
export function usesAttributes(
  template: TemplateConfig | undefined,
  itemTemplates?: Record<string, TemplateConfig>,
): boolean {
  return usesStep(template, (step) => step.startsWith(ATTRIBUTE_PREFIX), itemTemplates);
}

/**
 * What a template reads of the states it may read (#411), for `rebuild_on_watch: read`: the
 * attributes it names in `attr:` steps, and whether it reads last_updated. Read off the text
 * like usesStep, so a step inside an escaped placeholder counts too - which only watches more.
 */
export function stateReads(
  template: TemplateConfig | undefined,
  itemTemplates?: Record<string, TemplateConfig>,
): { attributes: string[]; lastUpdated: boolean; unknown: boolean } {
  const json = placeholderJson([
    template,
    outerLet(template).map((layer) => layer.values),
    ...itemTemplatesReached(template, itemTemplates),
  ]);
  const attributes: string[] = [];
  if (typeof json !== 'string') return { attributes, lastUpdated: false, unknown: false };
  const names = /\|attr:([a-zA-Z0-9_]+)/g;
  for (let match = names.exec(json); match !== null; match = names.exec(json))
    if (!attributes.includes(match[1])) attributes.push(match[1]);
  return {
    attributes,
    lastUpdated: usesAsStep(json, 'last_updated'),
    // `|attr:[[which]]` names its attribute only once the build fills it in.
    unknown: /\|attr:(?![a-zA-Z0-9_])/.test(json),
  };
}

/**
 * Whether the template asks for a translation, whose answer changes when Home Assistant
 * loads more of them or the language changes - not when the registry does.
 */
export function usesTranslate(
  template: TemplateConfig | undefined,
  itemTemplates?: Record<string, TemplateConfig>,
): boolean {
  // The date, plural and number steps read the viewer's locale too, which travels with
  // hass.localize when the language changes (ideas 38, 40). So does a template's own
  // `[[$key]]` text (#392), which is the viewer's language's.
  return (
    usesLookup(template, itemTemplates) ||
    usesStep(template, (step) => step === 'translate' || isDateStep(step) || isLocaleStep(step), itemTemplates)
  );
}

/*
 * What a translation lookup's name starts with (#392): `[[$vars.fb.name]]` is a text from the
 * template's `language:` block, not a variable anybody sets. The rest of it lives in
 * translations.ts, which reads this module; only the prefix is needed here.
 */
const LOOKUP_PREFIX = '$';

/** Whether a template, or an item template it fills in, looks up one of its own texts (#392). */
export function usesLookup(
  template: TemplateConfig | undefined,
  itemTemplates?: Record<string, TemplateConfig>,
): boolean {
  const json = placeholderJson([template, ...itemTemplatesReached(template, itemTemplates)]);
  return typeof json === 'string' && json.includes(`[[${LOOKUP_PREFIX}`);
}

/**
 * Whether one item of a repeat has something to say for every variable the template
 * declares it cannot do without. A template that requires nothing accepts every item, so
 * this only ever narrows a repeat that asked to be narrowed.
 */
export function hasRequiredVariables(
  template: TemplateConfig | undefined,
  item: unknown,
  shared: VariablesConfig[] | undefined,
): boolean {
  const required = getDeclarations(template).filter((declaration) => declaration.required === true);
  if (!required.length) return true;

  // No prototype: a variable called `constructor` is not set just because every object has one.
  const values = Object.assign(Object.create(null), variableValues(shared), variableValues(item as VariablesConfig));
  return required.every((declaration) => {
    const value = values[declaration.name];
    // The same reading of empty substitution uses: a zero and a false are values.
    return value !== undefined && value !== null && value !== '';
  });
}

/**
 * The values that break their own declaration: a `pattern:` they do not match, or an
 * `allowed:` list they are not in. Unset is not invalid - that is what `missing` is for -
 * and a pattern that is not a regular expression validates nothing rather than breaking
 * the card. Warnings only, like everything else here: nothing blocks a save.
 */
export function validateDeclared(
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig | undefined,
  hass?: any,
  /*
   * #490: a value holding a placeholder - `default: '[[default_camera_view]]'` - worked out
   * the way the card would, so it is judged by what it becomes. Undefined when it cannot be
   * worked out yet; without this, such a value is not judged at all.
   */
  fill?: (value: unknown, name: string) => unknown,
  /*
   * #491: the declaration as the editor offers it, with an `allowed:` made from a
   * placeholder filled in. Without it, such an `allowed:` checks nothing.
   */
  filled?: (declaration: VariableDeclaration) => VariableDeclaration,
): { name: string; expected: string; value: string }[] {
  const values = variableValues(resolveVariables(variables, template));
  const bad: { name: string; expected: string; value: string }[] = [];
  for (const written of getDeclarations(template)) {
    const declaration = filled ? filled(written) : written;
    let value = values[declaration.name];
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value) && !value.length) continue;
    /*
     * A value still holding a placeholder is worked out first, or not judged at all when it
     * cannot be yet - `[[room]]_light` is an entity id only once room is in. Neither the type
     * nor allowed: nor pattern: is checked against the brackets as written (#490).
     */
    // Read as placeholderJson writes it: a list holding one list is `[[1,2]]` in plain JSON,
    // which is no placeholder, and was passed over unjudged as though it were one.
    const json = placeholderJson(value);
    if (typeof json === 'string' && PLACEHOLDER.test(json)) {
      value = fill ? fill(value, declaration.name) : undefined;
      const worked = placeholderJson(value);
      if (
        value === undefined ||
        value === null ||
        value === '' ||
        (typeof worked === 'string' && PLACEHOLDER.test(worked))
      ) {
        continue;
      }
    }
    const shown = shownValue(value);
    // A declared type is checked first, and a value that fails it is reported once rather
    // than again against allowed: or pattern:.
    const mismatch = typeMismatch(declaration, value, hass);
    if (mismatch !== undefined) {
      bad.push({ name: declaration.name, expected: mismatch, value: shown });
      continue;
    }
    if (Array.isArray(declaration.allowed)) {
      // Compared as text: a dropdown hands back strings, and `allowed: [1, 2]` still means 1 and 2.
      // A labelled entry is checked by its value, never its label (#482).
      const values = allowedEntries(declaration.allowed).map((each) => String(each.value));
      // A dropdown that takes several hands back a list, each entry one of the values (#491).
      const given = Array.isArray(value) ? value : [value];
      if (!given.every((each) => values.includes(String(each)))) {
        bad.push({ name: declaration.name, expected: values.join(', '), value: shown });
      }
      continue;
    }
    if (typeof declaration.pattern === 'string' && declaration.pattern) {
      // Checked in the editor, on the main thread, against a value and a pattern that may
      // both have come from somebody else's template - so one that could run away is not
      // run at all, and nor is one against text longer than any pattern here is for.
      const text = String(value);
      if (text.length > MAX_CHECKED_LENGTH || !patternIsSafe(declaration.pattern, text.length)) continue;
      let expression: RegExp;
      try {
        expression = new RegExp(declaration.pattern);
      } catch {
        continue;
      }
      if (!expression.test(text)) bad.push({ name: declaration.name, expected: declaration.pattern, value: shown });
    }
  }
  return bad;
}

/*
 * A value as a warning shows it (#490): text in quotes, so a stray space shows, and the
 * characters that print as nothing written out as \u codes, so " live" and "live" with a
 * zero-width space in it do not read the same as "live". Cut short past a line's worth.
 */
const UNSEEN =
  /[\u0000-\u001f\u007f-\u00a0\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180e\u2000-\u200f\u2028-\u202f\u205f-\u206f\u3000\u3164\ufeff\uffa0]/g;
export function shownValue(value: unknown): string {
  const text = typeof value === 'string' ? value : (JSON.stringify(value) ?? String(value));
  const cut = text.length > 80 ? `${text.slice(0, 80)}\u2026` : text;
  const seen = cut.replace(UNSEEN, (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
  return `"${seen}"`;
}

// Longer than any entity id, colour or name a pattern is written to check.
const MAX_CHECKED_LENGTH = 1000;
const MAX_PATTERN_LENGTH = 200;

/*
 * Whether a pattern can be run against text somebody else chose. A quantifier applied to a
 * group that itself holds a quantifier or an alternation - `(a+)+`, `(x|xy)*` - is the shape
 * that backtracks for seconds on thirty characters; a plain `^light\.` or `^[a-z-]+$` is
 * not. Read character by character so that an escaped bracket or one inside a class does
 * not count.
 *
 * A row of open-ended quantifiers with no group at all backtracks too, only more slowly:
 * `^a*a*a*a*b$` tries every way of sharing the text out between them, the text's length to
 * the power of how many there are. So with the text's length given, a pattern whose worst
 * case is past what a keystroke can wait for is not run either.
 */
const MAX_PATTERN_STEPS = 1e7;
// A `{n}` or `{n,m}` this small repeats a fixed handful of times, which shares nothing out.
const SMALL_REPEAT = 10;

/**
 * What a `{` at `at` is: nothing (a literal brace), a small repeat or an open-ended one -
 * with the most times it repeats, and whether it may repeat fewer (`{1,2}`, not `{2}`).
 */
function braceQuantifier(
  pattern: string,
  at: number,
): { kind: 'none' | 'small' | 'open'; most: number; varies: boolean } {
  const written = /^\{(\d+)(,(\d*))?\}/.exec(pattern.slice(at, at + 24));
  if (!written) return { kind: 'none', most: 1, varies: false };
  const least = Number(written[1]);
  const most = written[2] === undefined ? least : written[3] === '' ? Infinity : Number(written[3]);
  return { kind: most <= SMALL_REPEAT ? 'small' : 'open', most, varies: most !== least };
}

export function patternIsSafe(pattern: string, textLength?: number): boolean {
  if (pattern.length > MAX_PATTERN_LENGTH) return false;
  /*
   * One entry per open group. `busy`: a quantifier or a bar has been seen inside it. `ways`:
   * how many things inside it can each match the text more than one way - a quantifier, a
   * `{1,2}`, a bar. A group repeated a small fixed number of times is that many copies of
   * what is inside it, so `(.*a){10}` is ten `.*` and `(a{1,2}){10}` ten choices of length:
   * both were read as safe and held the editor for seconds (review 2026-11-29).
   */
  const groups: { busy: boolean; ways: number }[] = [];
  let inClass = false;
  // How many of them there are in the pattern as a whole, a repeated group's counted each time.
  let open = 0;
  const way = (count: number): void => {
    open += count;
    if (groups.length) groups[groups.length - 1].ways += count;
  };
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === '\\') {
      i += 1;
      continue;
    }
    if (inClass) {
      if (char === ']') inClass = false;
      continue;
    }
    if (char === '[') {
      inClass = true;
      continue;
    }
    if (char === '(') {
      groups.push({ busy: false, ways: 0 });
      // The `?` of `(?:`, `(?=`, `(?!` and a named group says what kind of group it is; it repeats nothing.
      if (pattern[i + 1] === '?') i += 1;
      continue;
    }
    if (char === ')') {
      const group = groups.pop() ?? { busy: false, ways: 0 };
      const next = pattern[i + 1];
      const brace = next === '{' ? braceQuantifier(pattern, i + 1) : { kind: 'none' as const, most: 1, varies: false };
      const quantified = next === '+' || next === '*' || brace.kind === 'open';
      if (group.busy && quantified) return false;
      // Already counted once as it was read; a small repeat is the rest of its copies.
      open -= group.ways;
      way(group.ways * (brace.kind === 'small' ? Math.max(brace.most, 1) : 1));
      // A quantified group counts as busy for the group around it.
      if ((quantified || group.busy) && groups.length) groups[groups.length - 1].busy = true;
      continue;
    }
    const brace = char === '{' ? braceQuantifier(pattern, i) : undefined;
    const unbounded = char === '+' || char === '*' || brace?.kind === 'open';
    const choice = unbounded || char === '|' || (brace?.kind === 'small' && brace.varies);
    if (choice) way(1);
    if ((choice || char === '?') && groups.length) groups[groups.length - 1].busy = true;
  }
  if (textLength === undefined || open < 2) return true;
  return Math.pow(Math.max(textLength, 2), open) <= MAX_PATTERN_STEPS;
}

/** Every variable the template itself uses, before any instance passes anything in. */
export function usedVariables(written: TemplateConfig | undefined): string[] {
  // A quoted with:/repeat: body (#498) is read as the two-line form; its hidden name is nobody's.
  const template = withInlineBodies(written);
  // A self-read's hidden fallback (#594) is a use of the name its author wrote.
  const names = reachable(template, variableValues(resolveVariables(undefined, template))).map(withoutBaseNames);
  return [...new Set(names)].filter((name) => !isInlineName(name));
}

/** What is wrong with one use of a template: nothing here should stop the card saving. */
export function diagnoseInstance(
  variables: VariablesConfig[] | VariablesConfig | undefined,
  written: TemplateConfig | undefined,
  // Values supplied from elsewhere - a for_each item, say - which satisfy a variable the
  // template uses, but are not the card's own to be called unused.
  supplements?: VariablesConfig[],
  // Parts of the card outside the template that are filled in from its variables too: its
  // for_each_from and its own on_error card. What they read is used, and missing if unset.
  reads?: unknown,
  // The item templates the template fills in (#314). What they read counts as used, so a
  // bare `[[row|with]]` drawing on the card's own variables does not call them unused - but
  // never as missing, since a `with:` or a repeat's items may be what gives those names.
  bodies?: unknown[],
): {
  missing: string[];
  unused: string[];
  // The unused names only another variable's own default reads (#511), with those
  // variables, and whether the card sets every one of them (so their default never applies).
  unusedVia?: { name: string; via: string[]; set: boolean }[];
  required: string[];
} {
  // A quoted with:/repeat: body (#498) is read as the two-line form it stands for.
  const template = withInlineBodies(written);
  // Supplements go after full resolution, so they only fill names nothing else defines.
  // Folded in earlier, a supplement would shadow a declared default and hide the
  // variables that default's own value goes on to use.
  const values = variableValues([...resolveVariables(variables, template), ...normaliseVariables(supplements)]);
  const used = reachable(template, values);
  /*
   * Each part read on its own, and only the ones there are. A card with neither part passed
   * `[undefined, undefined]`, whose JSON inside a list is `[[null,null]]` - which reads as a
   * placeholder, and every such card was told a variable "null,null" had no value.
   */
  for (const part of Array.isArray(reads) ? reads : [reads]) {
    if (part === undefined || part === null) continue;
    for (const name of reachable({ card: part } as TemplateConfig, values)) if (!used.includes(name)) used.push(name);
  }
  // What the card wrote, not the dotted names derived from its mappings - and a mapping
  // reached only through one of its keys (`[[room.light]]`) is still used.
  const passed = ownVariables(variables);
  const readByBodies = new Set<string>();
  // Followed through the card's values too (#459): an item template reading
  // `[[show.ele.weather]]` uses whatever that value reads in turn.
  for (const body of bodies ?? [])
    for (const name of reachableFrom(placeholdersIn(body), values)) readByBodies.add(name);
  // Every name read, and every mapping one of them reaches into, worked out once.
  const reachedNames = new Set<string>();
  for (const raw of [...used, ...readByBodies]) {
    // A self-read's hidden fallback (#594) reads the name its author wrote.
    const each = withoutBaseNames(raw);
    reachedNames.add(each);
    for (let at = each.indexOf('.'); at > 0; at = each.indexOf('.', at + 1)) reachedNames.add(each.slice(0, at));
  }
  const reached = (name: string): boolean => reachedNames.has(name);
  const unused: string[] = [];
  for (const entry of passed) {
    const name = firstKey(entry);
    if (name !== undefined && !reached(name) && !unused.includes(name)) unused.push(name);
  }
  /*
   * #511: an unused name that the template's own default for another variable reads - a
   * `weather_offset_diff` defaulting to `[[base|mul:[[weather_scale]]]]` - is unused only
   * because that default never comes into play: the card sets the other variable itself, or
   * nothing reads it. Said apart, so the notice does not look as if the default went unread.
   */
  const feeders: Record<string, string[]> = Object.create(null);
  if (unused.length) {
    const defaults: [string, unknown][] = [
      ...getDeclarations(template)
        .filter((declaration) => 'default' in declaration)
        .map((declaration): [string, unknown] => [declaration.name, declaration.default]),
      ...defaultList(template).map((entry): [string, unknown] => [firstKey(entry) as string, Object.values(entry)[0]]),
    ];
    for (const [owner, value] of defaults) {
      if (owner === undefined || unused.includes(owner)) continue;
      for (const name of reachableFrom(placeholdersIn(value), values)) {
        if (name === owner || !unused.includes(name)) continue;
        const list = (feeders[name] ??= []);
        if (!list.includes(owner)) list.push(owner);
      }
    }
  }
  const passedNames = new Set(passed.map(firstKey));
  const unusedVia = unused
    .filter((name) => name in feeders)
    .map((name) => ({ name, via: feeders[name], set: feeders[name].every((owner) => passedNames.has(owner)) }));

  const answered = answeredNames(template, values, used);
  // A chain with a step nobody knows (`name|uper`) is told apart as an unknown step, not an unset variable.
  const missing = used.filter(
    (name) =>
      !name.includes('|') &&
      !(name in values) &&
      !answered.has(name) &&
      !isAlertsName(name) &&
      !workedOutAtBuild(name, values),
  );
  // Which of the missing ones the template says it cannot do without, so an editor can
  // say so more loudly than it says the rest.
  const insisted = new Set(
    getDeclarations(template)
      .filter((declaration) => declaration.required === true)
      .map((declaration) => declaration.name),
  );
  // A self-read with nothing below it (#594) leaves the name its author wrote unset.
  const missingNames = [...new Set(missing.map(withoutBaseNames))];
  const result = { missing: missingNames, unused, required: missingNames.filter((name) => insisted.has(name)) };
  // Left out when empty, so the result keeps its old shape for everything that reads it whole.
  return unusedVia.length ? { ...result, unusedVia } : result;
}

/*
 * A dotted name only a build can answer, so not one to call unset (#489): a key of a variable
 * whose value is a placeholder - `m3: '[[m1|merge:m2]]'`, read as `[[m3.goat]]` - is there
 * only once that is filled in (#458), and a key that is itself a placeholder -
 * `[[m1.[[pet]]]]`, read here as `m1._` - is known only once the inner one is in.
 */
function workedOutAtBuild(name: string, values: Record<string, unknown>): boolean {
  const parts = name.split('.');
  if (parts.length < 2) return false;
  const head = values[parts[0]];
  if (typeof head === 'string' && head.includes('[[')) return true;
  for (let at = 1; at < parts.length; at++) {
    if (parts[at] === '_' && parts.slice(0, at).join('.') in values) return true;
  }
  return false;
}

/** What is wrong with the template itself, as its own editor sees it. */
export function diagnoseTemplate(template: TemplateConfig | undefined): {
  unused: string[];
  duplicated: string[];
  contradictory: string[];
} {
  const declarations = getDeclarations(template);
  const used = usedVariables(template);
  const isUsed = new Set(used);
  // A mapping reached only through one of its keys (`[[dims.chosen]]`) is used too (#346).
  for (const name of used)
    for (let at = name.indexOf('.'); at > 0; at = name.indexOf('.', at + 1)) isUsed.add(name.slice(0, at));
  const inDefaultList = new Set(defaultList(template).map(firstKey));

  const unused: string[] = [];
  const duplicated: string[] = [];
  const contradictory: string[] = [];
  for (const declaration of declarations) {
    const { name } = declaration;
    if (!isUsed.has(name)) unused.push(name);
    if (inDefaultList.has(name)) duplicated.push(name);
    // A variable with a value of its own can never be left unset, so insisting on one
    // says something the template cannot mean.
    if (declaration.required === true && ('default' in declaration || inDefaultList.has(name))) {
      contradictory.push(name);
    }
  }
  return { unused, duplicated, contradictory };
}

/**
 * The declarations marked both `required: true` and `allow_empty: true` (#514): required asks
 * for a value, and allow_empty lets the card editor give none, so the template editor says so.
 */
export function requiredButEmpty(template: TemplateConfig | undefined): string[] {
  return getDeclarations(template)
    .filter((declaration) => declaration.required === true && declaration.allow_empty === true)
    .map((declaration) => declaration.name);
}

/**
 * The variables an editor wants written back, ordered so that editing a card produces the
 * smallest possible change to the configuration: names already there keep their place,
 * names that have just been set are appended, and names no longer wanted disappear.
 */
export function mergeVariables(existing: VariablesConfig[] | undefined, desired: VariablesConfig[]): VariablesConfig[] {
  const wanted = new Map<string, VariablesConfig>();
  for (const entry of desired) {
    const name = firstKey(entry);
    if (name !== undefined && !wanted.has(name)) wanted.set(name, entry);
  }

  const merged: VariablesConfig[] = [];
  for (const entry of Array.isArray(existing) ? existing : []) {
    const name = firstKey(entry);
    if (name === undefined || !wanted.has(name)) continue;
    merged.push(wanted.get(name) as VariablesConfig);
    wanted.delete(name);
  }
  merged.push(...wanted.values());
  return merged;
}

/**
 * One entry of a card's `for_each` list, as the values to substitute for that copy. An
 * item is usually written as a mapping, which reads far better than a list of one-key
 * entries when every copy sets the same three or four things.
 */
export function forEachVariables(
  item: unknown,
  cardVariables: VariablesConfig[] | VariablesConfig | undefined,
  index?: number,
  count?: number,
): VariablesConfig[] {
  // Where the copy sits in the list, counted from one because these are read by people
  // writing "Zone [[index]] of [[count]]" rather than by programmers - with index0 beside
  // it for the times a list is being indexed into, and first/last for the ends, which is
  // what a rounded corner or a divider hangs off. They go last, so an item or a card that
  // sets any of those names by hand still wins.
  const position: VariablesConfig[] =
    index === undefined
      ? []
      : [
          { index: index + 1 },
          { index0: index },
          { count: count ?? 0 },
          { first: index === 0 },
          { last: index === (count ?? 0) - 1 },
        ];

  // The item's own values come first, so a copy can override what the card sets for all.
  // Both go through the same normalisation substitution reads, so a mapping or a
  // multi-key entry means the same thing here as it does everywhere else.
  return [...normaliseVariables(item), ...normaliseVariables(cardVariables), ...position];
}

/**
 * The `for_each` value as a list of items, in whichever shape it was written: a list, or
 * a single mapping standing for a list of one. Anything else is not a list to repeat
 * over, and undefined says so.
 */
export function forEachItems(forEach: unknown): unknown[] | undefined {
  if (Array.isArray(forEach)) return forEach;
  // An empty mapping is what an object field emits when it is opened and cleared, which
  // is somebody saying "no list" - not a list of one copy with nothing in it.
  if (forEach && typeof forEach === 'object' && Object.keys(forEach).length) return [forEach];
  return undefined;
}

/*
 * A plain mapping as the items a `repeat:` runs over (#429): one per entry, in the mapping's
 * order, each with `key` and `value`. A value that is itself a mapping has its keys spread in
 * as well, the way a list entry's are, and those win over `key` and `value` when they share a
 * name; an entity id as the value is `entity` too, as it is for a list of ids.
 */
export function mappingItems(mapping: Record<string, unknown>): Record<string, unknown>[] {
  return Object.entries(mapping).map(([key, value]) => {
    const item: Record<string, unknown> = { key, value };
    if (typeof value === 'string' && /^[a-z_]+\.[a-z0-9_]+$/.test(value)) item.entity = value;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      // Defined rather than assigned (or spread, which compiles to assigning), so a
      // `__proto__` key in the mapping is just a key and never the copy's prototype.
      for (const [name, inner] of Object.entries(value)) {
        Object.defineProperty(item, name, { value: inner, enumerable: true, writable: true, configurable: true });
      }
    }
    return item;
  });
}

/** The names every copy of a `for_each` gets given, whatever its items say. */
export const POSITION_NAMES = ['index', 'index0', 'count', 'first', 'last'];

/*
 * The names every build is given about the templates it sits in (#391), for a message that
 * says where it came from. `__template_name__` is the template being built - the one the card
 * names, whatever it extends. The other three follow template cards nested inside template
 * cards: `__parent_template_name__` is the template whose card holds this one (empty at the
 * top), `__root_template_name__` the outermost (this one, at the top), and
 * `__template_path__` the list from the outermost down to this one. A variable of the same
 * name wins, as it does over an entity.
 */
export const TEMPLATE_NAME = '__template_name__';
export const PARENT_TEMPLATE_NAME = '__parent_template_name__';
export const ROOT_TEMPLATE_NAME = '__root_template_name__';
export const TEMPLATE_PATH = '__template_path__';
export const TEMPLATE_PLACEHOLDERS = [TEMPLATE_NAME, PARENT_TEMPLATE_NAME, ROOT_TEMPLATE_NAME, TEMPLATE_PATH];

/** The values of those four for a template built inside the ones `above` names, outermost first. */
export function templatePlaceholders(name: string | undefined, above: string[] = []): VariablesConfig[] {
  const path = name ? [...above, name] : [...above];
  return [
    { [TEMPLATE_NAME]: name ?? '' },
    { [PARENT_TEMPLATE_NAME]: above.length ? above[above.length - 1] : '' },
    { [ROOT_TEMPLATE_NAME]: path[0] ?? '' },
    { [TEMPLATE_PATH]: path },
  ];
}

/** Every name any item of a `for_each` list sets, for warning about what is missing. */
export function forEachNames(items: unknown): string[] {
  const list = forEachItems(items) ?? [];
  // Nothing is repeated over, so nothing is supplied - not even a position.
  const names = new Set<string>(list.length ? POSITION_NAMES : []);
  for (const item of list) {
    // normaliseVariables only ever emits single-key entries.
    for (const entry of normaliseVariables(item)) names.add(Object.keys(entry)[0]);
  }
  return [...names];
}
