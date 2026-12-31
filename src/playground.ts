import { loadAll } from 'js-yaml';
import deepReplace, { BuildExtras, sharingFills } from './deep-replace';
import { localize } from './localize';
import { BuildTrace, itemTitle, newTrace, shownBecame, workedOut } from './trace';
import { readsIn } from './unread';
import { isHiddenName, ownVariables, sayingThis, withoutBaseNames, withStateScope } from './variables';

/* eslint-disable @typescript-eslint/no-explicit-any */

/*
 * "Try a placeholder" on the docs site (discussion #216). People asked what a step gives
 * back - text, a number, a yes or no, a list - and what comes out at each point of a long
 * chain, without having to build a card to find out. So this takes some variables and a
 * placeholder and runs them through the card's own substitution, deepReplace, once for
 * each step of the chain: `[[n]]`, then `[[n|add:1]]`, then `[[n|add:1|mul:2]]`. Nothing
 * here imitates the card, so nothing here can disagree with it.
 *
 * The steps that ask Home Assistant - area, state, friendly_name - need a Home Assistant,
 * and a web page has none, so they read a small made-up house instead: SAMPLE_HOUSE. The
 * sandbox dashboard in examples/ is the same idea run against your own.
 */

const MAX_ALIASES = 50;
// Each row of the step-by-step table is a build of its own, so a chain of thousands of steps -
// nobody's by hand, but a link can carry one - took the square of its length. The whole value
// is still worked out; only the rows stop here.
export const MAX_STEP_ROWS = 50;

export type Kind = 'text' | 'number' | 'boolean' | 'list' | 'mapping' | 'null' | 'unresolved' | 'removed';

export interface StepResult {
  /** The placeholder up to and including this step. */
  written: string;
  /** The step itself, or the variable's name for the first row. */
  step: string;
  value: unknown;
  kind: Kind;
  /** Why the placeholder was left standing at this step (#662). */
  why?: string;
  /** The first row, when its name is an item template's: one a `with:` or `repeat:` after it fills in, not a mistake. */
  item?: boolean;
}

/**
 * One line of how a value got there (#662): a placeholder met on the way, a variable one of
 * them names, or something an item template's fill left out.
 */
export interface FollowedRow {
  /** The placeholder as written, a variable's bare name, or the fill something was left out of. */
  placeholder: string;
  /** What it gave; absent when it gave nothing. */
  value?: unknown;
  kind?: Kind;
  /** Why it gave nothing. */
  why?: string;
  /** The item template's fill it sits inside. */
  within?: string;
}

export interface PlaygroundResult {
  error?: string;
  /** One row per step, when the expression is a single placeholder. */
  steps: StepResult[];
  /** What the whole expression gives as the entire value of an option. */
  whole: { value: unknown; kind: Kind; why?: string };
  /** What it gives written inside a longer piece of text, where everything is text. */
  inText?: string;
  /** Variables the expression asked for that nothing set. */
  unset: string[];
  /** How the value got there, or what stopped it; empty when the steps already say it all (#662). */
  followed?: FollowedRow[];
}

/**
 * A result as it is worked out: its followed rows still have the hidden names a build uses, by
 * which redaction knows whose value each is, and `met` is each placeholder filled on the way
 * and what it became. `tidied` makes it one to show.
 */
export interface TracedResult extends PlaygroundResult {
  followed: FollowedRow[];
  met: [string, unknown][];
}

const SAMPLE_ENTITIES = [
  'light.kitchen_ceiling',
  'sensor.garden_temperature',
  'binary_sensor.bedroom_window',
  'input_select.house_mode',
];

/*
 * The made-up house the Home Assistant steps read. Small enough to describe on the page in
 * a table, and with one of everything a step can ask for: an entity whose area comes from
 * its device, one with its own area, a floor, a label, a device with a maker and a model.
 */
