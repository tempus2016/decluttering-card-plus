/*
 * The placeholder boxes (#667): the debug report's look-up box and the template editor's tool.
 * Brackets may be left out, what was typed stays in the report's list, and the report's build
 * picker is an indented list.
 */
import { describe, it, expect, settle, until } from './runner';
import { stubHass } from './stubs';
import { newTrace } from '../../src/trace';
import deepReplace from '../../src/deep-replace';
import '../../src/report-try-box';
import '../../src/template-editor/placeholder-tool';

/* eslint-disable @typescript-eslint/no-explicit-any */

const section = (label: string, variables: Record<string, unknown>[]): any => ({
  label,
  variables: variables.flatMap((each) =>
    Object.entries(each).map(([variable, value]) => ({ variable, value, from: 'card' })),
  ),
  trace: newTrace(),
  built: {},
  evaluate: (content: unknown, onMissing: any) =>
    deepReplace(variables as any, {} as any, content, undefined, undefined, true, onMissing),
});

const reportsOf = (name: string): any[] => [
  {
    label: `"${name}"`,
    chain: [],
    ms: 1,
    sections: [
      section('Copy 1 of 2', [{ x: 'one' }, { y: 'why' }]),
      section('Copy 2 of 2', [{ x: 'two' }, { z: 'zed' }]),
    ],
  },
];

async function open(name: string): Promise<any> {
  const box = document.createElement('decluttering-report-try') as any;
  box.reports = reportsOf(name);
  box.hass = stubHass();
  document.body.appendChild(box);
  await settle(2);
  const panel = box.shadowRoot.querySelector('ha-expansion-panel');
  panel.expanded = true;
  panel.dispatchEvent(new CustomEvent('expanded-changed', { detail: { expanded: true } }));
  await settle(2);
  return box;
}

const form = (box: any): any => box.shadowRoot.querySelector('ha-form');

async function pick(box: any, change: Record<string, string>): Promise<void> {
  form(box).dispatchEvent(
    new CustomEvent('value-changed', { detail: { value: { ...form(box).data, ...change } }, bubbles: true }),
  );
  await settle(2);
}

const options = (box: any, field: string): { value: string; label: string }[] =>
  form(box).schema.find((each: any) => each.name === field).selector.select.options;
const offered = (box: any): string[] => options(box, 'placeholder').map((each) => each.value);

async function chip(box: any, step: string): Promise<void> {
  const chips = [...box.shadowRoot.querySelectorAll('.chip')] as HTMLElement[];
  chips.find((each) => each.textContent?.trim() === step)!.click();
  await settle(2);
}

