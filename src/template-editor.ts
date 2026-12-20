import { takeInitialTab } from './initial-tab';
import { LitElement, html, TemplateResult, CSSResult, PropertyValues } from 'lit';
import { property, state } from 'lit/decorators.js';
import { HomeAssistant, fireEvent, LovelaceCardEditor, LovelaceConfig } from 'custom-card-helpers';
import { DeclutteringTemplateConfig, TemplateConfig, FormSchemaEntry } from './types';
import { suggestVariables } from './suggest';
import {
  collectSharedDeclarations,
  checkDashboard,
  collectTemplates,
  listPlainCards,
  replaceCard,
  listSections,
  replaceSectionCards,
  groupCards,
  withGroupCards,
  moveItem,
  itemTemplatesOf,
  parentsOf,
  totalUsages,
} from './templates';
import { contentKey, listSettings, nameForSetting, namesInUse, promoteSetting, SettingPath } from './promote';
import {
  diagnoseTemplate,
  requiredButEmpty,
  addDeclarations,
  getDeclarations,
  isDeclarationsShape,
  templateDefaults,
  typesOf,
  VariableDeclaration,
  loopNames,
} from './variables';
import { placeholderJson } from './placeholder-text';
import { exampleVariables } from './examples';
import deepReplace from './deep-replace';
import { localize, onLanguageLoaded } from './localize';
import { sameConfig } from './undo';
import { LintFinding } from './lint';
import { definedNames, givenNames, lintTemplate } from './lint';
import {
  DASHBOARD_LINT_IGNORE_KEY,
  dashboardIgnoreCodes,
  templateIgnoreCodes,
  unknownIgnoreFindings,
  dashboardWrittenCodes,
} from './lint-ignore';
import { functionNamesOf, isFunctionTemplate } from './functions';
import { getThingType, isVariablesShape, loadCardEditorPicker, previewExamples, setOrDelete } from './shared';
import {
  DRAG_PATH,
  SaveOutcome,
  TabCounts,
  borrowedEpoch,
  textField,
  loadRowEditor,
  saveDashboardWith,
  savedLovelace,
  tabCounts,
} from './template-editor/common';
import { cameFromOutside, describeChange, hasOwnCardType, memoLast, templateKind } from './template-editor/pure';
import { TrashEntry, loadTrash, onTrashChanged } from './trash';
import { TEMPLATE_EDITOR_STYLES } from './template-editor/styles';
import './template-editor/share-tab';
import './template-editor/declarations';
import './template-editor/example-strip';
import './template-editor/placeholder-tool';
import './template-editor/help-icon';
import './template-editor/field-menus';
import './template-editor/code-editor-hooks';
import './preview-frame';
import './template-editor/usages-tab';

export class DeclutteringTemplateEditor extends LitElement implements LovelaceCardEditor {
  @state() private _config?: DeclutteringTemplateConfig;

  @state() private _selectedTab = 'settings';
  // For the pills on the tabs (idea 31): the trash, and how many shared updates the Share tab found.
  @state() private _trash?: TrashEntry[];
  @state() private _updateCount = 0;
  private _unwatchTrash?: () => void;

  // A pending suggestion, held between the press that works it out and the press that
  // applies it - rewriting somebody's card is not something to do on a single click.
  @state() private _suggestion?: { card: unknown; variables: VariableDeclaration[] };

  @state() private _suggestedNothing = false;

  @state() public _toolError?: string;

  @state() public _busy = false;

  @state() private _declutterOriginal?: Record<string, unknown>;

  // A section picked in the declutter list instead of a card: where it is, and the cards it held.
  @state() private _declutterSection?: { view: number; section: number; cards: unknown[] };

  @state() private _declutterPending = false;

  // Turning one setting into a variable: which setting, the name it will take, and what was wrong.
  @state() private _promotePath?: SettingPath;

  @state() private _promoteName = '';

  @state() private _promoteError?: string;

  // A list being dragged in, and the place in it the drag started from.
  private _dragging?: { list: string; from: number };

  @property() public lovelace?: LovelaceConfig;

  @property() public hass?: HomeAssistant;

  /*
   * The dashboard as it is saved now. The dialog's `lovelace` is the copy it was opened
   * with, and every tool here saves the dashboard while the dialog stays open - read from
   * that copy, Where used said nothing used a template just renamed, and the health panel
   * kept offering to make a template of cards already made into one. The page's copy is
   * the one a save through the page replaces; the dialog's is for where there is no page.
   */
  private get _savedLovelace(): LovelaceConfig | null | undefined {
    return savedLovelace(this.lovelace);
  }

  /*
   * What is worked out from the dashboard and the template, kept until one of them is
   * replaced. The dialog draws again on every state change Home Assistant sends and on every
   * key pressed; none of this reads a state, and the dashboard-wide parts - the health check
   * behind the tab's pill above all - took tens of milliseconds a time on a big dashboard.
   */
  private readonly _memoResolved = memoLast<TemplateConfig | undefined>();
  private readonly _memoTypes = memoLast<ReturnType<typeof typesOf>>();
  private readonly _memoShared = memoLast<VariableDeclaration[]>();
  private readonly _memoLint = memoLast<LintFinding[]>();
  private readonly _memoCounts = memoLast<TabCounts>();
  private readonly _memoDiagnosis = memoLast<ReturnType<typeof diagnoseTemplate>>();
  private readonly _memoPlain = memoLast<ReturnType<typeof listPlainCards>>();
  private readonly _memoSections = memoLast<ReturnType<typeof listSections>>();
  private readonly _memoSaved = memoLast<boolean>();

  /** The template as the dashboard would resolve it - parents, shared values and all - with this editor's edits in. */
  private _resolved(): TemplateConfig | undefined {
    const config = this._config;
    if (!config) return undefined;
    const ll = this._savedLovelace;
    return this._memoResolved(
      [ll, borrowedEpoch(ll), config],
      () => collectTemplates(ll, undefined, config)[config.template],
    );
  }

  /** What the Type field shows: see templateKind. */
  private _kind(): string {
    return templateKind(this._config, this._resolved());
  }

  /** How many things use the template, cards leaving it short, and trash entries (see tabCounts). */
  private _counts(ll: LovelaceConfig, name: string): TabCounts {
    return this._memoCounts([ll, borrowedEpoch(ll), name, this._trash], () =>
      tabCounts(totalUsages(ll, name), checkDashboard(ll).unsetVariables, this._trash, name),
    );
  }

