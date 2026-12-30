import { html, TemplateResult, nothing } from 'lit';
import { property, state } from 'lit/decorators.js';
import { FormSchemaEntry } from './types';
import { PlaygroundResult } from './playground';
import { DeclutteringPlaceholderTool } from './template-editor/placeholder-tool';
import { asPlaceholder, plainNames } from './placeholders';
import { TryScope, scopeOptions, tryMemo, tryScopes } from './report-try';
import { treeRedactor } from './report-tree';
import { TraceReport } from './trace';
import { localize } from './localize';

/*
 * The placeholders typed into each card's box, newest first (#667), by the outermost card's
 * label. Kept here because the box is made again when the card is; never stored, as what was
 * typed may be private.
 */
const TYPED = new Map<string, string[]>();
const MOST_TYPED = 10;

/*
 * Looking a placeholder up in a big card takes as long as building the card, more than once. When
 * it is likely to take this long, what was picked is drawn first and its value a moment later:
 * done in one go, the list stood at the old choice until the value was there (#646).
 */
const SLOW_LOOKUP_MS = 100;
const SHOW_FIRST_MS = 50;

interface Picker {
  reports: TraceReport[];
  language?: string;
  unredacted: boolean;
  scopes: TryScope[];
  options: { value: string; label: string }[];
  /** The report's redaction, for the full path. */
  hide: (text: string) => string;
}

/*
 * The report view's Look up a placeholder box (#376): the template editor's tool, with a scope
 * picker in place of the example strip. The scopes are the builds in the report - the card,
 * each copy of a repeat, each card nested inside and each item template's fill - and what is
 * typed in is built the way that build was, against Home Assistant as it is now. Loaded only
 * when a report is on show, so a dashboard without one never downloads it.
 */
export class DeclutteringReportTry extends DeclutteringPlaceholderTool {
  @property({ attribute: false }) public reports: TraceReport[] = [];
  /** `redact: false` on the card: values are shown as they are. */
  @property({ attribute: false }) public unredacted = false;

  /** The chosen build's id; the card's own until one is chosen, or when the one chosen is gone. */
  @state() private _scope = '';
  /*
   * Whether the panel is open, and how many times it has been (#555). Closed, nothing is built:
   * the card draws on every state change in the house. Each opening builds afresh, so what
   * reads a state shows it as it is now; while open, a state change alone builds nothing.
   */
  @state() private _open = false;
  private _opened = 0;
  private readonly _memo = tryMemo();

  /** What was picked is on show, its value still to be worked out. */
  @state() private _looking = false;
  private _lookTimer?: ReturnType<typeof setTimeout>;
  private _lookupMs = 0;

  private _pickerFor?: Picker;

  /* Worked out once for each report and language, not again on every state change (#555). */
  private get _picker(): Picker {
    const { reports, unredacted } = this;
    const language = this.hass?.locale?.language ?? this.hass?.language;
    const last = this._pickerFor;
    if (last && last.reports === reports && last.language === language && last.unredacted === unredacted) return last;
    const scopes = tryScopes(reports, this.hass);
    const hide = unredacted ? (text: string): string => text : treeRedactor(reports);
    const options = scopeOptions(reports, scopes, this.hass, hide);
    this._pickerFor = { reports, language, unredacted, scopes, options, hide };
    return this._pickerFor;
  }

  private get _current(): TryScope | undefined {
    const { scopes } = this._picker;
    return scopes.find((each) => each.id === this._scope) ?? scopes[0];
  }

  private get _typed(): string[] {
    return TYPED.get(this.reports[0]?.label) ?? [];
  }

  // Only what the build on show does not offer itself: the rest is in the list already.
  private _remember(expression: string): void {
    if (!expression || this._current?.offered.includes(expression)) return;
    const others = this._typed.filter((each) => each !== expression);
    TYPED.set(this.reports[0]?.label, [expression, ...others].slice(0, MOST_TYPED));
  }

