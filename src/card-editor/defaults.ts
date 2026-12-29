import { DeclutteringCardConfig, TemplateConfig, VariablesConfig } from '../types';
import deepReplace, { budgetFor, budgetSpent } from '../deep-replace';
import { buildExtras, Fill, FillExtras } from './shared-fills';
import { VariableRow, variableRows } from '../trace';
import { normaliseVariables, PLACEHOLDER, resolveVariables, VariableDeclaration, variableValues } from '../variables';

/* eslint-disable @typescript-eslint/no-explicit-any */

/*
 * #373: a field the card leaves unset shows the default it will be built with, instead of
 * looking empty. The default is the one that actually applies - a dashboard, view or section
 * `decluttering_defaults`, `let:`, then the template's own - and it is only shown: nothing is
 * written into the card until the field is changed.
 *
 * A default made from other variables (`default: '[[room]] lights'`) is filled in from what
 * the card holds right now, so it follows the other fields as they change. One that cannot be
 * filled in yet is left blank rather than showing brackets a picker could not read.
 *
 * #404: the dashboard's item templates come in too, as the card has them, so a default made
 * with `[[name|with]]` or `[[name|repeat:...]]` is filled in rather than left blank.
 */

/** The value each unset variable will take, by name, for the names asked about. */
export function shownDefaults(
  names: string[],
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig | undefined,
  hass?: any,
  extras?: FillExtras,
): Map<string, unknown> {
  const shown = new Map<string, unknown>();
  if (!template || !names.length) return shown;
  const values = variableValues(resolveVariables(variables, template));
  const asked = new Map<string, unknown>();
  for (const name of names) if (name in values) asked.set(name, values[name]);
  for (const [name, filled] of filledDefaults(asked, variables, template, hass, extras)) {
    const value = filled.value;
    if (value !== undefined && value !== null && value !== '') shown.set(name, value);
  }
  return shown;
}

/*
 * #646: several defaults filled in against the same variables, in one build rather than one
 * each. Every build sets up the whole variable list before it reads a single value, and a big
 * template's editor did that once per field, on opening and again after every edit. Each
 * value keeps a slot of its own, so a default that cannot be filled shows only in its own
 * slot. A build that throws, or runs out of room - where a placeholder may stand for that
 * alone - falls back to one build each, as before.
 */
export function filledDefaults(
  asked: Map<string, unknown>,
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig,
  hass?: any,
  extras?: FillExtras,
): Map<string, { value: unknown; unresolved: boolean }> {
  const out = new Map<string, { value: unknown; unresolved: boolean }>();
  const pending = new Map<string, unknown>();
  for (const [name, value] of asked) {
    const json = value === undefined ? undefined : JSON.stringify(value);
    if (typeof json !== 'string' || !PLACEHOLDER.test(json)) {
      out.set(name, { value, unresolved: false });
      continue;
    }
    const shared = extras?.fills?.get(variables, json);
    if (shared) out.set(name, { value: shared.value, unresolved: shared.unresolved });
    else pending.set(name, value);
  }
  const together = pending.size > 1 ? fillTogether(pending, variables, template, hass, extras) : undefined;
  for (const [name, value] of pending) {
    out.set(name, together?.get(name) ?? fillPlaceholders(value, variables, template, hass, extras));
  }
  return out;
}

