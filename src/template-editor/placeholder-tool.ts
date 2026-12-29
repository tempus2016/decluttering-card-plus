import { LitElement, html, TemplateResult, css, CSSResult, nothing, PropertyValues } from 'lit';
import { property, state } from 'lit/decorators.js';
import { HomeAssistant, LovelaceConfig } from 'custom-card-helpers';
import { DeclutteringTemplateConfig, FormSchemaEntry, TemplateConfig } from '../types';
import { FollowedRow, PlaygroundResult, StepResult, firstRowUnset, kindOf, tryPlaceholderIn } from '../playground';
import { asPlaceholder, listPlaceholders, plainNames } from '../placeholders';
import { exampleVariables } from '../examples';
import { collectTemplates, itemTemplatesOf } from '../templates';
import { isStructureStep, KNOWN_PARAM_STEPS, KNOWN_STEPS, normaliseVariables, templateDefaults } from '../variables';
import { knownFunctionNames } from '../closest';
import { localize } from '../localize';
import { previewExamples, sourceContext } from '../shared';
import { borrowedEpoch } from './common';
import { isBlockValue, memoLast, stepValueText } from './pure';

/*
 * Try a placeholder, inside the editor (idea 28): the docs site's playground fed by the
 * template itself - its `let:` and defaults - and the example chosen in the strip, asking
 * the real Home Assistant. Pick one of the template's placeholders or type one, add a step
 * from the chips, and read what each step handed to the next.
 */

// Steps offered as chips, the ones people reach for most; the full list is in the docs.
const CHIP_STEPS = ['slug', 'title', 'upper', 'default:', 'if:', 'bool', 'replace:', 'friendly_name', 'area', 'state'];

export class DeclutteringPlaceholderTool extends LitElement {
  @property({ attribute: false }) public hass?: HomeAssistant;
  @property({ attribute: false }) public lovelace?: LovelaceConfig | null;
  @property({ attribute: false }) public config?: DeclutteringTemplateConfig;

  @state() protected _expression = '';
  @state() protected _more = false;

  // Kept until the template or the dashboard is replaced: the tool draws on every state change.
  private readonly _memoResolved = memoLast<TemplateConfig>();

  static get styles(): CSSResult {
    return css`
      :host {
        display: block;
      }
      .hint {
        margin: 0 0 8px;
        color: var(--secondary-text-color);
        font-size: 0.9em;
      }
      .path {
        margin-top: 6px;
        overflow-wrap: anywhere;
      }
      .chips {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
        align-items: center;
        margin: 0 0 12px;
        font-size: 0.9em;
      }
      .chip {
        border: 1px solid var(--divider-color);
        border-radius: 8px;
        padding: 3px 8px;
        font-family: var(--ha-font-family-code, monospace);
        font-size: 0.9em;
        cursor: pointer;
        background: var(--card-background-color);
      }
      .chip:hover {
        border-color: var(--primary-color);
      }
      /* Fixed columns, so a long line in a value scrolls in its block instead of widening the card (#551). */
      table {
        width: 100%;
        table-layout: fixed;
        border-collapse: collapse;
        font-size: 0.9em;
      }
      th:first-child {
        width: 28%;
      }
      th:last-child {
        width: 22%;
      }
      th {
        text-align: start;
        color: var(--secondary-text-color);
        font-weight: 500;
        padding: 6px 8px;
        border-bottom: 1px solid var(--divider-color);
      }
      td {
        padding: 6px 8px;
        border-bottom: 1px solid var(--divider-color);
        vertical-align: top;
      }
      td.code {
        font-family: var(--ha-font-family-code, monospace);
        word-break: break-word;
      }
      /* Only the value keeps its spaces: on the cell, the template's own indent showed too. */
      td.code .value {
        white-space: pre-wrap;
        /* Code reads left to right in a right-to-left dashboard too. */
        direction: ltr;
        text-align: left;
      }
      /* A list or mapping, as YAML: its indent kept, scrolling on its own past a few lines. */
      td.code pre.value {
        margin: 0;
        max-width: 100%;
        max-height: 300px;
        overflow: auto;
        white-space: pre;
        word-break: normal;
        font-family: var(--ha-font-family-code, monospace);
        -webkit-user-select: text;
        user-select: text;
      }
      td.gap {
        color: var(--secondary-text-color);
        font-style: italic;
      }
      tr.bad td {
        background: color-mix(in srgb, var(--error-color, #db4437) 10%, transparent);
      }
      td.bad {
        color: var(--error-color, #db4437);
      }
      td.from {
        color: var(--secondary-text-color);
        overflow-wrap: anywhere;
      }
      .why {
        color: var(--error-color, #db4437);
      }
      .followed {
        margin: 12px 0 4px;
        font-weight: 500;
      }
      .followed-in th:first-child,
      .followed-in th:last-child {
        width: 33%;
      }
      td .within {
        color: var(--secondary-text-color);
        font-family: var(--ha-font-family-body, inherit);
        font-size: 0.9em;
      }
    `;
  }

