/*
 * A card showing its debug report, on a busy Home Assistant (#555): a state change is a
 * render, and that render must not build Try a placeholder's answer again or write the
 * report out again. Nothing in either depends on the state that changed.
 */
import { describe, it, expect, settle, until } from './runner';
import { stubHass, stubLovelace } from './stubs';
import { newTrace } from '../../src/trace';
import deepReplace from '../../src/deep-replace';
import '../../src/report-try-box';

/* eslint-disable @typescript-eslint/no-explicit-any */

function reportsWith(evaluate: (content: unknown, onMissing: any) => unknown, value = '1'): any[] {
  return [
    {
      label: '"t"',
      chain: [],
      ms: 1,
      sections: [
        {
          variables: [{ variable: 'x', value, from: 'card' }],
          trace: newTrace(),
          built: {},
          evaluate: (content: unknown, onMissing: any) => evaluate(content, onMissing),
        },
      ],
    },
  ];
}

const ticking = (n: number): any => stubHass({ 'sensor.tick': String(n) });

function panel(box: any): HTMLElement {
  return box.shadowRoot.querySelector('ha-expansion-panel');
}

function toggle(box: any, expanded: boolean): void {
  const target = panel(box) as any;
  target.expanded = expanded;
  target.dispatchEvent(new CustomEvent('expanded-changed', { detail: { expanded }, bubbles: true, composed: true }));
}

describe('a report on a busy Home Assistant (#555)', () => {
  it('Try a placeholder builds nothing while it is closed or only the state changed', async () => {
    let calls = 0;
    let value = 'first';
    const evaluate = (content: unknown, onMissing: any): unknown => {
      calls += 1;
      return deepReplace([{ x: value }], {}, content, undefined, undefined, true, onMissing);
    };
    const box = document.createElement('decluttering-report-try') as any;
    box.reports = reportsWith(evaluate);
    box.hass = ticking(0);
    document.body.appendChild(box);
    await settle(3);
    for (let n = 1; n <= 4; n++) {
      box.hass = ticking(n);
      await settle(2);
    }
    expect(calls, 'closed: no build').to.equal(0);

    toggle(box, true);
    await until(() => calls > 0, 2000, 'a build on opening');
    await settle(2);
    const once = calls;
    expect(box.shadowRoot.textContent).to.include('first');
    for (let n = 5; n <= 8; n++) {
      box.hass = ticking(n);
      await settle(2);
    }
    expect(calls, 'open: the state changing builds nothing').to.equal(once);

    box._expression = 'is [[x]]';
    await settle(3);
    expect(calls, 'another placeholder builds once').to.equal(once * 2);

    toggle(box, false);
    await settle(2);
    box.hass = ticking(9);
    await settle(2);
    expect(calls, 'closing builds nothing').to.equal(once * 2);
    toggle(box, true);
    await settle(3);
    expect(calls, 'opening again builds once').to.equal(once * 3);

    // A rebuild hands over a new report: its values are the ones shown.
    value = 'rebuilt';
    box.reports = reportsWith(evaluate, 'rebuilt');
    await settle(3);
    expect(calls, 'a new report builds once').to.equal(once * 4);
    expect(box.shadowRoot.textContent).to.include('is rebuilt');
    box.remove();
  });

  it('the report tree is not written out again when only the state changed', async () => {
    stubLovelace({
      decluttering_templates: { t: { card: { type: 'markdown', content: 'x [[x]]' } } },
      views: [{ cards: [] }],
    });
    const el = document.createElement('decluttering-card-plus') as any;
    el.setConfig({ template: 't', debug: 'report', variables: [{ x: 'one' }] });
    el.hass = ticking(0);
    document.body.appendChild(el);
    await until(() => !!el._reportText, 3000, 'the report');
    el._reportView = 'tree';
    await until(() => !!el.shadowRoot.querySelector('ha-card.report .tree'), 3000, 'the tree');
    const original = el._renderTree;
    let trees = 0;
    el._renderTree = function (...args: unknown[]) {
      trees += 1;
      return original.apply(this, args);
    };
    for (let n = 1; n <= 4; n++) {
      el.hass = ticking(n);
      await settle(2);
    }
    expect(trees, 'no tree written for a state change').to.equal(0);
    el._reportQuery = 'x';
    await settle(2);
    expect(trees, 'a search writes it again').to.equal(1);
    el.remove();
  });
});