// The one build behind filledDefaults, or undefined when it cannot be trusted for any of them.
function fillTogether(
  asked: Map<string, unknown>,
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig,
  hass?: any,
  extras?: FillExtras,
): Map<string, Fill> | undefined {
  const slots: Record<string, unknown> = {};
  [...asked.values()].forEach((value, index) => {
    slots[`s${index}`] = value;
  });
  const content = { value: slots };
  const budget = budgetFor(content);
  let filled: any;
  let missed = false;
  try {
    filled = deepReplace(
      normaliseVariables(variables),
      template,
      content,
      undefined,
      hass,
      true,
      () => {
        missed = true;
      },
      0,
      undefined,
      undefined,
      false,
      { ...buildExtras(extras), budget },
    );
  } catch {
    return undefined;
  }
  const built = filled?.value;
  if (!built || typeof built !== 'object' || Array.isArray(built) || budgetSpent(budget)) return undefined;
  const out = new Map<string, Fill>();
  [...asked].forEach(([name, value], index) => {
    const result = built[`s${index}`];
    // A placeholder the build left standing, or refused to fill, is one a picker cannot show.
    const text = JSON.stringify(result);
    const unresolved = typeof text === 'string' && PLACEHOLDER.test(text);
    const fill = { value: unresolved ? undefined : result, unresolved, sure: unresolved || !missed };
    out.set(name, fill);
    extras?.fills?.set(variables, JSON.stringify(value), fill);
  });
  return out;
}

/** A default with its placeholders filled in, or undefined when one of them has nothing to fill it. */
export function filledDefault(
  value: unknown,
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig,
  hass?: any,
  extras?: FillExtras,
): unknown {
  return fillPlaceholders(value, variables, template, hass, extras).value;
}

/*
 * The fill behind filledDefault, which also says whether it gave up (#624): a name with
 * nothing to fill it, brackets the build refused and left standing, or a fill that threw.
 * A value filled on purpose with nothing - empty, but filled - has not given up.
 */
function fillPlaceholders(
  value: unknown,
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig,
  hass?: any,
  extras?: FillExtras,
): { value: unknown; unresolved: boolean } {
  if (value === undefined) return { value: undefined, unresolved: false };
  const json = JSON.stringify(value);
  if (typeof json !== 'string' || !PLACEHOLDER.test(json)) return { value, unresolved: false };
  const shared = extras?.fills?.get(variables, json);
  if (shared?.sure) return { value: shared.value, unresolved: shared.unresolved };
  const filled = fillAlone(value, variables, template, hass, extras);
  extras?.fills?.set(variables, json, { ...filled, sure: true });
  return filled;
}

function fillAlone(
  value: unknown,
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig,
  hass?: any,
  extras?: FillExtras,
): { value: unknown; unresolved: boolean } {
  const gaveUp = { value: undefined, unresolved: true };
  let unresolved = false;
  let filled: any;
  try {
    // Wrapped, so a default that is a single placeholder comes back as the value it stands
    // for - a number stays a number - the way it would on the card.
    filled = deepReplace(
      normaliseVariables(variables),
      template,
      { value },
      undefined,
      hass,
      true,
      () => {
        unresolved = true;
      },
      0,
      undefined,
      undefined,
      false,
      buildExtras(extras),
    );
  } catch {
    return gaveUp;
  }
  if (unresolved) return gaveUp;
  const result = filled?.value;
  // A placeholder the build refused to fill is left standing; a picker cannot show that.
  const text = JSON.stringify(result);
  if (typeof text === 'string' && PLACEHOLDER.test(text)) return gaveUp;
  return { value: result, unresolved: false };
}

/**
 * #487: whether a value the card sets is only its default written in again, so it has no
 * Reset and no Default: line - typed back by hand, it reads as the field left alone. The
 * value stays in the card, pinned there if the default changes later. Text and numbers
 * compare as text: a text field hands back "30" for a default of 30.
 */
export function matchesDefault(value: unknown, fallback: unknown): boolean {
  if (isShownValue(value, fallback)) return true;
  const plain = (each: unknown): boolean => ['string', 'number', 'boolean'].includes(typeof each);
  return plain(value) && plain(fallback) && String(value) === String(fallback);
}

/*
 * #491: an `allowed:` made from a placeholder - `allowed: '[[menu_choices|with]]'` - filled in
 * the way a default is, so the dropdown offers what the item template makes. One value comes
 * back as a list of one. One that cannot be filled in yet offers nothing rather than brackets.
 * A written list is handed back untouched.
 */
