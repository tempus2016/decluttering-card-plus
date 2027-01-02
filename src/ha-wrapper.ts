/*
 * The hui-card or hui-badge an element was put in. Up to Home Assistant 2026.12 that is its
 * parent; from 2027.1 the wrapper holds what it built in a ha-skeleton-overlay, which draws
 * the loading state, so the parent is that and the wrapper is one further up (#690).
 */
const OVERLAY_TAG = 'ha-skeleton-overlay';

export function wrapperOf(element: Element): Element | null {
  const parent = element.parentElement;
  return parent?.localName === OVERLAY_TAG ? parent.parentElement : parent;
}
