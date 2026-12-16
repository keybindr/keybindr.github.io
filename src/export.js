import { getLayout, ALL_KEY_MAP, LAYOUT_IDS } from './keyboardLayouts';
import { resolveLabel, resolveDisplayLabel, LOCALE_IDS } from './keylabels';
import { makeT, resolveAction } from './useTranslation';
import { KEY_DEFAULT, KEY_BOUND, KEY_ACCENT, KEY_ACCENT_SPLIT, KEY_COLOR_NONE, MOD_COLORS, MOD_LABELS, MOD_KEY_IDS, MOD_CORNER, SPLIT_LABELS, modFill, resolveAccent } from './modifierConstants';
import { getHotasLabel, getHotasModInfo } from './hotasConstants';
import { MOUSE_PROFILES } from './mouseProfiles';
import { HOTAS_PROFILES } from './hotasProfiles';

const MOUSE_PROFILE_IDS = MOUSE_PROFILES.map(p => p.id);
const HOTAS_PROFILE_IDS = HOTAS_PROFILES.map(p => p.id);

// Reverse map: US-English label → key ID, built from the union of all layouts.
// Used for JSON import to map human-readable labels back to key IDs.
// A Map (not a plain object) so labels like "constructor" can't resolve to
// inherited Object.prototype members.
const LABEL_TO_KEY = new Map();
// Keys that repeat a label already printed on the main board (numpad digits
// say "1" like the number row, the ISO IntlBackslash says "\\" like Backslash).
const isSecondaryKey = id => id.startsWith('Numpad') || id.startsWith('Intl');
// Bare labels: the main-board key always wins over a secondary duplicate, so
// "1" means the number row. Exports written before resolveDisplayLabel
// existed can only carry the shared label.
for (const [id, v] of Object.entries(ALL_KEY_MAP)) {
  if (!v.label) continue;
  const holder = LABEL_TO_KEY.get(v.label);
  if (holder === undefined || (isSecondaryKey(holder) && !isSecondaryKey(id))) {
    LABEL_TO_KEY.set(v.label, id);
  }
}
// Remaining ambiguous pairs (both Shift keys say "Shift", etc.) are pinned to
// the more common real-world default so re-importing is deterministic.
for (const [label, id] of Object.entries({
  Shift: 'ShiftLeft', Ctrl: 'ControlLeft', Alt: 'AltLeft', '⊞': 'MetaLeft',
  Enter: 'Enter', '-': 'Minus', '/': 'Slash', '.': 'Period',
})) LABEL_TO_KEY.set(label, id);
// Newer exports write the unambiguous display label (LShift, Numpad Enter,
// Numpad 7, etc.) instead — map those back to their key IDs too.
for (const [id, v] of Object.entries(ALL_KEY_MAP)) {
  const display = resolveDisplayLabel(id, v, 'en-US');
  if (display !== v.label) LABEL_TO_KEY.set(display, id);
}

// Label written to JSON exports for a key. Falls back to the raw key ID when
// the display label would not map back to the same key on import (e.g.
// IntlBackslash, which shares "\\" with Backslash), so a round trip is lossless.
function exportKeyLabel(keyId) {
  const label = resolveDisplayLabel(keyId, ALL_KEY_MAP[keyId], 'en-US');
  return LABEL_TO_KEY.get(label) === keyId ? label : keyId;
}

// Inverse of exportKeyLabel: known label → key ID, anything else (including a
// raw key ID) passes through unchanged.
function importKeyId(raw) {
  return LABEL_TO_KEY.get(raw) ?? raw;
}

// ── Keyboard SVG generation ───────────────────────────────────────────────────

const BORDER_DEFAULT = '#444';
const BORDER_BOUND   = '#e0a84b';
const TEXT_DEFAULT   = '#aaa';
const TEXT_BOUND     = '#f5e0b0';
const TRI            = 10;

function triColor(mod, keyColors) {
  for (const id of (MOD_KEY_IDS[mod] || [])) if (keyColors[id] && keyColors[id] !== KEY_COLOR_NONE) return keyColors[id];
  return MOD_COLORS[mod] || '#888';
}

function triPts(mod, { x, y, w, h }) {
  const s = TRI;
  if (mod === 'Shift' || mod === 'ShiftLeft' || mod === 'ShiftRight')
    return `${x+w},${y} ${x+w},${y+s} ${x+w-s},${y}`;
  if (mod === 'Alt' || mod === 'AltLeft' || mod === 'AltRight')
    return `${x+w},${y+h} ${x+w},${y+h-s} ${x+w-s},${y+h}`;
  return `${x},${y+h} ${x},${y+h-s} ${x+s},${y+h}`;
}

function splitTriPts(corner, { x, y, w, h }) {
  const s = TRI, e = s * 1.4142;
  if (corner === 'shift') return [
    `${x+w},${y} ${x+w},${y+s} ${x+w-s},${y}`,
    `${x+w},${y+s} ${x+w-s},${y} ${x+w-s-e},${y} ${x+w},${y+s+e}`,
  ];
  if (corner === 'alt') return [
    `${x+w},${y+h} ${x+w},${y+h-s} ${x+w-s},${y+h}`,
    `${x+w},${y+h-s} ${x+w-s},${y+h} ${x+w-s-e},${y+h} ${x+w},${y+h-s-e}`,
  ];
  return [
    `${x},${y+h} ${x},${y+h-s} ${x+s},${y+h}`,
    `${x},${y+h-s} ${x+s},${y+h} ${x+s+e},${y+h} ${x},${y+h-s-e}`,
  ];
}