export function filledAllowed(
  declaration: VariableDeclaration,
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig,
  hass?: any,
  extras?: FillExtras,
): VariableDeclaration {
  return fillAllowed(declaration, variables, template, hass, extras).declaration;
}

/*
 * filledAllowed, and whether the placeholder could not be filled in at all (#624), so the
 * editor can say why the field is a text box rather than leave it quietly unexplained.
 */
export function fillAllowed(
  declaration: VariableDeclaration,
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig,
  hass?: any,
  extras?: FillExtras,
): { declaration: VariableDeclaration; unresolved: boolean } {
  const written: unknown = declaration.allowed;
  const untouched = { declaration, unresolved: false };
  if (written === undefined) return untouched;
  const json = JSON.stringify(written);
  if (typeof json !== 'string' || !PLACEHOLDER.test(json)) return untouched;
  const { value, unresolved } = fillPlaceholders(written, variables, template, hass, extras);
  const allowed =
    value === undefined || value === null || value === '' ? undefined : Array.isArray(value) ? value : [value];
  return { declaration: { ...declaration, allowed }, unresolved };
}

/** Whether what came back from the form is still the default it was shown, untouched. */
export function isShownValue(value: unknown, shown: unknown): boolean {
  if (value === shown) return true;
  if (typeof value !== 'object' || value === null || typeof shown !== 'object' || shown === null) return false;
  return JSON.stringify(value) === JSON.stringify(shown);
}

/**
 * What one declared field of the card editor writes on the card, from the value its form gave
 * back - or undefined for nothing, so the line goes and the default applies again.
 *
 * A switch shown for a written word it was not moved from keeps the word, and a default only
 * shown in its field (#373) stays unwritten until the field is changed. A field left alone or
 * cleared sets nothing, so the template's own default keeps working - unless it is declared
 * `allow_empty: true` (#514): then a field that was showing something, a value the card sets
 * or a default, and is cleared writes `''`, which beats the default, and one the card already
 * sets to `''` keeps it. Home Assistant's text and entity fields hand back undefined once
 * cleared, which is told from a field left alone by what the field was showing.
 */
export function fieldWrite(
  declaration: Pick<VariableDeclaration, 'allow_empty'>,
  value: unknown,
  shownAs: { shown: unknown; written: unknown } | undefined,
  set: boolean,
): unknown {
  if (shownAs && isShownValue(value, shownAs.shown)) return shownAs.written;
  if (value !== undefined && value !== '') return value;
  return declaration.allow_empty === true && (set || shownAs !== undefined) ? '' : undefined;
}

/*
 * #255 (idea 18): a field the card sets, where something else would give the variable a value
 * if the card did not, gets a Reset. Reset takes the card's own line out rather than writing
 * the default in, so the default applies again - and a later change to it still reaches the
 * card. The field then shows the default the way #373 shows any unset field.
 */

/** Where the value a Reset falls back to is written. */
export type DefaultSource = 'template' | 'section' | 'view' | 'dashboard' | 'library';

export interface ResetTarget {
  /** The default as written, placeholders and all. */
  value: unknown;
  source: DefaultSource;
}

/** The values written in the places a card sits, for telling a section from its view and a dashboard from the library. */
export interface DefaultPlaces {
  section?: VariablesConfig[] | VariablesConfig;
  dashboard?: VariablesConfig[] | VariablesConfig;
  library?: VariablesConfig[] | VariablesConfig;
  /** What decluttering_template_defaults gives this card's template (#595): the dashboard's own block, and the library's. */
  dashboardScoped?: VariablesConfig[] | VariablesConfig;
  libraryScoped?: VariablesConfig[] | VariablesConfig;
}

const own = (values: VariablesConfig[] | VariablesConfig | undefined, name: string): boolean =>
  name in variableValues(values);

// Whether a key of the card's variables is the name, or one of its dotted parts (`name.x`).
const isPartOf = (key: string, name: string): boolean => key === name || key.startsWith(`${name}.`);

