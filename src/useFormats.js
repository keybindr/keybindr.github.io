import { useState } from 'react';
import { DEFAULT_BINDINGS } from './defaultBindings';
import { bindingId } from './useBindings';
import { hotasBindingId } from './hotasConstants';

const FORMATS_KEY = 'keybindr_formats';
const ACTIVE_KEY  = 'keybindr_active_format';
const RECENT_KEY  = 'keybindr_recent_colors';

export const MAX_FORMATS = 5;

export const MOUSE_BUTTONS = ['Mouse1', 'Mouse2', 'Mouse3', 'Mouse4', 'Mouse5', 'WheelUp', 'WheelDown', 'Mouse6', 'Mouse7', 'Mouse8', 'Mouse9', 'Mouse10', 'Mouse11', 'Mouse12', 'Mouse13', 'Mouse14', 'Mouse15', 'Mouse16', 'Mouse17', 'Mouse18', 'Mouse19', 'Mouse20'];

const DEFAULT_MOUSE_BINDINGS = [
  { button: 'Mouse1', modifiers: [], action: '__t:actionAttack', mouseKey: '' },
  { button: 'Mouse2', modifiers: [], action: '__t:actionAim',    mouseKey: '' },
];

function makeFormat(name = '', empty = false) {
  return {
    name,
    bindings:      empty ? [] : [...DEFAULT_BINDINGS],
    keyColors:     {},
    mouseBindings: empty ? [] : [...DEFAULT_MOUSE_BINDINGS],
    hotasBindings: [],
  };
}

const DEFAULT_FORMATS = [
  makeFormat('__t:formatOnFoot'),
];

// Also repairs the basic shape of each stored format, so data written by an
// older build (or corrupted in storage) can't leave `bindings`/`keyColors`
// undefined for the rest of the app to trip over.
function migrateBindingKeys(formats) {
  return formats.filter(f => f !== null && typeof f === 'object' && !Array.isArray(f)).map(f => ({
    ...f,
    name:      typeof f.name === 'string' ? f.name : '',
    bindings:  Array.isArray(f.bindings) ? f.bindings : [],
    keyColors: (f.keyColors && typeof f.keyColors === 'object' && !Array.isArray(f.keyColors)) ? f.keyColors : {},
    mouseBindings: (Array.isArray(f.mouseBindings) ? f.mouseBindings : []).map(b => {
      if ('keyboardKey' in b && !('mouseKey' in b)) {
        const { keyboardKey, ...rest } = b;
        return { ...rest, mouseKey: keyboardKey };
      }
      return b;
    }),
    hotasBindings: (Array.isArray(f.hotasBindings) ? f.hotasBindings : []).map(b => {
      if ('keyboardKey' in b && !('hotasKey' in b)) {
        const { keyboardKey, ...rest } = b;
        return { ...rest, hotasKey: keyboardKey };
      }
      return b;
    }),
  }));
}

function loadInitial() {
  try {
    const saved    = JSON.parse(localStorage.getItem(FORMATS_KEY));
    const migrated = Array.isArray(saved) ? migrateBindingKeys(saved) : [];
    const formats  = migrated.length > 0 ? migrated : (() => {
      // migrate from legacy separate keys
      const oldBindings = JSON.parse(localStorage.getItem('keybindr_bindings'));
      const oldColors   = JSON.parse(localStorage.getItem('keybindr_key_colors'));
      if (oldBindings || oldColors) {
        return [{
          name:      '__t:formatOnFoot',
          bindings:  oldBindings ?? [...DEFAULT_BINDINGS],
          keyColors: oldColors ?? {},
        }];
      }
      return DEFAULT_FORMATS.map(f => ({ ...f, bindings: [...f.bindings] }));
    })();
    const rawActive = parseInt(localStorage.getItem(ACTIVE_KEY), 10);
    const active = isNaN(rawActive) ? 0 : Math.max(0, Math.min(rawActive, formats.length - 1));
    return { formats, active };
  } catch {
    return { formats: [makeFormat()], active: 0 };
  }
}

function loadRecent() {
  try { return JSON.parse(localStorage.getItem(RECENT_KEY)) ?? []; } catch { return []; }
}

// localStorage may be unavailable (private browsing, quota exceeded) — writes are
// best-effort; state still updates in memory, it just won't persist across reloads.
function safeSetItem(key, value) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // ignore
  }
}

function persist(formats, active) {
  safeSetItem(FORMATS_KEY, JSON.stringify(formats));
  safeSetItem(ACTIVE_KEY,  String(active));
}

