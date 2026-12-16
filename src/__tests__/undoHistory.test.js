/**
 * Undo/redo behaviour of the useFormats hook: what counts as a step, how
 * grouped (batched) edits behave, and how deep the history goes.
 */
import { describe, it, expect } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import { useFormats, HISTORY_LIMIT } from '../useFormats';

function setup() {
  const { result } = renderHook(() => useFormats());
  // Start from a known, empty first format regardless of defaults.
  act(() => result.current.replaceFormats([{ name: 'A', bindings: [], keyColors: {}, mouseBindings: [], hotasBindings: [] }]));
  return result;
}
const actions = r => r.current.bindings.map(b => b.action);

describe('undo history', () => {
  it('undoes and redoes a binding', () => {
    const r = setup();
    act(() => r.current.addOrUpdate('KeyA', [], 'one'));
    act(() => r.current.undo());
    expect(actions(r)).toEqual([]);
    act(() => r.current.redo());
    expect(actions(r)).toEqual(['one']);
  });

  it('goes back further than three steps', () => {
    const r = setup();
    for (let i = 0; i < 10; i++) act(() => r.current.addOrUpdate(`F${i + 1}`, [], `a${i}`));
    for (let i = 0; i < 10; i++) act(() => r.current.undo());
    expect(actions(r)).toEqual([]);
  });

  it(`keeps at most ${HISTORY_LIMIT} steps`, () => {
    const r = setup();
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) act(() => r.current.setKeyColor('KeyA', `#0000${String(i).padStart(2, '0')}`));
    for (let i = 0; i < HISTORY_LIMIT + 5; i++) act(() => r.current.undo());
    // The 5 oldest changes fell off the end, so we land on the 5th colour.
    expect(r.current.keyColors.KeyA).toBe('#000004');
  });

  it('does not spend a step on switching tabs', () => {
    const r = setup();
    act(() => r.current.addOrUpdate('KeyA', [], 'one'));
    act(() => r.current.addFormat());
    for (let i = 0; i < 6; i++) act(() => r.current.switchTo(i % 2));
    act(() => r.current.undo());   // undoes addFormat
    expect(r.current.formats).toHaveLength(1);
    act(() => r.current.undo());   // undoes the binding
    expect(actions(r)).toEqual([]);
  });

  it('does not spend a step on a change that changes nothing', () => {
    const r = setup();
    act(() => r.current.addOrUpdate('KeyA', [], 'one'));
    act(() => r.current.clearKeyColor('KeyZ'));   // KeyZ has no colour
    act(() => r.current.undo());
    expect(actions(r)).toEqual([]);
  });
});

describe('batched edits', () => {
  it('collapses many changes into one undo step', () => {
    const r = setup();
    act(() => r.current.beginBatch());
    for (const c of ['#111111', '#222222', '#333333']) act(() => r.current.setKeyColor('KeyA', c));
    act(() => { r.current.addOrUpdate('KeyA', [], 'one'); r.current.commitBatch(); });
    expect(r.current.keyColors.KeyA).toBe('#333333');
    act(() => r.current.undo());
    expect(r.current.keyColors.KeyA).toBeUndefined();
    expect(actions(r)).toEqual([]);
    act(() => r.current.redo());
    expect(r.current.keyColors.KeyA).toBe('#333333');
    expect(actions(r)).toEqual(['one']);
  });

  it('rollback restores the starting point and leaves no history', () => {
    const r = setup();
    act(() => r.current.addOrUpdate('KeyB', [], 'kept'));
    act(() => r.current.beginBatch());
    act(() => r.current.setKeyColor('ShiftLeft', '#111111'));
    act(() => r.current.setKeyColor('ShiftRight', '#111111'));
    act(() => r.current.rollbackBatch());
    expect(r.current.keyColors).toEqual({});
    act(() => r.current.undo());   // the step before the batch, not the batch
    expect(actions(r)).toEqual([]);
  });

  it('a batch with no changes leaves history untouched', () => {
    const r = setup();
    act(() => r.current.addOrUpdate('KeyA', [], 'one'));
    act(() => r.current.undo());
    act(() => { r.current.beginBatch(); r.current.commitBatch(); });
    act(() => r.current.redo());   // redo stack survived the empty batch
    expect(actions(r)).toEqual(['one']);
  });

  it('batch() groups mutations made in one call', () => {
    const r = setup();
    act(() => r.current.batch(() => {
      r.current.replaceFormats([{ name: 'B', bindings: [{ key: 'KeyQ', modifiers: ['ShiftRight'], action: 'q' }], keyColors: {}, mouseBindings: [], hotasBindings: [] }]);
      r.current.retagModifiers(false);
    }));
    expect(r.current.bindings[0].modifiers).toEqual(['Shift']);
    act(() => r.current.undo());
    expect(r.current.formats[0].name).toBe('A');
  });
});