/**
 * Builds a standalone SVG string representing the keyboard with bound keys
 * highlighted and modifier corner triangles rendered for each binding.
 * @param {Array}  bindings   - Array of binding objects { key, modifiers, action }
 * @param {Object} keyColors  - Map of keyId → hex color string for custom colors
 * @param {Object} settings   - { physicalLayout, language, splitModifiers }
 * @returns {string} SVG markup string
 */
function buildKeyboardSVG(bindings, keyColors, settings) {
  const { splitModifiers, physicalLayout = 'ansi-104', language = 'en-US' } = settings;
  const layout = getLayout(physicalLayout);
  const KEYS   = layout.keys;
  const { width: KW, height: KH, showLeds } = layout;

  const bmap = {};
  for (const b of bindings) {
    if (!bmap[b.key]) bmap[b.key] = [];
    bmap[b.key].push(b);
  }

  const clips = KEYS.map(k => {
    if (k.path)
      return `<clipPath id="kc-${k.id}"><path d="${k.path}"/></clipPath>`;
    return `<clipPath id="kc-${k.id}"><rect x="${k.x}" y="${k.y}" width="${k.w}" height="${k.h}" rx="4"/></clipPath>`;
  }).join('');

  const keyEls = KEYS.map(k => {
    const bs      = bmap[k.id] || [];
    const bound   = bs.length > 0;
    const rawColor = keyColors[k.id];
    const noColor = rawColor === KEY_COLOR_NONE;
    const custom  = rawColor && !noColor ? rawColor : null;
    const accent  = resolveAccent(k.id, splitModifiers);
    const fill    = noColor ? KEY_DEFAULT : custom ? custom : accent ? modFill(accent) : bound ? KEY_BOUND : KEY_DEFAULT;
    const stroke  = noColor ? BORDER_DEFAULT : (bound || accent) ? BORDER_BOUND : BORDER_DEFAULT;
    const tcol    = noColor ? TEXT_DEFAULT : (bound || accent) ? TEXT_BOUND : TEXT_DEFAULT;
    const rawLabel = (splitModifiers && SPLIT_LABELS[k.id]) ? SPLIT_LABELS[k.id] : resolveLabel(k.id, k, language);
    const label  = escapeXml(rawLabel);
    const fs     = k.w > 60 ? 11 : 10;
    const sw     = bound ? 1.5 : 1;
    const tx     = k.textX ?? (k.x + k.w / 2);
    const ty     = k.textY ?? (k.y + k.h / 2 + 1);

    const mods = [...new Set(bs.flatMap(b => b.modifiers))];
    const corners = {};
    for (const m of mods) {
      const c = MOD_CORNER[m]; if (!c) continue;
      if (!corners[c]) corners[c] = [];
      corners[c].push({ m, color: triColor(m, keyColors) });
    }

    const polys = Object.entries(corners).flatMap(([corner, ents]) => {
      const cp = `clip-path="url(#kc-${k.id})"`;
      if (ents.length === 1)
        return [`<polygon points="${triPts(ents[0].m, k)}" fill="${ents[0].color}" ${cp}/>`];
      const L = ents.find(e => e.m.endsWith('Left')) ?? ents[0];
      const R = ents.find(e => e !== L) ?? ents[1];
      const [lp, rp] = splitTriPts(corner, k);
      return [
        `<polygon points="${lp}" fill="${L.color}" ${cp}/>`,
        `<polygon points="${rp}" fill="${R.color}" ${cp}/>`,
      ];
    }).join('');

    const shape = k.path
      ? `<path d="${k.path}" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`
      : `<rect x="${k.x}" y="${k.y}" width="${k.w}" height="${k.h}" rx="4" fill="${fill}" stroke="${stroke}" stroke-width="${sw}"/>`;

    return `<g>${shape}<text x="${tx}" y="${ty}" text-anchor="middle" dominant-baseline="middle" font-size="${fs}" font-family="'Courier New',monospace" fill="${tcol}">${label}</text>${polys}</g>`;
  }).join('');

  const leds = showLeds ? [
    { label: 'NUM', cx: 882 }, { label: 'CAPS', cx: 948 }, { label: 'SCRL', cx: 1014 },
  ].map(({ label, cx }) =>
    `<g><rect x="${cx-14}" y="6" width="28" height="32" rx="4" fill="#1a1a1a" stroke="#333" stroke-width="1"/><circle cx="${cx}" cy="18" r="4" fill="#1c3320" stroke="#2d4d33" stroke-width="1"/><text x="${cx}" y="31" text-anchor="middle" font-size="7" font-family="'Courier New',monospace" fill="#444" letter-spacing="0.5">${label}</text></g>`
  ).join('') : '';

  return `<svg viewBox="0 0 ${KW} ${KH}" xmlns="http://www.w3.org/2000/svg"><rect width="${KW}" height="${KH}" fill="#1a1a1a"/><defs>${clips}</defs>${keyEls}${leds}</svg>`;
}

