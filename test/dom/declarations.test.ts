/*
 * The Variables table in a page: a row stays the same row while its name is typed, so the box
 * keeps the focus, and a name on its way past another variable's is left as typed.
 */
import { describe, it, expect, settle, until } from './runner';
import { stubHass } from './stubs';

/* eslint-disable @typescript-eslint/no-explicit-any */

async function table(variables: unknown): Promise<any> {
  const el = document.createElement('decluttering-declarations-editor') as any;
  el.hass = stubHass();
  el.variables = variables;
  // As the template editor does: what comes out goes back in.
  el.addEventListener('value-changed', (ev: CustomEvent) => {
    el.variables = ev.detail.value;
  });
  document.body.appendChild(el);
  await until(() => !!el.shadowRoot?.querySelector('.rows'), 3000, 'the table');
  return el;
}

const forms = (el: any): any[] => [...el.shadowRoot.querySelectorAll('.row ha-form')];

// One keystroke's worth: the form hands back every field, with the name as it now reads.
async function type(form: any, name: string): Promise<void> {
  form.dispatchEvent(new CustomEvent('value-changed', { detail: { value: { ...form.data, name } } }));
  await settle();
}

const leave = async (form: any): Promise<void> => {
  form.dispatchEvent(new FocusEvent('focusout', { bubbles: true, composed: true }));
  await settle();
};

describe('typing a variable name', () => {
  for (const [shape, variables] of [
    ['list', [{ name: 'entity' }, { name: 'variable', type: 'text' }]],
    ['mapping', { entity: null, variable: { type: 'text' } }],
  ] as const) {
    it(`keeps the row it is typed in (${shape})`, async () => {
      const el = await table(variables);
      const form = forms(el)[1];
      for (const name of ['c', 'co', 'col', 'colour']) {
        await type(form, name);
        expect(forms(el)[1] === form && form.isConnected, `the same box after ${name}`).to.equal(true);
        expect(form.data.name).to.equal(name);
      }
    });
  }

  it('goes past a name another variable has', async () => {
    const el = await table([{ name: 'name' }, { name: 'variable' }]);
    const form = forms(el)[1];
    for (const name of ['n', 'na', 'nam', 'name', 'name_', 'name_color']) {
      await type(form, name);
      expect(form.data.name, 'the box').to.equal(name);
    }
    expect(forms(el)[1] === form, 'the same box').to.equal(true);
    expect(el.variables).to.deep.equal([{ name: 'name' }, { name: 'name_color' }]);
  });

  it('numbers a taken name once the box is left', async () => {
    const el = await table([{ name: 'name' }, { name: 'variable' }]);
    const form = forms(el)[1];
    await type(form, 'nam');
    await type(form, 'name');
    expect(el.variables[1].name, 'two never share a name').to.equal('nam');
    await leave(form);
    expect(el.variables).to.deep.equal([{ name: 'name' }, { name: 'name_2' }]);
    expect(form.data.name).to.equal('name_2');
  });

  it('a new variable beside a renamed one gets a row of its own', async () => {
    const el = await table([{ name: 'variable' }]);
    const form = forms(el)[0];
    await type(form, 'colour');
    el._add();
    await settle();
    expect(forms(el).map((each) => each.data.name)).to.deep.equal(['colour', 'variable']);
    expect(forms(el)[0] === form).to.equal(true);
    const added = forms(el)[1];
    await type(added, 'v');
    expect(forms(el)[1] === added).to.equal(true);
  });
});