export const SAMPLE_HOUSE = {
  states: {
    'light.kitchen_ceiling': {
      entity_id: 'light.kitchen_ceiling',
      state: 'on',
      attributes: { friendly_name: 'Kitchen ceiling', brightness: 180, last_seen: '2026-10-24T07:42:11+01:00' },
    },
    'sensor.garden_temperature': {
      entity_id: 'sensor.garden_temperature',
      state: '14.6',
      attributes: { friendly_name: 'Garden temperature', unit_of_measurement: '°C', device_class: 'temperature' },
    },
    'binary_sensor.bedroom_window': {
      entity_id: 'binary_sensor.bedroom_window',
      state: 'off',
      attributes: { friendly_name: 'Bedroom window', device_class: 'window' },
    },
    'input_select.house_mode': {
      entity_id: 'input_select.house_mode',
      state: 'night',
      attributes: { friendly_name: 'House mode', options: ['day', 'night', 'away'] },
    },
  },
  entities: {
    'light.kitchen_ceiling': { entity_id: 'light.kitchen_ceiling', device_id: 'kitchen_hue', labels: ['evening'] },
    'sensor.garden_temperature': { entity_id: 'sensor.garden_temperature', device_id: 'garden_aqara', labels: [] },
    'binary_sensor.bedroom_window': {
      entity_id: 'binary_sensor.bedroom_window',
      area_id: 'bedroom',
      icon: 'mdi:window-closed-variant',
      labels: [],
    },
    'input_select.house_mode': { entity_id: 'input_select.house_mode', labels: [] },
  },
  devices: {
    kitchen_hue: {
      id: 'kitchen_hue',
      name: 'Hue ceiling',
      manufacturer: 'Signify',
      model: 'Hue White',
      area_id: 'kitchen',
    },
    garden_aqara: {
      id: 'garden_aqara',
      name: 'Garden sensor',
      manufacturer: 'Aqara',
      model: 'WSDCGQ11LM',
      area_id: 'back_garden',
    },
  },
  areas: {
    kitchen: { area_id: 'kitchen', name: 'Kitchen', floor_id: 'ground_floor', icon: 'mdi:fridge' },
    back_garden: { area_id: 'back_garden', name: 'Back Garden', floor_id: null, icon: null },
    bedroom: { area_id: 'bedroom', name: 'Bedroom', floor_id: 'first_floor', icon: 'mdi:bed' },
  },
  floors: {
    ground_floor: { floor_id: 'ground_floor', name: 'Ground floor', icon: 'mdi:home-floor-0' },
    first_floor: { floor_id: 'first_floor', name: 'First floor', icon: 'mdi:home-floor-1' },
  },
  labels: { evening: { label_id: 'evening', name: 'Evening lights' } },
  language: 'en',
  locale: { language: 'en' },
  localize: (): string => '',
};

// Every sample entity can have its state read, as if each card listed it in rebuild_on.
const HOUSE = withStateScope(SAMPLE_HOUSE, SAMPLE_ENTITIES);

export function kindOf(value: unknown): Kind {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'list';
  if (typeof value === 'object') return 'mapping';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'boolean') return 'boolean';
  if (typeof value === 'string' && /\[\[[^\]]/.test(value)) return 'unresolved';
  return 'text';
}

/*
 * A single placeholder taken apart at its own pipes - not the ones inside a nested
 * placeholder, `add:[[offset]]`, which belong to that. Undefined when the expression is
 * not exactly one placeholder: text around it, or two of them.
 */
export function splitPlaceholder(expression: string): { name: string; steps: string[]; optional: boolean } | undefined {
  const text = expression.trim();
  if (!text.startsWith('[[') || !text.endsWith(']]')) return undefined;
  const parts: string[] = [];
  let depth = 0;
  let current = '';
  for (let at = 2; at < text.length - 2; at += 1) {
    const two = text.slice(at, at + 2);
    if (two === '[[') {
      depth += 1;
      current += two;
      at += 1;
    } else if (two === ']]') {
      if (depth === 0) return undefined; // this placeholder closed early: there is more than one
      depth -= 1;
      current += two;
      at += 1;
    } else if (text[at] === '|' && depth === 0) {
      parts.push(current);
      current = '';
    } else current += text[at];
  }
  if (depth !== 0) return undefined;
  parts.push(current);
  const last = parts.length - 1;
  const optional = parts[last].endsWith('?');
  if (optional) parts[last] = parts[last].slice(0, -1);
  return { name: parts[0], steps: parts.slice(1), optional };
}