  private _loadedElements = false;

  // What a screen reader is told about, as it happens: copied, saved, undone (idea 55).
  @state() private _announcement = '';
  private _announceTimer?: ReturnType<typeof setTimeout>;
  private readonly _onAnnounce = (ev: Event): void => {
    ev.stopPropagation();
    this._announce(String((ev as CustomEvent).detail?.text ?? ''));
  };

  // Shared instances, built on first use - a fresh schema object per render would mark every
  // field dirty for no reason. Kept per language, and dropped when a language's sentences
  // land: built before then, the labels were English and stayed English until a reload.
  private static readonly _describeSchemas = new Map<string, unknown[]>();
  private static readonly _defaultsSchemas = new Map<string, unknown[]>();

  private static _language(hass?: HomeAssistant): string {
    return hass?.locale?.language ?? hass?.language ?? '';
  }

  /**
   * Describe: the template's name, kind, description and category. An item template or a
   * page is offered as what it is, so the field shows its type; other templates are offered
   * the kinds a template card is made as.
   */
  private static describeSchema(hass: HomeAssistant | undefined, kind: string): unknown[] {
    const special = kind === 'item' || kind === 'dashboard' ? kind : '';
    const key = `${DeclutteringTemplateEditor._language(hass)}\u0000${special}`;
    let schema = DeclutteringTemplateEditor._describeSchemas.get(key);
    if (schema) return schema;
    schema = [
      {
        name: 'template',
        label: localize('template_editor.template_label', undefined, hass),
        selector: { text: {} },
      },
      {
        name: 'thingType',
        label: localize('template_editor.type_label', undefined, hass),
        selector: {
          select: {
            mode: 'dropdown',
            options: [
              { value: 'card', label: localize('template_editor.type_card', undefined, hass) },
              { value: 'badge', label: localize('template_editor.type_badge', undefined, hass) },
              { value: 'row', label: localize('template_editor.type_row', undefined, hass) },
              { value: 'element', label: localize('template_editor.type_element', undefined, hass) },
              { value: 'function', label: localize('template_editor.type_function', undefined, hass) },
              ...(special
                ? [{ value: special, label: localize(`template_editor.type_${special}`, undefined, hass) }]
                : []),
            ],
          },
        },
      },
      {
        name: 'description',
        label: localize('template_editor.description_label', undefined, hass),
        helper: localize('template_editor.description_helper', undefined, hass),
        selector: { text: { multiline: true } },
      },
      {
        name: 'category',
        label: localize('template_editor.category_label', undefined, hass),
        helper: localize('template_editor.category_helper', undefined, hass),
        selector: { text: {} },
      },
    ];
    DeclutteringTemplateEditor._describeSchemas.set(key, schema);
    return schema;
  }

  /** The defaults, for values nobody declared. */
  private static defaultsSchema(hass?: HomeAssistant): unknown[] {
    const key = DeclutteringTemplateEditor._language(hass);
    let schema = DeclutteringTemplateEditor._defaultsSchemas.get(key);
    if (schema) return schema;
    schema = [
      {
        name: 'default',
        label: localize('template_editor.defaults_label', undefined, hass),
        helper: localize('template_editor.defaults_helper', undefined, hass),
        selector: { object: {} },
      },
    ];
    DeclutteringTemplateEditor._defaultsSchemas.set(key, schema);
    return schema;
  }

  // The config this editor last sent the dialog, to tell its own edits coming back from one made elsewhere.
  private _lastSent?: DeclutteringTemplateConfig;

  public setConfig(config: DeclutteringTemplateConfig): void {
    // Config can also arrive from outside - the dialog's YAML mode, an undo - and a
    // suggestion computed against the old card must not survive that any more than it
    // survives an edit made here.
    this._suggestion = undefined;
    this._suggestedNothing = false;
    // Nor may a setting picked to become a variable, or a card picked to be replaced: both
    // were picked off the template as it was, and would now act on whatever sits there.
    if (cameFromOutside(config, this._lastSent ?? this._config)) {
      this._promotePath = undefined;
      this._promoteName = '';
      this._promoteError = undefined;
      this._declutterOriginal = undefined;
      this._declutterSection = undefined;
      this._declutterPending = false;
    }
    this._lastSent = undefined;
    this._config = config;
  }