// ── Canvas helpers ────────────────────────────────────────────────────────────

function svgToCanvas(ctx, svgStr, x, y, w, h) {
  return new Promise((resolve, reject) => {
    const blob = new Blob([svgStr], { type: 'image/svg+xml;charset=utf-8' });
    const url  = URL.createObjectURL(blob);
    const img  = new Image();
    img.onload  = () => { ctx.drawImage(img, x, y, w, h); URL.revokeObjectURL(url); resolve(); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('SVG render failed')); };
    img.src = url;
  });
}

function drawLegend(ctx, x, y, keyColors, splitModifiers, S) {
  const leg = (hex, fallback) => (hex && hex !== KEY_COLOR_NONE) ? hex : fallback;
  const items = splitModifiers ? [
    { label: 'LShift', color: leg(keyColors['ShiftLeft'],    KEY_ACCENT_SPLIT.ShiftLeft),    dir: 'shift' },
    { label: 'RShift', color: leg(keyColors['ShiftRight'],   KEY_ACCENT_SPLIT.ShiftRight),   dir: 'shift' },
    { label: 'LAlt',   color: leg(keyColors['AltLeft'],      KEY_ACCENT_SPLIT.AltLeft),      dir: 'alt'   },
    { label: 'RAlt',   color: leg(keyColors['AltRight'],     KEY_ACCENT_SPLIT.AltRight),     dir: 'alt'   },
    { label: 'LCtrl',  color: leg(keyColors['ControlLeft'],  KEY_ACCENT_SPLIT.ControlLeft),  dir: 'ctrl'  },
    { label: 'RCtrl',  color: leg(keyColors['ControlRight'], KEY_ACCENT_SPLIT.ControlRight), dir: 'ctrl'  },
  ] : [
    { label: 'Shift', color: leg(keyColors['ShiftLeft']   || keyColors['ShiftRight'],   KEY_ACCENT.ShiftLeft),   dir: 'shift' },
    { label: 'Alt',   color: leg(keyColors['AltLeft']     || keyColors['AltRight'],     KEY_ACCENT.AltLeft),     dir: 'alt'   },
    { label: 'Ctrl',  color: leg(keyColors['ControlLeft'] || keyColors['ControlRight'], KEY_ACCENT.ControlLeft), dir: 'ctrl'  },
  ];

  const s = 10 * S;
  ctx.font = `${12 * S}px 'Courier New', monospace`;
  let cx = x;

  for (const { label, color, dir } of items) {
    ctx.fillStyle = color;
    ctx.beginPath();
    if (dir === 'shift')      { ctx.moveTo(cx+s, y); ctx.lineTo(cx+s, y+s); ctx.lineTo(cx, y); }
    else if (dir === 'alt')   { ctx.moveTo(cx+s, y+s); ctx.lineTo(cx+s, y); ctx.lineTo(cx, y+s); }
    else                      { ctx.moveTo(cx, y+s); ctx.lineTo(cx, y); ctx.lineTo(cx+s, y+s); }
    ctx.closePath();
    ctx.fill();

    ctx.fillStyle = '#aaa';
    ctx.fillText(label, cx + s + 4*S, y + s * 0.85);
    cx += s + 4*S + ctx.measureText(label).width + 18*S;
  }
}

