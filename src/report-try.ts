import { sharingFills } from './deep-replace';
import { couldBeName, namesRead, PlaygroundResult, tidied, tryTraced } from './playground';
import { asksForSecret, redact, secretValues } from './report';
import { secretReach, WrittenSources } from './secret-reach';
import { OutlineNode, reportOutline } from './report-outline';
import { BuildTrace, ItemTrace, itemTitle, newTrace, SectionEvaluate, TraceReport, TraceSection } from './trace';
import { cleanedVariablesIn, withoutBaseNames } from './variables';

/* eslint-disable @typescript-eslint/no-explicit-any */

/*
 * Look up a placeholder in the report (#376): type one in and see what it gives, read against
 * one build of the report - the card, a copy of a repeat, a card nested inside, or one item
 * template's fill. Which one is the scope: the same name can mean something different in
 * each, and that is often the very thing being chased.
 */
export interface TryScope {
  /** The key its line has in the report's outline: `r0`, `r0-s1`, `r0-s0-i2`. */
  id: string;
  label: string;
  evaluate: SectionEvaluate;
  /** What the build is made from, as written, when it can say. */
  written?: () => WrittenSources;
  /** An item template's fill: its values are its variables. */
  values?: Record<string, unknown>[];
  /** Placeholders to offer: each variable on its own, then each the build met. */
  offered: string[];
}

/** Every build in the report a placeholder can be tried against, the card's own first. */
export function tryScopes(reports: TraceReport[], hass?: any): TryScope[] {
  const scopes: TryScope[] = [];
  const offer = (names: string[], trace: BuildTrace): string[] => [
    ...new Set([
      ...names.map((name) => `[[${name}]]`),
      // Not one that reads the value under a `clean:` (#662): `__this__` means nothing typed here.
      ...[...trace.placeholders.keys()].filter((each) => !cleanedVariablesIn(each).length).map(withoutBaseNames),
    ]),
  ];
  const items = (list: ItemTrace[] | undefined, base: string, within: string, section: TraceSection): void => {
    const { evaluate, written } = section;
    if (!evaluate) return;
    (list ?? []).forEach((item, index) => {
      const id = `${base}-i${index}`;
      const label = `${within} › ${itemTitle(item, hass)}`;
      const values = [...(item.trace.values ?? [])].map(([name, value]) => ({ [name]: value }));
      scopes.push({
        id,
        label,
        evaluate,
        ...(written ? { written: () => ({ variables: values, itemTemplates: written().itemTemplates }) } : {}),
        values,
        offered: offer([...(item.trace.values ?? []).keys()].map(String), item.trace),
      });
      items(item.trace.items, id, label, section);
    });
  };
  reports.forEach((report, r) => {
    const card = [...report.chain, report.label].join(' › ');
    report.sections.forEach((section, s) => {
      if (!section.evaluate) return;
      const label = section.label ? `${card} › ${section.label}` : card;
      const names = section.variables.map((row) => row.variable);
      scopes.push({
        id: section.label === undefined ? `r${r}` : `r${r}-s${s}`,
        label,
        evaluate: section.evaluate,
        ...(section.written ? { written: section.written } : {}),
        offered: offer(names, section.trace),
      });
      items(section.trace.items, `r${r}-s${s}`, label, section);
    });
  });
  return scopes;
}

// Ordinary spaces at the start of an option collapse.
const INDENT = '\u00a0'.repeat(3);

/*
 * The scopes as the picker's options (#667): the outline's own short names, indented under the
 * build each sits in. A line that is no build - a repeat's fold, a card that is only its
 * copies - gives its name to the ones below it instead, unless they have the same one. `hide`
 * is the report's redaction, as the outline takes it: a name can come from a variable.
 */
