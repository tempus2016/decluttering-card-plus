import { PlaygroundResult, tryPlaceholderWith } from './playground';
import { redact, SECRET_NAME, secretValues } from './report';
import { BuildTrace, ItemTrace, itemTitle, SectionEvaluate, TraceReport } from './trace';
import { cleanedVariablesIn, withoutBaseNames } from './variables';

/* eslint-disable @typescript-eslint/no-explicit-any */

/*
 * Try a placeholder in the report (#376): type one in and see what it gives, read against
 * one build of the report - the card, a copy of a repeat, a card nested inside, or one item
 * template's fill. Which one is the scope: the same name can mean something different in
 * each, and that is often the very thing being chased.
 */
export interface TryScope {
  label: string;
  evaluate: SectionEvaluate;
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
  const items = (list: ItemTrace[] | undefined, base: string, evaluate: SectionEvaluate): void => {
    for (const item of list ?? []) {
      const label = `${base} › ${itemTitle(item, hass)}`;
      const values = [...(item.trace.values ?? [])].map(([name, value]) => ({ [name]: value }));
      scopes.push({
        label,
        evaluate,
        values,
        offered: offer([...(item.trace.values ?? []).keys()].map(String), item.trace),
      });
      items(item.trace.items, label, evaluate);
    }
  };
  for (const report of reports) {
    const card = [...report.chain, report.label].join(' › ');
    for (const section of report.sections) {
      if (!section.evaluate) continue;
      const label = section.label ? `${card} › ${section.label}` : card;
      const names = section.variables.map((row) => row.variable);
      scopes.push({ label, evaluate: section.evaluate, offered: offer(names, section.trace) });
      items(section.trace.items, label, section.evaluate);
    }
  }
  return scopes;
}

// Every variable a piece of text asks for by name, in a nested placeholder too.
const ASKED_FOR = /\[\[\s*([^[\]|?]+)/g;
// And every one a step reads: `or:password`, `if:token=x`, `unless:!pin`, `merge:credentials`.
const STEP_READS = /\|\s*(?:or|if|unless|merge):\s*!?([^[\]|?=!<>]+)/g;

/** Whether the expression reads a variable named like a secret, as a name, a key of one, or a step's target. */
function asksForSecret(expression: string): boolean {
  const names: string[] = [];
  for (const pattern of [ASKED_FOR, STEP_READS]) {
    pattern.lastIndex = 0;
    for (let found = pattern.exec(expression); found; found = pattern.exec(expression)) names.push(found[1]);
  }
  return names.some((name) => name.split('.').some((part) => SECRET_NAME.test(part.trim())));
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

/*
 * What the box shows for one placeholder in one scope, redacted as the report is: a secret
 * named in it hides every value outright - a step that only changes its case would still say
 * it - and anything else has the report's own rules run over it, the known secrets included,
 * so a variable built out of a password does not give it away either.
 */
export function tryInReport(
  scope: TryScope,
  expression: string,
  reports: TraceReport[],
  redacting: boolean,
): PlaygroundResult {
  const result = tryPlaceholderWith(
    (content, onMissing) => scope.evaluate(content, onMissing, scope.values),
    expression,
  );
  if (!redacting) return result;
  const secret = asksForSecret(expression);
  const secrets = secret ? [] : reportSecrets(reports);
  const hide = (value: unknown): unknown => {
    if (value === undefined) return value;
    if (secret) return '<redacted>';
    if (typeof value === 'string') return redact(value, secrets);
    if (value === null) return value;
    // A number can be a secret too: a PIN of 1234 is in the known secrets as text.
    const text = typeof value === 'object' ? JSON.stringify(value) : String(value);
    const cleaned = redact(text, secrets);
    return cleaned === text ? value : cleaned;
  };
  return {
    ...result,
    steps: result.steps.map((step) => ({ ...step, value: hide(step.value) })),
    whole: { ...result.whole, value: hide(result.whole.value) },
    inText: result.inText === undefined ? undefined : (hide(result.inText) as string),
  };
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