function roundRectPath(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function fillRoundRect(ctx, x, y, w, h, r, color) {
  ctx.save();
  ctx.fillStyle = color;
  roundRectPath(ctx, x, y, w, h, r);
  ctx.fill();
  ctx.restore();
}

function strokeRoundRect(ctx, x, y, w, h, r, color, lineWidth) {
  ctx.save();
  if (color    != null) ctx.strokeStyle = color;
  if (lineWidth != null) ctx.lineWidth  = lineWidth;
  roundRectPath(ctx, x, y, w, h, r);
  ctx.stroke();
  ctx.restore();
}

function clampText(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  while (text.length > 0 && ctx.measureText(text + '…').width > maxW) text = text.slice(0,-1);
  return text + '…';
}

function drawBindingTable(ctx, bindings, x, y, availW, S, language = 'en-US', keyHeader = null, keyField = 'key', resolveKeyLabel = null, keyColors = null) {
  const t    = makeT(language);
  const FONT = `'Fira Code', 'Courier New', monospace`;

  // Sizes matching website CSS (.binding-table th/td)
  const fontSize   = 13 * S;
  const headerSize = 11 * S;
  const tagSize    = 10 * S;
  const cellPadX   = 12 * S;
  const rowH       = 28 * S;   // font 13 + padding 7×2
  const headerH    = 26 * S;   // font 11 + padding 6×2
  const swatchSz   = 18 * S;   // .binding-color-swatch 18×18

  // Column positions mirroring colgroup (mod=110 key=80 color=60 action=auto)
  // drag col (20px) omitted; 12px cell padding applied
  const colMod    = x + cellPadX;
  const colKey    = x + (110 + 12) * S;
  const colColorC = x + (110 + 80 + 30) * S;   // centre of 60px color col
  const colAct    = x + (110 + 80 + 60 + 12) * S;
  const maxActW   = availW - (colAct - x) - cellPadX;

  // ── Header ──────────────────────────────────────────────────────────
  ctx.font      = `bold ${headerSize}px ${FONT}`;
  ctx.fillStyle = '#888';   // --text-dim
  ctx.fillText(t('colModifier').toUpperCase(),           colMod, y + headerH * 0.78);
  ctx.fillText((keyHeader ?? t('colKey')).toUpperCase(), colKey, y + headerH * 0.78);
  if (keyColors !== null) {
    ctx.save();
    ctx.textAlign = 'center';
    ctx.fillText(t('colColor').toUpperCase(), colColorC, y + headerH * 0.78);
    ctx.restore();
  }
  ctx.fillText(t('colAction').toUpperCase(), colAct, y + headerH * 0.78);

  // Header bottom border — #3a3a3a (--border), matches th border-bottom
  ctx.strokeStyle = '#3a3a3a';
  ctx.lineWidth   = S;
  ctx.beginPath();
  ctx.moveTo(x, y + headerH);
  ctx.lineTo(x + availW, y + headerH);
  ctx.stroke();

  // ── Rows ─────────────────────────────────────────────────────────────
  for (let i = 0; i < bindings.length; i++) {
    const b    = bindings[i];
    const rowY = y + headerH + i * rowH;
    const ty   = rowY + rowH * 0.68;

    // Row bottom separator — #2a2a2a, matches td border-bottom
    ctx.strokeStyle = '#2a2a2a';
    ctx.lineWidth   = S * 0.5;
    ctx.beginPath();
    ctx.moveTo(x, rowY + rowH);
    ctx.lineTo(x + availW, rowY + rowH);
    ctx.stroke();

    // Modifier tags — .mod-tag: border 1px solid [color], border-radius 3px, padding 1px 5px
    if (b.modifiers.length > 0) {
      let mx = colMod;
      ctx.font = `${tagSize}px ${FONT}`;
      for (const m of b.modifiers) {
        const color = MOD_COLORS[m] || '#888';
        const label = MOD_LABELS[m] ?? m;
        const pad   = 5 * S;
        const tw    = ctx.measureText(label).width + pad * 2;
        const tagH  = Math.round(rowH * 0.52);
        const tagY  = rowY + (rowH - tagH) / 2;
        ctx.save();
        strokeRoundRect(ctx, mx, tagY, tw, tagH, 3 * S, color, S * 0.7);
        ctx.fillStyle = color;
        ctx.fillText(label, mx + pad, ty);
        ctx.restore();
        mx += tw + 3 * S;
      }
    } else {
      ctx.font      = `${fontSize}px ${FONT}`;
      ctx.fillStyle = '#888';   // --text-dim, matches .mod-none
      ctx.fillText('—', colMod, ty);
    }

    // Key — bold, --accent2 (#f0c060), matches .cell-key
    ctx.font      = `bold ${fontSize}px ${FONT}`;
    ctx.fillStyle = '#f0c060';
    const keyText = resolveKeyLabel ? resolveKeyLabel(b) : resolveDisplayLabel(b[keyField], ALL_KEY_MAP[b[keyField]], language);
    ctx.fillText(keyText, colKey, ty);

    // Color swatch — only for keyboard bindings, centred in color col
    // Matches .binding-color-swatch: 18×18, border-radius 3px, border #3a3a3a
    if (keyColors !== null && b.key) {
      // "No colour" is a sentinel, not a paintable value — show the default key fill.
      const rawSwatch   = keyColors[b.key];
      const swatchColor = rawSwatch === KEY_COLOR_NONE ? KEY_DEFAULT : rawSwatch || KEY_BOUND;
      const swatchX     = colColorC - swatchSz / 2;
      const swatchY     = rowY + (rowH - swatchSz) / 2;
      fillRoundRect  (ctx, swatchX, swatchY, swatchSz, swatchSz, 3 * S, swatchColor);
      strokeRoundRect(ctx, swatchX, swatchY, swatchSz, swatchSz, 3 * S, '#3a3a3a', S * 0.7);
    }

    // Action — --text (#d0d0d0), matches .cell-action
    ctx.font      = `${fontSize}px ${FONT}`;
    ctx.fillStyle = '#d0d0d0';
    ctx.fillText(clampText(ctx, resolveAction(b.action, t) || '', maxActW), colAct, ty);
  }
}

function drawHotasTable(ctx, bindings, x, y, availW, S, language = 'en-US') {
  const t    = makeT(language);
  const FONT = `'Fira Code', 'Courier New', monospace`;

  const fontSize   = 13 * S;
  const headerSize = 11 * S;
  const cellPadX   = 12 * S;
  const rowH       = 28 * S;
  const headerH    = 26 * S;

  // Two columns: Input (180px) + Action (auto)
  const colInput  = x + cellPadX;
  const colAct    = x + (180 + 12) * S;
  const maxActW   = availW - (colAct - x) - cellPadX;

  // ── Header ──────────────────────────────────────────────────────────
  ctx.font      = `bold ${headerSize}px ${FONT}`;
  ctx.fillStyle = '#888';
  ctx.fillText(t('hotasColInput').toUpperCase(), colInput, y + headerH * 0.78);
  ctx.fillText(t('colAction').toUpperCase(),     colAct,   y + headerH * 0.78);

  // Header bottom border
  ctx.strokeStyle = '#3a3a3a';
  ctx.lineWidth   = S;
  ctx.beginPath();
  ctx.moveTo(x, y + headerH);
  ctx.lineTo(x + availW, y + headerH);
  ctx.stroke();

  // ── Rows ─────────────────────────────────────────────────────────────
  for (let i = 0; i < bindings.length; i++) {
    const b    = bindings[i];
    const rowY = y + headerH + i * rowH;
    const ty   = rowY + rowH * 0.72;

    // Row separator
    if (i > 0) {
      ctx.strokeStyle = '#2a2a2a';
      ctx.lineWidth   = S * 0.5;
      ctx.beginPath();
      ctx.moveTo(x, rowY);
      ctx.lineTo(x + availW, rowY);
      ctx.stroke();
    }

    // Input label — prefix with HOTAS mod and keyboard mods if present
    ctx.font      = `bold ${fontSize}px ${FONT}`;
    ctx.fillStyle = '#f0c060';
    const modPrefix = [
      ...(b.hotasMod ? [`[${getHotasModInfo(b.hotasMod, bindings)?.label ?? getHotasLabel(b.hotasMod)}]+`] : []),
      ...((b.modifiers ?? []).map(m => `${MOD_LABELS[m] ?? m}+`)),
    ].join('');
    const baseLabel = (b.hotasKey ?? b.keyboardKey)
      ? (() => {
          const k     = b.hotasKey ?? b.keyboardKey;
          const label = /^Numpad\d$/.test(k) ? `Num${k.slice(-1)}` : resolveDisplayLabel(k, ALL_KEY_MAP[k], language);
          return `${getHotasLabel(b.input)} → ${label}`;
        })()
      : (getHotasLabel(b.input) || b.input);
    ctx.fillText(clampText(ctx, modPrefix + baseLabel, (colAct - colInput) - cellPadX), colInput, ty);

    // Action — or MODIFIER badge
    ctx.font      = `${fontSize}px ${FONT}`;
    if (b.isHotasMod) {
      ctx.fillStyle = '#a06020';
      ctx.fillText('[MODIFIER]', colAct, ty);
    } else {
      ctx.fillStyle = '#d0d0d0';
      ctx.fillText(clampText(ctx, resolveAction(b.action, t) || '', maxActW), colAct, ty);
    }
  }
}

/**
 * Renders a single format's keyboard + binding tables onto an off-screen canvas.
 * Scale factor S=2 produces a 2× retina-quality image.
 * @param {Object} format     - Format object { bindings, mouseBindings, hotasBindings, keyColors, name }
 * @param {string} layoutName - Top-level layout name shown as the title
 * @param {Object} settings   - { physicalLayout, language, splitModifiers, uiLanguage }
 * @returns {Promise<HTMLCanvasElement>}
 */
async function renderFormatToCanvas(format, layoutName, settings) {
  const S    = 2;   // retina scale factor
  const FONT = `'Fira Code', 'Courier New', monospace`;
  const pad  = 32 * S;

  // Named font sizes and geometry constants (in canvas px = logical px × S)
  const FONT_TITLE  = 22 * S;   // layout name heading
  const FONT_SUB    = 14 * S;   // format subtitle and section headings
  const FONT_FOOTER = 10 * S;   // footer attribution line
  const BOX_RADIUS  =  8 * S;   // rounded corner radius for container boxes

  const bindings      = format.bindings || [];
  const mouseBindings = Array.isArray(format.mouseBindings) ? format.mouseBindings : [];
  const hotasBindings = Array.isArray(format.hotasBindings) ? format.hotasBindings : [];
  const kc            = format.keyColors || {};

  const uiLang = settings.uiLanguage || settings.language || 'en-US';
  const t      = makeT(uiLang);

  const { width: KB_W, height: KB_H } = getLayout(settings.physicalLayout ?? 'ansi-104');

  // Content width — matches separator line, same on both sides of keyboard/table
  const totalW   = KB_W * S;
  const contentW = totalW - 2 * pad;

  // Keyboard container: keyboard SVG inset with padding inside a rounded box
  const kbInset      = 16 * S;
  const kbDrawW      = contentW - 2 * kbInset;
  const kbDrawH      = Math.round(kbDrawW * KB_H / KB_W);
  const kbBoxH       = kbDrawH + 2 * kbInset;

  // Binding table container
  const tblInset     = 16 * S;
  const tblInnerW    = contentW - 2 * tblInset;
  const tblRowH      = 28 * S;   // font-size 13 + padding 7*2
  const tblHeaderH   = 26 * S;   // font-size 11 + padding 6*2
  const tblContentH  = bindings.length > 0 ? tblHeaderH + bindings.length * tblRowH : 0;
  const tblBoxH      = bindings.length > 0 ? tblContentH + 2 * tblInset : 0;

  const mTblContentH = mouseBindings.length > 0 ? tblHeaderH + mouseBindings.length * tblRowH : 0;
  const mTblBoxH     = mouseBindings.length > 0 ? mTblContentH + 2 * tblInset : 0;
  const sMTitle      = mouseBindings.length > 0 ? FONT_TITLE : 0;
  const sMGap        = mouseBindings.length > 0 ? 10 * S : 0;
  const sMTblBox     = mTblBoxH;
  const sMGapAfter   = mouseBindings.length > 0 ? 16 * S : 0;

  const hTblContentH = hotasBindings.length > 0 ? tblHeaderH + hotasBindings.length * tblRowH : 0;
  const hTblBoxH     = hotasBindings.length > 0 ? hTblContentH + 2 * tblInset : 0;
  const sHTitle      = hotasBindings.length > 0 ? FONT_TITLE : 0;
  const sHGap        = hotasBindings.length > 0 ? 10 * S : 0;
  const sHTblBox     = hTblBoxH;
  const sHGapAfter   = hotasBindings.length > 0 ? 16 * S : 0;

  // Section heights (already in canvas px)
  const sTopPad  = 24 * S;
  const sTitle   = 28 * S;
  const sGap1    = 10 * S;
  const sSub     = 18 * S;
  const sGap2    = 16 * S;
  const sLegend  = 10 * S;
  const sGap3    = 16 * S;
  const sKbBox   = kbBoxH;
  const sGap4    = 20 * S;
  const sSep     =  2 * S;
  const sGap5    = 16 * S;
  const sKbTitle = bindings.length > 0 ? FONT_TITLE : 0;
  const sKbTitleGap = bindings.length > 0 ? 10 * S : 0;
  const sTblBox  = tblBoxH;
  const sGap6    = bindings.length > 0 ? 20 * S : 0;
  const sFooter  = 14 * S;
  const sBotPad  = 24 * S;

  const totalH = sTopPad + sTitle + sGap1 + sSub + sGap2 + sLegend + sGap3 +
                 sKbBox + sGap4 + sSep + sGap5 +
                 sKbTitle + sKbTitleGap + sTblBox + sGap6 +
                 sMTitle + sMGap + sMTblBox + sMGapAfter +
                 sHTitle + sHGap + sHTblBox + sHGapAfter +
                 sFooter + sBotPad;

  const canvas = document.createElement('canvas');
  canvas.width  = totalW;
  canvas.height = totalH;
  const ctx = canvas.getContext('2d');

  ctx.fillStyle = '#1a1a1a';
  ctx.fillRect(0, 0, totalW, totalH);

  let y = sTopPad;

  // Layout name — accent color, uppercase, bold, letter-spacing
  y += sTitle;
  ctx.font      = `bold ${FONT_TITLE}px ${FONT}`;
  ctx.fillStyle = '#e0a84b';
  if ('letterSpacing' in ctx) ctx.letterSpacing = `${Math.round(0.05 * FONT_TITLE)}px`;
  ctx.fillText((layoutName || t('layoutNameDefault')).toUpperCase(), pad, y);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  y += sGap1;

  // Format name (subtitle)
  y += sSub;
  ctx.font      = `${FONT_SUB}px ${FONT}`;
  ctx.fillStyle = '#777';
  ctx.fillText(resolveAction(format.name, t) || t('exportFormatFallback'), pad, y);
  y += sGap2;

  // Legend
  drawLegend(ctx, pad, y, kc, settings.splitModifiers, S);
  y += sLegend + sGap3;

  // Keyboard container box
  fillRoundRect  (ctx, pad, y, contentW, kbBoxH, BOX_RADIUS, '#111');
  strokeRoundRect(ctx, pad, y, contentW, kbBoxH, BOX_RADIUS, '#3a3a3a', S);
  await svgToCanvas(ctx, buildKeyboardSVG(bindings, kc, settings),
    pad + kbInset, y + kbInset, kbDrawW, kbDrawH);
  y += sKbBox + sGap4;

  // Separator
  ctx.strokeStyle = '#333';
  ctx.lineWidth   = S;
  ctx.beginPath();
  ctx.moveTo(pad, y);
  ctx.lineTo(pad + contentW, y);
  ctx.stroke();
  y += sSep + sGap5;

  // Keyboard bindings section title + table
  if (bindings.length > 0) {
    ctx.font      = `bold ${FONT_SUB}px ${FONT}`;
    ctx.fillStyle = '#e0a84b';
    y += sKbTitle;
    ctx.fillText(t('bindingsTitle').toUpperCase(), pad, y);
    y += sKbTitleGap;
    fillRoundRect  (ctx, pad, y, contentW, tblBoxH, BOX_RADIUS, '#1a1a1a');
    strokeRoundRect(ctx, pad, y, contentW, tblBoxH, BOX_RADIUS, '#3a3a3a', S);
    drawBindingTable(ctx, bindings, pad + tblInset, y + tblInset, tblInnerW, S, uiLang, null, 'key', null, kc);
    y += sTblBox + sGap6;
  }

  // Mouse bindings section
  if (mouseBindings.length > 0) {
    ctx.font      = `bold ${FONT_SUB}px ${FONT}`;
    ctx.fillStyle = '#e0a84b';
    y += sMTitle;
    ctx.fillText(t('mouseBindingsTitle').toUpperCase(), pad, y);
    y += sMGap;
    fillRoundRect  (ctx, pad, y, contentW, mTblBoxH, BOX_RADIUS, '#1a1a1a');
    strokeRoundRect(ctx, pad, y, contentW, mTblBoxH, BOX_RADIUS, '#3a3a3a', S);
    drawBindingTable(ctx, mouseBindings, pad + tblInset, y + tblInset, tblInnerW, S, uiLang, t('colButton'), 'button', b => {
      const mk = b.mouseKey ?? b.keyboardKey;
      if (!mk) return b.button;
      const lang  = settings.language ?? 'en-US';
      const label = /^Numpad\d$/.test(mk) ? `Num${mk.slice(-1)}` : resolveDisplayLabel(mk, ALL_KEY_MAP[mk], lang);
      return `${b.button} → ${label}`;
    });
    y += sMTblBox + sMGapAfter;
  }

  // HOTAS bindings section
  if (hotasBindings.length > 0) {
    ctx.font      = `bold ${FONT_SUB}px ${FONT}`;
    ctx.fillStyle = '#e0a84b';
    y += sHTitle;
    ctx.fillText(t('hotasBindingsTitle').toUpperCase(), pad, y);
    y += sHGap;
    fillRoundRect  (ctx, pad, y, contentW, hTblBoxH, BOX_RADIUS, '#1a1a1a');
    strokeRoundRect(ctx, pad, y, contentW, hTblBoxH, BOX_RADIUS, '#3a3a3a', S);
    drawHotasTable(ctx, hotasBindings, pad + tblInset, y + tblInset, tblInnerW, S, uiLang);
    y += sHTblBox + sHGapAfter;
  }

  // Footer
  ctx.font      = `${FONT_FOOTER}px ${FONT}`;
  ctx.fillStyle = '#f0c060';
  ctx.fillText(t('exportFooter'), pad, totalH - sBotPad);

  return canvas;
}

// ── Public exports ────────────────────────────────────────────────────────────

export function exportJSON(formats, layoutName, settings = {}) {
  const t = makeT(settings.uiLanguage || settings.language || 'en-US');
  const data = {
    version: 5,
    layoutName:      layoutName || '',
    physicalLayout:  settings.physicalLayout ?? 'ansi-104',
    language:        settings.language       ?? 'en-US',
    mouseModel:      settings.mouseModel     ?? 'custom',
    hotasModel:      settings.hotasModel     ?? 'custom',
    formats: formats.map(f => ({
      name: f.name,
      bindings: f.bindings.map(b => ({
        key:       exportKeyLabel(b.key),
        modifiers: b.modifiers,
        action:    resolveAction(b.action, t),
      })),
      keyColors: f.keyColors,
      mouseBindings: (Array.isArray(f.mouseBindings) ? f.mouseBindings : []).map(b => ({
        button:    b.button,
        modifiers: b.modifiers,
        action:    resolveAction(b.action, t),
        mouseKey:  b.mouseKey ?? b.keyboardKey ?? '',
      })),
      hotasBindings: (Array.isArray(f.hotasBindings) ? f.hotasBindings : []).map(b => ({
        input:      b.input,
        modifiers:  b.modifiers  ?? [],
        hotasMod:   b.hotasMod   ?? '',
        isHotasMod: b.isHotasMod ?? false,
        action:     resolveAction(b.action, t),
        hotasKey:   b.hotasKey ?? b.keyboardKey ?? '',
      })),
    })),
  };
  const filename = sanitizeFilename(layoutName || 'keybindings') + '.json';
  download(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), filename);
}

