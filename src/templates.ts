import { setKey } from './placeholder-text';
import { HomeAssistant, LovelaceConfig } from 'custom-card-helpers';
import { TEMPLATE_KEYS, unknownTemplateKeys, UnknownTemplateKey } from './template-keys';
import { DeclutteringTemplateConfig, TemplateConfig, VariablesConfig } from './types';
import {
  LetLayer,
  OUTER_LET,
  OWN_DEFAULTS,
  SHARED_TYPES,
  TYPES_KEY,
  TEMPLATE_VALUES,
  VIEW_VALUES,
  VariableDeclaration,
  CONSUMER_TYPES,
  diagnoseInstance,
  forEachNames,
  getDeclarations,
  normaliseVariables,
  withDeclarationList,
  templateDefaults,
  PLACEHOLDER,
  resolveVariables,
  variableValues,
  isBuiltinStepName,
} from './variables';
import deepReplace from './deep-replace';
import { isRegistrySource, registryNames } from './registry';
import { rebuildOnEntities } from './rebuild';
import { localize } from './localize';
import { isItemTemplate, placeholderHeads, placeholderSteps, structureNames } from './structure';
import { warn } from './warnings';
import { STRICT_KEY } from './strict';
import { closestTemplate, setFunctionNames } from './closest';
import { functionNamesOf, isFunctionTemplate } from './functions';
import { LANGUAGE_KEY, mergeLanguages } from './translations';
import { dashboardIgnoreCodes, templateIgnoreCodes } from './lint-ignore';

export { closestTemplate };
import { withSlotVariables } from './slots';
import { mergeOver } from './list-edits';

/* eslint-disable @typescript-eslint/no-explicit-any */

export const LEGACY_TEMPLATE_TYPE = 'custom:decluttering-template';
export const TEMPLATE_TYPE = 'custom:decluttering-template-plus';

// The key a dashboard uses to borrow templates from other dashboards.
const SOURCES_KEY = 'decluttering_templates_from';

// Values every template on the dashboard falls back on, so that a colour or a size shared
// by a library of templates is written once rather than repeated in each of their
// `default:` lists. yaml anchors do this in yaml mode, and cannot in storage mode.
const DEFAULTS_KEY = 'decluttering_defaults';

// Values for one template by name (#595): a dashboard setting what a shared template is
// built with, without touching every other template that uses a variable of the same name.
export const TEMPLATE_DEFAULTS_KEY = 'decluttering_template_defaults';

/*
 * A dashboard at this path is borrowed from by every other dashboard without being named,
 * so a library of templates written once is available everywhere. Nothing requires it:
 * when there is no such dashboard, looking for it costs one quiet request per page.
 */
export const LIBRARY_DASHBOARD = 'decluttering-templates';

/*
 * Values worked out per card the way a template's `let:` is, written once for a dashboard,
 * a view or a section rather than in every template (discussion #162). Written wherever
 * decluttering_defaults can be; unlike those, a card cannot override them.
 */
const LET_KEY = 'decluttering_let';

// Variable declarations every template on the dashboard can take up by name, so a
// selector, label and default written once serve every template that uses the variable.
const DECLARATIONS_KEY = 'decluttering_variables';

// Named variable types every template on the dashboard can use (#472): a declaration shape
// written once - a list of colours, a range - that a declaration takes up with `type: <name>`.
const TYPES_DASHBOARD_KEY = 'decluttering_types';

// The original dashboard has no url_path of its own; the websocket API wants null for it.
const DEFAULT_DASHBOARD_PATHS = ['lovelace', 'default', ''];

export function isTemplateCardType(type: string | undefined): boolean {
  return type === TEMPLATE_TYPE || type === LEGACY_TEMPLATE_TYPE;
}

/*
 * A template card can sit anywhere a card can, which includes inside a stack, a grid or a
 * conditional card - people group their template definitions exactly like anything else on
 * the dashboard. Only the top level used to be looked at, so a template tidied away inside
 * a stack was invisible and every card using it failed with "doesn't exist".
 *
 * A template card's own content is not descended into: a template card inside a template
 * card is part of the outer definition, not another definition of its own.
 */
function collectFromNode(node: any, templates: Record<string, TemplateConfig>): void {
  if (Array.isArray(node)) {
    for (const item of node) collectFromNode(item, templates);
    return;
  }
  if (!node || typeof node !== 'object') return;

  if (isTemplateCardType(node.type)) {
    if (typeof node.template === 'string') templates[node.template] = node as DeclutteringTemplateConfig;
    return;
  }
  for (const value of Object.values(node)) collectFromNode(value, templates);
}

/*
 * Everything the console would have muttered about this dashboard, gathered in one look:
 * cards pointing at templates that are not there (with the near miss named), cards
 * leaving variables unset, and templates nothing uses. Same counting cards, one report.
 */
export function checkDashboard(
  ll: LovelaceConfig | null | undefined,
  borrowed: Iterable<string> = [],
  // The CLI counts what is left out (#586), so it asks for everything and leaves it out itself.
  options: { keepIgnored?: boolean } = {},
): {
  missingTemplates: { template: string; count: number; closest?: string }[];
  // A parent in extends: that is not there (#527): the template is built as if it had none.
  missingParents: { template: string; parent: string; closest?: string }[];
  unsetVariables: { template: string; names: string[]; count: number }[];
  unusedTemplates: string[];
  unknownKeys: UnknownTemplateKey[];
  // A decluttering_template_defaults name no template has (#595): its values reach nothing.
  unknownTemplateDefaults: { template: string; closest?: string }[];
} {
  const templates = collectTemplates(ll);
  // A view's or a section's decluttering_defaults and decluttering_let give names values
  // too, so a card is checked against the templates as its own place sees them.
  const placed = new Map<string, Record<string, TemplateConfig>>();
  const templatesAt = (view: number, section?: number): Record<string, TemplateConfig> => {
    const key = `${view}/${section ?? ''}`;
    if (!placed.has(key)) placed.set(key, collectTemplates(ll, view, undefined, section));
    return placed.get(key) as Record<string, TemplateConfig>;
  };
  // A template borrowed from another dashboard is not missing, however local this sweep
  // is - the card using it renders. Borrowed names are never "unused" here either: they
  // are somebody else's templates, and the only ones this dashboard answers for are its own.
  const elsewhere = new Set(borrowed);
  const available = Object.keys(templates);
  // An item template is used through a placeholder - `[[camera_entry|with:...]]` - rather
  // than a card's `template:`, so it is used when a placeholder anywhere starts with its name.
  const itemNames = available.filter((name) => isItemTemplate(templates[name]));
  const heads = itemNames.length ? placeholderHeads(ll) : new Set<string>();
  // Read once: asked of every template below, it walked the dashboard once per template.
  const extended = extendedNames(ll);
  let steps: Set<string> | undefined;
  const stepsUsed = (): Set<string> => (steps ??= placeholderSteps(ll));
  const missing = new Map<string, number>();
  const unset = new Map<string, { names: Set<string>; count: number }>();

  // The names a repeat supplies to each copy, whether the repeat is a card's or a section's.
  const suppliedBy = (repeat: any): string[] => [
    // An entity a card rebuilds on stands for itself in a placeholder.
    ...rebuildOnEntities(repeat.rebuild_on),
    ...forEachNames(repeat.for_each),
    ...registryNames(repeat.for_each_from),
    ...(isRegistrySource(repeat.for_each_from) ? ['index', 'index0', 'count', 'first', 'last', 'total'] : []),
  ];

  // `handed` is what an enclosing repeat in the view strategy gives every card inside it.
  const walk = (node: any, handed: string[], here: Record<string, TemplateConfig>): void => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, handed, here);
      return;
    }
    if (typeof node !== 'object') return;
    // A card choosing its template by domain uses each one it names, so each is looked for.
    // Its variables are shared by copies built from different templates, so they are not
    // held up against any one of them - what one template leaves unset another may not use.
    const byDomain = byDomainOf(node) !== undefined && CONSUMER_TYPES.includes(node.type);
    if (byDomain) {
      for (const name of templatesNamedBy(node)) {
        if (!templates[name] && !elsewhere.has(name)) missing.set(name, (missing.get(name) ?? 0) + 1);
      }
      return;
    }
    const named = CONSUMER_TYPES.includes(node.type) ? templateNameOf(node.template) : undefined;
    if (named) {
      const template = here[named];
      if (!template) {
        // A name built from a placeholder - `[[kind]]_tile` - is picked when the card builds,
        // so there is no one template to look for and nothing to call missing.
        if (!elsewhere.has(named) && !named.includes('[[')) {
          missing.set(named, (missing.get(named) ?? 0) + 1);
        }
      } else {
        // A `with:` or `repeat:` in the template supplies names to the body it fills in, and
        // the item templates it names are the dashboard's: neither is the card's to set.
        const supplements = [
          ...suppliedBy(node),
          ...handed,
          ...structureNames(template, normaliseVariables(node.variables)),
          ...itemNames,
        ].map((name) => ({ [name]: null }));
        // A card's `slots:` are variables by another name (idea 35), so they count as set.
        const problems = diagnoseInstance(withSlotVariables(node).variables, template, supplements);
        if (problems.missing.length) {
          const entry = unset.get(named) ?? { names: new Set<string>(), count: 0 };
          for (const name of problems.missing) entry.names.add(name);
          entry.count += 1;
          unset.set(named, entry);
        }
      }
      return;
    }
    // A repeated section or badge in the view strategy hands its copy's values down.
    const repeats = (node.for_each !== undefined || node.for_each_from !== undefined) && (node.section || node.badge);
    const inside = repeats
      ? [...handed, ...suppliedBy(node), ...normaliseVariables(node.variables).map((v) => Object.keys(v)[0])]
      : handed;
    for (const value of Object.values(node)) walk(value, inside, here);
  };
  forEachPlace(ll, (node, view, section) => walk(node, [], templatesAt(view, section)));

  /*
   * resolveExtends leaves a template whose parent is not there as it was written, so the
   * card builds without the parent's content and nothing says why (#527). A borrowed parent
   * is there for the build, so it is not missing.
   */
  const missingParents: { template: string; parent: string; closest?: string }[] = [];
  const raw = collectRawTemplates(ll);
  for (const name of Object.keys(raw).sort()) {
    for (const parent of new Set(parentsOf(raw[name]))) {
      if (raw[parent] !== undefined || elsewhere.has(parent)) continue;
      const closest = closestTemplate(
        parent,
        available.filter((other) => other !== name),
      );
      missingParents.push(closest ? { template: name, parent, closest } : { template: name, parent });
    }
  }

  const report = {
    missingParents,
    missingTemplates: [...missing.entries()].sort().map(([template, count]) => {
      const closest = closestTemplate(template, available);
      return closest ? { template, count, closest } : { template, count };
    }),
    unsetVariables: [...unset.entries()]
      .sort()
      .map(([template, entry]) => ({ template, names: [...entry.names].sort(), count: entry.count })),
    unusedTemplates: available
      // A page template (idea 33) is used by a strategy's page:, which no card names.
      // A template written as text or a number has no keys to look among.
      .filter((name) => !(!!templates[name] && typeof templates[name] === 'object' && 'dashboard' in templates[name]))
      .filter((name) => !extended.has(name) && totalUsages(ll, name) === 0)
      .filter((name) => !(itemNames.includes(name) && heads.has(name)))
      // A function template (#307) is used as a step, which no card names either.
      // One named after a built-in step never is (#307): the built-in runs instead.
      .filter((name) => !(isFunctionTemplate(templates[name]) && !isBuiltinStepName(name) && stepsUsed().has(name)))
      .sort(),
    // A key no template reads is passed over without a word, so a misspelt one looks like it works (#494).
    unknownKeys: unknownTemplateKeys(ll),
    unknownTemplateDefaults: Object.keys(collectTemplateDefaults(ll))
      .filter((name) => templates[name] === undefined && !elsewhere.has(name))
      .sort()
      .map((template) => {
        const closest = closestTemplate(template, available);
        return closest ? { template, closest } : { template };
      }),
  };
  // Kinds of finding switched off on purpose (#586) are left out, unless the caller counts them.
  return options.keepIgnored ? report : withoutIgnored(report, ignoredCodesOf(ll));
}