  protected render(): TemplateResult | void {
    if (!this.hass || !this._config) return html``;

    const error: Record<string, string | string[]> = {};
    if (!isVariablesShape(this._config.default) || !isVariablesShape(this._config.defaults)) {
      error.default = localize('error.variables_shape', undefined, this.hass);
    }
    if (!isDeclarationsShape(this._config.variables)) {
      error.variables = localize('template_editor.declarations_shape', undefined, this.hass);
    }

    const data = {
      template: this._config.template,
      thingType: this._kind(),
      description: this._config.description,
      category: this._config.category,
    };
    // `defaults:` is read as `default:`, so the field shows the two folded together.
    const defaultsData = { default: templateDefaults(this._config) };
    const declared = getDeclarations(this._config).length;
    const pills = this._renderPills();
    const panelLabel = localize(
      this._selectedTab === 'card'
        ? 'template_editor.tab_card'
        : this._selectedTab === 'change_card'
          ? 'template_editor.tab_change_card'
          : this._selectedTab === 'row'
            ? 'template_editor.tab_row'
            : this._selectedTab === 'usages'
              ? 'template_editor.tab_usages'
              : this._selectedTab === 'share'
                ? 'template_editor.tab_share'
                : 'template_editor.tab_settings',
      undefined,
      this.hass,
    );

    return html`
      <div class="sr-only" role="status" aria-live="polite">${this._announcement}</div>
      <ha-tab-group
        .active=${this._selectedTab}
        @click=${this._activateTab}
        @pointerdown=${this._tabPointer}
        @keydown=${this._tabKey}
        @wa-tab-show=${this._tabShown}
        @sl-tab-show=${this._tabShown}
      >
        <ha-tab-group-tab slot="nav" panel="settings">
          ${localize('template_editor.tab_settings', undefined, this.hass)}
        </ha-tab-group-tab>
        ${
          // The card editor edits `card:`, which a group has none of - its cards are edited as YAML.
          data.thingType === 'card' && this._config.group === undefined
            ? html`
                <ha-tab-group-tab slot="nav" panel="card">
                  ${localize('template_editor.tab_card', undefined, this.hass)}
                </ha-tab-group-tab>
                <ha-tab-group-tab slot="nav" panel="change_card">
                  ${localize('template_editor.tab_change_card', undefined, this.hass)}
                </ha-tab-group-tab>
              `
            : data.thingType === 'row'
              ? html`<ha-tab-group-tab slot="nav" panel="row">
                  ${localize('template_editor.tab_row', undefined, this.hass)}
                </ha-tab-group-tab>`
              : html``
        }
        <ha-tab-group-tab slot="nav" panel="usages">
          ${localize('template_editor.tab_usages', undefined, this.hass)} ${pills.usages}
        </ha-tab-group-tab>
        <ha-tab-group-tab slot="nav" panel="share">
          ${localize('template_editor.tab_share', undefined, this.hass)} ${pills.share}
        </ha-tab-group-tab>
      </ha-tab-group>
      <decluttering-example-strip
        .hass=${this.hass}
        .lovelace=${this._savedLovelace}
        .config=${this._config}
        @config-changed=${this._childConfigChanged}
      ></decluttering-example-strip>
      <h3 id="panel-heading" class="sr-only" tabindex="-1">${panelLabel}</h3>
      ${
        this._selectedTab === 'settings'
          ? html`
              <ha-expansion-panel outlined expanded>
                <span slot="header">${localize('template_editor.panel_describe', undefined, this.hass)}</span>
                <div class="panel">
                  ${this._renderInUse()}
                  ${(DeclutteringTemplateEditor.describeSchema(this.hass, data.thingType) as FormSchemaEntry[]).map(
                    (entry) => html`
                      <div class="field-row">
                        <ha-form
                          .hass=${this.hass}
                          .data=${data}
                          .schema=${[entry]}
                          .computeLabel=${(s: FormSchemaEntry): string => s.label ?? s.name}
                          .computeHelper=${(s: FormSchemaEntry): string => s.helper ?? ''}
                          @value-changed=${this._describeChanged}
                        ></ha-form>
                        <decluttering-help
                          .hass=${this.hass}
                          key=${entry.name === 'thingType' ? 'type' : entry.name}
                        ></decluttering-help>
                      </div>
                    `,
                  )}
                </div>
              </ha-expansion-panel>
              <ha-expansion-panel outlined expanded>
                <span slot="header"
                  >${localize('template_editor.panel_variables', undefined, this.hass)}
                  <small>${localize('declarations.count', { count: declared }, this.hass)}</small></span
                >
                <div class="panel">
                  ${this._renderDiagnostics()}
                  ${error.variables ? html`<ha-alert alert-type="error">${error.variables}</ha-alert>` : html``}
                  <div class="field-row help-only">
                    <decluttering-help .hass=${this.hass} key="variables"></decluttering-help>
                  </div>
                  <decluttering-declarations-editor
                    .hass=${this.hass}
                    .variables=${this._config.variables}
                    .shared=${this._shared()}
                    .types=${this._types()}
                    .texts=${this._resolvedTexts()}
                    @value-changed=${this._declarationsChanged}
                  ></decluttering-declarations-editor>
                  <div class="field-row">
                    <ha-form
                      .hass=${this.hass}
                      .data=${defaultsData}
                      .schema=${DeclutteringTemplateEditor.defaultsSchema(this.hass)}
                      .error=${error}
                      .computeLabel=${(s: FormSchemaEntry): string => s.label ?? s.name}
                      .computeHelper=${(s: FormSchemaEntry): string => s.helper ?? ''}
                      @value-changed=${this._defaultsChanged}
                    ></ha-form>
                    <decluttering-help .hass=${this.hass} key="default"></decluttering-help>
                  </div>
                  ${this._renderLint()} ${this._renderSuggest(data.thingType === 'card')}
                </div>
              </ha-expansion-panel>
              <ha-expansion-panel outlined>
                <span slot="header">${localize('template_editor.panel_tools', undefined, this.hass)}</span>
                <div class="panel">
                  ${this._renderPromote()} ${this._renderGroupOrder()} ${this._renderDeclutter()}
                  <decluttering-placeholder-tool
                    .hass=${this.hass}
                    .lovelace=${this._savedLovelace}
                    .config=${this._config}
                  ></decluttering-placeholder-tool>
                </div>
              </ha-expansion-panel>
            `
          : this._selectedTab === 'card'
            ? html`
                ${this._renderCardFromParents()}
                <hui-card-element-editor
                  .hass=${this.hass}
                  .lovelace=${this.lovelace}
                  .value=${this._cardForEditor()}
                  @config-changed=${this._cardChanged}
                ></hui-card-element-editor>
                <decluttering-field-menus
                  .hass=${this.hass}
                  .config=${this._config}
                  @config-changed=${this._childConfigChanged}
                ></decluttering-field-menus>
                <decluttering-code-hooks
                  .hass=${this.hass}
                  .lovelace=${this._savedLovelace}
                  .config=${this._config}
                ></decluttering-code-hooks>
                ${this._renderCardPreview()}
              `
            : this._selectedTab === 'change_card'
              ? html`
                  <hui-card-picker
                    .hass=${this.hass}
                    .lovelace=${this.lovelace}
                    @config-changed=${this._cardPicked}
                  ></hui-card-picker>
                `
              : this._selectedTab === 'row'
                ? html`
                    <hui-row-element-editor
                      .hass=${this.hass}
                      .lovelace=${this.lovelace}
                      .value=${this._config.row}
                      @config-changed=${this._rowChanged}
                    ></hui-row-element-editor>
                  `
                : this._selectedTab === 'usages'
                  ? html`<decluttering-template-usages-tab
                      .hass=${this.hass}
                      .lovelace=${this.lovelace}
                      .config=${this._config}
                      @select-tab=${this._selectTab}
                    ></decluttering-template-usages-tab>`
                  : this._selectedTab === 'share'
                    ? html`<decluttering-template-share-tab
                        .hass=${this.hass}
                        .lovelace=${this.lovelace}
                        .config=${this._config}
                        @select-tab=${this._selectTab}
                        @updates-found=${(ev: CustomEvent<number>): void => {
                          ev.stopPropagation();
                          this._updateCount = ev.detail;
                        }}
                      ></decluttering-template-share-tab>`
                    : html``
      }
    `;
  }

