/*
 * A debug report with a table wider than the card (#618). A card in a slot that grows to fit
 * its content's narrowest width - a 1fr grid track, or a flex item, the way layout and stack
 * cards hold their cards - took the width of the report's widest table, so the slot ran past
 * the column, was cut off there, and the table's own scroll box never had anything to
 * scroll. The report must keep to the width it is given and scroll its tables instead.
 */
import { describe, it, expect, settle, until } from './runner';
import { stubHass, stubLovelace } from './stubs';

/* eslint-disable @typescript-eslint/no-explicit-any */

// One word, so no line can break in it: an entity id or a long value.
const LONG = 'sensor.sim_' + 'really_long_entity_name_'.repeat(20) + 'end';

/*
 * Home Assistant's Markdown element, as far as the report needs it: its content in a shadow
 * root, each table in a div of its own that scrolls (`div:has(> table)`), as HA renders it.
 * Defined here, in the last suite, so the suites before it keep the source fallback.
 */
function defineMarkdown(): void {
  if (customElements.get('ha-markdown')) return;
  customElements.define(
    'ha-markdown',
    class extends HTMLElement {
      private _content = '';
      set content(value: string) {
        this._content = value;
        this._render();
      }
      get content(): string {
        return this._content;
      }
      connectedCallback(): void {
        this._render();
      }
      private _render(): void {
        const root = this.shadowRoot ?? this.attachShadow({ mode: 'open' });
        root.innerHTML =
          '<style>:host { display: block; } div:has(> table) { overflow: auto; }' +
          ' td { border: 1px solid; padding: 0.25em 0.5em; }</style>' +
          '<div><table><tbody><tr><td>Variable</td><td class="value"></td></tr></tbody></table></div>';
        (root.querySelector('.value') as HTMLElement).textContent = LONG;
      }
    },
  );
}

// A slot that grows to fit its content's narrowest width, inside a column of `width` px.
function slot(width: number, kind: 'grid' | 'flex'): { column: HTMLElement; slot: HTMLElement } {
  const column = document.createElement('div');
  column.style.cssText = `width: ${width}px; overflow: hidden;`;
  const inner = document.createElement('div');
  inner.style.cssText = kind === 'grid' ? 'display: grid; grid-template-columns: 1fr;' : 'display: flex;';
  column.appendChild(inner);
  document.body.appendChild(column);
  return { column, slot: inner };
}

async function reportIn(
  width: number,
  kind: 'grid' | 'flex',
  view: 'formatted' | 'tree',
  variables: Record<string, string>[] = [{ x: LONG }, { y: 'short' }],
): Promise<{ el: any; column: HTMLElement; report: HTMLElement }> {
  stubLovelace({
    decluttering_templates: { t: { card: { type: 'markdown', content: 'x [[y]]', title: '[[x]]' } } },
    views: [{ cards: [] }],
  });
  const { column, slot: holder } = slot(width, kind);
  const el = document.createElement('decluttering-card-plus') as any;
  el.setConfig({ template: 't', debug: 'report', variables });
  el.hass = stubHass();
  // A flex item grows into the row, as a stack card's cards do, and keeps min-width: auto.
  if (kind === 'flex') el.style.flex = '1 1 0';
  holder.appendChild(el);
  await until(() => !!el._reportText, 3000, 'the report');
  el._reportView = view;
  await until(
    () => !!el.shadowRoot.querySelector(view === 'tree' ? 'ha-card.report .tree' : 'ha-card.report .formatted'),
    3000,
    `the ${view} view`,
  );
  const report = el.shadowRoot.querySelector('ha-card.report') as HTMLElement;
  report.querySelectorAll('details').forEach((each) => ((each as HTMLDetailsElement).open = true));
  await settle(3);
  return { el, column, report };
}

const right = (element: Element): number => Math.round(element.getBoundingClientRect().right);

describe('a wide debug report keeps to its column (#618)', () => {
  it('the formatted view stays inside a column that grows to fit its content, and its table scrolls', async () => {
    defineMarkdown();
    for (const kind of ['grid', 'flex'] as const) {
      const { el, column, report } = await reportIn(360, kind, 'formatted');
      const formatted = report.querySelector('.formatted') as HTMLElement;
      expect(right(report), `${kind}: the report's right edge`).to.be.at.most(right(column));
      expect(right(formatted), `${kind}: the formatted box's right edge`).to.be.at.most(right(report));
      const table = formatted.shadowRoot!.querySelector('div') as HTMLElement;
      expect(table.scrollWidth, `${kind}: the table's own box scrolls`).to.be.above(table.clientWidth);
      column.remove();
      el.remove();
    }
  });

  it('the tree view stays inside a narrow column, and a table too wide for it scrolls in its own box', async () => {
    for (const kind of ['grid', 'flex'] as const) {
      const { el, column, report } = await reportIn(170, kind, 'tree');
      expect(right(report), `${kind}: the report's right edge`).to.be.at.most(right(column));
      const wraps = [...report.querySelectorAll('.tree .table-wrap')] as HTMLElement[];
      expect(wraps.length, `${kind}: tables in the tree`).to.be.above(0);
      for (const wrap of wraps) expect(right(wrap), `${kind}: a table box's right edge`).to.be.at.most(right(report));
      const wide = wraps.find((wrap) => wrap.scrollWidth > wrap.clientWidth);
      expect(wide, `${kind}: a table wider than its box scrolls in it`).to.not.equal(undefined);
      // Focused, as its tabindex lets a keyboard do, the arrow keys move it: it is a scroll box.
      expect(wide!.tabIndex, `${kind}: the table box takes focus`).to.equal(0);
      expect(getComputedStyle(wide!).overflowX, `${kind}: the table box scrolls sideways`).to.equal('auto');
      column.remove();
      el.remove();
    }
  });

  it('a table of several columns with ordinary long values scrolls rather than squeezing its cells (#662)', async () => {
    const values = [
      { x: 'sensor.sim_living_room_temperature' },
      { y: 'The living room, by the window' },
      { z: '[[x|object_id|title]]' },
    ];
    const { el, column, report } = await reportIn(360, 'grid', 'tree', values);
    const wraps = [...report.querySelectorAll('.tree .table-wrap')] as HTMLElement[];
    const wide = wraps.find((wrap) => wrap.querySelectorAll('th').length >= 4) as HTMLElement;
    expect(!!wide, 'a table of several columns').to.equal(true);
    expect(wide.scrollWidth, 'it scrolls in its box').to.be.above(wide.clientWidth);
    expect(right(wide), "the box's right edge").to.be.at.most(right(report));
    const narrowest = Math.min(...[...wide.querySelectorAll('td')].map((cell) => cell.getBoundingClientRect().width));
    expect(narrowest, 'no cell is squeezed to a few letters').to.be.above(60);
    column.remove();
    el.remove();
  });

  it('a report that fits needs no scroll box anywhere', async () => {
    const { el, column, report } = await reportIn(1200, 'grid', 'tree');
    const wraps = [...report.querySelectorAll('.tree .table-wrap')] as HTMLElement[];
    for (const wrap of wraps)
      expect(wrap.scrollWidth, 'a table that fits does not scroll').to.be.at.most(wrap.clientWidth);
    expect(report.scrollWidth, 'nor does the report').to.be.at.most(report.clientWidth);
    column.remove();
    el.remove();
  });
});