export async function exportPNG(formats, layoutName, settings) {
  const t = makeT(settings.uiLanguage || settings.language || 'en-US');
  if (formats.length === 1) {
    const canvas = await renderFormatToCanvas(formats[0], layoutName, settings);
    const blob   = await new Promise(res => canvas.toBlob(res, 'image/png'));
    const name   = sanitizeFilename(resolveAction(formats[0].name, t) || layoutName || 'keybindings') + '.png';
    download(blob, name);
    return;
  }

  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();

  const names = uniqueFilenames(formats.map(f => sanitizeFilename(resolveAction(f.name, t) || 'format')));
  for (let i = 0; i < formats.length; i++) {
    const canvas = await renderFormatToCanvas(formats[i], layoutName, settings);
    const blob   = await new Promise(res => canvas.toBlob(res, 'image/png'));
    zip.file(`${names[i]}.png`, blob);
  }

  const zipBlob = await zip.generateAsync({ type: 'blob' });
  download(zipBlob, 'keybind layouts.zip');
}

export function importFile(file, language = 'en-US') {
  const t = makeT(language);
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = e => {
      try {
        const ext = file.name.split('.').pop().toLowerCase();
        if (ext !== 'json') { reject(new Error(t('importErrUnsupported'))); return; }
        resolve(parseJSON(e.target.result));
      } catch (err) {
        // Translate known error keys; pass through anything else as-is
        reject(new Error(t(err.message) !== err.message ? t(err.message) : err.message));
      }
    };
    reader.onerror = () => reject(new Error(t('importErrRead')));
    reader.readAsText(file);
  });
}