  /*
   * What the template says about itself against what it actually uses. Both are worth
   * knowing while writing one, and neither is a reason to refuse the configuration.
   */
  private _renderDiagnostics(): TemplateResult {
    if (!this._config || !isDeclarationsShape(this._config.variables)) {
      return html``;
    }

    const config = this._config;
    const { unused, duplicated, contradictory } = this._memoDiagnosis([config], () => diagnoseTemplate(config));
    const emptyRequired = requiredButEmpty(config);
    return html`
      ${
        unused.length
          ? html`<ha-alert alert-type="info">
              ${localize(
                unused.length === 1 ? 'template_editor.declared_unused_one' : 'template_editor.declared_unused_many',
                { names: unused.join(', ') },
                this.hass,
              )}
            </ha-alert>`
          : html``
      }
      ${
        duplicated.length
          ? html`<ha-alert alert-type="warning">
              ${localize(
                duplicated.length === 1 ? 'template_editor.duplicated_one' : 'template_editor.duplicated_many',
                { names: duplicated.join(', ') },
                this.hass,
              )}
            </ha-alert>`
          : html``
      }
      ${
        contradictory.length
          ? html`<ha-alert alert-type="warning">
              ${localize(
                contradictory.length === 1 ? 'template_editor.contradictory_one' : 'template_editor.contradictory_many',
                { names: contradictory.join(', ') },
                this.hass,
              )}
            </ha-alert>`
          : html``
      }
      ${
        emptyRequired.length
          ? html`<ha-alert alert-type="warning">
              ${localize(
                emptyRequired.length === 1
                  ? 'template_editor.required_allow_empty_one'
                  : 'template_editor.required_allow_empty_many',
                { names: emptyRequired.join(', ') },
                this.hass,
              )}
            </ha-alert>`
          : html``
      }
    `;
  }

  /*
   * A template that builds on another may write no `type:` of its own - `extends: warm_tile`
   * and a colour - and Home Assistant's element editor throws on a card with no type. The
   * tab then edits the card as the parents leave it, and says so: an edit here writes the
   * whole card into this template, over the parents' version.
   */
  private _cardForEditor(): unknown {
    const own = this._config?.card;
    if (!this._config || hasOwnCardType(own)) return own;
    const merged = this._resolved()?.card;
    return hasOwnCardType(merged) ? merged : own;
  }

  private _renderCardFromParents(): TemplateResult {
    if (!this._config || hasOwnCardType(this._config.card)) return html``;
    const parents = parentsOf(this._config);
    if (!parents.length) return html``;
    return html`<ha-alert alert-type="info">
      ${localize('template_editor.card_from_parents', { parents: parents.join(', ') }, this.hass)}
    </ha-alert>`;
  }

  /*
   * The placeholders as typed, read for what will not work: brackets that do not pair, a
   * step nobody has heard of, an `or:` a `default:` never lets run, a condition on a
   * variable the template never mentions. Worked out again on every edit - it is a walk
   * over one template, and the moment to say so is while the mistake is being made.
   *
   * Names the template gets from elsewhere - a parent it extends, the dashboard's shared
   * declarations and defaults - are not this template's to declare, so they are read off
   * the template as the dashboard would resolve it.
   */
  /*
   * The texts a `[[$key]]` in this template reads (#392): its own `language:` block over the
   * ones it inherits, as the dashboard would resolve it.
   */
  private _resolvedTexts(): unknown {
    return this._resolved() ?? this._config;
  }

  /** The named variable types the template can use (#472): the dashboard's, the library's and its own. */
  private _types(): ReturnType<typeof typesOf> {
    const resolved = this._resolvedTexts() as TemplateConfig | undefined;
    return this._memoTypes([resolved], () => typesOf(resolved));
  }

  /** The dashboard's shared declarations, for "Take one from the dashboard". */
  private _shared(): VariableDeclaration[] {
    const ll = this._savedLovelace;
    return this._memoShared([ll, borrowedEpoch(ll)], () => collectSharedDeclarations(ll));
  }

  private _renderLint(): TemplateResult {
    if (!this._config) return html``;
    const config = this._config;
    const ll = this._savedLovelace;
    const findings = this._memoLint([ll, borrowedEpoch(ll), config], () => {
      const resolved = this._resolved();
      // Item templates are names a placeholder may start with, and the dashboard's to define.
      const items = itemTemplatesOf(ll);
      // The template being written counts as a function as soon as it has a function: (#307).
      const functions = [
        ...functionNamesOf(items),
        ...(isFunctionTemplate(config) && config.template ? [config.template] : []),
      ];
      // The template is this dashboard's own, so its decluttering_lint_ignore: covers it (#586).
      const ignore = dashboardIgnoreCodes(ll);
      return [
        ...unknownIgnoreFindings(dashboardWrittenCodes(ll), DASHBOARD_LINT_IGNORE_KEY),
        ...lintTemplate(config, [...definedNames(resolved), ...givenNames(resolved), ...Object.keys(items)], {
          name: config.template,
          functions,
          // The dashboard's and the library's types as well as its own (#472).
          types: typesOf(resolved ?? config),
          ignore,
          // What the dashboard's `|as:` steps name a repeat's entry (#630), for an item template.
          loopNames: loopNames(placeholderJson([items, ll?.views ?? null, config]) ?? ''),
        }),
      ];
    });
    if (!findings.length) return html``;
    return html`${findings.map(
      (finding) =>
        html`<ha-alert alert-type=${finding.level}>
          ${localize(finding.key, finding.params, this.hass)}${
            finding.params.closest ? localize('error.did_you_mean', { closest: finding.params.closest }, this.hass) : ''
          }${finding.path ? localize('lint.where', { path: finding.path }, this.hass) : ''}
        </ha-alert>`,
    )}`;
  }