export function scopeOptions(
  reports: TraceReport[],
  scopes: TryScope[],
  hass?: any,
  hide: (text: string) => string = (text) => text,
): { value: string; label: string }[] {
  const left = new Map(scopes.map((scope) => [scope.id, scope]));
  const options: { value: string; label: string }[] = [];
  const walk = (nodes: OutlineNode[], depth: number, between: string[]): void => {
    for (const node of nodes) {
      if (!left.delete(node.key)) {
        walk(node.children, depth, [...between, node.name]);
        continue;
      }
      const name = [...between.filter((each) => each !== node.name), node.name].join(' › ');
      options.push({ value: node.key, label: `${INDENT.repeat(depth)}${name}${node.copy ? ` ${node.copy}` : ''}` });
      walk(node.children, depth + 1, []);
    }
  };
  walk(reportOutline(reports, hass, hide), 0, []);
  for (const scope of left.values()) options.push({ value: scope.id, label: hide(scope.label) });
  return options;
}

// The known secrets of a report, worked out once: they only change with a rebuild, which hands over new reports (#555).
const SECRETS = new WeakMap<TraceReport[], string[]>();

/** The report's known secrets, as secretValues gives them, kept for as long as the report is. */
export function reportSecrets(reports: TraceReport[]): string[] {
  let secrets = SECRETS.get(reports);
  if (!secrets) {
    secrets = secretValues(reports);
    SECRETS.set(reports, secrets);
  }
  return secrets;
}

/** Whether a placeholder reads a secret-named variable, as its own name or in any step - `with:pin` too. */
function readsSecret(placeholder: string): boolean {
  return asksForSecret(placeholder) || namesRead(placeholder).some((name) => asksForSecret(`[[${name}]]`));
}

// Far more names than any real chain reads; past it, a value is taken to be a secret's.
const MOST_NAMES = 100;

/*
 * Whether a variable is made out of a secret, however many others are in between. A step reads
 * a variable already filled in, so `[[mid|upper]]` can be a password shouted with no sign of
 * the password's own name in the build: each name is asked for on its own to find out - but only
 * one that could reach a secret by how it is written, as asking builds the whole list (#646).
 */
function madeOfSecret(scope: TryScope): (name: string) => boolean {
  const known = new Map<string, boolean>();
  let reach: ((name: string) => boolean) | undefined;
  const couldBe = (name: string): boolean => {
    if (!scope.written) return true;
    reach ??= secretReach(scope.written());
    return reach(name);
  };
  const made = (name: string): boolean => {
    const before = known.get(name);
    if (before !== undefined) return before;
    if (!couldBe(name)) return false;
    // A mapping's text in place of a name: nothing to build, and what is in it could be anything.
    if (known.size >= MOST_NAMES || !couldBeName(name)) return true;
    known.set(name, false);
    const trace = newTrace();
    scope.evaluate({ value: `[[${name}]]` }, () => undefined, scope.values, trace);
    const found = [...trace.placeholders.keys()].some((each) => readsSecret(each) || namesRead(each).some(made));
    known.set(name, found);
    return found;
  };
  return made;
}

// As much of a value as a message quotes: BRIEF in deep-replace.
const QUOTED = 300;

/** Every piece of text a value holds. */
function textsIn(value: unknown): string[] {
  if (value === null || value === undefined || typeof value === 'boolean') return [];
  if (typeof value !== 'object') return [String(value)];
  return ([] as string[]).concat(...Object.values(value).map(textsIn));
}

/*
 * What the box shows for one placeholder in one scope, redacted as the report is: a secret
 * named in it hides every value outright - a step that only changes its case would still say
 * it - and anything else has the report's own rules run over it, the known secrets included,
 * so a variable built out of a password does not give it away either. The rows it was followed
 * through (#662) are judged one by one, by the placeholder as the build has it: a `clean:`
 * text's hidden name says whose value it is, which the `__this__` shown for it does not. What a
 * secret became on the way is taken out of every row and reason, however short it is, since a
 * step can carry it into the text of another placeholder or of the reason itself.
 */
export function tryInReport(
  scope: TryScope,
  expression: string,
  reports: TraceReport[],
  redacting: boolean,
): PlaygroundResult {
  return sharingFills(() => lookUp(scope, expression, reports, redacting));
}