  protected render(): TemplateResult {
    const { options, hide } = this._picker;
    const scope = this._current;
    if (!scope || !this.hass) return html``;
    const t = (key: string, params?: Record<string, unknown>): string => localize(key, params, this.hass);
    const value = this._expression || scope.offered[0] || '';
    const offered = [...this._typed.filter((each) => !scope.offered.includes(each)), ...scope.offered];
    const schema: FormSchemaEntry[] = [
      {
        name: 'scope',
        label: t('report_try.scope'),
        selector: {
          select: {
            mode: 'dropdown',
            options,
          },
        },
      },
      {
        name: 'placeholder',
        label: t('placeholder_tool.placeholder'),
        selector: {
          select: {
            mode: 'dropdown',
            custom_value: true,
            options: offered.map((each) => ({ value: each, label: each })),
          },
        },
      },
    ];
    return html`
      <ha-expansion-panel outlined .expanded=${this._open} @expanded-changed=${this._expandedChanged}>
        <span slot="header">${t('report_try.header')}</span>
        <div style="padding: 12px 4px 4px">
          <p class="hint">${t('report_try.hint')}</p>
          <ha-form
            .hass=${this.hass}
            .data=${{ scope: scope.id, placeholder: value }}
            .schema=${schema}
            .computeLabel=${(s: FormSchemaEntry): string => s.label ?? s.name}
            @value-changed=${this._picked}
          ></ha-form>
          <p class="hint path">${hide(scope.label)}</p>
          ${this._renderChips(value)}
          ${
            !value || !this._open
              ? nothing
              : this._looking
                ? html`<p class="hint looking" role="status">${t('editor.settling')}</p>`
                : this._renderResult(value)
          }
        </div>
      </ha-expansion-panel>
    `;
  }

  protected _result(expression: string): PlaygroundResult | undefined {
    const scope = this._current;
    if (!scope) return undefined;
    const started = performance.now();
    const before = this._lastResult;
    this._lastResult = this._memo(scope, expression, this.reports, !this.unredacted, this._opened);
    // One it remembered says nothing about how long the next will take.
    if (this._lastResult !== before) this._lookupMs = performance.now() - started;
    return this._lastResult;
  }
  private _lastResult?: PlaygroundResult;

  // Before anything that asks for another value: draws first when the last one, or the card's own build, was slow.
  private _showFirst(): void {
    if (Math.max(this._lookupMs, ...this.reports.map((report) => report.ms)) < SLOW_LOOKUP_MS) return;
    this._looking = true;
    clearTimeout(this._lookTimer);
    this._lookTimer = setTimeout(() => (this._looking = false), SHOW_FIRST_MS);
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    clearTimeout(this._lookTimer);
    this._looking = false;
  }

  protected _addStep(current: string, step: string): void {
    this._showFirst();
    super._addStep(current, step);
  }

  private _expandedChanged(ev: CustomEvent<{ expanded?: boolean }>): void {
    // Only this box's own panel: an event from something inside it bubbles up here too.
    if (ev.target !== ev.currentTarget) return;
    const open = ev.detail?.expanded === true;
    if (open && !this._open) {
      this._opened += 1;
      this._showFirst();
    }
    this._open = open;
  }

  protected _picked(ev: CustomEvent): void {
    ev.stopPropagation();
    const data = ev.detail.value as { scope?: string; placeholder?: string };
    // The placeholder stays when the scope changes: the same one in another build is often the question.
    this._scope = data.scope ?? this._scope;
    this._showFirst();
    const before = this._expression;
    this._expression = asPlaceholder(data.placeholder ?? '', plainNames(this._current?.offered ?? []));
    // The one it takes the place of too: built up from chips, it is in no list yet (#667).
    this._remember(before);
    this._remember(this._expression);
  }
}

export const REPORT_TRY_TAG = 'decluttering-report-try';
if (!customElements.get(REPORT_TRY_TAG)) customElements.define(REPORT_TRY_TAG, DeclutteringReportTry);