  /*
   * A list that can be put in order by dragging, and by the arrows beside each item for a
   * keyboard, or a touch screen that will not drag. `list` keeps a drag from one list
   * landing in another.
   */
  private _renderSortable(
    list: string,
    items: { label: string; name: string }[],
    move: (from: number, to: number) => void,
  ): TemplateResult {
    const drop = (ev: DragEvent, to: number): void => {
      ev.preventDefault();
      const dragging = this._dragging;
      this._dragging = undefined;
      if (dragging?.list === list) move(dragging.from, to);
    };
    return html`
      <ul>
        ${items.map(
          (item, index) => html`
            <li
              draggable="true"
              @dragstart=${(ev: DragEvent): void => {
                this._dragging = { list, from: index };
                ev.dataTransfer?.setData('text/plain', item.name);
                if (ev.dataTransfer) ev.dataTransfer.effectAllowed = 'move';
              }}
              @dragover=${(ev: DragEvent): void => {
                if (this._dragging?.list === list) ev.preventDefault();
              }}
              @drop=${(ev: DragEvent): void => drop(ev, index)}
              @dragend=${(): void => {
                this._dragging = undefined;
              }}
            >
              <ha-svg-icon
                class="handle"
                role="img"
                aria-label=${localize('template_editor.drag_hint', undefined, this.hass)}
                .path=${DRAG_PATH}
              ></ha-svg-icon>
              <span>${item.label}</span>
              <span class="spacer"></span>
              <ha-icon-button
                .path=${'M7,15L12,10L17,15H7Z'}
                .disabled=${index === 0}
                .label=${localize('template_editor.move_up', { name: item.name }, this.hass)}
                @click=${(): void => move(index, index - 1)}
              ></ha-icon-button>
              <ha-icon-button
                .path=${'M7,10L12,15L17,10H7Z'}
                .disabled=${index === items.length - 1}
                .label=${localize('template_editor.move_down', { name: item.name }, this.hass)}
                @click=${(): void => move(index, index + 1)}
              ></ha-icon-button>
            </li>
          `,
        )}
      </ul>
    `;
  }

  /*
   * A group's cards are laid out in the order they are written, and the only way to change
   * that used to be cutting and pasting YAML. Each is named by its type and whatever it shows.
   */
  private _renderGroupOrder(): TemplateResult {
    const group = this._config?.group;
    const cards = groupCards(group);
    if (group === undefined || cards.length < 2) return html``;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const items = cards.map((card: any, index) => {
      const shown = card?.name ?? card?.heading ?? card?.title ?? card?.entity;
      const type = String(card?.type ?? '?').replace(/^custom:/, '');
      return { label: typeof shown === 'string' ? `${type} (${shown})` : type, name: `${index + 1} ${type}` };
    });
    return html`
      <div class="order">
        <p class="hint">${localize('template_editor.group_order_hint', undefined, this.hass)}</p>
        ${this._renderSortable('group', items, (from, to) => {
          const moved = moveItem(cards, from, to);
          if (moved === cards || !this._config) return;
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          this._fireConfigChanged({ ...this._config, group: withGroupCards(group, moved) as any });
        })}
      </div>
    `;
  }

  /*
   * Suggest variables guesses at the settings that usually change from copy to copy. This is
   * for the rest: pick any one setting, and it becomes a placeholder declared with the value
   * it had as its default - so the template still builds exactly what it did.
   */
  private _renderPromote(): TemplateResult {
    const key = contentKey(this._config);
    if (!this._config || !key) return html``;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const settings = listSettings((this._config as any)[key]);
    if (!settings.length) return html``;
    const picked = this._promotePath ? JSON.stringify(this._promotePath) : '';
    const shorten = (value: unknown): string => {
      const text = String(value);
      return text.length > 40 ? `${text.slice(0, 39)}…` : text;
    };
    return html`
      <ha-expansion-panel outlined class="promote">
        <span slot="header">${localize('template_editor.promote_header', undefined, this.hass)}</span>
        <p class="hint">${localize('template_editor.promote_hint', undefined, this.hass)}</p>
        <ha-form
          .hass=${this.hass}
          .data=${{ setting: picked }}
          .schema=${[
            {
              name: 'setting',
              selector: {
                select: {
                  mode: 'dropdown',
                  options: settings.map((setting) => ({
                    value: JSON.stringify(setting.path),
                    label: `${setting.label} = ${shorten(setting.value)}`,
                  })),
                },
              },
            },
          ]}
          .computeLabel=${(): string => localize('template_editor.promote_pick', undefined, this.hass)}
          @value-changed=${this._promotePicked}
        ></ha-form>
        ${
          this._promotePath
            ? html`
                ${textField({
                  label: localize('template_editor.promote_name', undefined, this.hass),
                  value: this._promoteName,
                  onInput: (value) => {
                    this._promoteName = value;
                    this._promoteError = undefined;
                  },
                })}
                ${this._promoteError ? html`<ha-alert alert-type="error">${this._promoteError}</ha-alert>` : html``}
                <ha-button .disabled=${!this._promoteName.trim()} @click=${this._promote}>
                  ${localize('template_editor.promote_button', undefined, this.hass)}
                </ha-button>
              `
            : html``
        }
      </ha-expansion-panel>
    `;
  }

  private _promotePicked(ev: CustomEvent): void {
    ev.stopPropagation();
    const value = (ev.detail.value as { setting?: string }).setting;
    if (!value) return;
    this._promotePath = JSON.parse(value) as SettingPath;
    this._promoteName = nameForSetting(this._promotePath, namesInUse(this._config));
    this._promoteError = undefined;
  }

  private _promote(): void {
    if (!this._config || !this._promotePath) return;
    const name = this._promoteName.trim();
    const result = promoteSetting(this._config, this._promotePath, name);
    if (!result.ok) {
      this._promoteError = localize(`template_editor.promote_${result.error}`, { name }, this.hass);
      return;
    }
    this._promotePath = undefined;
    this._promoteName = '';
    this._fireConfigChanged(result.template as DeclutteringTemplateConfig);
  }

  /*
   * What a change to this template would break. The Where used tab says the same thing, but
   * only if you go and look - and the moment that matters is when the card is open in front
   * of you, about to be edited or deleted.
   */
  private _renderInUse(): TemplateResult {
    const name = this._config?.template;
    const ll = this._savedLovelace;
    if (!name || !ll) return html``;

    // Cards on views and templates built on it, as the tab's pill counts them.
    const total = this._counts(ll, name).usages;
    if (!total) return html``;

    return html`<ha-alert alert-type="info">
      ${localize(total === 1 ? 'template_editor.in_use_one' : 'template_editor.in_use_many', { total }, this.hass)}
    </ha-alert>`;
  }

