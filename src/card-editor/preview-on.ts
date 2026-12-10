import { VariablesConfig } from '../types';
import { VariableDeclaration } from '../variables';
import { changedNames } from './left-behind';

/*
 * #510: a field declared `preview_on: leave` tells Home Assistant's preview about its value
 * only when the field is left - tab, a click elsewhere, Enter - rather than on every
 * keystroke. Typing a number that feeds a camera card's layout otherwise rebuilds the camera
 * once per digit. The editor keeps the typed value meanwhile, so nothing is lost, and the
 * preview keeps the last card it built rather than going blank.
 *
 * #567: `preview_on: <ms>` holds the field's changes until it has gone that long without
 * another. It is for fields clicked rather than typed in - a multi-select's checkboxes, a
 * dropdown, a slider - where focus moves on every pick, so `leave` sent each one.
 */

export const PREVIEW_ON_VALUES = ['typing', 'leave'] as const;
export type PreviewOn = (typeof PREVIEW_ON_VALUES)[number] | number;

// The longest a field can be held, so a typo cannot hold a value for minutes.
const MAX_DELAY = 10000;

/** The milliseconds a declaration holds its field for, or undefined when it does not wait for time. */
export function previewDelay(declaration: Pick<VariableDeclaration, 'preview_on'> | undefined): number | undefined {
  const value = declaration?.preview_on;
  return typeof value === 'number' && Number.isInteger(value) && value >= 1 && value <= MAX_DELAY ? value : undefined;
}

/** Whether the declaration waits for its field to be left. */
export function updatesOnLeave(declaration: Pick<VariableDeclaration, 'preview_on'> | undefined): boolean {
  return declaration?.preview_on === 'leave';
}

type Config = Record<string, unknown> & { variables?: VariablesConfig[] | VariablesConfig };

function withoutVariables(config: Config | undefined): string {
  if (!config) return '';
  const rest = { ...config };
  delete rest.variables;
  return JSON.stringify(rest);
}

/** How a held edit waits: until its field is left, or until it has gone `delay` ms without another. */
export type Hold = { mode: 'leave' } | { mode: 'delay'; delay: number };

/**
 * Whether going from `before` to `after` changes only the values of variables that hold their
 * changes back, and how the hold waits. Anything else changing - another variable, the
 * template, a layout setting - goes to the preview straight away, and takes any held value
 * with it. A `leave` field among the changes makes the whole edit wait to be left; with only
 * delayed fields it waits for the longest of their delays.
 */
export function heldChange(
  before: Config | undefined,
  after: Config,
  declarations: Pick<VariableDeclaration, 'name' | 'preview_on'>[],
): Hold | undefined {
  if (!before) return undefined;
  const changed = changedNames(before.variables, after.variables);
  if (!changed.length) return undefined;
  if (withoutVariables(before) !== withoutVariables(after)) return undefined;
  const byName = new Map(declarations.map((declaration) => [declaration.name, declaration]));
  let leave = false;
  let delay = 0;
  for (const name of changed) {
    const declaration = byName.get(name);
    if (updatesOnLeave(declaration)) leave = true;
    else {
      const ms = previewDelay(declaration);
      if (ms === undefined) return undefined;
      delay = Math.max(delay, ms);
    }
  }
  return leave ? { mode: 'leave' } : { mode: 'delay', delay };
}

/** Whether the edit changes only fields that wait to be left (#510). */
export function onlyLeaveFieldsChanged(
  before: Config | undefined,
  after: Config,
  declarations: Pick<VariableDeclaration, 'name' | 'preview_on'>[],
): boolean {
  if (!before) return false;
  const changed = changedNames(before.variables, after.variables);
  if (!changed.length || withoutVariables(before) !== withoutVariables(after)) return false;
  const waiting = new Set(declarations.filter(updatesOnLeave).map((declaration) => declaration.name));
  return changed.every((name) => waiting.has(name));
}