/** One build of `{ value: expression }`, reporting the names nothing set. */
export type PlaceholderBuild = (
  content: { value: string },
  onMissing: (names: string[]) => void,
  trace?: BuildTrace,
) => unknown;

function builder(variables: any[], template: any = {}, hass: any = HOUSE, extras?: BuildExtras): PlaceholderBuild {
  return (content, onMissing, trace) =>
    extras
      ? deepReplace(
          variables,
          template,
          content,
          template?.template,
          hass,
          true,
          onMissing,
          0,
          trace,
          undefined,
          false,
          extras,
        )
      : deepReplace(variables, template, content, template?.template, hass, true, onMissing, 0, trace);
}

function build(
  run: PlaceholderBuild,
  expression: string,
  unset: Set<string>,
  trace?: BuildTrace,
): { value: unknown; removed: boolean } {
  const out = run(
    { value: expression },
    (names) =>
      // Named as the placeholder was written; the variable is what comes before any step.
      names.forEach((name) => unset.add(name.split('|')[0].replace(/\?$/, ''))),
    trace,
  ) as any;
  return { value: out?.value, removed: !out || !('value' in out) };
}

function result(built: { value: unknown; removed: boolean }): { value: unknown; kind: Kind } {
  return built.removed ? { value: undefined, kind: 'removed' } : { value: built.value, kind: kindOf(built.value) };
}

/** The variables box read as a card's `variables:`. Throws when it is not YAML. */
export function readVariables(variablesText: string): any[] {
  const documents = loadAll(variablesText, { maxAliases: MAX_ALIASES }).filter((doc) => doc != null);
  return documents.length ? ownVariables(documents[0]) : [];
}

/** What the page shows when the variables box does not read. */
export function unreadable(err: unknown): PlaygroundResult {
  return { error: (err as Error).message, steps: [], whole: { value: undefined, kind: 'unresolved' }, unset: [] };
}

/** Read the variables, then build the expression, and each step of it when it is one placeholder. */
export function tryPlaceholder(variablesText: string, expression: string): PlaygroundResult {
  let variables: any[];
  try {
    variables = readVariables(variablesText);
  } catch (err) {
    return unreadable(err);
  }
  return run(builder(variables), expression);
}

/**
 * The same tool inside the template editor (idea 28): the template's own `let:` and defaults
 * apply, the variables are an example's or a card's, and the steps that ask Home Assistant
 * ask the real one. `withStateScope` is not applied: in the editor every state may be read,
 * the way the Result preview reads it. `extras` are what a card on the dashboard builds with
 * - its item templates and its context - so function steps (#307), `with:` and `repeat:` run.
 */
export function tryPlaceholderIn(
  template: any,
  variables: any[],
  expression: string,
  hass: any,
  extras?: BuildExtras,
): PlaygroundResult {
  return run(builder(variables, template ?? {}, hass ?? HOUSE, extras), expression);
}

/**
 * Whether the first row of a tried chain - the variable itself - is one nothing sets. A name
 * in `unset` only says the whole placeholder was left unfilled, which a later step refusing
 * does too; the variable is unset only when its own row has no value either.
 */
export function firstRowUnset(row: StepResult, result: PlaygroundResult): boolean {
  if (!result.unset.includes(row.step)) return false;
  return row.kind === 'unresolved' || row.kind === 'removed' || row.value === undefined;
}

/**
 * The same again in the debug report (#376), against whatever one build in it was given:
 * `build` is that build's own substitution - its variables, its template, its item templates
 * and its Home Assistant - so a placeholder typed in is read exactly as the card read it.
 */