// ── Import parsing ────────────────────────────────────────────────────────────

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const objectsIn = arr => (Array.isArray(arr) ? arr : []).filter(isObject);
const modList   = mods => (Array.isArray(mods) ? mods : []).filter(m => typeof m === 'string').slice().sort();

// Key colours end up in inline styles and in the export SVG, so accept only
// what the colour picker can produce: hex, rgb()/rgba(), or the "none" sentinel.
const COLOR_RE = /^(#[0-9a-f]{3,8}|rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*(,\s*[\d.]+\s*)?\))$/i;
function parseKeyColors(kc) {
  if (!isObject(kc)) return {};
  return Object.fromEntries(Object.entries(kc).filter(([, v]) =>
    typeof v === 'string' && (v === KEY_COLOR_NONE || COLOR_RE.test(v))));
}

function parseBindingsArray(arr, mapLabels = true) {
  return objectsIn(arr).map(b => {
    const raw = String(b.key ?? '');
    return {
      key:       mapLabels ? importKeyId(raw) : raw,
      modifiers: modList(b.modifiers),
      action:    String(b.action ?? ''),
    };
  }).filter(b => b.key);
}

function parseMouseBindingsArray(arr) {
  return objectsIn(arr).map(b => ({
    button:    String(b.button ?? ''),
    modifiers: modList(b.modifiers),
    action:    String(b.action ?? ''),
    mouseKey:  String(b.mouseKey ?? b.keyboardKey ?? ''),
  })).filter(b => b.button);
}

function parseHotasBindingsArray(arr) {
  return objectsIn(arr).map(b => ({
    input:      String(b.input ?? ''),
    modifiers:  modList(b.modifiers),
    hotasMod:   String(b.hotasMod   ?? ''),
    isHotasMod: !!b.isHotasMod,
    action:     String(b.action     ?? ''),
    hotasKey:   String(b.hotasKey ?? b.keyboardKey ?? ''),
  })).filter(b => b.input);
}

/**
 * Normalises an untrusted formats array (file import, share link, or
 * localStorage) into well-formed format objects. Non-object entries are
 * dropped and every field is coerced to the shape the app expects.
 * @param {*}       formats
 * @param {boolean} mapLabels - true for JSON exports, whose keys are display
 *                              labels; false when keys are already key IDs.
 * @returns {Array}
 */
export function sanitizeFormats(formats, mapLabels = true) {
  return objectsIn(formats).slice(0, 5).map(f => ({
    name:          String(f.name ?? ''),
    bindings:      parseBindingsArray(f.bindings, mapLabels),
    keyColors:     parseKeyColors(f.keyColors),
    mouseBindings: parseMouseBindingsArray(f.mouseBindings),
    hotasBindings: parseHotasBindingsArray(f.hotasBindings),
  }));
}

const knownOrNull  = (v, ids) => (typeof v === 'string' && ids.includes(v)) ? v : null;

/**
 * Validates the decoded payload of a share link. Share links carry raw key
 * IDs, so no label mapping is applied.
 * @returns {Object|null} sanitized layout, or null when it holds no usable formats
 */
export function sanitizeSharedLayout(data) {
  if (!isObject(data)) return null;
  const formats = sanitizeFormats(data.formats, false);
  if (formats.length === 0) return null;
  return {
    layoutName:     typeof data.layoutName === 'string' ? data.layoutName.slice(0, 60) : '',
    physicalLayout: knownOrNull(data.physicalLayout, LAYOUT_IDS),
    language:       knownOrNull(data.language, LOCALE_IDS),
    // Absent in links made before device models were shared.
    mouseModel:     knownOrNull(data.mouseModel, MOUSE_PROFILE_IDS),
    hotasModel:     knownOrNull(data.hotasModel, HOTAS_PROFILE_IDS),
    formats,
  };
}

export function parseJSON(text) {
  const data = JSON.parse(text);
  if (!isObject(data)) {
    throw new Error('importErrInvalid');
  }
  if (data.formats && Array.isArray(data.formats)) {
    const formats = sanitizeFormats(data.formats);
    if (formats.length === 0) throw new Error('importErrInvalid');
    if (data.version >= 3 && data.layoutName !== undefined) {
      return {
        type: 'full',
        data: {
          layoutName:     String(data.layoutName),
          physicalLayout: knownOrNull(data.physicalLayout, LAYOUT_IDS),
          language:       knownOrNull(data.language, LOCALE_IDS),
          mouseModel:     knownOrNull(data.mouseModel, MOUSE_PROFILE_IDS),
          hotasModel:     knownOrNull(data.hotasModel, HOTAS_PROFILE_IDS),
          formats,
        },
      };
    }
    return { type: 'formats', data: formats };
  }
  return { type: 'bindings', data: parseBindingsArray(data.bindings) };
}

// ── Utilities ─────────────────────────────────────────────────────────────────

function download(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  // Some browsers only honor a synthetic click on an anchor that's actually
  // in the document.
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking immediately after click() has been known to cancel the download
  // in some older browsers before they've finished reading the blob URL —
  // defer it instead.
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// Keeps letters and digits from any script (not just ASCII) so names typed in
// Cyrillic, Japanese, etc. survive instead of collapsing to the fallback.
export function sanitizeFilename(name) {
  return String(name).replace(/[^\p{L}\p{M}\p{N}_\s-]/gu, '').trim().replace(/\s+/g, '_').slice(0, 60) || 'keybindr';
}

// Appends _2, _3, … to repeated names (compared case-insensitively) so files
// added to a zip never overwrite each other.
export function uniqueFilenames(names) {
  const used = new Set();
  return names.map(name => {
    let candidate = name;
    for (let n = 2; used.has(candidate.toLowerCase()); n++) candidate = `${name}_${n}`;
    used.add(candidate.toLowerCase());
    return candidate;
  });
}

function escapeXml(str) {
  return String(str ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}