// Maps split modifier values to their unified name, and vice versa — used to
// retag existing bindings when the unified/split display setting changes.
const MOD_TO_UNIFIED = { ShiftLeft: 'Shift', ShiftRight: 'Shift', AltLeft: 'Alt', AltRight: 'Alt', CtrlLeft: 'Ctrl', CtrlRight: 'Ctrl' };
const MOD_TO_SPLIT    = { Shift: 'ShiftLeft', Alt: 'AltLeft', Ctrl: 'CtrlLeft' };

function retagModList(modifiers, splitModifiers) {
  const map = splitModifiers ? MOD_TO_SPLIT : MOD_TO_UNIFIED;
  return [...new Set((modifiers ?? []).map(m => map[m] ?? m))].sort();
}

const RIGHT_MODS = new Set(['ShiftRight', 'AltRight', 'CtrlRight']);

// Retags a list of bindings' modifiers for the new unified/split display
// mode and resolves any collisions the retag creates. Collapsing split ->
// unified can make a Left-side and a Right-side binding land on the same
// key+modifiers combo (an irresolvable conflict, since unified has no L/R
// distinction) — in that case the Right-side binding is dropped and the
// Left-side one wins. Any other exact duplicates keep whichever came first.
export function retagAndDedupe(list, splitModifiers, idOf) {
  const prepared = list.map(b => {
    const hadRight = !splitModifiers && (b.modifiers ?? []).some(m => RIGHT_MODS.has(m));
    return { binding: { ...b, modifiers: retagModList(b.modifiers, splitModifiers) }, hadRight };
  });

  const nonRightIds = new Set();
  for (const { binding, hadRight } of prepared) {
    if (!hadRight) nonRightIds.add(idOf(binding));
  }

  const seen = new Set();
  const result = [];
  for (const { binding, hadRight } of prepared) {
    const id = idOf(binding);
    if (hadRight && nonRightIds.has(id)) continue; // Left-side (or already-unified) version wins
    if (seen.has(id)) continue;
    seen.add(id);
    result.push(binding);
  }
  return result;
}

// Physical Left/Right pairs treated as "the same key" when unified.
const MOD_PAIRS = [['ShiftLeft', 'ShiftRight'], ['AltLeft', 'AltRight'], ['ControlLeft', 'ControlRight']];

// Forces each L/R modifier pair's keyColors entry to match when collapsing
// to unified mode — the two sides are the same logical key there, so any
// pre-existing mismatch (e.g. from imported/legacy data, or from colors set
// while split) is resolved by letting the Left side's value win.
export function reconcileKeyColors(keyColors) {
  let next = keyColors;
  let changed = false;
  for (const [l, r] of MOD_PAIRS) {
    const hasL = Object.prototype.hasOwnProperty.call(keyColors, l);
    const hasR = Object.prototype.hasOwnProperty.call(keyColors, r);
    if (!hasL && !hasR) continue;
    if (hasL && hasR && keyColors[l] === keyColors[r]) continue;
    const winner = hasL ? keyColors[l] : keyColors[r];
    if (!changed) { next = { ...keyColors }; changed = true; }
    next[l] = winner;
    next[r] = winner;
  }
  return next;
}

export const HISTORY_LIMIT = 50;

// A snapshot is the undoable part of the state: { formats, active }.
const snapshotOf = s => ({ formats: s.formats, active: s.active });

// True when a mutation produced nothing new (same format objects, same tab),
// so it should not take up an undo step.
function sameSnapshot(a, b) {
  return a.active === b.active
    && a.formats.length === b.formats.length
    && a.formats.every((f, i) => f === b.formats[i]);
}

const pushPast = (past, snap) => [...past.slice(-(HISTORY_LIMIT - 1)), snap];

/**
 * Undo history lives in the same state object as the data it tracks, so every
 * transition is a pure function of the previous state:
 *   past / future — snapshots for undo / redo
 *   batch         — null, or { snapshot } while several mutations are being
 *                   grouped into one undo step (snapshot is the state before
 *                   the first of them, null until one actually happens)
 */