  /*
   * Turning a card you already built into a template means deciding which parts of it
   * change between copies. The entities, names and icons in it almost always do, so they
   * are proposed for you - with each variable defaulting to the value it replaced, so the
   * template still renders exactly what the card did.
   */
  private _renderSuggest(isCard: boolean): TemplateResult {
    if (!isCard || !this._config?.card) return html``;

    return html`
      <div class="suggest">
        ${
          this._suggestedNothing
            ? html`<ha-alert alert-type="info">
                ${localize('template_editor.suggest_nothing', undefined, this.hass)}
              </ha-alert>`
            : html``
        }
        ${
          this._suggestion
            ? html`<ha-alert alert-type="warning">
                ${localize(
                  this._suggestion.variables.length === 1
                    ? 'template_editor.suggest_confirm_one'
                    : 'template_editor.suggest_confirm_many',
                  { names: this._suggestion.variables.map((variable) => variable.name).join(', ') },
                  this.hass,
                )}
              </ha-alert>`
            : html``
        }
        <ha-button @click=${this._suggest}>
          ${localize(
            this._suggestion ? 'template_editor.suggest_anyway' : 'template_editor.suggest_button',
            undefined,
            this.hass,
          )}
        </ha-button>
      </div>
    `;
  }

  private _suggest(): void {
    if (!this._config?.card) return;

    if (this._suggestion) {
      const config = { ...this._config, card: this._suggestion.card };
      // Existing declarations are kept: the suggestion was worked out around them.
      config.variables = addDeclarations(this._config.variables, this._suggestion.variables);
      this._suggestion = undefined;
      this._fireConfigChanged(config as DeclutteringTemplateConfig);
      return;
    }

    this._suggestedNothing = false;
    const taken = getDeclarations(this._config).map((declaration) => declaration.name);
    const suggestion = suggestVariables(this._config.card, taken, this.hass);
    if (!suggestion.variables.length) {
      this._suggestedNothing = true;
      return;
    }
    this._suggestion = suggestion;
  }

  /*
   * The on-ramp: a dashboard full of copy-pasted cards becomes a template by picking one
   * of them. The picked card becomes this template's card, ready for "Suggest variables";
   * once the template is saved, the original can be swapped for a card that uses it.
   */
  private _renderDeclutter(): TemplateResult {
    const ll = this._savedLovelace;
    const cards = this._memoPlain([ll], () => listPlainCards(ll));
    // A section is made into a group, which only a card template can be.
    const sections =
      getThingType(this._config ?? ({} as TemplateConfig)) === 'card'
        ? this._memoSections([ll], () => listSections(ll))
        : [];
    if ((!cards.length && !sections.length) || !this._config) return html``;
    const name = this._config.template;
    const saved = this._memoSaved([ll, borrowedEpoch(ll), name], () => !!name && name in collectTemplates(ll));
    const picked = this._declutterOriginal ?? this._declutterSection;
    return html`
      <ha-expansion-panel outlined>
        <span slot="header">${localize('template_editor.declutter_header', undefined, this.hass)}</span>
        <p class="hint">${localize('template_editor.declutter_hint', undefined, this.hass)}</p>
        ${
          cards.length
            ? html`<ha-form
                .hass=${this.hass}
                .data=${{}}
                .schema=${[
                  {
                    name: 'pick',
                    selector: {
                      select: {
                        mode: 'dropdown',
                        options: cards.map((card, index) => ({ value: String(index), label: card.label })),
                      },
                    },
                  },
                ]}
                .computeLabel=${(): string => localize('template_editor.declutter_pick', undefined, this.hass)}
                @value-changed=${(ev: CustomEvent): void => this._declutterPicked(ev, cards)}
              ></ha-form>`
            : html``
        }
        ${
          sections.length
            ? html`<ha-form
                .hass=${this.hass}
                .data=${{}}
                .schema=${[
                  {
                    name: 'pick',
                    selector: {
                      select: {
                        mode: 'dropdown',
                        options: sections.map((section, index) => ({
                          value: String(index),
                          label: localize(
                            section.cards.length === 1
                              ? 'template_editor.declutter_section_one'
                              : 'template_editor.declutter_section_many',
                            { where: section.label, count: section.cards.length },
                            this.hass,
                          ),
                        })),
                      },
                    },
                  },
                ]}
                .computeLabel=${(): string => localize('template_editor.declutter_pick_section', undefined, this.hass)}
                @value-changed=${(ev: CustomEvent): void => this._declutterSectionPicked(ev, sections)}
              ></ha-form>`
            : html``
        }
        ${
          picked
            ? html`
                <ha-button .disabled=${this._busy || !saved} @click=${this._declutterReplace}>
                  ${localize(
                    this._declutterPending
                      ? 'template_editor.declutter_replace_confirm'
                      : this._declutterSection
                        ? 'template_editor.declutter_replace_section'
                        : 'template_editor.declutter_replace',
                    undefined,
                    this.hass,
                  )}
                </ha-button>
                ${!saved ? html`<p class="hint">${localize('template_editor.declutter_save_first', undefined, this.hass)}</p>` : html``}
              `
            : html``
        }
      </ha-expansion-panel>
    `;
  }

  private _declutterPicked(ev: CustomEvent, cards: { label: string; config: Record<string, unknown> }[]): void {
    ev.stopPropagation();
    const index = Number((ev.detail.value as { pick?: string }).pick);
    const picked = cards[index];
    if (!picked || !this._config) return;
    this._declutterOriginal = picked.config;
    this._declutterSection = undefined;
    this._declutterPending = false;
    this._suggestion = undefined;
    this._suggestedNothing = false;
    // A copy, so editing the template never reaches back into the original card.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const config: any = { ...this._config, card: JSON.parse(JSON.stringify(picked.config)) };
    delete config.group;
    this._fireConfigChanged(config);
  }

