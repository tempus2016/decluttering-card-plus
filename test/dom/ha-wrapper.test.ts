/*
 * #690: from Home Assistant 2027.1 a hui-card or hui-badge holds what it built in a
 * ha-skeleton-overlay, so the wrapper is no longer the parent. Each is checked both ways
 * round, as 2026.12 and before put the element straight in the wrapper.
 */
import { describe, it, expect, until } from './runner';
import { stubHass, stubLovelace } from './stubs';

/* eslint-disable @typescript-eslint/no-explicit-any */

const inner = (element: any): any => element.shadowRoot?.querySelector('hui-card, hui-badge');
const GROUP = { group: { cards: [{ type: 'entity', entity: 'sun.sun' }] } };

/** A hui-badge on the page, and the element inside it that holds the badge. */
function badgeWrapper(overlay: boolean): { wrapper: any; holder: HTMLElement } {
  const wrapper = document.createElement('hui-badge') as any;
  document.body.appendChild(wrapper);
  if (!overlay) return { wrapper, holder: wrapper };
  const holder = document.createElement('ha-skeleton-overlay');
  wrapper.appendChild(holder);
  return { wrapper, holder };
}

for (const overlay of [false, true]) {
  describe(overlay ? 'in a hui-badge with a skeleton overlay (#690)' : 'straight in a hui-badge', () => {
    it('a group template is built as badges', async () => {
      stubLovelace({ decluttering_templates: { g: GROUP }, views: [{ cards: [] }] });
      const el = document.createElement('decluttering-card-plus') as any;
      el.setConfig({ type: 'custom:decluttering-card-plus', template: 'g' });
      el.hass = stubHass({ 'sun.sun': 'above_horizon' });
      badgeWrapper(overlay).holder.appendChild(el);
      await until(() => inner(el)?.localName === 'hui-badge', 3000, 'the group as a badge');
      expect(inner(el).config.badges).to.equal(true);
    });

    it('a group reads edit mode off the hui-badge', async () => {
      const group = document.createElement('decluttering-card-plus-group') as any;
      group.setConfig({ ...GROUP.group, badges: true });
      group.hass = stubHass({ 'sun.sun': 'above_horizon' });
      const { wrapper, holder } = badgeWrapper(overlay);
      wrapper.preview = true;
      holder.appendChild(group);
      await until(() => inner(group)?.preview === true, 3000, 'edit mode on the badge in the group');
    });

    it('a badge template reads edit mode off the hui-badge', async () => {
      const badge = { type: 'entity', entity: 'sun.sun' };
      stubLovelace({ decluttering_templates: { b: { badge } }, views: [{ cards: [] }] });
      const el = document.createElement('decluttering-card-plus') as any;
      el.setConfig({ type: 'custom:decluttering-card-plus', template: 'b' });
      el.hass = stubHass({ 'sun.sun': 'above_horizon' });
      const { wrapper, holder } = badgeWrapper(overlay);
      wrapper.preview = true;
      holder.appendChild(el);
      await until(() => inner(el)?.preview === true, 3000, 'edit mode on the badge');
    });
  });
}