describe("the report's placeholder box (#667)", () => {
  it('says it looks a placeholder up', async () => {
    const box = await open('titled');
    expect(box.shadowRoot.querySelector('[slot="header"]').textContent).to.equal('Look up a placeholder');
  });

  it('takes a name without its brackets, and a step after it', async () => {
    const box = await open('bare');
    await pick(box, { placeholder: 'x' });
    expect(form(box).data.placeholder).to.equal('[[x]]');
    expect(box.shadowRoot.querySelector('table').textContent).to.include('one');
    await chip(box, 'upper');
    expect(form(box).data.placeholder).to.equal('[[x|upper]]');
    expect(box.shadowRoot.querySelector('table').textContent).to.include('ONE');
  });

  it('keeps what was typed in the list', async () => {
    const box = await open('kept');
    await pick(box, { placeholder: 'x|title' });
    expect(offered(box)).to.deep.equal(['[[x|title]]', '[[x]]', '[[y]]']);
    await pick(box, { placeholder: '[[y]]' });
    expect(offered(box), 'after picking another, and the offered one not twice').to.deep.equal([
      '[[x|title]]',
      '[[x]]',
      '[[y]]',
    ]);
    // Built up with chips: only where it ended is kept, once it is left.
    await chip(box, 'upper');
    await chip(box, 'slug');
    expect(offered(box), 'no entry for a chip').to.have.length(3);
    await pick(box, { placeholder: 'x' });
    expect(offered(box)).to.deep.equal(['[[y|upper|slug]]', '[[x|title]]', '[[x]]', '[[y]]']);

    const second = options(box, 'scope')[1].value;
    await pick(box, { scope: second });
    expect(form(box).data).to.deep.equal({ scope: second, placeholder: '[[x]]' });
    expect(offered(box), 'in another build').to.deep.equal(['[[y|upper|slug]]', '[[x|title]]', '[[x]]', '[[z]]']);

    box.remove();
    const again = await open('kept');
    expect(offered(again), 'in a new box for the same card').to.deep.equal([
      '[[y|upper|slug]]',
      '[[x|title]]',
      '[[x]]',
      '[[y]]',
    ]);
    const other = await open('another');
    expect(offered(other), 'and not in another card').to.deep.equal(['[[x]]', '[[y]]']);
  });

  it('remembers ten at most, the newest first', async () => {
    const box = await open('many');
    for (let n = 1; n <= 12; n++) await pick(box, { placeholder: `x|add:${n}` });
    const newest = [12, 11, 10, 9, 8, 7, 6, 5, 4, 3].map((n) => `[[x|add:${n}]]`);
    expect(offered(box)).to.deep.equal([...newest, '[[x]]', '[[y]]']);
  });

  it('keeps the build chosen through a rebuild, and shows its full path', async () => {
    const box = await open('paths');
    const path = (): string => box.shadowRoot.querySelector('.path').textContent.trim();
    expect(path()).to.equal('"paths" › Copy 1 of 2');
    await pick(box, { scope: options(box, 'scope')[1].value });
    expect(path()).to.equal('"paths" › Copy 2 of 2');
    box.reports = reportsOf('paths');
    await settle(2);
    expect(path(), 'after a rebuild').to.equal('"paths" › Copy 2 of 2');
    const fewer = reportsOf('paths');
    fewer[0].sections.pop();
    box.reports = fewer;
    await settle(2);
    expect(path(), 'the first when the build is gone').to.equal('"paths" › Copy 1 of 2');
  });

  it('works the picker out once, not for a state change', async () => {
    const box = await open('idle');
    const before = options(box, 'scope');
    box.hass = stubHass({ 'sensor.tick': '1' });
    await settle(2);
    expect(options(box, 'scope')).to.equal(before);
  });
});

describe("the template editor's placeholder tool (#667)", () => {
  it('keeps the whole of a name typed without its brackets when a step is added', async () => {
    const tool = document.createElement('decluttering-placeholder-tool') as any;
    tool.config = { template: 't', default: [{ camera: 'porch' }], card: { type: 'markdown', content: '[[camera]]' } };
    tool.hass = stubHass();
    document.body.appendChild(tool);
    await settle(2);
    expect(tool.shadowRoot.querySelector('[slot="header"]').textContent).to.include('Try a placeholder');
    await pick(tool, { placeholder: 'camera' });
    expect(form(tool).data.placeholder).to.equal('[[camera]]');
    await chip(tool, 'upper');
    expect(form(tool).data.placeholder).to.equal('[[camera|upper]]');
    expect(tool.shadowRoot.querySelector('table').textContent).to.include('PORCH');
  });

  it('shows what was picked before it works the value out in a slow card (#646)', async () => {
    const box = await open('slow');
    const table = (): any => box.shadowRoot.querySelector('table');
    box.reports[0].ms = 2000;
    form(box).dispatchEvent(
      new CustomEvent('value-changed', { detail: { value: { ...form(box).data, placeholder: '[[y]]' } } }),
    );
    await box.updateComplete;
    expect(form(box).data.placeholder, 'the choice is on show').to.equal('[[y]]');
    expect(table(), 'its value is not yet').to.equal(null);
    expect(box.shadowRoot.querySelector('.looking').textContent).to.equal('Updating…');
    await until(() => !!table(), 2000, 'the value');
    expect(table().textContent).to.include('why');
    expect(box.shadowRoot.querySelector('.looking')).to.equal(null);
    // Taken off the page part way, it does not come back stuck.
    form(box).dispatchEvent(
      new CustomEvent('value-changed', { detail: { value: { ...form(box).data, placeholder: '[[x]]' } } }),
    );
    box.remove();
    document.body.appendChild(box);
    await until(() => !!table() && table().textContent.includes('one'), 2000, 'the value after a move');
  });
});
