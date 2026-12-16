/**
 * Regression tests for the December 2026 audit:
 *  - JSON export → import must return every key to the same key ID
 *  - share links must survive non-Latin text and reject malformed payloads
 *  - PNG zip entries must never overwrite each other
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { exportJSON, parseJSON, sanitizeFormats, sanitizeSharedLayout, sanitizeFilename, uniqueFilenames } from '../export';
import { encodeShareUrl, decodeShareHash } from '../share';
import { ALL_KEY_MAP } from '../keyboardLayouts';

const keysOf = payload => parseJSON(JSON.stringify(payload)).data.map(b => b.key);
const bind   = key => ({ key, modifiers: [], action: 'x' });

describe('exportJSON → parseJSON key round-trip', () => {
  let capturedBlob = null;

  beforeEach(() => {
    URL.createObjectURL = vi.fn(blob => { capturedBlob = blob; return 'blob:mock-url'; });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('returns every key on every layout to the same key ID', async () => {
    const ids = Object.keys(ALL_KEY_MAP);
    exportJSON([{ name: 'All', bindings: ids.map(bind), keyColors: {}, mouseBindings: [], hotasBindings: [] }], 'All keys');
    const result = parseJSON(await capturedBlob.text());
    expect(result.data.formats[0].bindings.map(b => b.key)).toEqual(ids);
  });
});

describe('parseJSON — duplicate labels', () => {
  it('reads bare digits as the number row, not the numpad', () => {
    expect(keysOf({ bindings: ['1', '5', '0'].map(bind) })).toEqual(['Digit1', 'Digit5', 'Digit0']);
  });

  it('reads "Numpad N" as the numpad digit', () => {
    expect(keysOf({ bindings: ['Numpad 7', 'Numpad 0'].map(bind) })).toEqual(['Numpad7', 'Numpad0']);
  });

  it('reads a bare backslash as Backslash, not the ISO IntlBackslash', () => {
    expect(keysOf({ bindings: [bind('\\')] })).toEqual(['Backslash']);
  });

  it('passes raw key IDs through unchanged', () => {
    expect(keysOf({ bindings: ['IntlBackslash', 'KeyW'].map(bind) })).toEqual(['IntlBackslash', 'KeyW']);
  });

  it('does not resolve labels to Object.prototype members', () => {
    expect(keysOf({ bindings: ['constructor', 'toString', '__proto__'].map(bind) }))
      .toEqual(['constructor', 'toString', '__proto__']);
  });
});

describe('parseJSON — malformed input', () => {
  it('drops null and non-object entries instead of throwing a TypeError', () => {
    const result = parseJSON(JSON.stringify({
      formats: [null, 'x', { name: 'Ok', bindings: [null, 7, bind('A')], mouseBindings: [null], hotasBindings: [null] }],
    }));
    expect(result.data).toHaveLength(1);
    expect(result.data[0].bindings.map(b => b.key)).toEqual(['KeyA']);
    expect(result.data[0].mouseBindings).toEqual([]);
    expect(result.data[0].hotasBindings).toEqual([]);
  });

  it('rejects a file whose formats array holds nothing usable', () => {
    expect(() => parseJSON('{"formats":[]}')).toThrow('importErrInvalid');
    expect(() => parseJSON('{"formats":[null]}')).toThrow('importErrInvalid');
  });

  it('keeps only colour values the picker can produce', () => {
    const [f] = sanitizeFormats([{ keyColors: {
      KeyA: '#ff0000', KeyB: 'rgba(1, 2, 3, 0.5)', KeyC: 'none',
      KeyD: '"/><script>', KeyE: 'url(http://example.com)', KeyF: 12,
    } }]);
    expect(f.keyColors).toEqual({ KeyA: '#ff0000', KeyB: 'rgba(1, 2, 3, 0.5)', KeyC: 'none' });
  });

  it('ignores unknown layout and language ids', () => {
    const result = parseJSON(JSON.stringify({
      version: 5, layoutName: 'x', physicalLayout: 'nope', language: { a: 1 }, formats: [{ bindings: [bind('A')] }],
    }));
    expect(result.data.physicalLayout).toBeNull();
    expect(result.data.language).toBeNull();
  });
});

describe('sanitizeSharedLayout', () => {
  it('returns null for payloads with no usable formats', () => {
    for (const bad of [null, 'abc', [], {}, { formats: 'abc' }, { formats: [] }, { formats: [null] }]) {
      expect(sanitizeSharedLayout(bad)).toBeNull();
    }
  });

  it('fills in every field a format needs', () => {
    expect(sanitizeSharedLayout({ formats: [{}] }).formats).toEqual([
      { name: '', bindings: [], keyColors: {}, mouseBindings: [], hotasBindings: [] },
    ]);
  });

  it('keeps key IDs as they are (share links do not carry labels)', () => {
    const out = sanitizeSharedLayout({ layoutName: 'L', physicalLayout: 'iso-105', language: 'de-DE', formats: [{ bindings: [bind('Numpad1'), bind('Digit1')] }] });
    expect(out.formats[0].bindings.map(b => b.key)).toEqual(['Numpad1', 'Digit1']);
    expect(out).toMatchObject({ layoutName: 'L', physicalLayout: 'iso-105', language: 'de-DE' });
  });
});

describe('share links — text encoding', () => {
  const formatsWith = action => [{ name: 'Пешком', bindings: [{ key: 'KeyW', modifiers: [], action }], keyColors: {}, mouseBindings: [], hotasBindings: [] }];

  it('round-trips Cyrillic, CJK and symbols', async () => {
    for (const action of ['Вперёд', '前進', 'café → go', '🎮']) {
      const url  = await encodeShareUrl(formatsWith(action), 'Раскладка');
      const back = await decodeShareHash(new URL(url).hash);
      expect(back.layoutName).toBe('Раскладка');
      expect(back.formats[0].name).toBe('Пешком');
      expect(back.formats[0].bindings[0].action).toBe(action);
    }
  });

  it('carries the mouse and HOTAS models', async () => {
    const url  = await encodeShareUrl(formatsWith('x'), 'L', { mouseModel: 'custom', hotasModel: 'tm-warthog' });
    const back = sanitizeSharedLayout(await decodeShareHash(new URL(url).hash));
    expect(back.mouseModel).toBe('custom');
    expect(back.hotasModel).toBe('tm-warthog');
  });

  it('ignores unknown device models and tolerates links without them', () => {
    const base = { formats: [{ bindings: [bind('KeyA')] }] };
    expect(sanitizeSharedLayout({ ...base, mouseModel: 'nope', hotasModel: 7 })).toMatchObject({ mouseModel: null, hotasModel: null });
    expect(sanitizeSharedLayout(base)).toMatchObject({ mouseModel: null, hotasModel: null });
  });

  it('still opens links made before UTF-8 encoding (raw Latin-1)', async () => {
    const legacy = '#layout=b64:' + btoa(JSON.stringify({ layoutName: 'café', formats: [] }));
    expect((await decodeShareHash(legacy)).layoutName).toBe('café');
  });
});

describe('export filenames', () => {
  it('keeps non-ASCII letters', () => {
    expect(sanitizeFilename('Пешком')).toBe('Пешком');
    expect(sanitizeFilename('徒歩 1')).toBe('徒歩_1');
    expect(sanitizeFilename('a/b:c*?')).toBe('abc');
    expect(sanitizeFilename('???')).toBe('keybindr');
  });

  it('gives repeated names a numeric suffix', () => {
    expect(uniqueFilenames(['format', 'format', 'Format', 'other', 'format_2']))
      .toEqual(['format', 'format_2', 'Format_3', 'other', 'format_2_2']);
  });
});
