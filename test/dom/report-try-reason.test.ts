/*
 * Try a placeholder in the debug report (#662): the step that refused is the red one and says
 * why, an item template's name is not a mistake, and what led there is in a table under it.
 */
import { describe, it, expect, settle, until } from './runner';
import { stubHass } from './stubs';
import { newTrace, SectionEvaluate } from '../../src/trace';
import deepReplace from '../../src/deep-replace';
import '../../src/report-try-box';

/* eslint-disable @typescript-eslint/no-explicit-any */

const REASON = 'is a list, not a mapping; use repeat:';

async function box(template: any, expression: string): Promise<any> {
  const itemTemplates: any = {
    wrap: { item: '[[x]]' },
    own: { default: [{ y: 'done' }], item: '[[y]]' },
  };
  const evaluate: SectionEvaluate = (content, onMissing, _values, trace) =>
    deepReplace([], template, content, 't', undefined, true, onMissing, 0, trace, undefined, false, { itemTemplates });
  const el = document.createElement('decluttering-report-try') as any;
  el.reports = [
    {
      label: '"t"',
      chain: [],
      ms: 1,
      sections: [
        {
          variables: [{ variable: 'picks', value: ['a', 'b'], from: 'declared' }],
          trace: newTrace(),
          built: {},
          evaluate,
        },
      ],
    },
  ];
  el.hass = stubHass();
  el._expression = expression;
  document.body.appendChild(el);
  await settle(3);
  const panel = el.shadowRoot.querySelector('ha-expansion-panel');
  panel.dispatchEvent(new CustomEvent('expanded-changed', { detail: { expanded: true } }));
  await until(() => !!el.shadowRoot.querySelector('table'), 2000, 'the result');
  return el;
}

const cells = (row: Element): string[] =>
  [...row.querySelectorAll('td')].map((cell) => (cell.textContent ?? '').replace(/\s+/g, ' ').trim());

describe('Try a placeholder says why it was refused (#662)', () => {
  it('the with: row is red with its reason, and the item template in front of it is not', async () => {
    const el = await box({ variables: [{ name: 'picks', default: ['a', 'b'] }] }, '[[wrap|with:picks]]');
    const [steps, followed] = [...el.shadowRoot.querySelectorAll('table')] as HTMLElement[];
    const rows = [...steps.querySelectorAll('tbody tr')];
    expect(rows.map((row) => row.classList.contains('bad'))).to.deep.equal([false, true, true]);
    expect(cells(rows[0])[2]).to.equal('item template');
    expect(cells(rows[1])[2]).to.include(`refused picks ${REASON}picks`);
    expect(cells(rows[2])[2]).to.include(`left as written picks ${REASON}picks`);
    expect(el.shadowRoot.querySelector('.followed').textContent).to.equal('How it got there');
    const names = [...followed.querySelectorAll('tbody tr')].map((row) => cells(row)[0]);
    expect(names).to.include('picks');
    el.remove();
  });

  it('no row is red when the fill worked, with a default only the fill reads', async () => {
    const el = await box({}, '[[own|with]]');
    const rows = [...el.shadowRoot.querySelector('table').querySelectorAll('tbody tr')] as HTMLElement[];
    expect(rows.map((row) => row.classList.contains('bad'))).to.deep.equal([false, false, false]);
    expect(cells(rows[2])[1]).to.equal('done');
    el.remove();
  });

  it('a variable with a clean: that was refused shows the way there', async () => {
    const template = { variables: [{ name: 'picks', default: ['a', 'b'], clean: '[[wrap|with:__this__]]' }] };
    const el = await box(template, '[[picks]]');
    const [steps, followed] = [...el.shadowRoot.querySelectorAll('table')] as HTMLElement[];
    expect(cells(steps.querySelector('tbody tr')!)[2]).to.include(`__this__ ${REASON}__this__`);
    const rows = [...followed.querySelectorAll('tbody tr')].map(cells);
    expect(rows[0].slice(0, 2)).to.deep.equal(['[[picks]]', '[[wrap|with:__this__]]']);
    expect(rows[rows.length - 1].slice(0, 2)).to.deep.equal(['__this__', '- a - b']);
    el.remove();
  });

  it('a long value stays inside the table', async () => {
    const long = 'really_long_entity_name_'.repeat(20);
    const el = await box({ default: [{ a: `[[b]]` }, { b: long }] }, '[[a]]');
    el.style.cssText = 'display: block; width: 360px;';
    await settle(2);
    const table = el.shadowRoot.querySelector('table.followed-in') as HTMLElement;
    expect(table.scrollWidth, 'no wider than its column').to.be.at.most(360);
    el.remove();
  });
});