export function useFormats() {
  const [{ formats, active: activeIndex }, setState] = useState(
    () => ({ ...loadInitial(), past: [], future: [], batch: null })
  );
  const [recentColors, setRecent] = useState(loadRecent);

  function mutate(fn) {
    setState(s => {
      const cur  = snapshotOf(s);
      const next = snapshotOf(fn(cur));
      if (sameSnapshot(cur, next)) return s;
      persist(next.formats, next.active);
      if (s.batch) {
        // Inside a batch only the first change records where to return to.
        return { ...s, ...next, batch: s.batch.snapshot ? s.batch : { snapshot: cur } };
      }
      return { ...s, ...next, past: pushPast(s.past, cur), future: [] };
    });
  }

  // Closes an open batch, turning everything done since it began into a
  // single undo step.
  const closeBatch = s => {
    if (!s.batch) return s;
    if (!s.batch.snapshot) return { ...s, batch: null };
    return { ...s, past: pushPast(s.past, s.batch.snapshot), future: [], batch: null };
  };

  /** Start grouping mutations into one undo step (e.g. while a dialog is open). */
  function beginBatch() {
    setState(s => ({ ...closeBatch(s), batch: { snapshot: null } }));
  }

  /** Keep the grouped changes as a single undo step. */
  function commitBatch() {
    setState(closeBatch);
  }

  /** Throw the grouped changes away, leaving no trace in the history. */
  function rollbackBatch() {
    setState(s => {
      if (!s.batch) return s;
      if (!s.batch.snapshot) return { ...s, batch: null };
      persist(s.batch.snapshot.formats, s.batch.snapshot.active);
      return { ...s, ...s.batch.snapshot, batch: null };
    });
  }

  /** Run several mutations as one undo step. */
  function batch(fn) {
    beginBatch();
    fn();
    commitBatch();
  }

  function undo() {
    setState(s => {
      if (s.batch || s.past.length === 0) return s;
      const prev = s.past[s.past.length - 1];
      persist(prev.formats, prev.active);
      return { ...s, ...prev, past: s.past.slice(0, -1), future: [snapshotOf(s), ...s.future].slice(0, HISTORY_LIMIT) };
    });
  }

  function redo() {
    setState(s => {
      if (s.batch || s.future.length === 0) return s;
      const next = s.future[0];
      persist(next.formats, next.active);
      return { ...s, ...next, past: pushPast(s.past, snapshotOf(s)), future: s.future.slice(1) };
    });
  }

  function mutateActiveFormat(fn) {
    mutate(s => ({ ...s, formats: s.formats.map((f, i) => i === s.active ? fn(f) : f) }));
  }

  // ── Format management ─────────────────────────────────────────────────
  // Switching tabs is navigation, not an edit — it doesn't use an undo step.
  function switchTo(i) {
    setState(s => {
      if (i === s.active || i < 0 || i >= s.formats.length) return s;
      persist(s.formats, i);
      return { ...s, active: i };
    });
  }

  function addFormat() {
    mutate(s => {
      if (s.formats.length >= MAX_FORMATS) return s;
      const next = [...s.formats, makeFormat('', true)];
      return { formats: next, active: next.length - 1 };
    });
  }

  function setFormatName(i, name) {
    mutate(s => ({ ...s, formats: s.formats.map((f, idx) => idx === i ? { ...f, name } : f) }));
  }

  function removeFormat(i) {
    if (i === 0) return;
    mutate(s => {
      if (s.formats.length <= 1) return s;
      const formats = s.formats.filter((_, idx) => idx !== i);
      const active  = s.active >= i ? Math.max(0, s.active - 1) : s.active;
      return { formats, active };
    });
  }

  // ── Bindings ──────────────────────────────────────────────────────────
  function addOrUpdate(key, modifiers, action) {
    const id = bindingId(key, modifiers);
    mutateActiveFormat(f => {
      const exists = f.bindings.some(b => bindingId(b.key, b.modifiers) === id);
      if (exists) {
        return {
          ...f,
          bindings: f.bindings.map(b =>
            bindingId(b.key, b.modifiers) === id
              ? { ...b, key, modifiers: modifiers.slice().sort(), action }
              : b
          ),
        };
      }
      return { ...f, bindings: [...f.bindings, { key, modifiers: modifiers.slice().sort(), action }] };
    });
  }

  function reorderBindings(fromIndex, toIndex) {
    mutateActiveFormat(f => {
      const bs = [...f.bindings];
      const [moved] = bs.splice(fromIndex, 1);
      bs.splice(toIndex, 0, moved);
      return { ...f, bindings: bs };
    });
  }

  function remove(key, modifiers) {
    const id = bindingId(key, modifiers);
    mutateActiveFormat(f => ({ ...f, bindings: f.bindings.filter(b => bindingId(b.key, b.modifiers) !== id) }));
  }

  function updateAction(key, modifiers, action) {
    const id = bindingId(key, modifiers);
    mutateActiveFormat(f => ({
      ...f,
      bindings: f.bindings.map(b => bindingId(b.key, b.modifiers) === id ? { ...b, action } : b),
    }));
  }

  function replaceActiveBindings(bindings) {
    mutateActiveFormat(f => ({ ...f, bindings }));
  }

  function addOrUpdateMouseBinding(button, modifiers, action, mouseKey = '') {
    const id = bindingId(button, modifiers);
    mutateActiveFormat(f => {
      const current = Array.isArray(f.mouseBindings) ? f.mouseBindings : [];
      const exists = current.some(b => bindingId(b.button, b.modifiers) === id);
      if (exists) {
        return {
          ...f,
          mouseBindings: current.map(b =>
            bindingId(b.button, b.modifiers) === id
              ? { ...b, button, modifiers: modifiers.slice().sort(), action, mouseKey }
              : b
          ),
        };
      }
      return { ...f, mouseBindings: [...current, { button, modifiers: modifiers.slice().sort(), action, mouseKey }] };
    });
  }

  function removeMouseBinding(button, modifiers) {
    const id = bindingId(button, modifiers);
    mutateActiveFormat(f => ({
      ...f,
      mouseBindings: (Array.isArray(f.mouseBindings) ? f.mouseBindings : []).filter(b => bindingId(b.button, b.modifiers) !== id),
    }));
  }

  function reorderMouseBindings(fromIndex, toIndex) {
    mutateActiveFormat(f => {
      const bs = [...(Array.isArray(f.mouseBindings) ? f.mouseBindings : [])];
      const [moved] = bs.splice(fromIndex, 1);
      bs.splice(toIndex, 0, moved);
      return { ...f, mouseBindings: bs };
    });
  }

  function updateMouseAction(button, modifiers, action) {
    const id = bindingId(button, modifiers);
    mutateActiveFormat(f => ({
      ...f,
      mouseBindings: (Array.isArray(f.mouseBindings) ? f.mouseBindings : []).map(b =>
        bindingId(b.button, b.modifiers) === id ? { ...b, action } : b
      ),
    }));
  }

  // ── HOTAS bindings ────────────────────────────────────────────────────
  function addOrUpdateHotasBinding(input, modifiers = [], action, hotasKey = '', hotasMod = '', isHotasMod = false) {
    const id = hotasBindingId(input, modifiers, hotasMod);
    mutateActiveFormat(f => {
      const current = Array.isArray(f.hotasBindings) ? f.hotasBindings : [];
      const exists = current.some(b => hotasBindingId(b.input, b.modifiers ?? [], b.hotasMod ?? '') === id);
      const entry  = { input, modifiers: modifiers.slice().sort(), action, hotasKey, hotasMod, isHotasMod };
      if (exists) {
        return { ...f, hotasBindings: current.map(b => hotasBindingId(b.input, b.modifiers ?? [], b.hotasMod ?? '') === id ? entry : b) };
      }
      return { ...f, hotasBindings: [...current, entry] };
    });
  }

  function removeHotasBinding(input, modifiers = [], hotasMod = '') {
    const id = hotasBindingId(input, modifiers, hotasMod);
    mutateActiveFormat(f => ({
      ...f,
      hotasBindings: (Array.isArray(f.hotasBindings) ? f.hotasBindings : []).filter(
        b => hotasBindingId(b.input, b.modifiers ?? [], b.hotasMod ?? '') !== id
      ),
    }));
  }

  /**
   * Remove a HOTAS modifier binding and clear its reference from any dependent bindings.
   * Called when the user unchecks "Mark as HOTAS modifier" and saves.
   */
  function removeHotasModifier(input) {
    mutateActiveFormat(f => {
      const current = Array.isArray(f.hotasBindings) ? f.hotasBindings : [];
      return {
        ...f,
        hotasBindings: current
          // Drop the modifier binding itself
          .filter(b => !(b.isHotasMod && b.input === input))
          // Clear hotasMod on any binding that referenced this modifier
          .map(b => b.hotasMod === input ? { ...b, hotasMod: '' } : b),
      };
    });
  }

  function updateHotasAction(input, modifiers = [], hotasMod = '', action) {
    const id = hotasBindingId(input, modifiers, hotasMod);
    mutateActiveFormat(f => ({
      ...f,
      hotasBindings: (Array.isArray(f.hotasBindings) ? f.hotasBindings : []).map(b =>
        hotasBindingId(b.input, b.modifiers ?? [], b.hotasMod ?? '') === id ? { ...b, action } : b
      ),
    }));
  }

  function reorderHotasBindings(fromIndex, toIndex) {
    mutateActiveFormat(f => {
      const bs = [...(Array.isArray(f.hotasBindings) ? f.hotasBindings : [])];
      const [moved] = bs.splice(fromIndex, 1);
      bs.splice(toIndex, 0, moved);
      return { ...f, hotasBindings: bs };
    });
  }

  function replaceFormats(newFormats) {
    mutate(() => ({ formats: newFormats.slice(0, MAX_FORMATS), active: 0 }));
  }

  // ── Modifier retagging ────────────────────────────────────────────────
  // When the unified/split display setting changes, existing bindings still
  // carry the old modifier vocabulary (e.g. "Shift" while switching to split
  // mode expects "ShiftLeft"/"ShiftRight"). Retag every binding across every
  // format so labels and colors line up with the new display mode, merging
  // any bindings that collapse onto the same key+modifiers combo.
  function retagModifiers(splitModifiers) {
    mutate(s => ({
      ...s,
      formats: s.formats.map(f => ({
        ...f,
        bindings: retagAndDedupe(f.bindings, splitModifiers, b => bindingId(b.key, b.modifiers)),
        mouseBindings: retagAndDedupe(
          Array.isArray(f.mouseBindings) ? f.mouseBindings : [],
          splitModifiers,
          b => bindingId(b.button, b.modifiers),
        ),
        hotasBindings: retagAndDedupe(
          Array.isArray(f.hotasBindings) ? f.hotasBindings : [],
          splitModifiers,
          b => hotasBindingId(b.input, b.modifiers, b.hotasMod ?? ''),
        ),
        keyColors: splitModifiers ? f.keyColors : reconcileKeyColors(f.keyColors),
      })),
    }));
  }

  function removeOrphanBindings(validKeySet) {
    mutate(s => ({
      ...s,
      formats: s.formats.map(f => ({
        ...f,
        bindings: f.bindings.filter(b => validKeySet.has(b.key)),
      })),
    }));
  }

  function removeOrphanMouseBindings(validButtonSet) {
    mutate(s => ({
      ...s,
      formats: s.formats.map(f => ({
        ...f,
        mouseBindings: (Array.isArray(f.mouseBindings) ? f.mouseBindings : [])
          .filter(b => validButtonSet.has(b.button)),
      })),
    }));
  }

  function removeOrphanHotasBindings(validInputSet) {
    mutate(s => ({
      ...s,
      formats: s.formats.map(f => ({
        ...f,
        hotasBindings: (Array.isArray(f.hotasBindings) ? f.hotasBindings : [])
          .filter(b => validInputSet.has(b.input)),
      })),
    }));
  }

  // ── Key colors ────────────────────────────────────────────────────────
  function setKeyColor(keyId, color) {
    mutateActiveFormat(f => ({ ...f, keyColors: { ...f.keyColors, [keyId]: color } }));
  }

  function addRecentColor(color) {
    setRecent(prev => {
      const next = [color, ...prev.filter(c => c !== color)].slice(0, 5);
      safeSetItem(RECENT_KEY, JSON.stringify(next));
      return next;
    });
  }

  function clearKeyColor(keyId) {
    mutateActiveFormat(f => {
      if (!(keyId in f.keyColors)) return f;
      const kc = { ...f.keyColors };
      delete kc[keyId];
      return { ...f, keyColors: kc };
    });
  }

  function clearAllKeyColors() {
    mutateActiveFormat(f => ({ ...f, keyColors: {} }));
  }

  // ── Reset ─────────────────────────────────────────────────────────────
  function resetFormats() {
    const fresh = { formats: DEFAULT_FORMATS.map(f => ({ ...f, bindings: [...f.bindings] })), active: 0 };
    setState({ ...fresh, past: [], future: [], batch: null });
    persist(fresh.formats, fresh.active);
    setRecent([]);
    safeSetItem(RECENT_KEY, '[]');
  }

  const activeFormat = formats[activeIndex];

  return {
    formats, activeIndex,
    switchTo, addFormat, setFormatName, removeFormat,
    bindings:      activeFormat?.bindings      ?? [],
    keyColors:     activeFormat?.keyColors     ?? {},
    mouseBindings: Array.isArray(activeFormat?.mouseBindings) ? activeFormat.mouseBindings : [],
    hotasBindings: Array.isArray(activeFormat?.hotasBindings) ? activeFormat.hotasBindings : [],
    recentColors,
    addOrUpdate, remove, reorderBindings, updateAction,
    replaceActiveBindings, replaceFormats, retagModifiers, removeOrphanBindings, removeOrphanMouseBindings,
    addOrUpdateMouseBinding, removeMouseBinding, updateMouseAction, reorderMouseBindings,
    addOrUpdateHotasBinding, removeHotasBinding, removeHotasModifier, updateHotasAction, reorderHotasBindings,
    removeOrphanHotasBindings,
    setKeyColor, clearKeyColor, clearAllKeyColors, addRecentColor,
    resetFormats,
    undo, redo, batch, beginBatch, commitBatch, rollbackBatch,
  };
}