/** A checkDashboard report less what decluttering_lint_ignore and lint_ignore switch off (#586). Errors stay. */
export function withoutIgnored<
  T extends {
    unsetVariables: { template: string }[];
    unusedTemplates: string[];
    unknownKeys: UnknownTemplateKey[];
  },
>(report: T, quiet: (name: string) => Set<string>): T {
  return {
    ...report,
    unsetVariables: report.unsetVariables.filter((each) => !quiet(each.template).has('unset')),
    unusedTemplates: report.unusedTemplates.filter((name) => !quiet(name).has('unused')),
    unknownKeys: report.unknownKeys.filter((each) => !quiet(each.template).has('unknown_key')),
  };
}

/**
 * The codes switched off for each template (#586), by name. A template this dashboard defines
 * answers to its own `lint_ignore:` and the dashboard's `decluttering_lint_ignore:`, both read
 * as written, so nothing comes down through extends:. One borrowed from elsewhere - found only
 * in `templates` - answers to its own key alone.
 */
export function ignoredCodesOf(
  ll: LovelaceConfig | null | undefined,
  templates: Record<string, TemplateConfig> = {},
): (name: string) => Set<string> {
  const dashboard = dashboardIgnoreCodes(ll);
  const raw = collectRawTemplates(ll);
  const cache = new Map<string, Set<string>>();
  return (name: string): Set<string> => {
    let codes = cache.get(name);
    if (!codes) {
      const own = Object.prototype.hasOwnProperty.call(raw, name);
      codes = new Set(
        own
          ? [...dashboard, ...templateIgnoreCodes(raw[name])]
          : Object.prototype.hasOwnProperty.call(templates, name)
            ? templateIgnoreCodes(templates[name])
            : [],
      );
      cache.set(name, codes);
    }
    return codes;
  };
}

/** The templates other templates build on. Being somebody's parent is a use. */
function extendedNames(ll: LovelaceConfig | null | undefined): Set<string> {
  const parents = new Set<string>();
  for (const template of Object.values(collectRawTemplates(ll))) {
    for (const parent of parentsOf(template)) parents.add(parent);
  }
  return parents;
}

/*
 * Every plain card on the dashboard - not this card's own types - with a label that says
 * where it sits and what it shows. The list a "declutter this card" picker offers: the
 * hundred copy-pasted tiles are exactly what is in here.
 */
export function listPlainCards(
  ll: LovelaceConfig | null | undefined,
): { label: string; config: Record<string, any> }[] {
  const found: { label: string; config: Record<string, any> }[] = [];
  const OWN = [...CONSUMER_TYPES, TEMPLATE_TYPE, LEGACY_TEMPLATE_TYPE];
  const walk = (node: any, viewTitle: string): void => {
    if (!node) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item, viewTitle);
      return;
    }
    if (typeof node !== 'object') return;
    if (typeof node.type === 'string' && OWN.includes(node.type)) return;
    if (typeof node.type === 'string') {
      const shown = node.name ?? node.title ?? node.entity;
      found.push({
        label: shown ? `${viewTitle} · ${node.type} (${shown})` : `${viewTitle} · ${node.type}`,
        config: node,
      });
    }
    // A container card's children are candidates of their own.
    for (const value of Object.values(node)) walk(value, viewTitle);
  };
  for (const view of viewList(ll)) {
    walk(view?.cards, view?.title ?? view?.path ?? '');
    walk(view?.sections, view?.title ?? view?.path ?? '');
  }
  return found;
}

/*
 * Every section of every sections view that has cards, with a label that says where it is.
 * The other half of the declutter picker: a section of tiles copied from room to room is a
 * group template waiting to happen.
 */
export function listSections(
  ll: LovelaceConfig | null | undefined,
): { label: string; view: number; section: number; cards: Record<string, any>[] }[] {
  const found: { label: string; view: number; section: number; cards: Record<string, any>[] }[] = [];
  viewList(ll).forEach((view: any, viewIndex: number) => {
    if (!Array.isArray(view?.sections)) return;
    view.sections.forEach((section: any, sectionIndex: number) => {
      const cards = Array.isArray(section?.cards) ? section.cards : [];
      // A section holding template definitions is where templates are kept, not a set of cards.
      if (!cards.length || JSON.stringify(cards).match(/"type":"custom:decluttering-template(-plus)?"/)) return;
      const heading = cards.find((card: any) => card?.type === 'heading' && typeof card.heading === 'string');
      const where = `${view?.title ?? view?.path ?? viewIndex + 1} · ${sectionIndex + 1}`;
      found.push({
        label: heading ? `${where} (${heading.heading})` : where,
        view: viewIndex,
        section: sectionIndex,
        cards,
      });
    });
  });
  return found;
}

/*
 * The dashboard with one section's cards swapped for `replacement` - but only while the
 * section still holds exactly `original`. Somebody may have changed it since it was picked,
 * and replacing cards nobody looked at would lose them; then the dashboard comes back as it was.
 */
export function replaceSectionCards(
  ll: any,
  view: number,
  section: number,
  original: unknown[],
  replacement: Record<string, any>[],
): any {
  const target = ll?.views?.[view]?.sections?.[section];
  if (!target || !Array.isArray(ll.views) || JSON.stringify(target.cards) !== JSON.stringify(original)) return ll;
  const views = ll.views.map((each: any, viewIndex: number) =>
    viewIndex !== view
      ? each
      : {
          ...each,
          sections: each.sections.map((place: any, sectionIndex: number) =>
            sectionIndex === section ? { ...place, cards: replacement } : place,
          ),
        },
  );
  return { ...ll, views };
}

/**
 * The dashboard with the first card written exactly like `original` swapped for `replacement`.
 * A template card is passed over whole: its body is often written exactly like the card it
 * was made from, and swapping that for a card using the template leaves the template naming
 * itself and the card on the view untouched.
 */
export function replaceCard(ll: any, original: Record<string, any>, replacement: Record<string, any>): any {
  const wanted = JSON.stringify(original);
  let done = false;
  const walk = (node: any): any => {
    if (done || !node || typeof node !== 'object') return node;
    if (Array.isArray(node)) return node.map(walk);
    if (isTemplateCardType(node.type)) return node;
    if (!done && JSON.stringify(node) === wanted) {
      done = true;
      return replacement;
    }
    const out: any = {};
    for (const [key, value] of Object.entries(node)) setKey(out, key, walk(value));
    return out;
  };
  const swapped = { ...ll, views: walk((ll as any)?.views) };
  return done ? swapped : ll;
}

/** How many things on one dashboard use a template: cards on views, and other templates. */
export function totalUsages(ll: LovelaceConfig | null | undefined, template: string): number {
  const usages = collectUsages(ll, template);
  return usages.views.reduce((sum, view) => sum + view.count, 0) + usages.templates.length;
}

/**
 * What other dashboards make of a template: each one that uses the name, with its count.
 * Read-only - it looks, it never writes - and a dashboard that cannot be read simply
 * does not appear, the same silence fetchDashboardConfig already keeps.
 */
export async function usagesOnOtherDashboards(
  hass: HomeAssistant | undefined,
  template: string,
  ownPath: string | undefined,
): Promise<{ urlPath: string; total: number }[]> {
  if (!hass) return [];
  const paths = (await fetchDashboardPaths(hass)).filter((path) => path !== ownPath);
  const found: { urlPath: string; total: number }[] = [];
  for (const urlPath of paths) {
    const config = await fetchDashboardConfig(hass, urlPath);
    if (!config) continue;
    const total = totalUsages(config, template);
    if (total > 0) found.push({ urlPath, total });
  }
  return found;
}

/**
 * The first card on the dashboard that uses a template, config and all. One real usage,
 * with its real variables, is what makes an impact preview honest: it shows what an edit
 * does to a card somebody actually has.
 */
export function firstUsage(ll: LovelaceConfig | null | undefined, template: string): any | null {
  let found: any = null;
  const walk = (node: any): void => {
    if (found || !node) return;
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node !== 'object') return;
    if (templatesNamedBy(node).includes(template)) {
      found = node;
      return;
    }
    for (const value of Object.values(node)) walk(value);
  };
  walk((ll as any)?.views);
  return found;
}

/** The dashboard with one more template under `decluttering_templates`, nothing else touched. */
export function addTemplateToRoot(ll: any, name: string, template: TemplateConfig): any {
  return { ...ll, decluttering_templates: { ...(ll?.decluttering_templates ?? {}), [name]: template } };
}

/**
 * What the template picker shows for one template. A `category:` groups a big collection:
 * it leads the label, so alphabetical sorting brings a category's templates together.
 */
export function templatePickerLabel(name: string, template: TemplateConfig | undefined): string {
  const category = (template as any)?.category;
  const described = template?.description ? `${name} — ${template.description}` : name;
  return typeof category === 'string' && category ? `${category} · ${described}` : described;
}

/* ------------------------------------------------------- template_by_domain */

export const BY_DOMAIN_KEY = 'template_by_domain';

// The entry a domain with none of its own falls back on.
const BY_DOMAIN_DEFAULT = 'default';

/**
 * A card's `template_by_domain:` mapping, with only the entries that name a template. A
 * list or a string is not a mapping of domains, and the card is read as though it had none.
 */
export function byDomainOf(config: unknown): Record<string, string> | undefined {
  const written = (config as any)?.[BY_DOMAIN_KEY];
  if (!isMapping(written)) return undefined;
  const out: Record<string, string> = Object.create(null);
  for (const [domain, name] of Object.entries(written)) if (typeof name === 'string' && name) out[domain] = name;
  // Created without a prototype so a domain called `constructor` is only ever an entry; copied
  // to a plain object on the way out so it compares and prints like any other mapping.
  return { ...out };
}

/**
 * The template name a card's `template:` gives: text as written, and a number - YAML reads
 * `template: 2024` as one - as its digits. A list or a mapping names no template.
 */
export function templateNameOf(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return undefined;
}

/**
 * Every template one of our cards names: its `template:` and each one in its
 * `template_by_domain:`, once each. Anything else names nothing - a template card carries
 * the same key, but it defines that template rather than using it.
 */
export function templatesNamedBy(node: any): string[] {
  if (!node || typeof node !== 'object' || !CONSUMER_TYPES.includes(node.type)) return [];
  const named = templateNameOf(node.template);
  const names = named ? [named] : [];
  for (const name of Object.values(byDomainOf(node) ?? {})) if (!names.includes(name)) names.push(name);
  return names;
}

const DOMAIN_OF = /^([a-z0-9_]+)\./i;

/*
 * `template_by_domain:` lets one card - one repeat over a room's entities, say - give each
 * copy the template made for what it shows: a light gets the light tile, a cover the cover
 * tile, anything else the `default:` entry, or the card's own `template:` when there is no
 * `default:`. The domain is read off the copy's `entity` variable as it will end up, so a
 * default or a value built from the others (`light.[[room]]`) counts; those are read
 * against the template the card falls back on, the only one known before choosing.
 *
 * Nothing to fall back on is the usual missing-template error, naming the domain, and a
 * name that is not a template is the usual one naming that.
 *
 * When the entity that picked came from the fallback template rather than the card - its
 * default, say - the template picked knows nothing of it and `[[entity]]` stayed in
 * brackets. So that entity comes back as `entity`, for the card to build with under its
 * own variables (withPickedEntity): the card's values still win, as they always do.
 */