function lookUp(scope: TryScope, expression: string, reports: TraceReport[], redacting: boolean): PlaygroundResult {
  const result = tryTraced(
    (content, onMissing, trace) => scope.evaluate(content, onMissing, scope.values, trace),
    expression,
  );
  if (!redacting) return tidied(result);
  const secret = readsSecret(expression);
  const made = madeOfSecret(scope);
  // A name on its own gives its value as written, which says no more than the names in it.
  const carries = (placeholder: string): boolean =>
    readsSecret(placeholder) || (placeholder.includes('|') && namesRead(placeholder).some(made));
  const steps = result.steps.map(({ written, value }): [string, unknown] => [written, value]);
  const named = result.followed.map(({ placeholder, value }): [string, unknown] => [`[[${placeholder}]]`, value]);
  // One still holding a placeholder is how the secret is written, not what it is.
  const met = textsIn(
    [...result.met, ...steps, ...named]
      // A whole body filled in with one is mostly not the secret.
      .filter(([each, value]) => asksForSecret(each) || (typeof value !== 'object' && carries(each)))
      .map(([, value]) => value),
  );
  const secrets = [
    ...new Set([
      ...reportSecrets(reports),
      ...met.filter((text) => text.length > 1 && !text.includes('[[')),
      // A reason quotes no more than the start of a long value.
      ...met.filter((text) => text.length > QUOTED && !text.includes('[[')).map((text) => text.slice(0, QUOTED)),
    ]),
  ].sort((a, b) => b.length - a.length);
  const hide = (value: unknown, hidden = secret): unknown => {
    if (value === undefined) return value;
    if (hidden) return '<redacted>';
    if (typeof value === 'string') return redact(value, secrets);
    if (value === null) return value;
    // A number can be a secret too: a PIN of 1234 is in the known secrets as text.
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    const cleaned = redact(text, secrets);
    return cleaned === text ? value : cleaned;
  };
  const why = (each: { why?: string }): { why?: string } =>
    each.why === undefined ? {} : { why: redact(each.why, secrets) };
  return tidied({
    ...result,
    steps: result.steps.map((step) => ({ ...step, value: hide(step.value), ...why(step) })),
    whole: { ...result.whole, value: hide(result.whole.value), ...why(result.whole) },
    inText: result.inText === undefined ? undefined : (hide(result.inText) as string),
    followed: result.followed.map((row) => ({
      ...row,
      placeholder: redact(row.placeholder, secrets),
      // A variable's row has its bare name, which reads as a placeholder in brackets.
      ...(row.value === undefined
        ? {}
        : {
            value: hide(
              row.value,
              row.placeholder.includes('[[')
                ? carries(row.placeholder)
                : readsSecret(`[[${row.placeholder}]]`) || (!row.within && made(row.placeholder)),
            ),
          }),
      ...why(row),
      ...(row.within === undefined ? {} : { within: redact(row.within, secrets) }),
    })),
  });
}

/*
 * tryInReport, remembering its last answer (#555). The box draws on every state change in the
 * house, and building the placeholder again each time kept a big card's page busy. The answer
 * is kept until the scope, the expression, the report (a rebuild), `redact:` or `opened` - a
 * count the box moves on each time it is opened, so opening reads the states afresh - changes.
 * One that could not be built at all gives undefined, and that is remembered too.
 */
export function tryMemo(): (
  scope: TryScope,
  expression: string,
  reports: TraceReport[],
  redacting: boolean,
  opened: number,
) => PlaygroundResult | undefined {
  let last: { keys: unknown[]; result: PlaygroundResult | undefined } | undefined;
  return (scope, expression, reports, redacting, opened) => {
    const keys = [scope, expression, reports, redacting, opened];
    if (last && last.keys.every((key, index) => key === keys[index])) return last.result;
    let result: PlaygroundResult | undefined;
    try {
      result = tryInReport(scope, expression, reports, redacting);
    } catch {
      result = undefined;
    }
    last = { keys, result };
    return result;
  };
}
