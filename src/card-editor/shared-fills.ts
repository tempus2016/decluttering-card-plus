import { VariablesConfig } from '../types';
import { BuildExtras } from '../deep-replace';

type Variables = VariablesConfig[] | VariablesConfig | undefined;

/** What a text came to: its value, or that it could not be filled in. */
export interface Fill {
  value: unknown;
  unresolved: boolean;
  /**
   * Whether that is known for this text alone. A build of several texts says that something
   * in it had no value, not which one, so a text beside it is only as good as it looks.
   */
  sure: boolean;
}

/*
 * #646: what the texts the editor fills in came to, by the variables they were filled with.
 * One edit asks for the same few hundred again and again - a field's shown default, its
 * Reset, the check of its value, the choices it offers - and each asked with a build of its
 * own, which sets up the whole variable list before it reads anything.
 *
 * Only the variables and the text are looked at here, so one of these is kept for exactly as
 * long as nothing else a build reads has changed: the editor makes a new one when it does.
 */
export class SharedFills {
  private kept = new Map<string, Map<string, Fill>>();

  static key(variables: Variables): string {
    return JSON.stringify(variables ?? null);
  }

  get(variables: Variables, text: string): Fill | undefined {
    return this.kept.size ? this.kept.get(SharedFills.key(variables))?.get(text) : undefined;
  }

  set(variables: Variables, text: string, fill: Fill): void {
    const key = SharedFills.key(variables);
    let fills = this.kept.get(key);
    if (!fills) this.kept.set(key, (fills = new Map()));
    // What is known for the text alone is never replaced by what a shared build guessed.
    if (!fills.get(text)?.sure) fills.set(text, fill);
  }
}

/** What a build is given, with the fills it may share. */
export type FillExtras = BuildExtras & { fills?: SharedFills };

/** The part of it that is the build's own. */
export function buildExtras(extras: FillExtras | undefined): BuildExtras | undefined {
  if (!extras?.fills) return extras;
  const own = { ...extras };
  delete own.fills;
  return own;
}