export function tryPlaceholderWith(build: PlaceholderBuild, expression: string): PlaygroundResult {
  return run(build, expression);
}

/** Why a build left its value standing: the placeholder asked for if it says, else the first that does. */
function reasonLeft(trace: BuildTrace, written: string, kind: Kind): { why?: string } {
  if (kind !== 'unresolved' || !trace.reasons?.size) return {};
  return { why: trace.reasons.get(written) ?? [...trace.reasons.values()][0] };
}

/** Every variable a placeholder names: its own, and those its steps read. */
export function namesRead(placeholder: string): string[] {
  const merged = (placeholder.match(/\|\s*merge:[^[\]|?]+/g) ?? []).map((step) =>
    step.slice(step.indexOf(':') + 1).trim(),
  );
  return [...new Set([...readsIn(placeholder), ...merged])];
}

/** Whether a placeholder a fill left standing was left by a fill inside it, whose own row says so. */
function standsDeeper(trace: BuildTrace, placeholder: string): boolean {
  return (trace.items ?? []).some((item) => item.trace.left?.has(placeholder));
}

const MAX_FOLLOWED = 50;

/*
 * Whether that could be a variable's name. A worked-out one, `[[[[which]]]]`, comes to a whole
 * mapping's text when `which` is one: asked for in its turn, that text came back with every quote
 * in it escaped once more, twice as long each time, until the page stopped (#646).
 */
