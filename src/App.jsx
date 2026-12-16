import { useState, useRef, useEffect, useCallback } from 'react';
import Keyboard from './components/Keyboard';
import BindingTable from './components/BindingTable';
import MouseBindingTable from './components/MouseBindingTable';
import HOTASBindingTable from './components/HOTASBindingTable';
import FormatTabs from './components/FormatTabs';
import LayoutName from './components/LayoutName';
import LegendTri from './components/LegendTri';
import MobileWarningModal from './components/MobileWarningModal';
import AppModals from './components/AppModals';
import HeaderNav from './components/HeaderNav';
import { bindingId } from './useBindings';
import { useFormats, MOUSE_BUTTONS } from './useFormats';
import { getAllHotasInputs, DEFAULT_JOYSTICK_BUTTONS, DEFAULT_THROTTLE_BUTTONS, DEFAULT_PEDALS_BUTTONS } from './hotasConstants';
import { getMouseProfile, getProfileButtonSet } from './mouseProfiles';
import { getHotasProfile, getEffectiveHotasCounts, getHotasProfileInputSet } from './hotasProfiles';
import { useSettings, isMobile } from './useSettings';
import { exportJSON, importFile, sanitizeSharedLayout } from './export';
import { encodeShareUrl, decodeShareHash } from './share';
import { DEFAULT_BINDINGS } from './defaultBindings';
import { getKeys, getLayout as getKbLayout } from './keyboardLayouts';
import { localeUsesISO } from './keylabels';
import { TranslationContext, makeT } from './useTranslation';
import { preloadLocales } from './locales/index.js';
import { KEY_COLOR_NONE, KEY_ACCENT, KEY_ACCENT_SPLIT } from './modifierConstants';


const DEFAULT_FORMAT_NAMES   = ['__t:formatOnFoot'];
const LEGACY_FORMAT_NAMES    = ['On Foot', 'In Vehicle'];
const DEFAULT_BINDING_COUNTS = [DEFAULT_BINDINGS.length];

function hasCustomSession(formats, layoutName) {
  if (layoutName) return true;
  if (formats.length !== 1) return true;
  if (formats.some((f, i) => f.name !== DEFAULT_FORMAT_NAMES[i] && !LEGACY_FORMAT_NAMES.includes(f.name))) return true;
  if (formats.some(f => Object.keys(f.keyColors).length > 0)) return true;
  if (formats.some((f, i) => f.bindings.length !== DEFAULT_BINDING_COUNTS[i])) return true;
  return false;
}

const LAYOUT_NAME_KEY    = 'keybindr_layout_name';
const MOBILE_WARNED_KEY  = 'keybindr_mobile_warned';

// localStorage may be unavailable (private browsing, quota exceeded) — writes are
// best-effort; state still updates in memory, it just won't persist across reloads.
function safeSetItem(key, value) {
  try { localStorage.setItem(key, value); } catch { /* ignore */ }
}
function safeRemoveItem(key) {
  try { localStorage.removeItem(key); } catch { /* ignore */ }
}

