import { LovelaceConfig } from 'custom-card-helpers';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getLovelaceCast(): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let root: any = document.querySelector('hc-main');
  root = root && root.shadowRoot;
  root = root && root.querySelector('hc-lovelace');
  root = root && root.shadowRoot;
  root = root && root.querySelector('hui-view');
  return root ? root.lovelace : null;
}

export function getLovelace(): LovelaceConfig | null {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  let root: any = document.querySelector('home-assistant');
  root = root && root.shadowRoot;
  root = root && root.querySelector('home-assistant-main');
  root = root && root.shadowRoot;
  root = root && root.querySelector('app-drawer-layout partial-panel-resolver, ha-drawer partial-panel-resolver');
  root = (root && root.shadowRoot) || root;
  root = root && root.querySelector('ha-panel-lovelace');
  root = root && root.shadowRoot;
  root = root && root.querySelector('hui-root');
  return root ? root.lovelace : null;
}

/*
 * Home Assistant's live demos (embed.js from demo.home-assistant.io) draw a dashboard or one
 * of its views on any web page, with no Home Assistant app around it. The dashboard is held
 * by the hui-root or hui-view inside each ha-embed-dashboard / ha-embed-view, so that is
 * where its decluttering_templates are. The first one on the page that has drawn wins: a
 * page showing several gives each the same templates.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getLovelaceEmbed(): any {
  if (typeof document === 'undefined') return null;
  for (const el of Array.from(document.querySelectorAll('ha-embed-dashboard, ha-embed-view'))) {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const inner: any = el.shadowRoot?.querySelector('hui-root, hui-view');
    if (inner?.lovelace?.config) return inner.lovelace;
  }
  return null;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function currentLovelace(): any {
  return getLovelace() || getLovelaceCast() || getLovelaceEmbed();
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const looksLikeDashboardConfig = (value: any): boolean =>
  !!value &&
  typeof value === 'object' &&
  !Array.isArray(value) &&
  (Array.isArray(value.views) ||
    (!!value.strategy && typeof value.strategy === 'object') ||
    'decluttering_templates' in value);

/**
 * The dashboard config in what a host editor set as `lovelace`. Some container cards (Bubble
 * Card pop-ups) hand nested editors the dashboard object rather than its config, so the config
 * is taken out of `.config`. A config itself is returned as the same object; anything else
 * gives undefined, and the editor falls back to the dashboard on the page.
 */
export function asDashboardConfig(value: unknown): LovelaceConfig | undefined {
  if (looksLikeDashboardConfig(value)) return value as LovelaceConfig;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const inner = (value as any)?.config;
  return looksLikeDashboardConfig(inner) ? inner : undefined;
}

/** Whether a dashboard config has templates of its own, or names dashboards to borrow them from. */
export function hasOwnTemplates(config: LovelaceConfig): boolean {
  return 'decluttering_templates' in config || 'decluttering_templates_from' in config;
}

export function getLovelaceConfig(): LovelaceConfig | null {
  const ll = currentLovelace();
  return ll?.config;
}

/**
 * The url path of the dashboard on screen - `lovelace` for the default one, which has no
 * path of its own in Home Assistant's eyes. Read from the dashboard where it says, and
 * otherwise from the address bar, which always starts with it.
 */
export function getDashboardPath(): string {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ll: any = currentLovelace();
  if (typeof ll?.urlPath === 'string' && ll.urlPath) return ll.urlPath;
  if (typeof window === 'undefined') return 'lovelace';
  return window.location.pathname.split('/').filter(Boolean)[0] || 'lovelace';
}

/**
 * The dashboard itself rather than its configuration, which is the only thing that can
 * save a change back. Null when there is nothing to save through - a cast session, or a
 * dashboard written in YAML, which cannot be edited from the interface at all, or a live
 * demo on a web page.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getLovelacePanel(): any {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const ll: any = currentLovelace();
  // A live demo's dashboard has a saveConfig that does nothing, so it counts as unsaveable.
  return typeof ll?.saveConfig === 'function' && !ll.embedded ? ll : null;
}

/**
 * Puts text on the clipboard. Home Assistant is usually reached over plain http on a
 * local address, which is not a secure context, so navigator.clipboard is not there at
 * all for most people. The old selection-based way still works everywhere.
 */
export async function copyText(text: string): Promise<boolean> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission refused or not allowed here; fall through to the old way.
    }
  }

  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.cssText = 'position:fixed;top:-1000px;opacity:0;';
  document.body.appendChild(area);
  area.select();
  let copied = false;
  try {
    copied = document.execCommand('copy');
  } catch {
    copied = false;
  }
  area.remove();
  return copied;
}