  protected render(): TemplateResult {
    const config = this.config;
    if (!config || !this.hass) return html``;
    const offered = listPlaceholders(config);
    const value = this._expression || offered[0] || '';
    const schema: FormSchemaEntry[] = [
      {
        name: 'placeholder',
        label: localize('placeholder_tool.placeholder', undefined, this.hass),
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
      <ha-expansion-panel outlined>
        <span slot="header"
          >${localize('placeholder_tool.header', undefined, this.hass)} <small>${this._exampleLabel()}</small></span
        >
        <div style="padding: 12px 4px 4px">
          <ha-form
            .hass=${this.hass}
            .data=${{ placeholder: value }}
            .schema=${schema}
            .computeLabel=${(s: FormSchemaEntry): string => s.label ?? s.name}
            @value-changed=${this._picked}
          ></ha-form>
          <p class="hint">${localize('placeholder_tool.hint', { count: offered.length }, this.hass)}</p>
          ${this._renderChips(value)} ${value ? this._renderResult(value) : nothing}
        </div>
      </ha-expansion-panel>
    `;
  }

  /* The steps offered as chips, appended to what is in the box when one is clicked. */
  protected _renderChips(value: string): TemplateResult {
    return html`
      <div class="chips">
        <span>${localize('placeholder_tool.add_step', undefined, this.hass)}</span>
        ${(this._more
          ? [...KNOWN_STEPS, ...KNOWN_PARAM_STEPS.map((step) => `${step}:`), ...knownFunctionNames()]
          : CHIP_STEPS
        ).map((step) => html`<span class="chip" @click=${(): void => this._addStep(value, step)}>${step}</span>`)}
        ${
          this._more
            ? nothing
            : html`<span
                class="chip"
                @click=${(): void => {
                  this._more = true;
                }}
                >…</span
              >`
        }
      </div>
    `;
  }

  private _exampleLabel(): string {
    const name = this.config?.template;
    const chosen = name ? previewExamples.get(name) : undefined;
    return chosen === undefined
      ? localize('placeholder_tool.under_defaults', undefined, this.hass)
      : localize('placeholder_tool.under_example', { number: chosen + 1 }, this.hass);
  }

  /* The template as the dashboard resolves it, and the variables the preview is drawn with. */
  protected _result(expression: string): PlaygroundResult | undefined {
    const config = this.config;
    if (!config) return undefined;
    const ll = this.lovelace;
    const resolved = this._memoResolved(
      [ll, borrowedEpoch(ll), config],
      () => collectTemplates(ll, undefined, config)[config.template] ?? config,
    );
    const example = exampleVariables(resolved, previewExamples.get(config.template));
    const variables = example ?? normaliseVariables(templateDefaults(resolved));
    // Built with what a card on this dashboard builds with, so the function steps offered as
    // chips (#307) run, and `with:` and `repeat:` find their item templates.
    const extras = { itemTemplates: itemTemplatesOf(this.lovelace), context: sourceContext(this.lovelace) };
    try {
      return tryPlaceholderIn(resolved, variables, expression, this.hass, extras);
    } catch {
      return undefined;
    }
  }

  protected _renderResult(expression: string): TemplateResult {
    const result = this._result(expression);
    if (!result) return html``;
    if (result.error) return html`<ha-alert alert-type="error">${result.error}</ha-alert>`;
    const rows = result.steps.length ? result.steps : [];
    const refusedAt = this._refusedAt(rows);
    return html`
      <table>
        <thead>
          <tr>
            <th>${localize('placeholder_tool.col_step', undefined, this.hass)}</th>
            <th>${localize('placeholder_tool.col_gives', undefined, this.hass)}</th>
            <th>${localize('placeholder_tool.col_from', undefined, this.hass)}</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map((row, index) => this._renderStep(row, index, refusedAt, result))}
          <tr class=${result.whole.kind === 'unresolved' ? 'bad' : ''}>
            <td class="code">${localize('placeholder_tool.result', undefined, this.hass)}</td>
            <td class="code ${result.whole.kind === 'unresolved' ? 'bad' : ''}">
              ${this._renderValue(result.whole.value, result.whole.kind)}
            </td>
            <td class="from">
              ${localize(`placeholder_tool.kind_${result.whole.kind}`, undefined, this.hass)}
              ${this._renderWhy(result.whole.why)}
            </td>
          </tr>
        </tbody>
      </table>
      <p class="hint">${localize('placeholder_tool.steps_hint', undefined, this.hass)}</p>
      ${result.followed?.length ? this._renderFollowed(result.followed) : nothing}
    `;
  }

  /*
   * The row that refused: the first left standing. An item template's name is only there to be
   * filled in, so what comes before the `with:` or `repeat:` that does so has refused nothing (#662).
   */
  private _refusedAt(rows: StepResult[]): number {
    const fill = rows[0]?.item ? rows.findIndex((row, index) => index > 0 && isStructureStep(row.step)) : -1;
    return rows.findIndex((row, index) => row.kind === 'unresolved' && index >= fill);
  }

  private _renderWhy(why: string | undefined): TemplateResult | typeof nothing {
    return why === undefined ? nothing : html`<div class="why">${why}</div>`;
  }

  /* How the value got there, or what stopped it on the way (#662). */
  private _renderFollowed(rows: FollowedRow[]): TemplateResult {
    return html`
      <p class="followed">${localize('placeholder_tool.followed', undefined, this.hass)}</p>
      <table class="followed-in">
        <thead>
          <tr>
            <th>${localize('placeholder_tool.placeholder', undefined, this.hass)}</th>
            <th>${localize('placeholder_tool.col_gives', undefined, this.hass)}</th>
            <th>${localize('placeholder_tool.col_why', undefined, this.hass)}</th>
          </tr>
        </thead>
        <tbody>
          ${rows.map(
            (row) =>
              html`<tr class=${row.kind === 'unresolved' && row.why !== undefined ? 'bad' : ''}>
                <td class="code">
                  <span class="value">${row.placeholder}</span>
                  ${row.within === undefined ? nothing : html`<div class="within">${row.within}</div>`}
                </td>
                <td class="code">
                  ${row.kind === undefined || row.value === undefined ? nothing : this._renderValue(row.value, row.kind)}
                </td>
                <td class="from">${row.kind === 'unresolved' ? this._renderWhy(row.why) : row.why}</td>
              </tr>`,
          )}
        </tbody>
      </table>
    `;
  }

  protected _renderStep(row: StepResult, index: number, refusedAt: number, result: PlaygroundResult): TemplateResult {
    const bad = index === refusedAt;
    const gap = row.value === undefined || row.value === '' || row.kind === 'removed';
    const from =
      index === 0
        ? firstRowUnset(row, result)
          ? localize('placeholder_tool.from_unset', undefined, this.hass)
          : localize(`placeholder_tool.${row.item ? 'from_item_template' : 'from_variables'}`, undefined, this.hass)
        : bad
          ? localize('placeholder_tool.from_refused', undefined, this.hass)
          : '';
    return html`<tr class=${bad ? 'bad' : ''}>
      <td class="code">${row.step}</td>
      <td class="code ${bad ? 'bad' : gap ? 'gap' : ''}">
        ${
          gap && !bad
            ? html`<span class="value">${localize('placeholder_tool.nothing', undefined, this.hass)}</span>`
            : this._renderValue(row.value, row.kind)
        }
      </td>
      <td class="from">${from} ${bad && !firstRowUnset(row, result) ? this._renderWhy(row.why) : nothing}</td>
    </tr>`;
  }

  protected _shown(value: unknown, kind: string): string {
    if (kind === 'removed') return localize('placeholder_tool.removed', undefined, this.hass);
    return stepValueText(value);
  }

  /* A list or mapping in a block of its own, anything else inline in the cell (#551). */
  protected _renderValue(value: unknown, kind: string): TemplateResult {
    const text = this._shown(value, kind);
    return kind !== 'removed' && isBlockValue(value)
      ? html`<pre class="value" tabindex="0">${text}</pre>`
      : html`<span class="value">${text}</span>`;
  }

  protected firstUpdated(changed: PropertyValues): void {
    super.firstUpdated(changed);
    // Once the panel has had its time to open or close, look again: see _settlePanel.
    this.shadowRoot?.addEventListener('expanded-changed', () => setTimeout(() => this._settlePanel(), 400));
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    this._settlePanel();
  }

  /*
   * Home Assistant's expansion panel holds a pixel height while it opens and lets it go when
   * the opening transition ends. When that transition never ends - the card hidden or laid
   * out again part way through - the height stays, the panel stops growing with its content,
   * and a bigger result is drawn over the report below it (#551). Only this tool's own panel
   * is touched, and only when it is open and nothing on it is moving.
   */
  protected _settlePanel(): void {
    const panel = this.shadowRoot?.querySelector('ha-expansion-panel') as (HTMLElement & { expanded?: boolean }) | null;
    const container = panel?.shadowRoot?.querySelector<HTMLElement>('.container');
    if (!panel?.expanded || !container?.style.height) return;
    if (typeof container.getAnimations === 'function' && container.getAnimations().length) return;
    container.style.removeProperty('height');
  }

  protected _picked(ev: CustomEvent): void {
    ev.stopPropagation();
    const value = (ev.detail.value as { placeholder?: string }).placeholder;
    this._expression = asPlaceholder(value ?? '', plainNames(listPlaceholders(this.config)));
  }

  /* A step appended before the closing brackets, keeping an optional marker at the end. */
  protected _addStep(current: string, step: string): void {
    let text = current.trim() || '[[]]';
    const optional = text.endsWith('?]]');
    text = text.replace(/\??\]\]$/, '');
    const inner = text.slice(2);
    const joined = inner === '' ? step : `${inner}|${step}`;
    this._expression = `[[${joined}${optional ? '?' : ''}]]`;
  }
}

// The kinds the whole-result row names, so each has a translation.
export const KINDS: ReturnType<typeof kindOf>[] = [
  'text',
  'number',
  'boolean',
  'list',
  'mapping',
  'null',
  'unresolved',
  'removed',
];

const PLACEHOLDER_TOOL_TAG = 'decluttering-placeholder-tool';
if (!customElements.get(PLACEHOLDER_TOOL_TAG)) customElements.define(PLACEHOLDER_TOOL_TAG, DeclutteringPlaceholderTool);