  /*
   * A whole section becomes a group: every card in it, in order, each laid out in the section
   * as it was. The template takes copies, so the section is untouched until Replace is pressed.
   */
  private _declutterSectionPicked(
    ev: CustomEvent,
    sections: { view: number; section: number; cards: Record<string, unknown>[] }[],
  ): void {
    ev.stopPropagation();
    const index = Number((ev.detail.value as { pick?: string }).pick);
    const picked = sections[index];
    if (!picked || !this._config) return;
    this._declutterSection = { view: picked.view, section: picked.section, cards: picked.cards };
    this._declutterOriginal = undefined;
    this._declutterPending = false;
    this._suggestion = undefined;
    this._suggestedNothing = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const config: any = { ...this._config, group: { cards: JSON.parse(JSON.stringify(picked.cards)) } };
    delete config.card;
    this._fireConfigChanged(config);
  }

  private async _declutterReplace(): Promise<void> {
    const name = this._config?.template;
    const original = this._declutterOriginal;
    const section = this._declutterSection;
    if (!name || (!original && !section)) return;
    if (!this._declutterPending) {
      this._declutterPending = true;
      return;
    }
    const replacement = { type: 'custom:decluttering-card-plus', template: name };
    const saved = await this._saveDashboard((config) => {
      if (original) return replaceCard(config, original, replacement);
      return replaceSectionCards(config, section!.view, section!.section, section!.cards, [replacement]);
    }, 'declutter');
    // Nothing written: what was picked is no longer on the dashboard as it was picked.
    if (saved === 'unchanged') {
      this._toolError = localize(
        original ? 'template_editor.declutter_card_changed' : 'template_editor.declutter_section_changed',
        undefined,
        this.hass,
      );
    }
    if (saved) {
      this._declutterPending = false;
      this._declutterOriginal = undefined;
      this._declutterSection = undefined;
    }
  }

  /*
   * Read the panel off the clicked tab rather than listening for the tab group's own
   * show event, whose name has followed the underlying component through several
   * renames. A click on the tab strip is the same signal and does not move.
   */
  // A tab asks for another to be shown: an import that landed switches to the Card tab.
  private _selectTab(ev: CustomEvent<string>): void {
    ev.stopPropagation();
    this._selectedTab = ev.detail;
  }

  private _activateTab(ev: Event): void {
    const tab = ev.composedPath().find((node) => (node as HTMLElement).localName === 'ha-tab-group-tab') as
      HTMLElement | undefined;
    this._showTab(tab?.getAttribute('panel'), (ev as MouseEvent).detail === 0);
  }

  // When the strip was last touched by a pointer: a tab shown soon after that is a click, not a key.
  private _tabPointerAt = 0;

  private _tabPointer(): void {
    this._tabPointerAt = Date.now();
  }

  /*
   * Enter, Space and the arrow keys switch tabs through the strip's own show event, which
   * comes with no click (idea 55): the strip highlighted the new tab while the editor kept
   * drawing the old panel. The event's detail names the panel; the tab element in its path
   * is the fallback, since the name of the field has followed the underlying component
   * through its renames.
   */
  private _tabShown(ev: Event): void {
    const detail = (ev as CustomEvent).detail as { name?: string; panel?: string } | string | undefined;
    const named = typeof detail === 'string' ? detail : (detail?.name ?? detail?.panel);
    const tab = ev.composedPath().find((node) => (node as HTMLElement).localName === 'ha-tab-group-tab') as
      HTMLElement | undefined;
    // Arrow keys move along the strip and show each tab as they go; only Enter or Space,
    // which choose one, take focus into its panel (idea 55) - or the arrows stop after one.
    this._showTab(named ?? tab?.getAttribute('panel'), Date.now() - this._tabChooseAt < 500);
  }

  private _tabChooseAt = 0;

  private _tabKey(ev: KeyboardEvent): void {
    if (ev.key !== 'Enter' && ev.key !== ' ') return;
    this._tabChooseAt = Date.now();
    // The arrows have already shown the tab, so choosing it shows nothing new: go in now.
    const tab = ev.composedPath().find((node) => (node as HTMLElement).localName === 'ha-tab-group-tab') as
      HTMLElement | undefined;
    if (tab?.getAttribute('panel') === this._selectedTab) {
      (this.renderRoot.querySelector('#panel-heading') as HTMLElement | null)?.focus();
    }
  }

  private _showTab(panel: string | null | undefined, keyboard: boolean): void {
    if (!panel || panel === this._selectedTab) return;
    this._selectedTab = panel;
    // Focus lands on the panel's heading, so the next Tab is the first control in it rather
    // than the top of the dialog (idea 55). Only for a keyboard: a pointer click keeps its place.
    if (keyboard) {
      void this.updateComplete.then(() => {
        (this.renderRoot.querySelector('#panel-heading') as HTMLElement | null)?.focus();
      });
    }
  }

  // Says something to a screen reader without drawing it; cleared so the same words can be said again.
  private _announce(text: string): void {
    if (this._announceTimer) clearTimeout(this._announceTimer);
    this._announcement = '';
    this._announceTimer = setTimeout(() => {
      this._announcement = text;
      this._announceTimer = setTimeout(() => (this._announcement = ''), 4000);
    }, 50);
  }

  /** The Describe panel: name, kind, description, category. */
  private _describeChanged(ev: CustomEvent): void {
    if (!this._config) return;
    // Each field is its own form (so a help icon can sit beside it), so the event carries
    // one field; the rest is read off the template as it stands (see describeChange).
    this._fireConfigChanged(describeChange(this._config, ev.detail.value as Record<string, unknown>, this._resolved()));
  }

  /** The declarations editor wrote a new `variables:`, in the shape it read. */
  private _declarationsChanged(ev: CustomEvent): void {
    ev.stopPropagation();
    if (!this._config) return;
    const config = { ...this._config };
    setOrDelete(config, 'variables', ev.detail.value);
    this._fireConfigChanged(config);
  }

  private _defaultsChanged(ev: CustomEvent): void {
    if (!this._config) return;
    const data = ev.detail.value;
    const config = { ...this._config, default: data.default };
    /*
     * The field shows `default:` and `defaults:` folded together. Left alone, both stay as
     * they were written; edited, what it now holds is the whole list, so it goes back under
     * the one name rather than being merged with the plural a second time.
     */
    if (this._config.defaults !== undefined) {
      if (JSON.stringify(data.default) === JSON.stringify(templateDefaults(this._config))) {
        config.default = this._config.default;
      } else {
        delete config.defaults;
      }
    }
    this._fireConfigChanged(config);
  }