/** A template a card asked for by name - directly or through template_by_domain - that is not there. */
export class MissingTemplateError extends Error {
  constructor(
    message: string,
    public readonly template: string,
    public readonly available: string[],
  ) {
    super(message);
    this.name = 'MissingTemplateError';
  }
}

export function pickTemplate(
  config: { template?: unknown; template_by_domain?: unknown },
  variables: VariablesConfig[] | undefined,
  lookup: (name: string) => TemplateConfig | null | undefined,
  hass?: any,
  available: string[] = [],
): { name: string; template: TemplateConfig; entity?: string } {
  const byDomain = byDomainOf(config) ?? {};
  const own = typeof config.template === 'string' && config.template ? config.template : undefined;
  const fallback = Object.prototype.hasOwnProperty.call(byDomain, BY_DOMAIN_DEFAULT)
    ? byDomain[BY_DOMAIN_DEFAULT]
    : own;
  const fallbackTemplate = fallback ? (lookup(fallback) ?? undefined) : undefined;

  let entity = variableValues(resolveVariables(variables, fallbackTemplate)).entity;
  if (typeof entity === 'string' && PLACEHOLDER.test(entity)) {
    entity = deepReplace(variables, fallbackTemplate ?? {}, entity, fallback, hass, true);
  }
  const domain = typeof entity === 'string' ? DOMAIN_OF.exec(entity)?.[1] : undefined;
  const name =
    domain !== undefined && domain !== BY_DOMAIN_DEFAULT && Object.prototype.hasOwnProperty.call(byDomain, domain)
      ? byDomain[domain]
      : fallback;
  if (!name) {
    throw new Error(localize('error.no_template_for_domain', { domain: domain ?? localize('error.no_entity') }, hass));
  }
  const template = lookup(name);
  if (!template) {
    throw new MissingTemplateError(
      localize('error.template_missing', { template: name }, hass) + didYouMean(name, available),
      name,
      available,
    );
  }
  const passed = normaliseVariables(variables).some((entry) => Object.keys(entry)[0] === 'entity');
  return !passed && typeof entity === 'string' ? { name, template, entity } : { name, template };
}

/** A card's variables with the entity its template was picked by underneath, when there is one. */
export function withPickedEntity(
  variables: VariablesConfig[] | VariablesConfig | undefined,
  entity: string | undefined,
): VariablesConfig[] | VariablesConfig | undefined {
  return entity === undefined ? variables : [...normaliseVariables(variables), { entity }];
}

/* --------------------------------------------------------------- deprecated */

/**
 * What a template says about being retired: undefined when it is not, an empty text for
 * `deprecated: true`, and the message for `deprecated: "Use room_tile_v2"`. Nothing about
 * how a card using it renders changes - it is a note to whoever maintains the dashboard.
 */
export function deprecationOf(template: unknown): string | undefined {
  const said = (template as any)?.deprecated;
  if (said === true) return '';
  return typeof said === 'string' ? said.trim() : undefined;
}

/*
 * The template picker: every template, labelled as templatePickerLabel labels it, with the
 * deprecated ones marked and put last so a new card is not started on one. Sorted here
 * rather than by the select, which would mix them back in alphabetically.
 */
export function templatePickerOptions(
  templates: Record<string, TemplateConfig>,
  hass?: any,
): { value: string; label: string }[] {
  // An item template is not something a card can be built from, so it is not on offer here.
  const offered = Object.entries(templates).filter(
    ([, template]) =>
      !(
        (isItemTemplate(template) || isFunctionTemplate(template)) &&
        !TEMPLATE_CONTENT_KEYS.some((key) => key in (template as object))
      ),
  );
  const options = offered.map(([name, template]) => {
    const retired = deprecationOf(template) !== undefined;
    const label = templatePickerLabel(name, template);
    return {
      value: name,
      label: retired ? label + localize('editor.deprecated_suffix', undefined, hass) : label,
      retired,
    };
  });
  options.sort((a, b) => Number(a.retired) - Number(b.retired) || a.label.localeCompare(b.label));
  return options.map(({ value, label }) => ({ value, label }));
}

/**
 * The deprecated templates something on the dashboard still uses, with where - each view
 * and how many cards in it, and the templates that use or extend it - and the message.
 * A deprecated template nothing uses is already as good as gone, and is left out.
 */
export function deprecatedInUse(
  ll: LovelaceConfig | null | undefined,
): { template: string; message: string; views: { title: string; count: number }[]; templates: string[] }[] {
  const found: { template: string; message: string; views: { title: string; count: number }[]; templates: string[] }[] =
    [];
  const templates = collectTemplates(ll);
  for (const name of Object.keys(templates).sort()) {
    const message = deprecationOf(templates[name]);
    if (message === undefined) continue;
    const usages = collectUsages(ll, name);
    if (!usages.views.length && !usages.templates.length) continue;
    found.push({
      template: name,
      message,
      views: usages.views.map((view) => ({ title: view.title, count: view.count })),
      templates: usages.templates,
    });
  }
  return found;
}

// Said once per template for the life of the page: ten cards using it are one thing to fix.
const deprecationsSaid = new Set<string>();

/** Mentions in the console that a card is built from a deprecated template, once per template. */
export function warnIfDeprecated(name: string | undefined, template: TemplateConfig | undefined, hass?: any): void {
  const message = deprecationOf(template);
  if (message === undefined || !name || deprecationsSaid.has(name)) return;
  deprecationsSaid.add(name);
  warn({
    kind: 'deprecated',
    message: message
      ? localize('warn.deprecated_because', { template: name, message }, hass)
      : localize('warn.deprecated', { template: name }, hass),
    template: name,
  });
}

/* -------------------------------------------------------------------- group */

// The card a `group:` template builds. Internal: nobody writes it, and it is not offered anywhere.
export const GROUP_CARD_TYPE = 'custom:decluttering-card-plus-group';

/*
 * A template holding several cards used to have to put them in a stack, and a stack sizes
 * its cards itself - the tiles a section would have laid out side by side came out one
 * under another (#176). `group:` builds a card that lays its cards out the way the section
 * around it would, so one card stands in for the set without changing how any of it looks.
 * `group: { cards: [...] }` is how it is written; a bare list is taken as that list.
 *
 * The group's own `grid_options` go with it (#194). Repeated, each copy is put in a hui-card,
 * which reads them off the config - so copies can each be a different width.
 */
export function groupCard(group: unknown): { type: string; cards: unknown; grid_options?: unknown } {
  if (Array.isArray(group)) return { type: GROUP_CARD_TYPE, cards: group };
  const { cards, grid_options } = (group as any) ?? {};
  return grid_options === undefined ? { type: GROUP_CARD_TYPE, cards } : { type: GROUP_CARD_TYPE, cards, grid_options };
}

/** The cards of a `group:`, whichever way it was written; nothing when it is neither. */
export function groupCards(group: unknown): unknown[] {
  if (Array.isArray(group)) return group;
  const cards = (group as any)?.cards;
  return Array.isArray(cards) ? cards : [];
}

/** The `group:` with its cards swapped for `cards`, written the way it already was. */
export function withGroupCards(group: unknown, cards: unknown[]): unknown {
  return Array.isArray(group) ? cards : { ...(group as Record<string, unknown>), cards };
}

/** A copy of `list` with the item at `from` moved to `to`; the list itself when either is out of range. */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const out = [...list];
  const [item] = out.splice(from, 1);
  out.splice(to, 0, item);
  return out;
}

/* ------------------------------------------------------------------ extends */

const TEMPLATE_CONTENT_KEYS = ['card', 'badge', 'row', 'element', 'group'] as const;

/**
 * A template with nothing to show - only a step (#307) or an item (#227) - which a template
 * card holding it still puts in the dashboard's templates, but cannot draw as a card.
 */
export function isStepOnlyTemplate(template: unknown): boolean {
  if (!template || typeof template !== 'object') return false;
  if (!isFunctionTemplate(template) && !isItemTemplate(template as TemplateConfig)) return false;
  return ![...TEMPLATE_CONTENT_KEYS, 'dashboard'].some((key) => (template as any)[key] !== undefined);
}

/*
 * Child over parent: mappings merge key by key, lists and scalars are the child's unless it
 * writes list edits (`__append__` and co, #209), and a null takes the parent's key away -
 * the same rules a card's own `card:` block follows, so `images: null` means one thing
 * wherever it is written (#193).
 */
function deepMergeConfig(parent: any, child: any): any {
  return child === undefined ? parent : mergeOver(parent, child, true);
}

/** Parent order kept, a child declaration of the same name replacing in place, new ones after. */
function mergeDeclarations(parent: any, child: any): any[] {
  const parentList: any[] = Array.isArray(parent) ? parent : [];
  const childList: any[] = Array.isArray(child) ? child : [];
  const byName = new Map(childList.filter((entry) => entry?.name).map((entry) => [entry.name, entry]));
  const merged = parentList.map((entry) => (entry?.name && byName.has(entry.name) ? byName.get(entry.name) : entry));
  // Only names: a note (#509) has none, and a parent's note must not take the child's away.
  const parentNames = new Set(
    parentList.map((entry) => entry?.name).filter((name) => typeof name === 'string' && name),
  );
  return [...merged, ...childList.filter((entry) => !parentNames.has(entry?.name))];
}

/*
 * `groups:` (#473) merge group by group, and each group key by key, the child's winning - so a
 * child can hide a parent's group under a new condition and keep its description. A child that
 * writes something other than a mapping - `groups: null` - has the last word as written.
 */
function mergeGroups(parent: any, child: any): any {
  const isMapping = (value: any): boolean => !!value && typeof value === 'object' && !Array.isArray(value);
  if (!isMapping(parent) || !isMapping(child)) return child === undefined ? parent : child;
  const merged: Record<string, any> = Object.assign(Object.create(null), parent);
  for (const [name, settings] of Object.entries(child)) {
    merged[name] =
      isMapping(merged[name]) && isMapping(settings) ? { ...merged[name], ...(settings as any) } : settings;
  }
  return { ...merged };
}

/*
 * A folded list of defaults without the entries that say again, word for word, what an
 * earlier one said. The first of a name wins downstream either way, so a repeat tells
 * nobody anything - and a template reached through two parents brought every one of its
 * entries twice, which doubled the list at each level: twenty-five levels were sixteen
 * million entries and twenty seconds of a dashboard's load (review 2026-11-29). An entry
 * that gives a name another value is kept, for the tools that show what was overridden.
 */
