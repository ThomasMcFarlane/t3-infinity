/**
 * Persistent preference toggle for showing/hiding the legacy top Momento embed iframe pill (mo-6qitfr).
 *
 * Default is OFF (`false`) so only NativeBottomPill renders in production.
 * When toggled ON (`true`), ComposerWidgetSlot and WarmComposerEmbedLayer mount the legacy
 * Momento iframe pill above NativeBottomPill for side-by-side parity testing.
 *
 * Persists in `localStorage` with both cross-tab `storage` events and an in-tab custom event
 * so toggling updates every visible pane immediately without a reload.
 */

export const LEGACY_MOMENTO_PILL_STORAGE_KEY = "t3code:composer-widgets:show-legacy-momento-pill";
export const LEGACY_MOMENTO_PILL_CHANGE_EVENT = "t3:legacy-momento-pill-change";

function resolveStorage(storage) {
  if (storage !== undefined) return storage;
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function resolveWindow(windowObj) {
  if (windowObj !== undefined) return windowObj;
  return globalThis.window ?? null;
}

function parseBooleanPref(raw) {
  if (raw === true || raw === "true" || raw === "1") return true;
  if (raw === false || raw === "false" || raw === "0" || raw === null || raw === undefined || raw === "") {
    return false;
  }
  try {
    return JSON.parse(raw) === true;
  } catch {
    return false;
  }
}

export function readShowLegacyMomentoPill(storage) {
  const store = resolveStorage(storage);
  if (!store || typeof store.getItem !== "function") return false;
  try {
    return parseBooleanPref(store.getItem(LEGACY_MOMENTO_PILL_STORAGE_KEY));
  } catch {
    return false;
  }
}

export function writeShowLegacyMomentoPill(next, storage, windowObj) {
  const value = Boolean(next);
  const store = resolveStorage(storage);
  if (store && typeof store.setItem === "function") {
    try {
      store.setItem(LEGACY_MOMENTO_PILL_STORAGE_KEY, value ? "true" : "false");
    } catch {
      // Ignore quota / private-browsing storage errors.
    }
  }
  const win = resolveWindow(windowObj);
  if (win && typeof win.dispatchEvent === "function") {
    try {
      const EventCtor = typeof CustomEvent === "function" ? CustomEvent : null;
      if (EventCtor) {
        win.dispatchEvent(new EventCtor(LEGACY_MOMENTO_PILL_CHANGE_EVENT, { detail: { show: value } }));
      }
    } catch {
      // Ignore non-browser environments where CustomEvent dispatch is unavailable.
    }
  }
  return value;
}

export function createLegacyMomentoPillStore({ storage, windowObj } = {}) {
  const listeners = new Set();
  const hasExplicitStorage = storage !== undefined;
  const hasExplicitWindow = windowObj !== undefined;
  let lastNotifiedValue = readShowLegacyMomentoPill(hasExplicitStorage ? storage : undefined);

  const readCurrent = () => readShowLegacyMomentoPill(hasExplicitStorage ? storage : undefined);

  const notify = () => {
    for (const listener of [...listeners]) {
      try {
        listener();
      } catch {
        // Isolate listener failures.
      }
    }
  };

  const onStorage = (event) => {
    if (!event || event.key === null || event.key === LEGACY_MOMENTO_PILL_STORAGE_KEY) {
      const next = readCurrent();
      lastNotifiedValue = next;
      // Always notify on matching storage events so useSyncExternalStore re-checks
      // even if a pane read getSnapshot() before the browser delivered the event.
      notify();
    }
  };

  const onCustomChange = (event) => {
    const detailShow = event?.detail?.show;
    const next = typeof detailShow === "boolean"
      ? detailShow
      : readCurrent();
    if (next !== lastNotifiedValue) {
      lastNotifiedValue = next;
      notify();
    }
  };

  let attachedWin = null;
  const ensureListeners = () => {
    if (attachedWin) return;
    const win = resolveWindow(hasExplicitWindow ? windowObj : undefined);
    if (!win || typeof win.addEventListener !== "function") return;
    win.addEventListener("storage", onStorage);
    win.addEventListener(LEGACY_MOMENTO_PILL_CHANGE_EVENT, onCustomChange);
    attachedWin = win;
  };

  const detachListenersIfIdle = () => {
    if (listeners.size > 0 || !attachedWin) return;
    if (typeof attachedWin.removeEventListener === "function") {
      attachedWin.removeEventListener("storage", onStorage);
      attachedWin.removeEventListener(LEGACY_MOMENTO_PILL_CHANGE_EVENT, onCustomChange);
    }
    attachedWin = null;
  };

  return {
    getSnapshot() {
      // Pure read: never mutate lastNotifiedValue here so pending cross-tab storage
      // events cannot be swallowed as a no-op.
      return readCurrent();
    },
    setEnabled(next) {
      const value = writeShowLegacyMomentoPill(
        next,
        hasExplicitStorage ? storage : undefined,
        hasExplicitWindow ? windowObj : undefined,
      );
      if (value !== lastNotifiedValue) {
        lastNotifiedValue = value;
        notify();
      }
      return value;
    },
    toggle() {
      return this.setEnabled(!this.getSnapshot());
    },
    subscribe(listener) {
      if (typeof listener !== "function") return () => {};
      const wasIdle = listeners.size === 0;
      ensureListeners();
      if (wasIdle) {
        lastNotifiedValue = readCurrent();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        detachListenersIfIdle();
      };
    },
  };
}

let sharedLegacyMomentoPillStore = null;

export function getLegacyMomentoPillStore() {
  if (!sharedLegacyMomentoPillStore) {
    sharedLegacyMomentoPillStore = createLegacyMomentoPillStore();
  }
  return sharedLegacyMomentoPillStore;
}

export function useShowLegacyMomentoPill(React, store = getLegacyMomentoPillStore()) {
  const { useSyncExternalStore } = React;
  if (typeof useSyncExternalStore === "function") {
    return useSyncExternalStore(
      (listener) => store.subscribe(listener),
      () => store.getSnapshot(),
      () => false,
    );
  }
  return store.getSnapshot();
}

export function createLegacyMomentoPillSettingRow({
  React,
  jsx,
  SettingsRow,
  Switch,
  store = getLegacyMomentoPillStore(),
}) {
  return function LegacyMomentoPillSettingRow() {
    const showLegacy = useShowLegacyMomentoPill(React, store);
    const label = "Show legacy top Momento pill";
    const description = "Show the legacy Momento iframe pill above the native bottom pill for side-by-side parity testing. Off by default.";
    const control = jsx(Switch, {
      checked: showLegacy,
      onCheckedChange: (checked) => {
        store.setEnabled(Boolean(checked));
      },
      "aria-label": label,
      "data-t3-setting": "show-legacy-momento-pill",
    });
    return jsx(SettingsRow, {
      id: "legacy-momento-pill",
      title: label,
      description,
      devicePreference: true,
      control,
    });
  };
}