  /** A child that rewrote the whole template - the example strip adding an example. */
  private _childConfigChanged(ev: CustomEvent): void {
    ev.stopPropagation();
    this._fireConfigChanged(ev.detail.config);
  }

  private _cardChanged(ev: CustomEvent): void {
    ev.stopPropagation();
    if (!this._config) return;

    /*
     * With no card type of its own, the tab shows the card the parents leave, and Home
     * Assistant's element editor hands that straight back as it loads. That is no edit: taking
     * it would write the parents' card into this template and cut it off from them on save.
     */
    if (!hasOwnCardType(this._config.card) && sameConfig(ev.detail.config, this._cardForEditor())) return;

    this._suggestion = undefined;
    this._suggestedNothing = false;
    const config = { ...this._config, card: ev.detail.config };
    this._fireConfigChanged(config);
  }

  private _cardPicked(ev: CustomEvent): void {
    this._selectedTab = 'card';
    this._cardChanged(ev);
  }

  private _rowChanged(ev: CustomEvent): void {
    ev.stopPropagation();
    if (!this._config) return;

    const config = { ...this._config, row: ev.detail.config };
    this._fireConfigChanged(config);
  }

  private _fireConfigChanged(config: DeclutteringTemplateConfig): void {
    // Any change invalidates a suggestion computed against the old template - applying a
    // stale one would rewrite a card the user has since edited, or clash with a name they
    // have since declared.
    this._suggestion = undefined;
    this._suggestedNothing = false;
    this._lastSent = config;
    fireEvent(this, 'config-changed', { config });
  }

  static get styles(): CSSResult {
    return TEMPLATE_EDITOR_STYLES;
  }

  private _saveDashboard(
    build: (config: unknown) => unknown,
    operation: string,
    dialog?: unknown,
  ): Promise<SaveOutcome> {
    return saveDashboardWith(this, build, operation, dialog);
  }

  private async _loadTrash(): Promise<void> {
    if (!this.hass) return;
    this._trash = await loadTrash(this.hass);
  }

  /** The counts the tabs wear: uses, cards leaving a variable unset, trash entries. */
  private _renderPills(): { usages: TemplateResult; share: TemplateResult } {
    const name = this._config?.template;
    const ll = this._savedLovelace;
    if (!name || !ll) return { usages: html``, share: html`` };
    const counts = this._counts(ll, name);
    // Unused on purpose - lint_ignore: unused, here or on the dashboard (#586) - is not pointed out.
    const unusedIgnored = [...templateIgnoreCodes(this._config), ...dashboardIgnoreCodes(ll)].includes('unused');
    const usages =
      counts.usages === 0
        ? unusedIgnored
          ? html``
          : html`<span class="pill grey" title=${localize('template_editor.pill_unused', undefined, this.hass)}
              >0</span
            >`
        : html`<span class="pill">${counts.usages}</span>${
              counts.unset
                ? html`<span class="pill warn"
                    >${localize('template_editor.pill_unset', { count: counts.unset }, this.hass)}</span
                  >`
                : html``
            }`;
    const share = html`${
      this._updateCount
        ? html`<span class="dot" title=${localize('template_editor.pill_update', undefined, this.hass)}></span>`
        : html``
    }${
      counts.trash
        ? html`<span class="pill grey"
            >${localize('template_editor.pill_trash', { count: counts.trash }, this.hass)}</span
          >`
        : html``
    }`;
    return { usages, share };
  }

  // Stops listening for a language chunk landing (idea 4).
  private _stopLanguageListener?: () => void;

  /*
   * The card as the chosen example builds it (ideas 26, 53, 54): under the Card tab's form,
   * so what a setting does is seen without leaving the tab, in light or dark and at a phone's
   * width. Built the way the card editor's Result is, quietly.
   */
  private _renderCardPreview(): TemplateResult {
    const config = this._config;
    if (!config?.card || !this.hass) return html``;
    const resolved = this._resolved() ?? config;
    const variables = exampleVariables(resolved, previewExamples.get(config.template)) ?? [];
    let built: unknown;
    try {
      built = deepReplace(variables, resolved, resolved.card, config.template, this.hass, true);
    } catch {
      return html``;
    }
    if (!built || typeof built !== 'object') return html``;
    return html`
      <h4 class="preview-header">${localize('preview.header', undefined, this.hass)}</h4>
      <decluttering-preview-frame .hass=${this.hass} .config=${built} kind="card"></decluttering-preview-frame>
    `;
  }

  async connectedCallback(): Promise<void> {
    super.connectedCallback();
    // Opened from the chip's "Where used" (idea 47): start on that tab.
    const asked = takeInitialTab();
    if (asked) this._selectedTab = asked;
    this._stopLanguageListener ??= onLanguageLoaded(() => {
      DeclutteringTemplateEditor._describeSchemas.clear();
      DeclutteringTemplateEditor._defaultsSchemas.clear();
      this.requestUpdate();
    });
    this._unwatchTrash = onTrashChanged(() => void this._loadTrash());
    void this._loadTrash();
    this.addEventListener('decluttering-announce', this._onAnnounce);
    if (!this._loadedElements) {
      await loadCardEditorPicker();
      await loadRowEditor();
      this._loadedElements = true;
    }
  }

  public disconnectedCallback(): void {
    super.disconnectedCallback();
    this._stopLanguageListener?.();
    this._stopLanguageListener = undefined;
    this.removeEventListener('decluttering-announce', this._onAnnounce);
    this._unwatchTrash?.();
    this._unwatchTrash = undefined;
    if (this._announceTimer) clearTimeout(this._announceTimer);
    this._announceTimer = undefined;
  }

  protected updated(changed: PropertyValues): void {
    super.updated(changed);
    // The field menus (idea 24) and the code hooks (ideas 25, 27) watch Home Assistant's card editor.
    const cardEditor = this.renderRoot.querySelector('hui-card-element-editor') ?? undefined;
    for (const tag of ['decluttering-field-menus', 'decluttering-code-hooks']) {
      const watcher = this.renderRoot.querySelector(tag) as (HTMLElement & { target?: Element }) | null;
      if (watcher && watcher.target !== cardEditor) watcher.target = cardEditor;
    }
  }
}