function withoutRepeats(entries: VariablesConfig[]): VariablesConfig[] {
  if (entries.length < 2) return entries;
  const seen = new Set<string>();
  return entries.filter((entry) => {
    let key: string;
    try {
      key = JSON.stringify(entry);
    } catch {
      return true;
    }
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function mergeTemplates(parent: TemplateConfig, child: TemplateConfig): TemplateConfig {
  const merged: any = { ...parent, ...child };
  // An item template's body merges the same way (#233); it is kept out of the content keys
  // because those are what a card shows, and an item template shows nothing on its own.
  for (const key of [...TEMPLATE_CONTENT_KEYS, 'item']) {
    const combined = deepMergeConfig((parent as any)[key], (child as any)[key]);
    if (combined !== undefined) merged[key] = combined;
  }
  // Texts merge key by key, language by language: a child translating one label keeps the rest (#392).
  const language = mergeLanguages((parent as any)[LANGUAGE_KEY], (child as any)[LANGUAGE_KEY]);
  if (language !== undefined) merged[LANGUAGE_KEY] = language;
  const variables = mergeDeclarations((parent as any).variables, (child as any).variables);
  if (variables.length) merged.variables = variables;
  const groups = mergeGroups((parent as any).groups, (child as any).groups);
  if (groups !== undefined) merged.groups = groups;
  // Types (#472) merge name by name, the child's winning, both its own and its dashboard's.
  const types = mergedTypes((parent as any)[TYPES_KEY], (child as any)[TYPES_KEY]);
  if (types) merged[TYPES_KEY] = types;
  const sharedTypes = mergedTypes((parent as any)[SHARED_TYPES], (child as any)[SHARED_TYPES]);
  if (sharedTypes) merged[SHARED_TYPES] = sharedTypes;
  // The child comes first in both lists, which is what makes its values win downstream. Either
  // may have spelled it `defaults:`; the folded list is written back under the one name.
  const defaults = withoutRepeats([
    ...normaliseVariables(templateDefaults(child)),
    ...normaliseVariables(templateDefaults(parent)),
  ]);
  delete merged.defaults;
  if (defaults.length) merged.default = defaults;
  const lets = withoutRepeats([...normaliseVariables(child.let), ...normaliseVariables(parent.let)]);
  if (lets.length) merged.let = lets;
  return merged as TemplateConfig;
}

/** Two type mappings as one, the second winning a name; undefined when neither is a mapping. */
function mergedTypes(under: unknown, over: unknown): Record<string, unknown> | undefined {
  const isMap = (value: unknown): value is Record<string, unknown> =>
    !!value && typeof value === 'object' && !Array.isArray(value);
  if (!isMap(under)) return isMap(over) ? over : undefined;
  if (!isMap(over)) return under;
  return { ...under, ...over };
}

/*
 * What a template says about itself rather than what it builds: that it is on its way out,
 * and the values it is shown working with. Both are about the template that wrote them, so
 * a child does not take them from its parent - a template built on a deprecated one is new,
 * not deprecated, and a parent's examples were never checked against the child's content.
 * The sharing details - who wrote it, its licence, its links, its readme, what belongs with
 * it - are the same kind of thing, and so is `base:` (#444): a child of a base is the card
 * people pick, not another base. What it needs and asks for on install is not: a child
 * builds what its parent builds, so it needs the same.
 */
const NOT_INHERITED = [
  'base',
  'deprecated',
  'examples',
  'author',
  'license',
  'help',
  'homepage',
  'readme',
  'related',
  // What a template's findings may leave out (#586) describes the template it is written on.
  'lint_ignore',
];

/**
 * The templates one names in `extends:`, as a list - one name, or several written as a
 * list (`extends: [base, with_actions]`). Anything that is not a name is not a parent.
 */
export function parentsOf(template: unknown): string[] {
  const written = (template as any)?.extends;
  if (typeof written === 'string') return written ? [written] : [];
  if (!Array.isArray(written)) return [];
  return written.filter((name): name is string => typeof name === 'string' && name.length > 0);
}

/*
 * `extends:` folds a parent template underneath a child, so a family of templates can
 * differ by one line. Several parents fold left to right before the child goes on top, so
 * `extends: [base, with_actions]` is base, then with_actions over it, then the child over
 * both: each one later in the list has the last word over the ones before it, the way each
 * level of a single chain does. Every parent resolves its own `extends` first.
 *
 * A parent nobody defines leaves the child as written, extends key and all, so a later pass
 * over more dashboards can still honour it. With a list that is all or nothing: folding the
 * parents that are here and the missing one later would put it on top of parents written
 * after it. A set that extend each other terminates by merging whichever the walk reached
 * first as it stood; extendsLoops is what says so.
 */
function resolveExtends(templates: Record<string, TemplateConfig>): Record<string, TemplateConfig> {
  // No prototype: a template named `__proto__` is then an entry here, not a new parent.
  const out: Record<string, TemplateConfig> = Object.assign(Object.create(null), templates);
  const walking = new Set<string>();
  const resolve = (name: string): TemplateConfig => {
    const template = out[name];
    // A parent named twice is folded once: the second fold put nothing new underneath.
    const parentNames = [...new Set(parentsOf(template))];
    if (!parentNames.length || walking.has(name)) return template;
    if (parentNames.some((parent) => out[parent] === undefined)) return template;
    walking.add(name);
    // A parent left empty (null in YAML), or written as text or a list, has nothing to put
    // underneath. Reading keys off it threw here, which took every card on the dashboard down.
    const parents = parentNames.map((parent) => {
      const resolved: unknown = resolve(parent);
      return (isMapping(resolved) ? resolved : {}) as TemplateConfig;
    });
    walking.delete(name);
    const base = parents.slice(1).reduce((under, over) => mergeTemplates(under, over), parents[0]);
    const child: any = { ...(template as any) };
    delete child.extends;
    const merged: any = mergeTemplates(base, child);
    for (const key of NOT_INHERITED) if (!Object.prototype.hasOwnProperty.call(child, key)) delete merged[key];
    out[name] = merged;
    return merged;
  };
  for (const name of Object.keys(out)) resolve(name);
  return out;
}

/**
 * Every loop in a dashboard's `extends:`, through any parent of a list, each named once
 * from where it is first met. resolveExtends already stops going round one; this is what
 * lets the health panel say there is one, rather than leaving a template quietly built from
 * whichever half of the loop was reached first.
 */
export function extendsLoops(ll: LovelaceConfig | null | undefined): string[][] {
  const templates = collectRawTemplates(ll);
  const loops: string[][] = [];
  const seen = new Set<string>();
  const done = new Set<string>();
  const walk = (name: string, path: string[]): void => {
    const at = path.indexOf(name);
    if (at !== -1) {
      const loop = [...path.slice(at), name];
      const key = [...loop.slice(0, -1)].sort().join('\u0000');
      if (!seen.has(key)) {
        seen.add(key);
        loops.push(loop);
      }
      return;
    }
    if (done.has(name) || templates[name] === undefined) return;
    for (const parent of parentsOf(templates[name])) walk(parent, [...path, name]);
    done.add(name);
  };
  for (const name of Object.keys(templates)) walk(name, []);
  return loops;
}

/* ---------------------------------------------------------------- overrides */

const isMapping = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

/*
 * A card can carry its own `card:` (or `badge:`, `row:`, `element:`) block, laid over
 * what its template builds once the variables are in - so a one-off tweak needs neither
 * a template of its own nor an `extends:` child. It is taken literally, placeholders and
 * all, and a null is the one way to drop something the template sets.
 */
export function applyOverride<T>(resolved: T, instance: Record<string, unknown> | undefined, kind: string): T {
  const override = instance?.[kind];
  if (!isMapping(override) || !isMapping(resolved)) return resolved;
  return mergeOver(resolved, override) as T;
}

/** The override blocks a card carries that its template's kind will never read. */
export function misplacedOverrides(instance: Record<string, unknown> | undefined, kind: string | undefined): string[] {
  if (!instance || !kind) return [];
  return TEMPLATE_CONTENT_KEYS.filter((key) => key !== kind && instance[key] !== undefined);
}

/** The values this dashboard offers every template, as a flat list of one name each. */
export function collectDefaults(ll: LovelaceConfig | null | undefined): VariablesConfig[] {
  return normaliseVariables((ll as any)?.[DEFAULTS_KEY]);
}

/**
 * The values this dashboard gives single templates by name (#595), each as a flat list of one
 * name each. No prototype, so a template called `constructor` or `__proto__` is an entry and
 * not Object's. Anything that is not a mapping of mappings (or lists of them) is passed over.
 */
export function collectTemplateDefaults(ll: LovelaceConfig | null | undefined): Record<string, VariablesConfig[]> {
  const out: Record<string, VariablesConfig[]> = Object.create(null);
  const block = (ll as any)?.[TEMPLATE_DEFAULTS_KEY];
  if (!isMapping(block)) return out;
  for (const [name, values] of Object.entries(block)) {
    if (!isMapping(values) && !Array.isArray(values)) continue;
    const list = normaliseVariables(values as VariablesConfig[] | VariablesConfig);
    if (list.length) out[name] = list;
  }
  return out;
}

/** Several of those, the earlier ones' values first, so they win a name both set. */
function mergeTemplateDefaults(...layers: Record<string, VariablesConfig[]>[]): Record<string, VariablesConfig[]> {
  const out: Record<string, VariablesConfig[]> = Object.create(null);
  for (const layer of layers) {
    for (const [name, values] of Object.entries(layer)) out[name] = [...(out[name] ?? []), ...values];
  }
  return out;
}

/**
 * The values one view sets for the cards rendered in it, with the ones set by the section
 * a card sits in ahead of them - a section is closer to the card than its view is. They
 * beat the template's own defaults - see VIEW_VALUES - where the dashboard-wide ones only
 * fill what nothing sets.
 */
function collectViewDefaults(
  ll: LovelaceConfig | null | undefined,
  view: number | undefined,
  section?: number,
): VariablesConfig[] {
  if (view === undefined) return [];
  const viewConfig = (ll as any)?.views?.[view];
  const inSection = section === undefined ? [] : normaliseVariables(viewConfig?.sections?.[section]?.[DEFAULTS_KEY]);
  // A view written out by the strategy is configured inside it, so its values may be there.
  const inView = viewConfig?.[DEFAULTS_KEY] ?? viewConfig?.strategy?.[DEFAULTS_KEY];
  return [...inSection, ...normaliseVariables(inView)];
}

/** Whether a section sets any values of its own, which is when where a card sits matters. */
export function hasSectionDefaults(
  ll: LovelaceConfig | null | undefined,
  place: { view: number; section: number } | undefined,
): boolean {
  if (!place) return false;
  const section = (ll as any)?.views?.[place.view]?.sections?.[place.section];
  return (
    normaliseVariables(section?.[DEFAULTS_KEY]).length > 0 ||
    normaliseVariables(section?.[LET_KEY]).length > 0 ||
    // A section's own `decluttering_strict:` (#390) changes what a card in it does, too.
    section?.[STRICT_KEY] !== undefined
  );
}

/**
 * Every value a card in one view and section is given from outside it: the
 * decluttering_let and decluttering_defaults of its section, its view and the dashboard.
 * For the health panel, which only needs to know what they are and what they read.
 */
export function placeValues(
  ll: LovelaceConfig | null | undefined,
  view: number | undefined,
  section?: number,
): { lets: VariablesConfig[]; defaults: VariablesConfig[] } {
  return {
    lets: ([] as VariablesConfig[]).concat(
      ...[...placeLet(ll, view, section), ...dashboardLet(ll)].map((layer) => layer.values),
    ),
    defaults: [...collectViewDefaults(ll, view, section), ...collectDefaults(ll)],
  };
}

/**
 * Calls `visit` with every part of each view - a sections view's sections one at a time,
 * with their place - so a sweep can see each card where it sits.
 */
export function forEachPlace(
  ll: LovelaceConfig | null | undefined,
  visit: (node: unknown, view: number, section?: number) => void,
): void {
  // `views: 3` is nothing to walk, not something to throw over.
  const views = (ll as any)?.views;
  (Array.isArray(views) ? views : []).forEach((viewConfig: any, view: number) => {
    if (!viewConfig || typeof viewConfig !== 'object') return;
    for (const [key, value] of Object.entries(viewConfig)) {
      if (key === 'sections' && Array.isArray(value)) value.forEach((each, section) => visit(each, view, section));
      else visit(value, view);
    }
  });
}

/** The `decluttering_let:` a whole dashboard writes. */
function dashboardLet(ll: LovelaceConfig | null | undefined): LetLayer[] {
  const values = normaliseVariables((ll as any)?.[LET_KEY]);
  return values.length ? [{ from: 'dashboard_let', values }] : [];
}

/**
 * The `decluttering_let:` layers that reach a card in one view and section, nearest first:
 * the section's, then the view's - read from inside the strategy when the view is written
 * out by it, as its decluttering_defaults are.
 */
function placeLet(ll: LovelaceConfig | null | undefined, view: number | undefined, section?: number): LetLayer[] {
  if (view === undefined) return [];
  const viewConfig = (ll as any)?.views?.[view];
  const layers: LetLayer[] = [];
  const inSection = section === undefined ? [] : normaliseVariables(viewConfig?.sections?.[section]?.[LET_KEY]);
  if (inSection.length) layers.push({ from: 'section_let', values: inSection });
  const inView = normaliseVariables(viewConfig?.[LET_KEY] ?? viewConfig?.strategy?.[LET_KEY]);
  if (inView.length) layers.push({ from: 'view_let', values: inView });
  return layers;
}

/**
 * Which view a path segment names: its `path` first, its position as a number second, and
 * the first view when the segment names nothing - which is also the view Home Assistant
 * itself shows for a URL that stops at the dashboard.
 */
export function viewIndexFromPath(ll: LovelaceConfig | null | undefined, segment: string | undefined): number {
  const views = viewList(ll);
  if (segment) {
    const byPath = views.findIndex((view) => view?.path === segment);
    if (byPath !== -1) return byPath;
    const numeric = Number(segment);
    if (Number.isInteger(numeric) && numeric >= 0 && numeric < views.length) return numeric;
  }
  return 0;
}

/*
 * A template's own `default:` list with the dashboard's shared values added underneath it,
 * which is where they belong: resolution takes the first definition of a name it finds, so
 * anything the template says for itself is reached first and a shared value is only ever
 * the fallback. The view's values ride along beside the list rather than in it, because
 * they go the other way and beat what the template says.
 *
 * The template is copied rather than added to. It is part of the dashboard's configuration,
 * which is handed out to whoever asks for it, and quietly growing a `default:` list on it
 * would be a change to the dashboard that nobody made.
 */
function withDefaults(
  template: TemplateConfig,
  view: VariablesConfig[],
  shared: VariablesConfig[],
  lets: LetLayer[] = [],
  scoped: VariablesConfig[] = [],
): TemplateConfig {
  if (!view.length && !shared.length && !lets.length && !scoped.length) return template;
  const copy: any = { ...template };
  // decluttering_template_defaults for this template (#595), beside the list like the view's.
  if (scoped.length) copy[TEMPLATE_VALUES] = scoped;
  if (lets.length) copy[OUTER_LET] = lets;
  if (shared.length) {
    // `defaults:` folded into `default:` here, so the copy carries one list rather than two.
    const own = templateDefaults(template);
    copy.default = [...normaliseVariables(own), ...shared];
    copy[OWN_DEFAULTS] = own;
    delete copy.defaults;
  }
  if (view.length) copy[VIEW_VALUES] = view;
  return copy;
}

/** Every template a single dashboard configuration defines, by name, as written. */
export function collectRawTemplates(ll: LovelaceConfig | null | undefined): Record<string, TemplateConfig> {
  // No prototype, so a template declared with the name `__proto__` becomes an own entry here
  // rather than reparenting this map with whatever the dashboard put under that key.
  const templates: Record<string, TemplateConfig> = Object.create(null);
  if (!ll) return templates;

  const declared = (ll as any).decluttering_templates;
  if (declared) Object.assign(templates, declared);

  // The whole view is walked, so wherever a template card has been put - cards, sections,
  // nested inside either - it is found.
  if (ll.views) collectFromNode(ll.views, templates);

  return templates;
}

/*
 * SPIKE #227: the dashboard's item templates - a template with an `item:` body rather than
 * a card, badge or section - which `with:` and `repeat:` fill in by name. Worked out once
 * per dashboard configuration, since every card on the page asks on every build.
 *
 * The dashboards this one borrows from lend theirs too (#375): the library dashboard and
 * any named in decluttering_templates_from, in the order they are merged for templates -
 * a later one wins a name clash, and this dashboard's own win over all of them. A build is
 * synchronous, so only the borrowed dashboards already read are seen; a card waits for
 * them the way it waits for the library, and is built again once they arrive.
 */
const ITEM_TEMPLATES = new WeakMap<
  object,
  { version: number; found: Record<string, TemplateConfig>; functions: string[] }
>();
export function itemTemplatesOf(ll: LovelaceConfig | null | undefined): Record<string, TemplateConfig> {
  if (!ll || typeof ll !== 'object') return {};
  const cached = ITEM_TEMPLATES.get(ll);
  if (cached && cached.version === readVersion) {
    setFunctionNames(cached.functions);
    return cached.found;
  }
  const merged: Record<string, TemplateConfig> = Object.create(null);
  for (const source of borrowedSources(ll)) {
    const config = readConfigs.get(source);
    if (config && config !== ll) Object.assign(merged, collectRawTemplates(config));
  }
  Object.assign(merged, collectRawTemplates(ll));
  const found = Object.create(null) as Record<string, TemplateConfig>;
  // extends: first (#233), so a child picks up its parent's item: - list edits and all -
  // and one written with nothing but extends: is an item template too.
  // A function template (#307) comes too: a build calls it by name the way it fills an item in.
  for (const [name, template] of Object.entries(resolveExtends(merged))) {
    if (template && typeof template === 'object' && ('item' in template || isFunctionTemplate(template))) {
      found[name] = template;
    }
  }
  const functions = functionNamesOf(found);
  ITEM_TEMPLATES.set(ll, { version: readVersion, found, functions });
  setFunctionNames(functions);
  return found;
}

/** The named variable types a dashboard shares (#472), as written; typesOf checks them where they are used. */
export function collectSharedTypes(ll: LovelaceConfig | null | undefined): Record<string, unknown> {
  const written = (ll as any)?.[TYPES_DASHBOARD_KEY];
  return written && typeof written === 'object' && !Array.isArray(written) ? written : {};
}

/*
 * A template copy carrying more of its dashboards' types (#472), under the ones it already
 * has, the layers given lowest first: a template's dashboard wins over a lender's, and both
 * over the library's. The template as it was when there are none to add.
 */
export function withSharedTypes(template: TemplateConfig, ...under: Record<string, unknown>[]): TemplateConfig {
  const adding = under.filter((layer) => Object.keys(layer).length);
  if (!adding.length || !template || typeof template !== 'object') return template;
  const has = (template as any)[SHARED_TYPES];
  return { ...template, [SHARED_TYPES]: Object.assign({}, ...adding, has) } as TemplateConfig;
}

/** The declarations a dashboard shares, in the same shape as a template's own `variables:`. */
export function collectSharedDeclarations(ll: LovelaceConfig | null | undefined): VariableDeclaration[] {
  return getDeclarations({ variables: (ll as any)?.[DECLARATIONS_KEY] } as TemplateConfig);
}

/**
 * A template's declarations with the shared ones of the same name underneath, so
 * `{ name: colour }` takes the whole shared declaration and anything written beside the
 * name - a different description, say - wins. Only names the template declares are
 * touched; sharing a declaration never adds a variable to a template that has no use for it.
 */
export function withSharedDeclarations(template: TemplateConfig, shared: VariableDeclaration[]): TemplateConfig {
  if (!shared.length || !Array.isArray(template?.variables)) return template;
  const byName = new Map<string, VariableDeclaration>();
  for (const declaration of shared) if (!byName.has(declaration.name)) byName.set(declaration.name, declaration);
  let changed = false;
  const variables = template.variables.map((entry: any) => {
    const base = entry && typeof entry === 'object' ? byName.get(entry.name) : undefined;
    if (!base) return entry;
    changed = true;
    return { ...base, ...entry };
  });
  return changed ? ({ ...template, variables } as TemplateConfig) : template;
}

function withShared(
  templates: Record<string, TemplateConfig>,
  shared: VariableDeclaration[],
  types: Record<string, unknown> = {},
): Record<string, TemplateConfig> {
  for (const name of Object.keys(templates)) {
    // Mapping declarations (#223) become the list here, on the way to being rendered from;
    // the raw templates keep the shape they were written in for anything that writes back.
    const template = withDeclarationList(templates[name]);
    templates[name] = withSharedTypes(shared.length ? withSharedDeclarations(template, shared) : template, types);
  }
  return templates;
}

/*
 * A template card previews the definition it is handed rather than the saved one: in the
 * edit dialog that is the change being typed, which the dashboard has not seen yet. So it
 * goes into the list in place of whatever the dashboard has under that name, and is then
 * resolved like any other - its parent folded in, the shared values put underneath.
 */
function withOwn(
  templates: Record<string, TemplateConfig>,
  own: DeclutteringTemplateConfig | undefined,
): Record<string, TemplateConfig> {
  if (own && typeof own.template === 'string') templates[own.template] = own;
  return templates;
}

/*
 * The part of collecting templates that depends only on the dashboard - the walk for
 * template cards, the merge of every `extends:` chain, the shared declarations folded in -
 * worked out once per dashboard configuration and kept against it (idea 1). Every card on
 * the page asks for its template in setConfig, and a dashboard of a hundred cards used to
 * walk itself a hundred times. Home Assistant replaces the configuration object as a whole
 * on every save, so the object is the key, and a WeakMap lets the old one go with it.
 *
 * A template card's own unsaved definition is not part of the dashboard, so a collection
 * that includes one is worked out afresh: the edit being typed has to show at once. What is
 * handed back is shared by every card, and treated as read-only everywhere it goes.
 */
const RESOLVED = new WeakMap<object, Record<string, TemplateConfig>>();

function resolvedTemplates(
  ll: LovelaceConfig | null | undefined,
  own?: DeclutteringTemplateConfig,
): Record<string, TemplateConfig> {
  if (own || !ll || typeof ll !== 'object') {
    return resolveExtends(
      withShared(withOwn(collectRawTemplates(ll), own), collectSharedDeclarations(ll), collectSharedTypes(ll)),
    );
  }
  let found = RESOLVED.get(ll);
  if (!found) {
    found = resolveExtends(withShared(collectRawTemplates(ll), collectSharedDeclarations(ll), collectSharedTypes(ll)));
    RESOLVED.set(ll, found);
  }
  return found;
}

/*
 * Each place's templates by dashboard configuration, kept until a read of another dashboard
 * (the library's values among them) moves the version. Read-only, like the resolved set.
 */
const PLACED = new WeakMap<object, { version: number; places: Map<string, Record<string, TemplateConfig>> }>();

/**
 * The same, with the dashboard's own shared values put underneath each template - which is
 * what a card on this dashboard is rendered from.
 */
export function collectTemplates(
  ll: LovelaceConfig | null | undefined,
  view?: number,
  own?: DeclutteringTemplateConfig,
  section?: number,
): Record<string, TemplateConfig> {
  // A place's collection is kept the way the resolved one is (#617): every card on a view
  // asks for it, and so does the health sweep, once for every view and section it checks.
  const keep = !own && !!ll && typeof ll === 'object';
  const key = `${view ?? ''}/${section ?? ''}`;
  let kept = keep ? PLACED.get(ll as object) : undefined;
  if (kept && kept.version !== readVersion) kept = undefined;
  const found = kept?.places.get(key);
  if (found) return found;

  const templates = resolvedTemplates(ll, own);
  const place = placeGives(ll, view, section);
  let out = templates;
  if (place) {
    out = Object.create(null);
    for (const [name, template] of Object.entries(templates)) out[name] = withPlace(template, place, name);
  }
  if (keep) {
    if (!kept) {
      kept = { version: readVersion, places: new Map() };
      PLACED.set(ll as object, kept);
    }
    kept.places.set(key, out);
  }
  return out;
}

/** How many times another dashboard's read has landed: whatever was worked out from them is stale once it moves. */
export function templatesReadVersion(): number {
  return readVersion;
}

/** What a card's place gives every template it may use: the view's and section's values, the shared ones, the library's. */
interface PlaceGives {
  here: VariablesConfig[];
  shared: VariablesConfig[];
  lets: LetLayer[];
  // decluttering_template_defaults by template name, the dashboard's ahead of the library's.
  scoped: Record<string, VariablesConfig[]>;
  library: ReturnType<typeof libraryShares>;
}

/** That, or undefined when the place gives nothing and a template is used as it was resolved. */
function placeGives(ll: LovelaceConfig | null | undefined, view?: number, section?: number): PlaceGives | undefined {
  const library = libraryShares();
  const here = collectViewDefaults(ll, view, section);
  const shared = [...collectDefaults(ll), ...library.defaults];
  const lets = [...placeLet(ll, view, section), ...dashboardLet(ll)];
  const scoped = mergeTemplateDefaults(collectTemplateDefaults(ll), library.templateDefaults);
  const libraryTypes = Object.keys(library.types).length > 0;
  const anyScoped = Object.keys(scoped).length > 0;
  if (!here.length && !shared.length && !lets.length && !library.declarations.length && !libraryTypes && !anyScoped) {
    return undefined;
  }
  return { here, shared, lets, scoped, library };
}

function withPlace(template: TemplateConfig, place: PlaceGives, name: string): TemplateConfig {
  const declared = withSharedTypes(withSharedDeclarations(template, place.library.declarations), place.library.types);
  return withDefaults(declared, place.here, place.shared, place.lets, place.scoped[name]);
}

/**
 * `'*'` in the sources list stands for every dashboard there is. A later source wins a
 * name clash, so the star's dashboards go first and the ones named on purpose after them,
 * in the order they were written: naming a dashboard beside the star is how you say its
 * templates are the ones you want. Nothing is fetched twice.
 */
export function expandSources(sources: string[], available: string[]): string[] {
  if (!sources.includes('*')) return sources;
  const named = sources.filter((source) => source !== '*');
  return [...available.filter((path) => !named.includes(path)), ...named];
}

let dashboardListCache: Promise<string[]> | null = null;

/**
 * Every dashboard's url path, for expanding `'*'`. The default dashboard is 'lovelace'.
 * A list that could not be read is no dashboards for whoever asked, and is asked for again
 * by the next: a connection that dropped as the page loaded must not leave `'*'` standing
 * for nothing until the page is loaded again.
 */
export function fetchDashboardPaths(hass: HomeAssistant): Promise<string[]> {
  if (dashboardListCache) return dashboardListCache;
  const request: Promise<string[]> = (hass as any).callWS({ type: 'lovelace/dashboards/list' }).then((list: any[]) =>
    (list ?? [])
      .map((dashboard) => dashboard?.url_path)
      .filter((path): path is string => typeof path === 'string' && !!path)
      .sort()
      .concat('lovelace'),
  );
  const cached = request.catch(() => [] as string[]);
  dashboardListCache = cached;
  // Once per read, not once per card that asked: the version is what item templates are kept against.
  request.then(
    (paths) => {
      dashboardPaths = paths;
      readVersion += 1;
    },
    () => {
      // Known to be nothing for now, so no card waits on it; the next to ask reads it again.
      dashboardPaths ??= [];
      if (dashboardListCache === cached) dashboardListCache = null;
    },
  );
  return cached;
}

/** The dashboards this one borrows templates from, in the order they were listed. */
export function getTemplateSources(ll: LovelaceConfig | null | undefined): string[] {
  const sources = (ll as any)?.[SOURCES_KEY];
  if (!sources) return [];
  return (Array.isArray(sources) ? sources : [sources]).filter((s) => typeof s === 'string');
}

/** Whether the page is showing the library dashboard itself, which has nothing to borrow from itself. */
function onLibraryDashboard(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location?.pathname?.split('/').filter(Boolean)[0] === LIBRARY_DASHBOARD;
}

/**
 * Whether a template this dashboard does not define could still be on another one: one it
 * names in decluttering_templates_from, or the library dashboard every dashboard borrows from.
 */
export function mayBorrowTemplates(ll: LovelaceConfig | null | undefined): boolean {
  return getTemplateSources(ll).length > 0 || !onLibraryDashboard();
}

/**
 * The dashboards to read, in the order they are merged - a later one wins a name clash.
 * The library comes first, so any dashboard named on purpose beats it.
 */
export function withLibrary(sources: string[], onLibrary = onLibraryDashboard()): string[] {
  const named = sources.filter((source) => source !== LIBRARY_DASHBOARD);
  return onLibrary ? named : [LIBRARY_DASHBOARD, ...named];
}

// Fetching another dashboard is a round trip, and a dashboard full of templated cards would
// otherwise make one per card, so each is fetched once and kept.
const configCache = new Map<string, Promise<LovelaceConfig | null>>();

/*
 * Every borrowed dashboard as last read, by url path, for what has to be answered without
 * waiting - a card's item templates (#375). Kept across a save the way the library is, so
 * cards building in between still have the old copy; the version moves whenever one lands.
 */
const readConfigs = new Map<string, LovelaceConfig | null>();
let readVersion = 0;
/*
 * Dashboards whose last read failed, with what Home Assistant said (#545). A YAML dashboard
 * with a typo in it cannot be read at all, and its templates used to vanish with only a line
 * in the console to say why; the card editor shows this instead. Cleared when a read works.
 */
const failedReads = new Map<string, string>();
// Every dashboard's url path once the list has come back, for expanding `'*'` without waiting.
let dashboardPaths: string[] | undefined;

/** The dashboards this one borrows from, in merge order, `'*'` expanded as far as is known. */
function borrowedSources(ll: LovelaceConfig | null | undefined): string[] {
  let sources = getTemplateSources(ll);
  if (sources.includes('*')) sources = expandSources(sources, dashboardPaths ?? []);
  return withLibrary(sources);
}

/** The dashboards this one borrows from whose last read failed, with Home Assistant's message (#545). */
export function unreadDashboards(ll: LovelaceConfig | null | undefined): { dashboard: string; message: string }[] {
  if (!failedReads.size) return [];
  return borrowedSources(ll)
    .filter((source) => failedReads.has(source))
    .map((source) => ({ dashboard: source, message: failedReads.get(source) as string }));
}

/** Whether every dashboard this one borrows from has been read yet on this page. */
export function borrowedKnown(ll: LovelaceConfig | null | undefined): boolean {
  if (getTemplateSources(ll).includes('*') && dashboardPaths === undefined) return false;
  return borrowedSources(ll).every((source) =>
    source === LIBRARY_DASHBOARD ? libraryKnown() : readConfigs.has(source),
  );
}

/**
 * Reads the library and every dashboard this one names to borrow from, and says whether
 * the library gives anything to everyone - which is what a card waiting on them needs.
 */
export async function loadBorrowed(hass: HomeAssistant, ll: LovelaceConfig | null | undefined): Promise<boolean> {
  let sources = getTemplateSources(ll).filter((source) => source !== LIBRARY_DASHBOARD);
  if (sources.includes('*')) sources = expandSources(sources, await fetchDashboardPaths(hass));
  const [gives] = await Promise.all([
    loadLibrary(hass),
    ...sources.map((source) => fetchDashboardConfig(hass, source)),
  ]);
  return gives;
}

/**
 * The cache keys a change to one dashboard invalidates. The original dashboard has no
 * url_path of its own and is written several ways, so a change to it has to forget all of
 * them - otherwise a dashboard borrowing from `lovelace` would keep a copy that a change
 * reported as `null` never cleared.
 */
export function dashboardsToForget(urlPath: string | null | undefined): string[] {
  const path = urlPath ?? '';
  return DEFAULT_DASHBOARD_PATHS.includes(path) ? [...DEFAULT_DASHBOARD_PATHS] : [path];
}

// Subscribed once for the life of the page, the first time a dashboard is borrowed from.
let watching = false;

/*
 * A borrowed template used to be fixed until the browser was refreshed, which is a poor
 * answer when the whole point of borrowing is to keep a template library in one place and
 * edit it there. Home Assistant announces a saved dashboard, so the copy of it is dropped
 * and the next card to ask for it fetches the new one.
 */

function watchForSavedDashboards(hass: any): void {
  if (watching || typeof hass?.connection?.subscribeEvents !== 'function') return;
  watching = true;
  hass.connection.subscribeEvents((event: any) => {
    for (const path of dashboardsToForget(event?.data?.url_path)) configCache.delete(path);
  }, 'lovelace_updated');
}

/*
 * The library dashboard as last read, kept where a card building in setConfig can reach it
 * without waiting (#343). Undefined until the first read comes back; null when there is
 * no library. A save to the library is picked up by the next read, and this keeps the old
 * copy until then rather than leaving cards in between with nothing.
 */
let libraryConfig: LovelaceConfig | null | undefined;

/** Whether the library dashboard has been read yet on this page, or has nothing to read. */
export function libraryKnown(): boolean {
  return libraryConfig !== undefined || onLibraryDashboard();
}

/** The library dashboard as last read, which the card editor keeps its builds against (#430). */
export function libraryRead(): LovelaceConfig | null | undefined {
  return libraryConfig;
}

/*
 * The decluttering_defaults and decluttering_variables the library dashboard gives every
 * template on every other dashboard (#343). They sit under everything else - the card, the
 * view, the template and the template's own dashboard all win - so they only ever fill a
 * name nothing else does. On the library itself they are already its own.
 */
export function libraryShares(): {
  defaults: VariablesConfig[];
  declarations: VariableDeclaration[];
  types: Record<string, unknown>;
  templateDefaults: Record<string, VariablesConfig[]>;
} {
  if (!libraryConfig || onLibraryDashboard()) {
    return { defaults: [], declarations: [], types: {}, templateDefaults: Object.create(null) };
  }
  return {
    defaults: collectDefaults(libraryConfig),
    // Its decluttering_template_defaults too (#595), under a dashboard's own for the same template.
    templateDefaults: collectTemplateDefaults(libraryConfig),
    declarations: collectSharedDeclarations(libraryConfig),
    // Its decluttering_types too (#472), under a dashboard's own of the same name.
    types: collectSharedTypes(libraryConfig),
  };
}

/** Reads the library dashboard, once a page, and says whether it gives anything to everyone. */
export function loadLibrary(hass: HomeAssistant): Promise<boolean> {
  if (onLibraryDashboard()) return Promise.resolve(false);
  return fetchDashboardConfig(hass, LIBRARY_DASHBOARD).then(() => {
    const shares = libraryShares();
    return (
      shares.defaults.length > 0 ||
      shares.declarations.length > 0 ||
      Object.keys(shares.types).length > 0 ||
      Object.keys(shares.templateDefaults).length > 0
    );
  });
}

/** For the tests: as if the library had been read and said this. */
export function setLibraryForTest(config: LovelaceConfig | null | undefined): void {
  libraryConfig = config;
  if (config === undefined) readConfigs.delete(LIBRARY_DASHBOARD);
  else readConfigs.set(LIBRARY_DASHBOARD, config);
  readVersion += 1;
}

/** For the tests: as if another dashboard had been read and said this. */
export function setReadDashboardForTest(urlPath: string, config: LovelaceConfig | null | undefined): void {
  if (config === undefined) readConfigs.delete(urlPath);
  else readConfigs.set(urlPath, config);
  readVersion += 1;
}

export function fetchDashboardConfig(hass: HomeAssistant, urlPath: string): Promise<LovelaceConfig | null> {
  watchForSavedDashboards(hass);
  const cached = configCache.get(urlPath);
  if (cached) return cached;

  const url_path = DEFAULT_DASHBOARD_PATHS.includes(urlPath) ? null : urlPath;
  // Set when the read failed for a reason that may pass - a dropped connection - rather than
  // because there is no such dashboard, which is the answer and is kept.
  let passing = false;
  const request = (hass as any).callWS({ type: 'lovelace/config', url_path }).catch((err: any) => {
    // The original dashboard has nothing saved until somebody takes control of it, which
    // is how most installs start out: it has no templates, and that is all. The library is
    // looked for on every page, and most installs will never have one: the same answer.
    if (err?.code === 'config_not_found') return null;
    passing = true;
    // The library is looked for by every page, so its failing is not worth a line in the console.
    if (urlPath === LIBRARY_DASHBOARD) return null;
    failedReads.set(urlPath, String(err?.message ?? err));
    warn({
      kind: 'other',
      message: `decluttering-card-plus: could not read the dashboard "${urlPath}": ${err?.message ?? err}`,
    });
    return null;
  }) as Promise<LovelaceConfig | null>;
  void request.then((config) => {
    if (!passing) failedReads.delete(urlPath);
    if (passing) {
      // Asked for again by the next card to want it; what was read before, if anything, stands meanwhile.
      if (configCache.get(urlPath) === request) configCache.delete(urlPath);
      if (readConfigs.has(urlPath)) return;
    }
    if (urlPath === LIBRARY_DASHBOARD) libraryConfig = config;
    readConfigs.set(urlPath, config);
    readVersion += 1;
  });

  configCache.set(urlPath, request);
  return request;
}

/**
 * Every template available to a dashboard: its own, then the ones it borrows. A dashboard's
 * own templates win, so borrowing cannot silently change a template that is already defined.
 */
export async function collectAllTemplates(
  hass: HomeAssistant | undefined,
  ll: LovelaceConfig | null | undefined,
  view?: number,
  own?: DeclutteringTemplateConfig,
  section?: number,
): Promise<Record<string, TemplateConfig>> {
  let sources = getTemplateSources(ll);
  if (!hass || !mayBorrowTemplates(ll)) return collectTemplates(ll, view, own, section);
  if (sources.includes('*')) sources = expandSources(sources, await fetchDashboardPaths(hass));
  sources = withLibrary(sources);

  const configs = await Promise.all(sources.map((source) => fetchDashboardConfig(hass, source)));
  const viewValues = collectViewDefaults(ll, view, section);
  const here = collectDefaults(ll);
  const declaredHere = collectSharedDeclarations(ll);
  const typesHere = collectSharedTypes(ll);
  const letsHere = [...placeLet(ll, view, section), ...dashboardLet(ll)];
  // Read once the library has been, so this dashboard's own templates have its values.
  const library = libraryShares();
  // Only this dashboard's and the library's (#595): a lender's are for its own cards.
  const scoped = mergeTemplateDefaults(collectTemplateDefaults(ll), library.templateDefaults);

  /*
   * What each dashboard gives the templates that live on it. A borrowed template gets this
   * dashboard's values first and then the lender's, so it goes on working where it lives
   * and borrowing a library never means giving up what you set here; the library's go
   * under a template from any other dashboard too (#343), last of all.
   */
  interface Gives {
    shared: VariablesConfig[];
    lets: LetLayer[];
  }
  const raw: Record<string, TemplateConfig> = Object.create(null);
  const givenBy: Record<string, Gives> = Object.create(null);
  const origins: Record<string, string> = {};
  for (const [index, config] of configs.entries()) {
    const fromLibrary = sources[index] === LIBRARY_DASHBOARD ? undefined : libraryOf(configs, sources);
    const gives: Gives = {
      shared: [...here, ...collectDefaults(config), ...collectDefaults(fromLibrary)],
      // A decluttering_let travels the same way, the lender's still reaching its own templates.
      lets: [...letsHere, ...dashboardLet(config)],
    };
    // Shared declarations too, this dashboard's ahead of the lender's.
    const declarations = [
      ...declaredHere,
      ...collectSharedDeclarations(config),
      ...collectSharedDeclarations(fromLibrary),
    ];
    // And types the same way (#472), lowest first: its library's, the lender's, then this dashboard's.
    const types = [collectSharedTypes(fromLibrary), collectSharedTypes(config), typesHere];
    for (const [name, template] of Object.entries(collectRawTemplates(config))) {
      origins[name] = sources[index];
      raw[name] = withSharedTypes(withSharedDeclarations(withDeclarationList(template), declarations), ...types);
      givenBy[name] = gives;
    }
  }
  const ownHere = withShared(withOwn(collectRawTemplates(ll), own), declaredHere, typesHere);
  const givesHere: Gives = { shared: [...here, ...library.defaults], lets: letsHere };
  for (const [name, template] of Object.entries(ownHere)) {
    raw[name] = template;
    givenBy[name] = givesHere;
  }
  recordBorrowed(origins, Object.keys(ownHere));

  /*
   * extends: is folded on the templates as written, and the shared values put underneath
   * afterwards - the order collectTemplates keeps on a single dashboard. Folding templates
   * that already carried them put a parent's own defaults behind the dashboard's, so a
   * template built on a borrowed one lost them to any dashboard default of the same name,
   * and every shared value was listed twice. A template gets what its own dashboard gives
   * and then what each of its parents' dashboards does, so a parent on a lender still has
   * the lender's values; the same value given twice is listed once.
   */
  const resolved = resolveExtends(raw);
  const chainOf = (name: string): string[] => {
    const chain: string[] = [];
    const visit = (at: string): void => {
      if (chain.includes(at) || raw[at] === undefined) return;
      chain.push(at);
      for (const parent of parentsOf(raw[at])) visit(parent);
    };
    visit(name);
    return chain;
  };
  const out: Record<string, TemplateConfig> = Object.create(null);
  for (const [name, template] of Object.entries(resolved)) {
    const gives = [...new Set(chainOf(name).map((at) => givenBy[at]))];
    const shared = onceEach(([] as VariablesConfig[]).concat(...gives.map((give) => give.shared)));
    const lets = onceEach(([] as LetLayer[]).concat(...gives.map((give) => give.lets)));
    const declared =
      givenBy[name] === givesHere
        ? withSharedTypes(withSharedDeclarations(template, library.declarations), library.types)
        : template;
    out[name] = withDefaults(declared, viewValues, shared, lets, scoped[name]);
  }
  return out;
}

/** A list with any entry written the same as one before it left out. */
function onceEach<T>(list: T[]): T[] {
  const seen = new Set<string>();
  return list.filter((entry) => {
    const key = JSON.stringify(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The library dashboard among the ones just read, if it was one of them. */
function libraryOf(configs: (LovelaceConfig | null)[], sources: string[]): LovelaceConfig | null | undefined {
  const at = sources.indexOf(LIBRARY_DASHBOARD);
  return at === -1 ? undefined : configs[at];
}

/*
 * Which dashboard each borrowed template came from, as of the last read - for the card
 * editor's template picker, which groups borrowed templates under their dashboard (idea 21).
 * A name this dashboard defines itself wins the clash and is not borrowed.
 */
const BORROWED_FROM = new Map<string, string>();

export function recordBorrowed(origins: Record<string, string>, ownNames: Iterable<string>): void {
  BORROWED_FROM.clear();
  const own = new Set(ownNames);
  for (const [name, source] of Object.entries(origins)) if (!own.has(name)) BORROWED_FROM.set(name, source);
}

export function borrowedFrom(name: string): string | undefined {
  return BORROWED_FROM.get(name);
}

/**
 * The templates this dashboard borrows, as their lenders wrote them, with the lender each
 * came from - for the health panel to compare versions against (idea 43). Later lenders
 * override earlier ones, as collectAllTemplates merges them.
 */
export async function borrowedTemplateSources(
  hass: HomeAssistant | undefined,
  ll: LovelaceConfig | null | undefined,
): Promise<{ templates: Record<string, TemplateConfig>; from: Record<string, string> }> {
  const out = { templates: {} as Record<string, TemplateConfig>, from: {} as Record<string, string> };
  if (!hass || !mayBorrowTemplates(ll)) return out;
  let sources = getTemplateSources(ll);
  if (sources.includes('*')) sources = expandSources(sources, await fetchDashboardPaths(hass));
  sources = withLibrary(sources);
  const configs = await Promise.all(sources.map((source) => fetchDashboardConfig(hass, source)));
  configs.forEach((config, index) => {
    if (!config) return;
    for (const [name, template] of Object.entries(collectRawTemplates(config))) {
      out.templates[name] = template;
      out.from[name] = sources[index];
    }
  });
  return out;
}

/**
 * A single template from this dashboard, without going to the network. Only that one is
 * given what its place gives: every card asks in setConfig, and laying the values under
 * every template to hand one back was a copy of each template per card.
 */
export function findTemplate(
  ll: LovelaceConfig | null | undefined,
  template: string,
  view?: number,
  section?: number,
): TemplateConfig | null {
  const templates = resolvedTemplates(ll);
  // The resolved templates have no prototype, so a name like `constructor` finds nothing.
  const found = Object.prototype.hasOwnProperty.call(templates, template) ? templates[template] : undefined;
  if (!found) return null;
  const place = placeGives(ll, view, section);
  return place ? withPlace(found, place, template) : found;
}

/**
 * Which dashboard a borrowed template comes from, by url path - undefined for one defined
 * here, or one nobody has. Looked for where collectAllTemplates looks, in the same order, so
 * the answer is the dashboard whose copy a card here actually gets (idea 47).
 */
export async function templateSourcePath(
  hass: HomeAssistant | undefined,
  ll: LovelaceConfig | null | undefined,
  template: string,
): Promise<string | undefined> {
  if (collectRawTemplates(ll)[template] !== undefined || !hass || !mayBorrowTemplates(ll)) return undefined;
  let sources = getTemplateSources(ll);
  if (sources.includes('*')) sources = expandSources(sources, await fetchDashboardPaths(hass));
  sources = withLibrary(sources);
  const configs = await Promise.all(sources.map((source) => fetchDashboardConfig(hass, source)));
  // Named sources are merged after the library, so the last one holding the name wins.
  let found: string | undefined;
  configs.forEach((config, index) => {
    if (config && collectRawTemplates(config)[template] !== undefined) found = sources[index];
  });
  return found;
}

/** A single template from this dashboard or one it borrows from. */
export async function findTemplateAnywhere(
  hass: HomeAssistant | undefined,
  ll: LovelaceConfig | null | undefined,
  template: string,
  view?: number,
  section?: number,
): Promise<TemplateConfig | null> {
  return (await collectAllTemplates(hass, ll, view, undefined, section))[template] ?? null;
}

// The cards that consume a template, as opposed to the ones that define it. Defined with
// the substitution code, which needs them too; re-exported here for everything that reads
// a dashboard.
export { CONSUMER_TYPES };

export interface TemplateUsages {
  /** Each view that uses the template, and how many times. The index is the view's
   *  position, which is how Home Assistant addresses a view that has no path. */
  views: { title: string; path: string; index: number; count: number }[];
  /** Other templates that call this one. */
  templates: string[];
}

/*
 * How many times a function template (#307) is called as a step in `node`: `[[room|occ_sens]]`,
 * `[[room|occ_sens:cat]]`. A template card is skipped as countUses skips it - its content is
 * the definition's, and is counted as that template's use instead.
 */
function countStepUses(node: any, name: string): number {
  if (typeof node === 'string') {
    if (!node.includes('[[')) return 0;
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return node.match(new RegExp(`\\|${escaped}(?=[|:?\\]])`, 'g'))?.length ?? 0;
  }
  if (Array.isArray(node)) return node.reduce((total, item) => total + countStepUses(item, name), 0);
  if (!node || typeof node !== 'object' || isTemplateCardType(node.type)) return 0;
  let total = 0;
  for (const value of Object.values(node)) total += countStepUses(value, name);
  return total;
}

function countUses(node: any, template: string): number {
  if (Array.isArray(node)) return node.reduce((total, item) => total + countUses(item, template), 0);
  if (!node || typeof node !== 'object') return 0;

  // A template card carries the same `template:` key but defines the template rather than
  // using it, and its content belongs to the definition - so neither is a use.
  if (isTemplateCardType(node.type)) return 0;

  let uses = templatesNamedBy(node).includes(template) ? 1 : 0;
  for (const value of Object.values(node)) uses += countUses(value, template);
  return uses;
}

/**
 * Everywhere a template is used, which is what you want to know before changing it. The
 * whole view is walked rather than just its cards, so a use inside a stack, a grid, a
 * conditional card, a badge or a picture element is counted like any other.
 */
export function collectUsages(ll: LovelaceConfig | null | undefined, template: string): TemplateUsages {
  const usages: TemplateUsages = { views: [], templates: [] };
  if (!ll) return usages;

  const defined = collectTemplates(ll);
  // A function template is used by being called as a step, which no card names (#307).
  const asStep = isFunctionTemplate(defined[template]) && !isBuiltinStepName(template);
  const uses = (node: any): number => countUses(node, template) + (asStep ? countStepUses(node, template) : 0);

  viewList(ll).forEach((view, index) => {
    const count = uses(view);
    if (count)
      usages.views.push({
        title: view.title ?? (view as any).path ?? '',
        path: (view as any).path ?? '',
        index,
        count,
      });
  });

  // Both ways of defining a template are checked. Every value of the definition is
  // walked rather than a hand-kept list of keys, so content-bearing keys added later
  // cannot silently fall outside the count. The definition's own `template:` name is a
  // bare string, which the walk ignores.
  for (const [name, definition] of Object.entries(defined)) {
    // An entry left empty in YAML (`name:` with nothing under it) is null, and uses nothing.
    if (name === template || !definition || typeof definition !== 'object') continue;
    if (uses(Object.values(definition))) usages.templates.push(name);
  }
  // A template built on this one depends on it as surely as one that uses it, whichever
  // place in its `extends:` list it has. Read as written, since resolving takes the key away.
  for (const [name, definition] of Object.entries(collectRawTemplates(ll))) {
    if (name === template || usages.templates.includes(name)) continue;
    if (parentsOf(definition).includes(template)) usages.templates.push(name);
  }
  return usages;
}

/** Where a template is defined, which is what an editor needs to offer to open it. */
export interface TemplateLocation {
  /** True when it comes from the root `decluttering_templates` key, which has no card. */
  declared: boolean;
  /** The view holding the template card, when there is one to open. */
  view?: { title: string; path: string; index: number };
}

function definesTemplate(node: any, template: string): boolean {
  if (Array.isArray(node)) return node.some((item) => definesTemplate(item, template));
  if (!node || typeof node !== 'object') return false;
  if (isTemplateCardType(node.type)) return node.template === template;
  return Object.values(node).some((value) => definesTemplate(value, template));
}

/**
 * Which view defines a template, so a card using it can offer a way back to it. A template
 * declared in the root key has no card to open, and says so rather than pretending it is
 * nowhere. The whole view is walked, so a definition tidied away inside a stack is found
 * exactly as `collectTemplates` finds it.
 */
export function findTemplateLocation(ll: LovelaceConfig | null | undefined, template: string): TemplateLocation | null {
  if (!ll) return null;

  const views = viewList(ll);
  for (let index = 0; index < views.length; index += 1) {
    const view = views[index] as any;
    if (definesTemplate(view, template)) {
      return { declared: false, view: { title: view.title ?? view.path ?? '', path: view.path ?? '', index } };
    }
  }

  // Checked second, because a template card is the one a person can actually open.
  if ((ll as any).decluttering_templates?.[template] !== undefined) return { declared: true };
  return null;
}

/** A template's `extends:` with one parent's name changed, written back in the shape it had. */
function renameParent(definition: any, from: string, to: string): void {
  if (!definition || typeof definition !== 'object') return;
  if (definition.extends === from) definition.extends = to;
  else if (Array.isArray(definition.extends)) {
    definition.extends = definition.extends.map((name: unknown) => (name === from ? to : name));
  }
}

/**
 * The dashboard with a template renamed: its definition, every card using it, and any use
 * inside another template. Renaming is the one edit that cannot be done in the template
 * card alone - every card naming the old one would break the moment it was saved.
 *
 * Nothing is mutated; the caller gets a new configuration to save.
 */
export function renameTemplate(ll: any, from: string, to: string): any {
  const rewrite = (node: any): any => {
    if (Array.isArray(node)) return node.map(rewrite);
    if (!node || typeof node !== 'object') return node;

    const out: any = {};
    for (const [key, value] of Object.entries(node)) setKey(out, key, rewrite(value));

    // Both the card that defines the template and the cards that use it name it in the
    // same key, and both have to move. A bare string elsewhere is somebody's content.
    const names = isTemplateCardType(node.type) || CONSUMER_TYPES.includes(node.type);
    if (names && node.template === from) out.template = to;
    // A template card built on the renamed one follows it too, or it loses its parent.
    if (isTemplateCardType(node.type)) renameParent(out, from, to);
    // So does a card choosing its template by domain, in whichever entries name it.
    const byDomain = CONSUMER_TYPES.includes(node.type) ? out[BY_DOMAIN_KEY] : undefined;
    if (isMapping(byDomain)) {
      for (const [domain, name] of Object.entries(byDomain)) if (name === from) byDomain[domain] = to;
    }
    return out;
  };

  const renamed = rewrite(ll);
  const root = renamed?.decluttering_templates;
  if (root && typeof root === 'object') {
    for (const definition of Object.values(root)) renameParent(definition, from, to);
  }

  // The root key holds templates by name, so there the name is the key itself. Rebuilt in
  // order, so renaming does not shuffle the rest of the list.
  const declared = renamed?.decluttering_templates;
  if (declared && typeof declared === 'object' && from in declared) {
    const rebuilt: Record<string, any> = {};
    for (const [name, definition] of Object.entries(declared)) rebuilt[name === from ? to : name] = definition;
    renamed.decluttering_templates = rebuilt;
  }
  return renamed;
}

/** How that reads on the end of a "doesn't exist" message. */
export function didYouMean(wanted: string, available: string[]): string {
  const closest = closestTemplate(wanted, available);
  return closest ? localize('error.did_you_mean', { closest }) : '';
}

/** Every card on the dashboard still using the original card's type names. */
export function countLegacyTypes(ll: any): number {
  let found = 0;
  const walk = (node: any): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (!node || typeof node !== 'object') return;
    if (node.type === LEGACY_TEMPLATE_TYPE || node.type === 'custom:decluttering-card') found += 1;
    Object.values(node).forEach(walk);
  };
  walk(ll);
  return found;
}

/**
 * The dashboard with every original decluttering-card type moved to this card's own.
 *
 * Installing this card over the original needs no changes at all - it answers to both sets
 * of names. But a dashboard that says `custom:decluttering-card` everywhere is a dashboard
 * that still breaks if the original is ever installed alongside, because Home Assistant
 * loads resources in the order they were added and the original would win.
 *
 * Nothing is mutated; the caller gets a new configuration to save.
 */
export function moderniseTypes(ll: any): any {
  const moved: Record<string, string> = {
    'custom:decluttering-card': 'custom:decluttering-card-plus',
    [LEGACY_TEMPLATE_TYPE]: TEMPLATE_TYPE,
  };
  const rewrite = (node: any): any => {
    if (Array.isArray(node)) return node.map(rewrite);
    if (!node || typeof node !== 'object') return node;
    const out: any = {};
    for (const [key, value] of Object.entries(node)) setKey(out, key, rewrite(value));
    if (typeof node.type === 'string' && moved[node.type]) out.type = moved[node.type];
    return out;
  };
  return rewrite(ll);
}

/**
 * The dashboard with one more card in a view. Used for dropping a template in - a copy of
 * one that is there, or one out of the library - which has to go somewhere, and the view
 * being looked at is the least surprising somewhere.
 *
 * Nothing is mutated; the caller gets a new configuration to save.
 */
export function addCardToView(ll: any, viewIndex: number, card: any): any {
  const views = Array.isArray(ll?.views) ? ll.views : [];
  // No view to put it in - a dashboard with none, or an index from a stale lookup - and
  // the safest thing is to change nothing at all rather than invent a view.
  if (!views[viewIndex]) return ll;

  return {
    ...ll,
    views: views.map((view: any, index: number) => (index === viewIndex ? withCardAdded(view, card) : view)),
  };
}

/*
 * A sections view draws only its sections: a card put in its `cards:` list is kept in the YAML
 * and never shown, not even in edit mode, so a template installed there could not be found
 * again. It goes in the last section instead, or a new one when the view has none yet.
 */
function withCardAdded(view: any, card: any): any {
  const sectioned = view?.type === 'sections' || Array.isArray(view?.sections);
  if (!sectioned) return { ...view, cards: [...(view.cards ?? []), card] };
  const sections: any[] = Array.isArray(view.sections) ? view.sections : [];
  if (!sections.length) return { ...view, sections: [{ type: 'grid', cards: [card] }] };
  const last = sections.length - 1;
  return {
    ...view,
    sections: sections.map((section, index) =>
      index === last ? { ...section, cards: [...(section?.cards ?? []), card] } : section,
    ),
  };
}

/*
 * A template installed from the shared-templates list carries where it came from under
 * `source:` - the discussion it was posted in and when that post was last edited - so the
 * Share tab can offer to check for a newer version. Only templates defined here count, as
 * written: a template that `extends:` an installed one is somebody's own, even though its
 * parent's `source:` would be folded into it when it is resolved.
 */
export function installedFromShared(
  ll: LovelaceConfig | null | undefined,
): { name: string; source: { discussion: number; updated?: string; name?: string }; template: TemplateConfig }[] {
  const raw = collectRawTemplates(ll);
  return Object.keys(raw)
    .sort()
    .filter((name) => typeof (raw[name] as any)?.source?.discussion === 'number')
    .map((name) => ({ name, source: (raw[name] as any).source, template: raw[name] }));
}

/**
 * The dashboard with one template's definition swapped for another, wherever it is defined -
 * the root `decluttering_templates` key, a template card, or both - and nothing else touched:
 * the cards using it still name it, and are left exactly as they were. A template card keeps
 * its own type and the keys that are the card's rather than the template's, and leads with
 * its type and name as any template card does.
 *
 * Nothing is mutated; the caller gets a new configuration to save.
 */
export function replaceTemplate(ll: any, name: string, template: Record<string, any>): any {
  const rewrite = (node: any): any => {
    if (Array.isArray(node)) return node.map(rewrite);
    if (!node || typeof node !== 'object') return node;
    if (isTemplateCardType(node.type)) {
      if (node.template !== name) return node;
      const content: Record<string, any> = { ...template };
      delete content.type;
      delete content.template;
      // What Home Assistant and other cards put on the card - view_layout, card_mod - is the
      // card's, not the template's, and stays: any key no template reads.
      const kept: Record<string, any> = {};
      for (const [key, value] of Object.entries(node)) {
        if (key !== 'type' && key !== 'template' && !TEMPLATE_KEYS.includes(key) && !(key in content))
          setKey(kept, key, value);
      }
      return { type: node.type, template: name, ...content, ...kept };
    }
    const out: any = {};
    for (const [key, value] of Object.entries(node)) setKey(out, key, rewrite(value));
    return out;
  };

  const out: any = { ...ll };
  if (Array.isArray(ll?.views)) out.views = rewrite(ll.views);
  const declared = ll?.decluttering_templates;
  if (declared && typeof declared === 'object' && Object.prototype.hasOwnProperty.call(declared, name)) {
    // Rebuilt in order, so updating one does not move it to the end of the list.
    const rebuilt: Record<string, any> = {};
    for (const [each, definition] of Object.entries(declared)) rebuilt[each] = each === name ? template : definition;
    out.decluttering_templates = rebuilt;
  }
  return out;
} /**
 * The dashboard's views, or none when `views:` is missing or is not a list. A dashboard being
 * written by hand can say `views: {}` for a moment, and nothing that reads it should throw.
 */
export function viewList(ll: LovelaceConfig | null | undefined): any[] {
  const views = (ll as any)?.views;
  return Array.isArray(views) ? views : [];
}