export const couldBeName = (name: string): boolean => !/["{}\\]/.test(name);

/*
 * How the whole expression got to its value (#662). The placeholders filled on the way come
 * first, as the debug report follows them; then, for each one left standing, why, and the value
 * each variable it names has. A variable is built on its own to find that out, which can leave
 * something else standing, followed in its turn; each name is built once, so names that read
 * each other end. What an item template's fill left standing or out is labelled with the fill.
 */
function follow(make: PlaceholderBuild, expression: string, whole: BuildTrace, removed: boolean): FollowedAll {
  const rows: FollowedRow[] = [];
  const met: [string, unknown][] = [];
  const seen = new Set<string>();
  const add = (row: FollowedRow): void => {
    const key = JSON.stringify(row);
    if (rows.length >= MAX_FOLLOWED || seen.has(key)) return;
    seen.add(key);
    rows.push(row);
  };
  const itemRow = (name: string, within?: string): FollowedRow => ({
    placeholder: name,
    why: localize('placeholder_tool.from_item_template'),
    ...(within ? { within } : {}),
  });
  const left = (placeholder: string, trace: BuildTrace, within?: string): FollowedRow => ({
    placeholder,
    kind: 'unresolved',
    why: trace.reasons?.get(placeholder),
    ...(within ? { within } : {}),
  });

  // What stands inside a fill stands in the text around it too: the fill's row is the one to show.
  const inFills = new Set<string>();
  const fills = (trace: BuildTrace): void => {
    met.push(...[...trace.placeholders].filter(([placeholder]) => !trace.left?.has(placeholder)));
    for (const item of trace.items ?? []) {
      const title = itemTitle(item);
      for (const placeholder of item.trace.left ?? []) {
        inFills.add(placeholder);
        if (standsDeeper(item.trace, placeholder)) continue;
        add(left(placeholder, item.trace, title));
        for (const name of namesRead(placeholder)) {
          if (item.trace.values?.has(name)) {
            const value = item.trace.values.get(name);
            if (placeholder !== `[[${name}]]`) add({ placeholder: name, value, kind: kindOf(value), within: title });
          } else if (whole.itemNames?.has(name)) add(itemRow(name, title));
        }
      }
      for (const note of item.trace.dropped) add({ placeholder: title, why: note });
      fills(item.trace);
    }
  };

  const asked = new Set<string>();
  const names = (trace: BuildTrace): void => {
    for (const placeholder of trace.left ?? []) {
      if (inFills.has(placeholder)) continue;
      add(left(placeholder, trace));
      for (const name of namesRead(placeholder)) {
        if (asked.has(name) || rows.length >= MAX_FOLLOWED) continue;
        asked.add(name);
        if (!couldBeName(name)) continue;
        if (whole.itemNames?.has(name)) {
          add(itemRow(name));
          continue;
        }
        const own = newTrace();
        const written = `[[${name}]]`;
        const built = build(make, written, new Set(), own);
        if (own.left?.has(written)) {
          // One already followed says so itself, and a hidden name means nothing outside its own card.
          if (!trace.left?.has(written) && !isHiddenName(name)) add({ ...left(written, own), placeholder: name });
        } else {
          add({ placeholder: name, ...result(built) });
          fills(own);
          names(own);
        }
      }
    }
  };

  const steps: [string, unknown][] = [];
  workedOut(expression, whole, undefined, (placeholder, became) => steps.push([placeholder, became]));
  for (const [placeholder, became] of steps) {
    if (!whole.left?.has(placeholder)) add({ placeholder, value: became, kind: kindOf(became) });
  }
  // An option that came to nothing is the result already; anything else left out is worth saying.
  if (!removed) for (const note of whole.dropped) add({ placeholder: expression, why: note });
  fills(whole);
  names(whole);
  return { rows, met };
}

interface FollowedAll {
  rows: FollowedRow[];
  met: [string, unknown][];
}

/** A result with the names only a build uses said as their author wrote them, ready to show. */
export function tidied(traced: TracedResult): PlaygroundResult {
  const said = (text: string): string => sayingThis(withoutBaseNames(text));
  return {
    steps: traced.steps,
    whole: traced.whole,
    inText: traced.inText,
    unset: traced.unset,
    followed: traced.followed.map((row) => ({
      ...row,
      placeholder: said(row.placeholder),
      ...(row.value === undefined ? {} : { value: shownBecame(row.value) }),
      ...(row.why === undefined ? {} : { why: said(row.why) }),
      ...(row.within === undefined ? {} : { within: said(row.within) }),
    })),
  };
}

function run(make: PlaceholderBuild, expression: string): PlaygroundResult {
  return sharingFills(() => tidied(tryTraced(make, expression)));
}

/** tryPlaceholderWith before its hidden names are taken out, for the report to redact by them first. */
export function tryTraced(make: PlaceholderBuild, expression: string): TracedResult {
  const unset = new Set<string>();
  const trace = newTrace();
  const built = build(make, expression, unset, trace);
  const plain = result(built);
  const whole = { ...plain, ...reasonLeft(trace, expression.trim(), plain.kind) };
  const inText = build(make, `<${expression}>`, new Set());
  const steps: StepResult[] = [];
  const split = splitPlaceholder(expression);
  if (split && split.steps.length) {
    for (let count = 0; count <= Math.min(split.steps.length, MAX_STEP_ROWS); count += 1) {
      const chain = [split.name, ...split.steps.slice(0, count)].join('|');
      const written = `[[${chain}${count === split.steps.length && split.optional ? '?' : ''}]]`;
      const own = newTrace();
      const gave = result(build(make, written, new Set(), own));
      steps.push({
        written,
        step: count === 0 ? split.name : split.steps[count - 1],
        ...gave,
        ...(count === 0 && own.itemNames?.has(split.name) ? { item: true } : reasonLeft(own, written, gave.kind)),
      });
    }
  }
  const { rows, met } = follow(make, expression, trace, built.removed);
  // Rows that say only what the steps do are not worth a table of their own.
  const told = new Set([expression.trim(), ...steps.map((step) => step.written), ...(split ? [split.name] : [])]);
  const adds = rows.some((row) => row.within || (row.why && !row.kind) || !told.has(row.placeholder));
  return {
    steps,
    whole,
    // The brackets show where it starts and ends; they are not part of what it gives.
    inText: typeof inText.value === 'string' ? inText.value.slice(1, -1) : undefined,
    unset: [...unset],
    followed: adds ? rows : [],
    met,
  };
}