// ── App ───────────────────────────────────────────────────────────────────────
export default function App() {
  const {
    formats, activeIndex, switchTo, addFormat, setFormatName, removeFormat,
    bindings, keyColors, mouseBindings, hotasBindings, recentColors,
    addOrUpdate, remove, reorderBindings, updateAction,
    replaceActiveBindings, replaceFormats, retagModifiers, removeOrphanBindings, removeOrphanMouseBindings,
    setKeyColor, clearKeyColor, addRecentColor,
    addOrUpdateMouseBinding, removeMouseBinding, updateMouseAction, reorderMouseBindings,
    addOrUpdateHotasBinding, removeHotasBinding, removeHotasModifier, updateHotasAction, reorderHotasBindings,
    removeOrphanHotasBindings,
    resetFormats,
    undo, redo, batch, beginBatch, commitBatch, rollbackBatch,
  } = useFormats();

  const { settings, setSplitModifiers, setPhysicalLayout, setLanguage, setUiLanguage, setWarnCrossFormatConflicts, setShowMouseBindings, setMouseModel, setShowHotasBindings, setHotasModel, setJoystickButtonCount, setThrottleButtonCount, setPedalsButtonCount, resetSettings } = useSettings();
  const [mouseModal,       setMouseModal]       = useState(null);
  const [hotasModal,       setHotasModal]       = useState(null);
  const [pendingMouseModel, setPendingMouseModel] = useState(null); // { id, name, orphans }
  const [pendingHotasModel, setPendingHotasModel] = useState(null); // { id, name, orphans }

  const [layoutName, setLayoutNameState] = useState(() => localStorage.getItem(LAYOUT_NAME_KEY) || '');
  const [selectedId, setSelectedId]     = useState(null);
  const [modalKey, setModalKey]         = useState(null);
  const [showHelp, setShowHelp]         = useState(false);
  const [showSettings, setShowSettings] = useState(false);
  const [showShare, setShowShare]             = useState(false);
  const [shareUrl, setShareUrl]               = useState('');
  const [pendingImport, setPendingImport]     = useState(null);
  const [pendingLayout, setPendingLayout]     = useState(null); // { id, name, orphans }
  const modalOriginalColor = useRef(undefined);

  const [activePreset, setActivePreset]   = useState(null);
  const [deleteLocked, setDeleteLocked]   = useState(false);
  const [errorMsg, setErrorMsg]           = useState(null);
  const [, forceUpdate]                   = useState(0);
  const errorTimerRef = useRef(null);

  function dismissError() {
    clearTimeout(errorTimerRef.current);
    errorTimerRef.current = null;
    setErrorMsg(null);
  }

  function showError(msg) {
    clearTimeout(errorTimerRef.current);
    setErrorMsg(msg);
    errorTimerRef.current = setTimeout(dismissError, 5000);
  }

  const [showMobileWarning, setShowMobileWarning] = useState(() => {
    return isMobile && !localStorage.getItem(MOBILE_WARNED_KEY);
  });

  useEffect(() => {
    function onKeyDown(e) {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      // Leave native text undo alone while typing.
      const el = document.activeElement;
      if (el?.tagName === 'INPUT' || el?.tagName === 'TEXTAREA' || el?.isContentEditable) return;
      // Don't change the layout underneath an open dialog.
      if (document.querySelector('.modal-backdrop')) return;
      // Compare case-insensitively: Caps Lock and Shift both report "Z".
      const key = e.key.toLowerCase();
      if (key === 'z' && !e.shiftKey) {
        e.preventDefault();
        undo();
      } else if (key === 'y' || (key === 'z' && e.shiftKey)) {
        e.preventDefault();
        redo();
      }
    }
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [undo, redo]);

  function handleLayoutNameChange(name) {
    setLayoutNameState(name);
    if (name) safeSetItem(LAYOUT_NAME_KEY, name);
    else safeRemoveItem(LAYOUT_NAME_KEY);
  }

  // Preload the active locale(s) on startup and whenever language settings change.
  // en-US is always in cache; everything else is fetched then triggers a re-render.
  useEffect(() => {
    preloadLocales(settings.uiLanguage, settings.language).then(() => forceUpdate(n => n + 1));
  }, [settings.uiLanguage, settings.language]);

  // Runs once on mount to process a shared-layout link in the URL hash.
  // Intentionally reads the initial formats/layoutName/applySharedImport —
  // this only matters at page load, and the hash is cleared via
  // replaceState() before any of those values could change.
  useEffect(() => {
    const hash = window.location.hash;
    if (!hash || !hash.includes('layout=')) return;
    decodeShareHash(hash).then(decoded => {
      // The payload comes from a URL anyone can craft — validate it like a file import.
      const result = sanitizeSharedLayout(decoded);
      if (!result) return;
      window.history.replaceState(null, '', window.location.pathname + window.location.search);
      if (hasCustomSession(formats, layoutName)) {
        setPendingImport(result);
      } else {
        applySharedImport(result);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function applySharedImport(result) {
    if (result.formats) {
      batch(() => {
        replaceFormats(result.formats);
        retagModifiers(settings.splitModifiers);
      });
    }
    if (result.layoutName !== undefined) handleLayoutNameChange(result.layoutName);
    if (result.physicalLayout) setPhysicalLayout(result.physicalLayout);
    if (result.language)       setLanguage(result.language);
    if (result.mouseModel)     setMouseModel(result.mouseModel);
    if (result.hotasModel)     setHotasModel(result.hotasModel);
    if (result.formats?.some(f => f.mouseBindings?.length > 0)) setShowMouseBindings(true);
    if (result.formats?.some(f => f.hotasBindings?.length > 0)) setShowHotasBindings(true);
    setSelectedId(null);
    setPendingImport(null);
  }

  function resetAll() {
    const keepMouseBindings = settings.showMouseBindings;
    resetSettings();
    if (keepMouseBindings) setShowMouseBindings(true);
    resetFormats();
    setSelectedId(null);
    setActivePreset(null);
    setDeleteLocked(false);
    safeRemoveItem(LAYOUT_NAME_KEY);
    setLayoutNameState('');
  }

  function handleImport(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    importFile(file, settings.uiLanguage || settings.language)
      .then(result => {
        // Replacing and retagging are one user action — one undo step.
        if (result.type === 'full') {
          batch(() => {
            replaceFormats(result.data.formats);
            retagModifiers(settings.splitModifiers);
          });
          handleLayoutNameChange(result.data.layoutName || '');
          if (result.data.physicalLayout) setPhysicalLayout(result.data.physicalLayout);
          if (result.data.language)       setLanguage(result.data.language);
          if (result.data.mouseModel)     setMouseModel(result.data.mouseModel);
          if (result.data.hotasModel)     setHotasModel(result.data.hotasModel);
          if (result.data.formats?.some(f => f.mouseBindings?.length > 0)) setShowMouseBindings(true);
          if (result.data.formats?.some(f => f.hotasBindings?.length > 0)) setShowHotasBindings(true);
        } else if (result.type === 'formats') {
          batch(() => {
            replaceFormats(result.data);
            retagModifiers(settings.splitModifiers);
          });
          if (result.data.some(f => f.mouseBindings?.length > 0)) setShowMouseBindings(true);
          if (result.data.some(f => f.hotasBindings?.length > 0)) setShowHotasBindings(true);
        } else {
          batch(() => {
            replaceActiveBindings(result.data);
            retagModifiers(settings.splitModifiers);
          });
        }
        setSelectedId(null);
        setActivePreset(null);
      })
      .catch(err => showError(err.message));
    e.target.value = '';
  }

  // In unified mode, modifier key colors are mirrored to both sides of the pair
  const UNIFIED_MOD_PAIRS = {
    ShiftLeft:    'ShiftRight',   ShiftRight:   'ShiftLeft',
    ControlLeft:  'ControlRight', ControlRight: 'ControlLeft',
    AltLeft:      'AltRight',     AltRight:     'AltLeft',
    MetaLeft:     'MetaRight',    MetaRight:    'MetaLeft',
  };

  function getModPair(keyId) {
    return !settings.splitModifiers ? (UNIFIED_MOD_PAIRS[keyId] ?? null) : null;
  }

  const handleKeyClick = useCallback((keyId) => {
    modalOriginalColor.current = keyColors[keyId];
    // Colour changes apply live while the dialog is open; group them with the
    // eventual save into one undo step (or none at all on cancel).
    beginBatch();
    setModalKey(keyId);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- beginBatch only queues a state update
  }, [keyColors]);

  function handleSave(key, mods, action) {
    if (action) {
      addOrUpdate(key, mods, action);
      setSelectedId(bindingId(key, mods));
    }
    const newColor = keyColors[key];
    if (newColor && newColor !== KEY_COLOR_NONE && newColor !== modalOriginalColor.current) {
      addRecentColor(newColor);
    }
    commitBatch();
    setModalKey(null);
  }

  function handleModalCancel() {
    // Puts back every colour touched while the dialog was open.
    rollbackBatch();
    setModalKey(null);
  }

  function handleColorChange(keyId, color) {
    if (color) setKeyColor(keyId, color);
    else clearKeyColor(keyId);
    // Mirror to the paired modifier key in unified mode
    const pair = getModPair(keyId);
    if (pair) {
      if (color) setKeyColor(pair, color);
      else clearKeyColor(pair);
    }
  }

  function handleLoadPreset(preset) {
    batch(() => {
      replaceFormats(preset.formats.map(f => ({ name: f.name, bindings: f.bindings, keyColors: f.keyColors ?? {}, mouseBindings: f.mouseBindings ?? [], hotasBindings: f.hotasBindings ?? [] })));
      retagModifiers(settings.splitModifiers);
    });
    if (preset.layoutName) handleLayoutNameChange(preset.layoutName);
    setActivePreset(preset.id);
    setDeleteLocked(true);
    setSelectedId(null);
    setMouseModel('custom');
    setHotasModel('custom');
    setShowMouseBindings(preset.formats.some(f => f.mouseBindings?.length > 0));
    setShowHotasBindings(preset.formats.some(f => f.hotasBindings?.length > 0));
  }

  const handleSelect = useCallback((id) => {
    setSelectedId(prev => prev === id ? null : id);
  }, []);

  const handleSwitchFormat = useCallback((i) => {
    switchTo(i);
    setSelectedId(null);
  }, [switchTo]);

  function closeMobileWarning() {
    safeSetItem(MOBILE_WARNED_KEY, '1');
    setShowMobileWarning(false);
  }

  const handleShare = useCallback(() => {
    encodeShareUrl(formats, layoutName, settings)
      .then(url => {
        setShareUrl(url);
        setShowShare(true);
      })
      .catch(err => showError(err.message));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- showError only touches refs and setters
  }, [formats, layoutName, settings]);

  function handleLayoutChange(newId) {
    const newKeySet = new Set(getKeys(newId).map(k => k.id));
    const orphans = formats.flatMap(f =>
      f.bindings
        .filter(b => !newKeySet.has(b.key))
        .map(b => ({ ...b, _format: f.name }))
    );
    if (orphans.length > 0) {
      setPendingLayout({ id: newId, name: getKbLayout(newId).name, orphans });
    } else {
      setPhysicalLayout(newId);
    }
  }

  const ANSI_ISO_PAIRS = {
    'ansi-104': 'iso-105',
    'iso-105':  'ansi-104',
    'tkl-ansi': 'tkl-iso',
    'tkl-iso':  'tkl-ansi',
  };

  function handleLocaleChange(newLocaleId) {
    setLanguage(newLocaleId);
    const current = settings.physicalLayout;
    const newNeedsISO = localeUsesISO(newLocaleId);
    const currentIsISO = current === 'iso-105' || current === 'tkl-iso';
    if (newNeedsISO !== currentIsISO && ANSI_ISO_PAIRS[current]) {
      handleLayoutChange(ANSI_ISO_PAIRS[current]);
    }
  }

  function handleUiLocaleChange(newLocaleId) {
    setUiLanguage(newLocaleId);
  }

  function handleMouseModelChange(newModelId) {
    const newProfile   = getMouseProfile(newModelId);
    const validButtons = getProfileButtonSet(newProfile); // null = custom (all valid)
    if (validButtons) {
      const orphans = formats.flatMap(f =>
        (Array.isArray(f.mouseBindings) ? f.mouseBindings : [])
          .filter(b => !validButtons.has(b.button))
          .map(b => ({ ...b, _format: f.name }))
      );
      if (orphans.length > 0) {
        setPendingMouseModel({ id: newModelId, name: newProfile.label, orphans });
        return;
      }
    }
    setMouseModel(newModelId);
  }

  function confirmMouseModelChange() {
    if (!pendingMouseModel) return;
    const newProfile   = getMouseProfile(pendingMouseModel.id);
    const validButtons = getProfileButtonSet(newProfile);
    if (validButtons) removeOrphanMouseBindings(validButtons);
    setMouseModel(pendingMouseModel.id);
    setPendingMouseModel(null);
  }

  function handleHotasModelChange(newModelId) {
    const newProfile = getHotasProfile(newModelId);
    const validSet   = getHotasProfileInputSet(newProfile); // null = custom (all valid)
    if (validSet) {
      const orphans = formats.flatMap(f =>
        (Array.isArray(f.hotasBindings) ? f.hotasBindings : [])
          .filter(b => !validSet.has(b.input))
          .map(b => ({ ...b, _format: f.name }))
      );
      if (orphans.length > 0) {
        setPendingHotasModel({ id: newModelId, name: newProfile.label, orphans });
        return;
      }
    }
    setHotasModel(newModelId);
  }

  function confirmHotasModelChange() {
    if (!pendingHotasModel) return;
    const newProfile = getHotasProfile(pendingHotasModel.id);
    const validSet   = getHotasProfileInputSet(newProfile);
    if (validSet) removeOrphanHotasBindings(validSet);
    setHotasModel(pendingHotasModel.id);
    setPendingHotasModel(null);
  }

  function confirmLayoutChange() {
    if (!pendingLayout) return;
    const newKeySet = new Set(getKeys(pendingLayout.id).map(k => k.id));
    removeOrphanBindings(newKeySet);
    setPhysicalLayout(pendingLayout.id);
    setSelectedId(null);
    setPendingLayout(null);
  }

  const { splitModifiers } = settings;
  const t = makeT(settings.uiLanguage || settings.language);

  const mouseProfile = getMouseProfile(settings.mouseModel ?? 'custom');

  // For named HOTAS profiles, override the three button counts so all HOTAS
  // components (modal dropdown, "first unused" logic) reflect the device's spec.
  const hotasCounts = getEffectiveHotasCounts(settings);
  const effectiveHotasSettings = (settings.hotasModel && settings.hotasModel !== 'custom')
    ? { ...settings, joystickButtonCount: hotasCounts.joystick, throttleButtonCount: hotasCounts.throttle, pedalsButtonCount: hotasCounts.pedals }
    : settings;

  // Legend colors follow modifier key custom colors, falling back to defaults
  const legColor = (hex, fallback) => (hex && hex !== KEY_COLOR_NONE) ? hex : fallback;
  const legShift  = legColor(keyColors['ShiftLeft']   || keyColors['ShiftRight'],   KEY_ACCENT.ShiftLeft);
  const legAlt    = legColor(keyColors['AltLeft']     || keyColors['AltRight'],     KEY_ACCENT.AltLeft);
  const legCtrl   = legColor(keyColors['ControlLeft'] || keyColors['ControlRight'], KEY_ACCENT.ControlLeft);
  const legShiftL = legColor(keyColors['ShiftLeft'],   KEY_ACCENT_SPLIT.ShiftLeft);
  const legShiftR = legColor(keyColors['ShiftRight'],  KEY_ACCENT_SPLIT.ShiftRight);
  const legAltL   = legColor(keyColors['AltLeft'],     KEY_ACCENT_SPLIT.AltLeft);
  const legAltR   = legColor(keyColors['AltRight'],    KEY_ACCENT_SPLIT.AltRight);
  const legCtrlL  = legColor(keyColors['ControlLeft'], KEY_ACCENT_SPLIT.ControlLeft);
  const legCtrlR  = legColor(keyColors['ControlRight'],KEY_ACCENT_SPLIT.ControlRight);

  return (
    <TranslationContext.Provider value={t}>
    <div className="app">
      <header className="app-header">
        <div className="app-title-group">
          <h1 className="app-title">Keybindr</h1>
          <div className="app-tagline">{t('tagline')}</div>
        </div>

        <HeaderNav
          t={t} formats={formats} layoutName={layoutName} settings={settings} activePreset={activePreset}
          onImportFile={handleImport}
          onSelectPreset={handleLoadPreset}
          onShare={handleShare}
          onOpenHelp={() => setShowHelp(true)}
          onOpenSettings={() => setShowSettings(true)}
          onShowError={showError}
        />
      </header>

      <LayoutName name={layoutName} onChange={handleLayoutNameChange} />

      <div className="legend-row">
        <div className="legend">
          {splitModifiers ? (
            <>
              <span className="legend-item"><LegendTri color={legShiftL} dir="shift" /> LShift</span>
              <span className="legend-item"><LegendTri color={legShiftR} dir="shift" /> RShift</span>
              <span className="legend-item"><LegendTri color={legAltL}   dir="alt"   /> LAlt</span>
              <span className="legend-item"><LegendTri color={legAltR}   dir="alt"   /> RAlt</span>
              <span className="legend-item"><LegendTri color={legCtrlL}  dir="ctrl"  /> LCtrl</span>
              <span className="legend-item"><LegendTri color={legCtrlR}  dir="ctrl"  /> RCtrl</span>
            </>
          ) : (
            <>
              <span className="legend-item"><LegendTri color={legShift} dir="shift" /> Shift</span>
              <span className="legend-item"><LegendTri color={legAlt}   dir="alt"   /> Alt</span>
              <span className="legend-item"><LegendTri color={legCtrl}  dir="ctrl"  /> Ctrl</span>
            </>
          )}
        </div>
        <FormatTabs
          formats={formats}
          activeIndex={activeIndex}
          onSwitch={handleSwitchFormat}
          onAdd={addFormat}
          onRename={setFormatName}
          onRemove={i => { removeFormat(i); setSelectedId(null); }}
        />
      </div>

      <div className="keyboard-container">
        <Keyboard
          bindings={bindings}
          selectedId={selectedId}
          onKeyClick={handleKeyClick}
          keyColors={keyColors}
          settings={settings}
          mouseBindings={mouseBindings}
          hotasBindings={hotasBindings}
        />
      </div>

      <div className="panel">
        <h2 className="panel-title">{t('bindingsTitle')} <span className="count-badge">{bindings.length}</span></h2>
        <BindingTable
          bindings={bindings}
          keyColors={keyColors}
          selectedId={selectedId}
          onSelect={handleSelect}
          onUpdateAction={updateAction}
          onRemove={remove}
          onReorder={reorderBindings}
          onOpenModal={handleKeyClick}
          settings={settings}
          locked={deleteLocked}
          onToggleLocked={setDeleteLocked}
          formats={formats}
          activeIndex={activeIndex}
        />
      </div>

      {settings.showMouseBindings && (
        <div className="panel" style={{ marginTop: 10 }}>
          <h2 className="panel-title">{t('mouseBindingsTitle')} <span className="count-badge">{mouseBindings.length}</span></h2>
          <MouseBindingTable
            mouseBindings={mouseBindings}
            settings={settings}
            locked={deleteLocked}
            onToggleLocked={setDeleteLocked}
            onUpdateAction={updateMouseAction}
            onRemove={removeMouseBinding}
            onReorder={reorderMouseBindings}
            onOpenModal={(button, modifiers) => {
              const resolvedButton = button ?? (() => {
                const used    = new Set(mouseBindings.map(b => b.button));
                const profileIds = mouseProfile.buttons?.map(b => b.id) ?? [];
                const ordered = [...profileIds, ...MOUSE_BUTTONS.filter(id => !profileIds.includes(id))];
                return ordered.find(id => !used.has(id)) ?? ordered[0];
              })();
              const existing = mouseBindings.find(b => b.button === resolvedButton && JSON.stringify(b.modifiers) === JSON.stringify(modifiers ?? []));
              setMouseModal({ button: resolvedButton, modifiers: modifiers ?? [], keyboardKey: existing?.mouseKey ?? '' });
            }}
          />
        </div>
      )}

      {settings.showHotasBindings && (
        <div className="panel" style={{ marginTop: 10 }}>
          <h2 className="panel-title">{t('hotasBindingsTitle')} <span className="count-badge">{hotasBindings.length}</span></h2>
          <HOTASBindingTable
            hotasBindings={hotasBindings}
            settings={settings}
            locked={deleteLocked}
            onToggleLocked={setDeleteLocked}
            onUpdateAction={updateHotasAction}
            onRemove={removeHotasBinding}
            onReorder={reorderHotasBindings}
            onOpenModal={(input, modifiers, hotasMod, isHotasMod) => {
              const resolvedInput = input ?? (() => {
                const used = new Set(hotasBindings.map(b => b.input));
                const all  = getAllHotasInputs(
                  hotasCounts.joystick ?? DEFAULT_JOYSTICK_BUTTONS,
                  hotasCounts.throttle ?? DEFAULT_THROTTLE_BUTTONS,
                  hotasCounts.pedals   ?? DEFAULT_PEDALS_BUTTONS,
                );
                return all.find(id => !used.has(id)) ?? all[0];
              })();
              const existing = input != null
                ? hotasBindings.find(b =>
                    b.input === resolvedInput &&
                    JSON.stringify(b.modifiers ?? []) === JSON.stringify(modifiers ?? []) &&
                    (b.hotasMod ?? '') === (hotasMod ?? '')
                  )
                : null;
              setHotasModal({
                input:        resolvedInput,
                modifiers:    modifiers   ?? [],
                hotasMod:     hotasMod    ?? '',
                isHotasMod:   isHotasMod  ?? false,
                keyboardKey:  existing?.hotasKey ?? '',
              });
            }}
          />
        </div>
      )}

      <AppModals
        hotasModal={hotasModal} hotasBindings={hotasBindings} bindings={bindings}
        effectiveHotasSettings={effectiveHotasSettings}
        onSaveHotas={(input, modifiers, action, keyboardKey, hotasMod, isHotasMod) => {
          addOrUpdateHotasBinding(input, modifiers, action, keyboardKey, hotasMod, isHotasMod);
          if (keyboardKey && !isHotasMod) addOrUpdate(keyboardKey, [], action);
          setHotasModal(null);
        }}
        onRemoveHotasModifier={(input) => { removeHotasModifier(input); setHotasModal(null); }}
        onCancelHotas={() => setHotasModal(null)}

        mouseModal={mouseModal} mouseBindings={mouseBindings} settings={settings}
        onSaveMouse={(button, modifiers, action, keyboardKey) => {
          addOrUpdateMouseBinding(button, modifiers, action, keyboardKey);
          if (keyboardKey) addOrUpdate(keyboardKey, [], action);
          setMouseModal(null);
        }}
        onCancelMouse={() => setMouseModal(null)}

        modalKey={modalKey} keyColors={keyColors} recentColors={recentColors}
        formats={formats} activeIndex={activeIndex}
        onColorChange={handleColorChange}
        onSaveKey={handleSave}
        onCancelKey={handleModalCancel}

        showHelp={showHelp} onCloseHelp={() => setShowHelp(false)}
        showShare={showShare} shareUrl={shareUrl} onCloseShare={() => setShowShare(false)}

        pendingImport={pendingImport}
        onDownloadShared={() => exportJSON(formats, layoutName, settings)}
        onConfirmSharedImport={() => applySharedImport(pendingImport)}
        onCancelSharedImport={() => setPendingImport(null)}

        showSettings={showSettings} onCloseSettings={() => setShowSettings(false)}
        settingsModalProps={{
          onToggleSplit: val => { retagModifiers(val); setSplitModifiers(val); },
          onChangeLayout: handleLayoutChange,
          onChangeLocale: handleLocaleChange,
          onChangeUiLocale: handleUiLocaleChange,
          onToggleCrossFormatWarnings: setWarnCrossFormatConflicts,
          onToggleMouseBindings: setShowMouseBindings,
          onChangeMouseModel: handleMouseModelChange,
          onToggleHotasBindings: setShowHotasBindings,
          onChangeHotasModel: handleHotasModelChange,
          onChangeJoystickButtonCount: setJoystickButtonCount,
          onChangeThrottleButtonCount: setThrottleButtonCount,
          onChangePedalsButtonCount: setPedalsButtonCount,
          onClearKeys: resetAll,
        }}

        pendingLayout={pendingLayout}
        onConfirmLayoutChange={confirmLayoutChange}
        onCancelLayoutChange={() => setPendingLayout(null)}

        pendingMouseModel={pendingMouseModel}
        onConfirmMouseModelChange={confirmMouseModelChange}
        onCancelMouseModelChange={() => setPendingMouseModel(null)}

        pendingHotasModel={pendingHotasModel}
        onConfirmHotasModelChange={confirmHotasModelChange}
        onCancelHotasModelChange={() => setPendingHotasModel(null)}
      />

      {showMobileWarning && <MobileWarningModal onClose={closeMobileWarning} />}

      {errorMsg && (
        <div className="error-toast" role="alert" onClick={dismissError}>
          {errorMsg}
        </div>
      )}

      <footer className="app-footer">
        <div className="footer-content">
          <a href="https://ko-fi.com/B0B717I6U" className="kofi-btn" target="_blank" rel="noreferrer">☕ Support on Ko-fi</a>
          <span className="footer-sep">|</span>
          <a href="https://github.com/keybindr/keybindr.github.io" className="footer-link" target="_blank" rel="noreferrer">{t('sourceCode')}</a>
          <span className="footer-sep">|</span>
          <a href="https://github.com/keybindr/keybindr.github.io/issues" className="footer-link" target="_blank" rel="noreferrer">{t('fileABug')}</a>
        </div>
      </footer>
    </div>
    </TranslationContext.Provider>
  );
}