/**
 * The card's variables without the name - its dotted parts too - in the shape they were
 * written: a mapping stays a mapping, a list stays a list and loses only that line.
 * Undefined when nothing is left.
 */
export function withoutVariable(
  variables: VariablesConfig[] | VariablesConfig | undefined,
  name: string,
): VariablesConfig[] | VariablesConfig | undefined {
  const strip = (entry: unknown): unknown => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(entry)) if (!isPartOf(key, name)) kept[key] = value;
    return Object.keys(kept).length ? kept : undefined;
  };
  if (Array.isArray(variables)) {
    const kept = variables.map(strip).filter((entry) => entry !== undefined) as VariablesConfig[];
    return kept.length ? kept : undefined;
  }
  return strip(variables) as VariablesConfig | undefined;
}

/*
 * #646: a fill for each named value the way filledDefault fills it - against the card's
 * variables without that name - with every value whose name the card does not set filled in
 * one build together, since for those the card's variables are the same. A name the card
 * sets, or a value other than the one asked about here, is filled on its own as before.
 */
export function defaultFiller(
  asked: Map<string, unknown>,
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig,
  hass?: any,
  extras?: FillExtras,
): (value: unknown, name: string) => unknown {
  const asText = JSON.stringify(variables ?? null);
  const together = new Map<string, unknown>();
  for (const [name, value] of asked) {
    const json = JSON.stringify(value);
    if (typeof json !== 'string' || !PLACEHOLDER.test(json)) continue;
    if (JSON.stringify(withoutVariable(variables, name) ?? null) === asText) together.set(name, value);
  }
  const filled = filledDefaults(together, variables, template, hass, extras);
  return (value, name) => {
    const done = filled.get(name);
    if (done && JSON.stringify(value) === JSON.stringify(together.get(name))) return done.value;
    return filledDefault(value, withoutVariable(variables, name), template, hass, extras);
  };
}

/** The card with the name reset: its line out, and the variables key gone when it was the last. */
/*
 * #646: everything the editor is about to fill in for these fields, in one build for each
 * list of variables it is filled in with. A field the card leaves alone is filled in with all
 * the card's variables, so those share one; each field the card sets is filled in without its
 * own, so its default and its choices share another. What is asked for later is then there
 * already. A build that throws or runs out of room leaves nothing here, and each is filled in
 * as it is asked for, as before.
 */
export function primeFills(
  declarations: VariableDeclaration[],
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig,
  places: DefaultPlaces,
  hass: any,
  extras: FillExtras,
): void {
  const values = variableValues(resolveVariables(variables, template));
  const rows = templateRows(template);
  const groups = new Map<
    string,
    { variables: VariablesConfig[] | VariablesConfig | undefined; asked: Map<string, unknown> }
  >();
  for (const declaration of declarations) {
    const { name } = declaration;
    const without = withoutVariable(variables, name);
    const key = JSON.stringify(without ?? null);
    for (const value of [
      values[name],
      defaultTarget(name, variables, template, places, rows)?.value,
      declaration.allowed,
    ]) {
      const json = value === undefined ? undefined : JSON.stringify(value);
      if (typeof json !== 'string' || !PLACEHOLDER.test(json)) continue;
      let group = groups.get(key);
      if (!group) groups.set(key, (group = { variables: without, asked: new Map() }));
      group.asked.set(json, value);
    }
  }
  for (const group of groups.values()) {
    if (group.asked.size > 1) fillTogether(group.asked, group.variables, template, hass, extras);
  }
}

export function resetVariable(config: DeclutteringCardConfig, name: string): DeclutteringCardConfig {
  const out = { ...config } as DeclutteringCardConfig;
  const variables = withoutVariable(config.variables, name);
  if (variables === undefined) delete out.variables;
  else out.variables = variables as VariablesConfig[];
  return out;
}

/**
 * What the name falls back to once the card stops setting it, and where that is written -
 * or undefined when the card does not set it, or nothing else would.
 */
