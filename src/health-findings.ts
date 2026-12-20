import { LovelaceConfig } from 'custom-card-helpers';
import { TemplateConfig } from './types';
import {
  collectTemplates,
  checkDashboard,
  extendsLoops,
  deprecatedInUse,
  ignoredCodesOf,
  templatesReadVersion,
  withoutIgnored,
} from './templates';
import { checkUnreadTemplateDefaults, checkUnreadVariables } from './unread';
import { olderElsewhere, withVersionNotes } from './version-check';

/** The borrowed templates as the health panel holds them: names once they land, the templates too. */
export interface Borrowed {
  ll: unknown;
  names?: string[];
  templates?: Record<string, TemplateConfig>;
}

/** What the lending dashboards wrote, for the version comparison (idea 43). */
export interface Lenders {
  ll: unknown;
  templates: Record<string, TemplateConfig>;
  from: Record<string, string>;
}

/** Everything the Dashboard health panel says about a dashboard, apart from its examples. */
export interface HealthFindings {
  // Borrowed names are still loading, so "does not exist" is held back.
  pending: boolean;
  report: ReturnType<typeof checkDashboard>;
  loops: ReturnType<typeof extendsLoops>;
  retired: ReturnType<typeof deprecatedInUse>;
  older: ReturnType<typeof olderElsewhere>;
  unread: ReturnType<typeof withVersionNotes>;
  unreadDefaults: ReturnType<typeof checkUnreadTemplateDefaults>;
}

/** The sweep over a dashboard: cards pointing at nothing, unset and unread variables, loops, retired and unused templates. */
export function sweepDashboard(
  ll: LovelaceConfig | null | undefined,
  borrowing: boolean,
  borrowed: Borrowed | undefined,
  lenders: Lenders | undefined,
): HealthFindings {
  const older = lenders ? olderElsewhere(collectTemplates(ll), lenders.templates, lenders.from) : [];
  const pending = borrowing && !borrowed?.names;
  const known = borrowed?.templates ?? collectTemplates(ll);
  // What lint_ignore and decluttering_lint_ignore switch off is not listed (#586). A borrowed
  // template answers to its own lint_ignore, so the codes are read with the borrowed ones known.
  const quiet = ignoredCodesOf(ll, known);
  const full = withoutIgnored(
    checkDashboard(ll, borrowing ? (borrowed?.names ?? []) : [], { keepIgnored: true }),
    quiet,
  );
  const report = pending ? { ...full, missingTemplates: [], missingParents: [], unknownTemplateDefaults: [] } : full;
  const loops = extendsLoops(ll);
  const retired = deprecatedInUse(ll).filter((each) => !quiet(each.template).has('deprecated'));
  // Each finding carries the change note that explains it, when its template keeps one (idea 43).
  const unread = withVersionNotes(
    checkUnreadVariables(ll, known).filter((each) => !quiet(each.template).has('unread')),
    known,
  );
  // A decluttering_template_defaults name its template never reads (#595). Held back like the rest while borrowed templates load.
  const unreadDefaults = pending
    ? []
    : checkUnreadTemplateDefaults(known).filter((each) => !quiet(each.template).has('unread'));
  return { pending, report, loops, retired, older, unread, unreadDefaults };
}

/*
 * The sweep, kept until something it reads changes (#617): the dashboard config, the
 * borrowed templates, the lenders, or a read of another dashboard landing. The panel is
 * drawn again on every state change Home Assistant sends, and none of those touch it.
 */
export class HealthSweep {
  /** How many times the sweep has actually run - for the tests. */
  public sweeps = 0;
  private _last?: {
    ll: unknown;
    borrowing: boolean;
    borrowed?: Borrowed;
    lenders?: Lenders;
    version: number;
    findings: HealthFindings;
  };

  public findings(
    ll: LovelaceConfig | null | undefined,
    borrowing: boolean,
    borrowed: Borrowed | undefined,
    lenders: Lenders | undefined,
  ): HealthFindings {
    const version = templatesReadVersion();
    const last = this._last;
    if (
      last &&
      last.ll === ll &&
      last.borrowing === borrowing &&
      last.borrowed === borrowed &&
      last.lenders === lenders &&
      last.version === version
    ) {
      return last.findings;
    }
    this.sweeps += 1;
    const findings = sweepDashboard(ll, borrowing, borrowed, lenders);
    this._last = { ll, borrowing, borrowed, lenders, version, findings };
    return findings;
  }
}
