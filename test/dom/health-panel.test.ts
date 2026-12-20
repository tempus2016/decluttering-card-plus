/*
 * #617: the Dashboard health panel in the card editor. It is drawn again on every state
 * change Home Assistant sends, and used to walk the whole dashboard each time, which froze
 * the editor on a dashboard of many templates. Its tables also ran past the panel's right
 * edge when a template name or a warning held a long unbroken word.
 */
import { describe, it, expect, settle, until } from './runner';
import { stubHass, stubLovelace } from './stubs';
import { BUILD_LOG } from '../../src/trace';
import { warn } from '../../src/warnings';

/* eslint-disable @typescript-eslint/no-explicit-any */

// One word of 120 characters, so no line can break in it.
const LONG = 'sensor.sim_' + 'x'.repeat(109);

const dashboard = (): any => ({
  decluttering_templates: {
    base: { card: { type: 'markdown', content: '[[a]]' } },
    child: { extends: 'base', card: { type: 'markdown', content: '[[a]] [[b]]' } },
  },
  decluttering_template_defaults: { child: [{ b: 'two' }] },
  views: [
    {
      cards: [
        { type: 'custom:decluttering-card-plus', template: 'child' },
        { type: 'custom:decluttering-card-plus', template: 'nowhere' },
      ],
    },
  ],
});

async function panelIn(width: number): Promise<{ el: any; column: HTMLElement }> {
  const config = dashboard();
  stubLovelace(config);
  const column = document.createElement('div');
  column.style.cssText = `width: ${width}px;`;
  document.body.appendChild(column);
  const el = document.createElement('decluttering-card-plus-health') as any;
  el.hass = stubHass();
  el.lovelace = config;
  el.expanded = true;
  column.appendChild(el);
  // The borrowed names land (or fail to): the sweep then holds still.
  await until(() => !!el._borrowed?.names, 3000, 'the borrowed names');
  await settle(3);
  return { el, column };
}

const right = (element: Element): number => Math.round(element.getBoundingClientRect().right);

describe('Dashboard health panel (#617)', () => {
  it('a new hass alone does not sweep the dashboard again; a new dashboard config does', async () => {
    const { el, column } = await panelIn(400);
    const before = el._sweep.sweeps;
    expect(before, 'it swept').to.be.above(0);
    const text = el.shadowRoot.textContent;
    for (let i = 0; i < 5; i++) {
      el.hass = stubHass({ 'light.lamp': i % 2 ? 'on' : 'off' });
      await el.updateComplete;
    }
    expect(el._sweep.sweeps, 'sweeps after five state changes').to.equal(before);
    expect(el.shadowRoot.textContent, 'and it says the same').to.equal(text);
    el.lovelace = dashboard();
    await el.updateComplete;
    expect(el._sweep.sweeps, 'sweeps after a new dashboard config').to.be.above(before);
    column.remove();
  });

  it('its tables stay inside the panel at 400 px with a 120-character word in them', async () => {
    BUILD_LOG.add({ template: LONG, copies: 1, ms: 3, view: 'Main' });
    warn({ kind: 'other', message: `could not read ${LONG}`, card: LONG });
    const { el, column } = await panelIn(400);
    el.requestUpdate();
    await el.updateComplete;
    const tables = [...el.shadowRoot.querySelectorAll('table.stats')] as HTMLElement[];
    expect(tables.length, 'the statistics and said tables').to.equal(2);
    for (const table of tables) {
      const box = table.parentElement as HTMLElement;
      expect(box.className, `${table.className}: sits in a scroll box`).to.equal('table-wrap');
      expect(getComputedStyle(box).overflowX, `${table.className}: the box scrolls sideways`).to.equal('auto');
      expect(right(box), `${table.className}: the box's right edge`).to.be.at.most(right(el));
      // Whatever does not fit once the long word wraps scrolls in the box, never past the panel.
      if (table.scrollWidth > box.clientWidth) expect(box.scrollWidth).to.be.above(box.clientWidth);
    }
    // Three columns of words: once the long one wraps, the said table fits outright.
    const said = el.shadowRoot.querySelector('table.said') as HTMLElement;
    expect(right(said), "the said table's right edge").to.be.at.most(right(el));
    expect(right(el), "the panel's right edge").to.be.at.most(right(column));
    BUILD_LOG.clear();
    column.remove();
  });
});
