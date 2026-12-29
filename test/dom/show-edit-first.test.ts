/*
 * #646: with a big template an edit took seconds to work out, and the field that was changed
 * did not move until it had been - so the click looked lost and was made again. An editor
 * that has been slow now draws the change first, and works the rest out a moment later.
 */
import { describe, it, expect, settle, until } from './runner';
import { stubHass, stubLovelace } from './stubs';

/* eslint-disable @typescript-eslint/no-explicit-any */

describe('a slow editor shows an edit first (#646)', () => {
  const template = {
    variables: [
      { name: 'room', selector: { text: {} }, default: 'kitchen' },
      { name: 'title', selector: { text: {} }, default: '[[room]] lights' },
      { name: 'mood', selector: { text: {} }, preview_on: 'leave', default: 'plain' },
      { name: 'follows', selector: { text: {} }, default: '[[mood]]' },
      { name: 'held', selector: { text: {} }, preview_on: 'leave' },
    ],
    card: { type: 'markdown', content: '[[title]] [[held?]]' },
  };
  const mount = async (variables: unknown[] = []): Promise<any> => {
    const lovelace = stubLovelace({ decluttering_templates: { big: template }, views: [{ cards: [] }] });
    const editor = document.createElement('decluttering-card-plus-editor') as any;
    editor.hass = stubHass();
    editor.lovelace = lovelace.config;
    editor.setConfig({ type: 'custom:decluttering-card-plus', template: 'big', variables });
    document.body.appendChild(editor);
    await until(() => !!formWith(editor, 'variable:room'), 3000, 'the form');
    await settle(4);
    return editor;
  };
  const formWith = (editor: any, name: string): any =>
    [...(editor.shadowRoot?.querySelectorAll('ha-form') ?? [])].find((form: any) =>
      (form.schema ?? []).some((entry: any) => entry?.name === name),
    );
  const change = (editor: any, name: string, value: unknown): void => {
    const form = formWith(editor, name);
    form.dispatchEvent(
      new CustomEvent('value-changed', {
        detail: { value: { ...form.data, [name]: value } },
        bubbles: true,
        composed: true,
      }),
    );
  };
  const listen = (editor: any): any[] => {
    const sent: any[] = [];
    editor.addEventListener('config-changed', (ev: CustomEvent) => sent.push(ev.detail.config));
    return sent;
  };
  const updating = (editor: any): boolean => !!editor.shadowRoot.querySelector('.settling span');

  it('draws the new value before working out what follows from it, then sends it once', async () => {
    const editor = await mount();
    try {
      const sent = listen(editor);
      editor._editMs = 500;
      change(editor, 'variable:room', 'hall');
      await editor.updateComplete;
      const data = (): any => formWith(editor, 'variable:room').data;
      expect(data()['variable:room'], 'the field that was changed').to.equal('hall');
      expect(data()['variable:title'], 'what follows from it is still to come').to.equal('kitchen lights');
      expect(updating(editor), 'and the editor says so').to.equal(true);
      expect(sent.length, 'nothing sent yet').to.equal(0);
      await until(() => sent.length === 1, 2000, 'the edit sent');
      await settle(4);
      expect(sent[0].variables).to.deep.equal([{ room: 'hall' }]);
      expect(data()['variable:title'], 'worked out by itself').to.equal('hall lights');
      expect(updating(editor)).to.equal(false);
    } finally {
      editor.remove();
    }
  });

  it('a second edit made meanwhile keeps the first, writes no default, and both go in one change', async () => {
    const editor = await mount();
    try {
      const sent = listen(editor);
      editor._editMs = 500;
      change(editor, 'variable:room', 'hall');
      await editor.updateComplete;
      editor._editMs = 500;
      change(editor, 'variable:held', 'x');
      await editor.updateComplete;
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      expect(sent.length, 'sent by the press outside').to.equal(1);
      expect(sent[0].variables).to.deep.equal([{ room: 'hall' }, { held: 'x' }]);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(sent.length, 'and only once').to.equal(1);
    } finally {
      editor.remove();
    }
  });

  it('a button outside pressed with the keyboard sends the edit first', async () => {
    const editor = await mount();
    try {
      const sent = listen(editor);
      editor._editMs = 500;
      change(editor, 'variable:room', 'hall');
      document.body.click();
      expect(sent.length).to.equal(1);
    } finally {
      editor.remove();
    }
  });

  it('a field just reset keeps what it showed until its default is worked out', async () => {
    const editor = await mount([{ title: 'mine' }]);
    try {
      const sent = listen(editor);
      editor._editMs = 500;
      editor._resetVariable('title');
      await editor.updateComplete;
      const data = (): any => formWith(editor, 'variable:title').data;
      expect(data()['variable:title']).to.equal('mine');
      await until(() => sent.length === 1, 2000, 'the reset sent');
      await settle(4);
      expect(data()['variable:title']).to.equal('kitchen lights');
      expect(sent[0].variables ?? []).to.deep.equal([]);
    } finally {
      editor.remove();
    }
  });

  it('a field that waits to be left is shown first too, and the rest worked out before it is sent', async () => {
    const editor = await mount();
    try {
      const sent = listen(editor);
      const data = (): any => formWith(editor, 'variable:title').data;
      editor._editMs = 500;
      change(editor, 'variable:mood', 'calm');
      await editor.updateComplete;
      expect(data()['variable:mood']).to.equal('calm');
      expect(data()['variable:follows'], 'still to come').to.equal('plain');
      await until(() => data()['variable:follows'] === 'calm', 2000, 'the default that follows it');
      expect(updating(editor)).to.equal(false);
      expect(sent.length, 'still held for its field').to.equal(0);
      document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, composed: true }));
      expect(sent.length).to.equal(1);
      expect(sent[0].variables).to.deep.equal([{ mood: 'calm' }]);
    } finally {
      editor.remove();
    }
  });

  it('an editor that keeps up sends each edit straight away', async () => {
    const editor = await mount();
    try {
      const sent = listen(editor);
      editor._editMs = 5;
      change(editor, 'variable:room', 'hall');
      expect(sent.length).to.equal(1);
      await editor.updateComplete;
      expect(updating(editor)).to.equal(false);
    } finally {
      editor.remove();
    }
  });
});