export function resetTarget(
  name: string,
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig | undefined,
  places: DefaultPlaces = {},
): ResetTarget | undefined {
  return own(variables, name) ? defaultTarget(name, variables, template, places) : undefined;
}

/** The row a template gives a name with no card setting anything, for each name asked about. */
export type TemplateRows = (name: string) => VariableRow | undefined;

/**
 * Those rows, worked out once and only when first asked for (#646). With a name's own entries
 * taken out of the card, what the name falls back to depends on the template alone, so the one
 * list answers for every field - where each used to list every variable there is for itself.
 */
export function templateRows(template: TemplateConfig | undefined): TemplateRows {
  let rows: Map<string, VariableRow> | undefined;
  return (name) => (rows ??= new Map(variableRows(undefined, template).map((row) => [row.variable, row]))).get(name);
}

/**
 * What the name is built with when the card does not set it, and where that is written,
 * whether the card sets it or not - or undefined when nothing else gives it a value. The
 * field's helper names it before the first keystroke as well as after, so the line under
 * the field does not appear as the card starts setting it (#255).
 */
export function defaultTarget(
  name: string,
  variables: VariablesConfig[] | VariablesConfig | undefined,
  template: TemplateConfig | undefined,
  places: DefaultPlaces = {},
  // The template's rows when several names are asked about (see templateRows).
  rows?: TemplateRows,
): ResetTarget | undefined {
  if (!template) return undefined;
  // A dotted name can be given by the card's own mapping, so it is read with the card's variables.
  const row =
    rows && !name.includes('.')
      ? rows(name)
      : variableRows(withoutVariable(variables, name), template).find((each) => each.variable === name);
  if (!row) return undefined;
  let source: DefaultSource;
  switch (row.from) {
    case 'section_let':
      source = 'section';
      break;
    case 'view_let':
      source = 'view';
      break;
    case 'dashboard_let':
      source = 'dashboard';
      break;
    case 'view':
      // A section's decluttering_defaults ride with the view's, nearest first.
      source = own(places.section, name) ? 'section' : 'view';
      break;
    case 'template_defaults':
      // decluttering_template_defaults (#595): written on the dashboard, or under it on the library.
      source = !own(places.dashboardScoped, name) && own(places.libraryScoped, name) ? 'library' : 'dashboard';
      break;
    case 'dashboard':
      // The library's values sit under the dashboard's own.
      source = !own(places.dashboard, name) && own(places.library, name) ? 'library' : 'dashboard';
      break;
    default:
      // `let:`, a declaration's `default:` and the `default:` list are all the template's.
      source = 'template';
  }
  return { value: row.value, source };
}

/**
 * Whether a declared field keeps a place for its Reset. Only a field something else would
 * give a value to can ever have one, and a disabled field never can; every other field
 * leaves the place out, so a narrow editor does not lose the width to an empty slot. The
 * place stays whether the card sets the field or not, so the first keystroke does not
 * move the field (#255).
 */
export function hasResetSlot(reset: { set?: boolean } | undefined, disabled?: boolean): boolean {
  return !disabled && reset !== undefined;
}

/**
 * #483: the line under a field saying what it would go back to. Only a field the card sets
 * has one - an unset field already shows its default in the field itself - and a template
 * can leave the lines out with `editor_hide: defaults`.
 */
export function defaultLine(
  reset: { text: string; source: string; set?: boolean } | undefined,
  hide?: boolean,
): { key: string; value: string } | undefined {
  if (!reset?.set || hide) return undefined;
  return { key: `editor.default.${reset.source}`, value: reset.text };
}

/** A default as one line of text, the way it would be typed: a mapping or list as flow YAML. */
export function defaultText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return `[${value.map(defaultText).join(', ')}]`;
  if (typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>)
      .map(([key, each]) => `${key}: ${defaultText(each)}`)
      .join(', ')}}`;
  }
  return String(value);
}
