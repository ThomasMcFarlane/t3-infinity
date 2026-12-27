/**
 * Top-right notification toast upgrade for T3 Infinity (mo-uat2wx).
 *
 * Provides:
 * 1. Persistent toast duration setting in localStorage with cross-tab and
 *    in-tab synchronization (presets, custom seconds, or permanent).
 * 2. Smooth GPU-composited bottom-border countdown timer bar with hover and
 *    dropdown-open pause/resume.
 * 3. "Open thread" split-button with directional split-panel dropdown
 *    (Open to the left / right / top / bottom) dispatching `t3-split-add-chat`.
 * 4. Explicit accessible Close button (`aria-label="Close notification"`).
 * 5. Clean Settings row component for T3 Settings -> Notifications.
 */

export const STORAGE_KEY_TOAST_DURATION = "t3-infinity:toast-duration:v1";
export const TOAST_DURATION_EVENT = "t3-infinity:toast-duration-change";
export const SPLIT_ADD_CHAT_EVENT = "t3-split-add-chat";

export const DEFAULT_TOAST_DURATION_MS = 5000;
export const CUSTOM_MIN_SECONDS = 1;
export const MAX_TIMEOUT_MS = 2147483647;

export const TOAST_DURATION_PRESETS = Object.freeze([
  Object.freeze({ id: "5s", label: "5 seconds", ms: 5000 }),
  Object.freeze({ id: "10s", label: "10 seconds", ms: 10000 }),
  Object.freeze({ id: "15s", label: "15 seconds", ms: 15000 }),
  Object.freeze({ id: "30s", label: "30 seconds", ms: 30000 }),
  Object.freeze({ id: "1m", label: "1 minute", ms: 60000 }),
  Object.freeze({ id: "2m", label: "2 minutes", ms: 120000 }),
  Object.freeze({ id: "5m", label: "5 minutes", ms: 300000 }),
]);

export const SPLIT_OPEN_OPTIONS = Object.freeze([
  Object.freeze({ zone: "left", label: "Open to the left" }),
  Object.freeze({ zone: "right", label: "Open to the right" }),
  Object.freeze({ zone: "top", label: "Open to the top" }),
  Object.freeze({ zone: "bottom", label: "Open to the bottom" }),
]);

export const DEFAULT_TOAST_DURATION_CONFIG = Object.freeze({
  mode: "preset",
  preset: "5s",
  customSeconds: 10,
});

const PRESET_BY_ID = new Map(TOAST_DURATION_PRESETS.map((p) => [p.id, p]));
const PRESET_MS_TO_ID = new Map(TOAST_DURATION_PRESETS.map((p) => [p.ms, p.id]));

function getDefaultStorage() {
  try {
    if (typeof window !== "undefined" && window.localStorage) {
      return window.localStorage;
    }
    if (typeof globalThis !== "undefined" && globalThis.localStorage) {
      return globalThis.localStorage;
    }
  } catch {
    // Ignore storage access errors in restricted environments.
  }
  return null;
}

/**
 * Clamp and validate a custom duration in seconds.
 */
export function validateCustomSeconds(raw) {
  let num;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) {
      return { valid: false, value: null, error: "Enter a number of seconds." };
    }
    if (!Number.isInteger(raw)) {
      return {
        valid: false,
        value: null,
        error: `Enter a whole number of seconds (${CUSTOM_MIN_SECONDS} or more).`,
      };
    }
    num = raw;
  } else {
    const trimmed = String(raw ?? "").trim();
    if (trimmed === "") {
      return { valid: false, value: null, error: "Enter a number of seconds." };
    }
    if (!/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isFinite(parsed) && parsed < 0) {
        return {
          valid: false,
          value: null,
          error: `Must be at least ${CUSTOM_MIN_SECONDS} second.`,
        };
      }
      if (Number.isFinite(parsed)) {
        return {
          valid: false,
          value: null,
          error: `Enter a whole number of seconds (${CUSTOM_MIN_SECONDS} or more).`,
        };
      }
      return { valid: false, value: null, error: "Enter a number of seconds." };
    }
    num = Number(trimmed);
    if (!Number.isSafeInteger(num)) {
      return {
        valid: false,
        value: null,
        error: "Enter a smaller whole number of seconds.",
      };
    }
  }
  if (num < CUSTOM_MIN_SECONDS || !Number.isSafeInteger(num)) {
    return {
      valid: false,
      value: null,
      error: `Must be at least ${CUSTOM_MIN_SECONDS} second.`,
    };
  }
  return { valid: true, value: num, error: null };
}

/**
 * Normalise an arbitrary parsed object into a valid toast duration config.
 */
export function normalizeToastDurationConfig(raw) {
  if (!raw || typeof raw !== "object") {
    return { ...DEFAULT_TOAST_DURATION_CONFIG };
  }
  const mode = raw.mode;
  if (mode === "permanent") {
    const customCheck = validateCustomSeconds(raw.customSeconds);
    return {
      mode: "permanent",
      preset: PRESET_BY_ID.has(raw.preset) ? raw.preset : "5s",
      customSeconds: customCheck.valid ? customCheck.value : DEFAULT_TOAST_DURATION_CONFIG.customSeconds,
    };
  }
  if (mode === "custom") {
    const check = validateCustomSeconds(raw.customSeconds);
    return {
      mode: "custom",
      preset: PRESET_BY_ID.has(raw.preset) ? raw.preset : "5s",
      customSeconds: check.valid ? check.value : DEFAULT_TOAST_DURATION_CONFIG.customSeconds,
    };
  }
  if (mode === "preset" && PRESET_BY_ID.has(raw.preset)) {
    const customCheck = validateCustomSeconds(raw.customSeconds);
    return {
      mode: "preset",
      preset: raw.preset,
      customSeconds: customCheck.valid ? customCheck.value : DEFAULT_TOAST_DURATION_CONFIG.customSeconds,
    };
  }
  if (PRESET_BY_ID.has(raw.preset)) {
    return {
      mode: "preset",
      preset: raw.preset,
      customSeconds: DEFAULT_TOAST_DURATION_CONFIG.customSeconds,
    };
  }
  return { ...DEFAULT_TOAST_DURATION_CONFIG };
}

/**
 * Resolve a duration config to milliseconds, or `null` when Permanent.
 */
export function resolveToastDurationMs(config) {
  const normalized = normalizeToastDurationConfig(config);
  if (normalized.mode === "permanent") return null;
  if (normalized.mode === "custom") {
    return normalized.customSeconds * 1000;
  }
  const preset = PRESET_BY_ID.get(normalized.preset);
  return preset ? preset.ms : DEFAULT_TOAST_DURATION_MS;
}

/**
 * Convert a dropdown select value ("5s".."5m", "custom", "permanent") to a config.
 */
export function configFromSelectValue(value, currentConfig = DEFAULT_TOAST_DURATION_CONFIG) {
  const current = normalizeToastDurationConfig(currentConfig);
  if (value === "permanent") {
    return { ...current, mode: "permanent" };
  }
  if (value === "custom") {
    return { ...current, mode: "custom" };
  }
  if (PRESET_BY_ID.has(value)) {
    return { ...current, mode: "preset", preset: value };
  }
  return { ...DEFAULT_TOAST_DURATION_CONFIG };
}

/**
 * Return the active dropdown select value for a config.
 */
export function selectValueFromConfig(config) {
  const normalized = normalizeToastDurationConfig(config);
  if (normalized.mode === "permanent") return "permanent";
  if (normalized.mode === "custom") return "custom";
  return normalized.preset;
}

/**
 * Read the persisted toast duration config from localStorage.
 */
export function readToastDurationConfig(storage = getDefaultStorage(), key = STORAGE_KEY_TOAST_DURATION) {
  if (!storage || typeof storage.getItem !== "function") {
    return { ...DEFAULT_TOAST_DURATION_CONFIG };
  }
  try {
    const raw = storage.getItem(key);
    if (!raw) return { ...DEFAULT_TOAST_DURATION_CONFIG };
    const parsed = JSON.parse(raw);
    return normalizeToastDurationConfig(parsed);
  } catch {
    return { ...DEFAULT_TOAST_DURATION_CONFIG };
  }
}

/**
 * Read the effective toast duration in ms (or `null` for Permanent).
 */
export function getConfiguredToastDurationMs(storage = getDefaultStorage(), key = STORAGE_KEY_TOAST_DURATION) {
  return resolveToastDurationMs(readToastDurationConfig(storage, key));
}

/**
 * Persist a toast duration config and broadcast an in-tab change event.
 */
export function writeToastDurationConfig(
  config,
  storage = getDefaultStorage(),
  key = STORAGE_KEY_TOAST_DURATION,
  targetWindow = typeof window !== "undefined" ? window : null,
) {
  const normalized = normalizeToastDurationConfig(config);
  if (storage && typeof storage.setItem === "function") {
    try {
      storage.setItem(key, JSON.stringify(normalized));
    } catch {
      return normalized;
    }
  }
  if (targetWindow && typeof targetWindow.dispatchEvent === "function" && typeof CustomEvent === "function") {
    try {
      targetWindow.dispatchEvent(new CustomEvent(TOAST_DURATION_EVENT, { detail: normalized }));
    } catch {
      // Ignore synthetic event errors in minimal test environments.
    }
  }
  return normalized;
}

/**
 * Subscribe to toast duration changes from this tab or other tabs.
 */
export function subscribeToastDurationConfig(
  listener,
  targetWindow = typeof window !== "undefined" ? window : null,
  storage = getDefaultStorage(),
  key = STORAGE_KEY_TOAST_DURATION,
) {
  if (typeof listener !== "function" || !targetWindow || typeof targetWindow.addEventListener !== "function") {
    return () => {};
  }
  const onLocal = (event) => {
    const next = event?.detail ? normalizeToastDurationConfig(event.detail) : readToastDurationConfig(storage, key);
    listener(next);
  };
  const onStorage = (event) => {
    if (event?.key && event.key !== key) return;
    listener(readToastDurationConfig(storage, key));
  };
  targetWindow.addEventListener(TOAST_DURATION_EVENT, onLocal);
  targetWindow.addEventListener("storage", onStorage);
  return () => {
    targetWindow.removeEventListener(TOAST_DURATION_EVENT, onLocal);
    targetWindow.removeEventListener("storage", onStorage);
  };
}

/**
 * Resolve the effective auto-dismiss duration (ms or null for permanent) for a toast.
 *
 * - If the toast is an upgraded notification toast (`data.t3NotificationToast`),
 *   ignore Base UI's `timeout: 0` suppression flag and follow the user's configured
 *   duration (unless `data.t3Permanent === true` or `configuredMs === null`).
 * - For non-notification toasts, `timeout === 0` means permanent.
 * - If the toast explicitly sets `data.dismissAfterVisibleMs` > 0, honour it.
 * - Otherwise fall back to the configured duration when positive, or null for permanent.
 */
export function getToastEffectiveDurationMs(toast, configuredMs) {
  if (toast?.data?.t3NotificationToast) {
    if (toast.data.t3Permanent === true) return null;
    if (configuredMs === null) return null;
    return typeof configuredMs === "number" && configuredMs > 0
      ? configuredMs
      : DEFAULT_TOAST_DURATION_MS;
  }
  if (toast?.timeout === 0) return null;
  if (typeof toast?.data?.dismissAfterVisibleMs === "number" && toast.data.dismissAfterVisibleMs > 0) {
    return toast.data.dismissAfterVisibleMs;
  }
  if (configuredMs === null) return null;
  if (typeof configuredMs === "number" && configuredMs > 0) return configuredMs;
  return DEFAULT_TOAST_DURATION_MS;
}

/**
 * Human-readable summary of the active duration setting.
 */
export function formatToastDurationLabel(config) {
  const normalized = normalizeToastDurationConfig(config);
  if (normalized.mode === "permanent") return "Permanent";
  if (normalized.mode === "custom") {
    const s = normalized.customSeconds;
    return s === 1 ? "1 second" : `${s} seconds`;
  }
  const preset = PRESET_BY_ID.get(normalized.preset);
  if (preset) return preset.label;
  return "5 seconds";
}

/**
 * Match a millisecond value to a preset id if exact.
 */
export function presetIdForMs(ms) {
  return PRESET_MS_TO_ID.get(ms) ?? null;
}

/**
 * Build the scoped thread key expected by `t3-split-add-chat`.
 */
export function buildSplitThreadKey(threadRef) {
  if (!threadRef || typeof threadRef !== "object") return null;
  const environmentId = String(threadRef.environmentId ?? "").trim();
  const threadId = String(threadRef.threadId ?? "").trim();
  if (!environmentId || !threadId) return null;
  return `${environmentId}:${threadId}`;
}

/**
 * Dispatch a directional split-open event to T3's existing split workspace handler.
 */
export function dispatchOpenThreadSplit(
  threadRef,
  zone,
  targetWindow = typeof window !== "undefined" ? window : null,
) {
  const key = buildSplitThreadKey(threadRef);
  if (!key) return false;
  const validZone = SPLIT_OPEN_OPTIONS.some((opt) => opt.zone === zone) ? zone : "right";
  if (!targetWindow || typeof targetWindow.dispatchEvent !== "function" || typeof CustomEvent !== "function") {
    return false;
  }
  targetWindow.dispatchEvent(new CustomEvent(SPLIT_ADD_CHAT_EVENT, {
    detail: { key, zone: validZone, allowFromModal: true },
  }));
  return true;
}

/**
 * Build split-pane direction metadata for menu accessibility.
 */
export function getSplitMenuOptionId(toastId, zone) {
  return `t3-toast-split-${String(toastId ?? "default")}-${zone}`;
}

/**
 * Shared pause-state registry per toast ID so hover and open dropdown menu
 * cleanly coordinate across the countdown bar and auto-dismiss timer.
 */
const toastPauseState = new Map();

function getOrCreatePauseRecord(toastId) {
  let rec = toastPauseState.get(toastId);
  if (!rec) {
    rec = { hovered: false, menuOpen: false, listeners: new Set() };
    toastPauseState.set(toastId, rec);
  }
  return rec;
}

function prunePauseRecordIfIdle(toastId, rec) {
  if (rec && rec.listeners.size === 0 && !rec.hovered && !rec.menuOpen) {
    toastPauseState.delete(toastId);
  }
}

export function setToastHoverPaused(toastId, paused) {
  if (!toastId) return;
  const next = Boolean(paused);
  const existing = toastPauseState.get(toastId);
  if (!next && !existing) return;
  const rec = existing ?? getOrCreatePauseRecord(toastId);
  if (rec.hovered === next) {
    prunePauseRecordIfIdle(toastId, rec);
    return;
  }
  const prevCombined = rec.hovered || rec.menuOpen;
  rec.hovered = next;
  const nextCombined = rec.hovered || rec.menuOpen;
  if (prevCombined !== nextCombined) {
    for (const fn of rec.listeners) fn(nextCombined);
  }
  prunePauseRecordIfIdle(toastId, rec);
}

export function setToastMenuPaused(toastId, paused) {
  if (!toastId) return;
  const next = Boolean(paused);
  const existing = toastPauseState.get(toastId);
  if (!next && !existing) return;
  const rec = existing ?? getOrCreatePauseRecord(toastId);
  if (rec.menuOpen === next) {
    prunePauseRecordIfIdle(toastId, rec);
    return;
  }
  const prevCombined = rec.hovered || rec.menuOpen;
  rec.menuOpen = next;
  const nextCombined = rec.hovered || rec.menuOpen;
  if (prevCombined !== nextCombined) {
    for (const fn of rec.listeners) fn(nextCombined);
  }
  prunePauseRecordIfIdle(toastId, rec);
}

export function isToastPaused(toastId) {
  const rec = toastPauseState.get(toastId);
  return Boolean(rec && (rec.hovered || rec.menuOpen));
}

export function subscribeToastPaused(toastId, listener) {
  if (!toastId || typeof listener !== "function") return () => {};
  const rec = getOrCreatePauseRecord(toastId);
  rec.listeners.add(listener);
  return () => {
    rec.listeners.delete(listener);
    prunePauseRecordIfIdle(toastId, rec);
  };
}

export function clearToastPauseState(toastId) {
  toastPauseState.delete(toastId);
}

export function getToastPauseStateSize() {
  return toastPauseState.size;
}

/**
 * Lightweight countdown timer controller used by React hook and unit tests.
 */
export function createToastCountdownController({
  durationMs,
  onExpire,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (id) => clearTimeout(id),
}) {
  let remainingMs = typeof durationMs === "number" && durationMs > 0 ? durationMs : 0;
  let startedAt = null;
  let timerId = null;
  let paused = false;
  let disposed = false;
  let expired = false;

  const stopTimer = () => {
    if (timerId !== null) {
      clearTimer(timerId);
      timerId = null;
    }
  };

  const expire = () => {
    if (disposed || expired) return;
    expired = true;
    remainingMs = 0;
    startedAt = null;
    stopTimer();
    if (typeof onExpire === "function") onExpire();
  };

  const start = () => {
    if (disposed || expired || paused || startedAt !== null) return;
    if (remainingMs <= 0) {
      expire();
      return;
    }
    startedAt = now();
    stopTimer();
    const isChunked = remainingMs > MAX_TIMEOUT_MS;
    const delay = isChunked ? MAX_TIMEOUT_MS : remainingMs;
    timerId = setTimer(() => {
      if (isChunked) {
        const elapsed = startedAt !== null ? Math.max(0, now() - startedAt) : delay;
        remainingMs = Math.max(0, remainingMs - elapsed);
      } else {
        remainingMs = 0;
      }
      startedAt = null;
      timerId = null;
      if (remainingMs > 0) {
        start();
        return;
      }
      expire();
    }, delay);
  };

  const pause = () => {
    if (paused || disposed || expired) return;
    paused = true;
    if (startedAt !== null) {
      remainingMs = Math.max(0, remainingMs - Math.max(0, now() - startedAt));
      startedAt = null;
    }
    stopTimer();
  };

  const resume = () => {
    if (!paused || disposed || expired) return;
    paused = false;
    start();
  };

  const dispose = () => {
    disposed = true;
    startedAt = null;
    stopTimer();
  };

  const getRemainingMs = () => {
    if (startedAt !== null) {
      return Math.max(0, remainingMs - Math.max(0, now() - startedAt));
    }
    return remainingMs;
  };

  return {
    start,
    pause,
    resume,
    dispose,
    getRemainingMs,
    isPaused: () => paused,
    isExpired: () => expired,
  };
}

function isDocumentPaused() {
  const docHidden = typeof document !== "undefined" && document.visibilityState !== "visible";
  const docBlurred =
    typeof document !== "undefined" && typeof document.hasFocus === "function" && !document.hasFocus();
  return docHidden || docBlurred;
}

/**
 * Render the bottom-border GPU-composited countdown bar + auto-dismiss timer.
 * Hides cleanly when duration is null (Permanent).
 */
export function ToastCountdownBar({
  React,
  jsx,
  toastId,
  durationMs,
  onDismiss,
  toastType = "info",
  followConfiguredDuration = false,
  isPermanentToast = false,
}) {
  const { useEffect, useRef, useState } = React;
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  const [configuredDurationMs, setConfiguredDurationMs] = useState(() =>
    followConfiguredDuration ? getConfiguredToastDurationMs() : undefined,
  );
  const [paused, setPaused] = useState(() => isToastPaused(toastId) || isDocumentPaused());

  useEffect(() => {
    if (!followConfiguredDuration) return;
    setConfiguredDurationMs(getConfiguredToastDurationMs());
    return subscribeToastDurationConfig((nextConfig) => {
      setConfiguredDurationMs(resolveToastDurationMs(nextConfig));
    });
  }, [followConfiguredDuration]);

  useEffect(() => {
    return () => {
      clearToastPauseState(toastId);
    };
  }, [toastId]);

  const effectiveDurationMs = isPermanentToast
    ? null
    : followConfiguredDuration
      ? configuredDurationMs
      : durationMs;

  useEffect(() => {
    const computePaused = (event) => {
      if (isToastPaused(toastId)) return true;
      if (event?.type === "blur") return true;
      if (event?.type === "focus") {
        return typeof document !== "undefined" && document.visibilityState !== "visible";
      }
      return isDocumentPaused();
    };

    if (!effectiveDurationMs || effectiveDurationMs <= 0) {
      setPaused(computePaused());
      return undefined;
    }

    const controller = createToastCountdownController({
      durationMs: effectiveDurationMs,
      onExpire: () => {
        clearToastPauseState(toastId);
        onDismissRef.current?.(toastId);
      },
    });

    const syncPause = (event) => {
      const nextPaused = computePaused(event);
      setPaused(nextPaused);
      if (nextPaused) {
        controller.pause();
      } else {
        controller.resume();
      }
    };

    const unsubPause = subscribeToastPaused(toastId, () => syncPause());
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", syncPause);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("focus", syncPause);
      window.addEventListener("blur", syncPause);
    }

    const initialPaused = computePaused();
    setPaused(initialPaused);
    if (initialPaused) {
      controller.pause();
    } else {
      controller.start();
    }

    return () => {
      unsubPause();
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", syncPause);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("focus", syncPause);
        window.removeEventListener("blur", syncPause);
      }
      controller.dispose();
    };
  }, [toastId, effectiveDurationMs]);

  if (!effectiveDurationMs || effectiveDurationMs <= 0) {
    return null;
  }

  return jsx("div", {
    className: "t3-toast-countdown-track",
    "aria-hidden": "true",
    "data-t3-toast-countdown": "true",
    "data-t3-toast-type": toastType || "info",
    "data-t3-toast-paused": paused ? "true" : "false",
    children: jsx(
      "div",
      {
        className: "t3-toast-countdown-bar",
        style: {
          animationDuration: `${effectiveDurationMs}ms`,
          animationPlayState: paused ? "paused" : "running",
        },
      },
      String(effectiveDurationMs),
    ),
  });
}

/**
 * Render the "Open thread" split-button with directional dropdown menu.
 */
export function ToastSplitActionButton({
  React,
  jsx,
  jsxs,
  toastId,
  label = "Open thread",
  onPrimaryClick,
  threadRef,
  onClose,
}) {
  const { useEffect, useRef, useState } = React;
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const pendingFocusRef = useRef("first");
  const menuId = `t3-toast-split-menu-${String(toastId ?? "default")}`;

  useEffect(() => {
    setToastMenuPaused(toastId, open);
    return () => {
      if (open) setToastMenuPaused(toastId, false);
    };
  }, [toastId, open]);

  const getMenuItems = () => {
    const menu = menuRef.current;
    if (!menu || typeof menu.querySelectorAll !== "function") return [];
    return Array.from(menu.querySelectorAll('[role="menuitem"]'));
  };

  useEffect(() => {
    if (!open) return;
    const items = getMenuItems();
    if (items.length > 0) {
      const target = pendingFocusRef.current === "last" ? items[items.length - 1] : items[0];
      target?.focus?.();
    }
    pendingFocusRef.current = "first";

    const onPointerDown = (event) => {
      const el = rootRef.current;
      if (el && typeof el.contains === "function" && el.contains(event.target)) return;
      setOpen(false);
    };
    const onKeyDown = (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus?.();
      }
    };
    const onFocusOut = (event) => {
      const el = rootRef.current;
      const related = event?.relatedTarget;
      if (!el || typeof el.contains !== "function") return;
      if (related && el.contains(related)) return;
      setOpen(false);
    };
    const el = rootRef.current;
    if (el && typeof el.addEventListener === "function") {
      el.addEventListener("focusout", onFocusOut);
    }
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      if (el && typeof el.removeEventListener === "function") {
        el.removeEventListener("focusout", onFocusOut);
      }
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  const handleMenuKeyDown = (event) => {
    const items = getMenuItems();
    if (items.length === 0) return;
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const currentIndex = items.indexOf(active);
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      const next = currentIndex >= 0 ? (currentIndex + 1) % items.length : 0;
      items[next]?.focus?.();
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      const prev = currentIndex >= 0 ? (currentIndex - 1 + items.length) % items.length : items.length - 1;
      items[prev]?.focus?.();
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      event.stopPropagation();
      items[0]?.focus?.();
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      event.stopPropagation();
      items[items.length - 1]?.focus?.();
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      const targetIndex = currentIndex >= 0 ? currentIndex : -1;
      if (targetIndex >= 0) {
        event.preventDefault();
        event.stopPropagation();
        const item = items[targetIndex];
        const zone = item?.getAttribute?.("data-split-zone") ?? SPLIT_OPEN_OPTIONS[targetIndex]?.zone;
        if (zone) {
          handleSplitSelect(zone, event);
        } else {
          item?.click?.();
        }
      }
    }
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      event.stopPropagation();
      if (open) {
        const items = getMenuItems();
        items[0]?.focus?.();
      } else {
        pendingFocusRef.current = "first";
        setOpen(true);
      }
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      event.stopPropagation();
      if (open) {
        const items = getMenuItems();
        items[items.length - 1]?.focus?.();
      } else {
        pendingFocusRef.current = "last";
        setOpen(true);
      }
    }
  };

  const handleSplitSelect = (zone, event) => {
    event?.stopPropagation?.();
    setOpen(false);
    dispatchOpenThreadSplit(threadRef, zone);
    if (typeof onClose === "function") onClose(toastId);
  };

  return jsxs("div", {
    ref: rootRef,
    className: "t3-toast-split-btn",
    "data-t3-toast-split": "true",
    children: [
      jsx("button", {
        type: "button",
        className: "t3-toast-split-primary",
        "data-slot": "toast-action",
        onClick: (event) => {
          event?.stopPropagation?.();
          setOpen(false);
          if (typeof onPrimaryClick === "function") onPrimaryClick(event);
        },
        children: label,
      }),
      jsx("button", {
        ref: triggerRef,
        type: "button",
        className: "t3-toast-split-toggle",
        "aria-label": "Open thread in split panel",
        "aria-haspopup": "menu",
        "aria-expanded": open ? "true" : "false",
        "aria-controls": open ? menuId : undefined,
        onKeyDown: handleTriggerKeyDown,
        onClick: (event) => {
          event?.stopPropagation?.();
          pendingFocusRef.current = "first";
          setOpen((prev) => !prev);
        },
        children: jsx("svg", {
          width: "12",
          height: "12",
          viewBox: "0 0 12 12",
          fill: "none",
          "aria-hidden": "true",
          children: jsx("path", {
            d: "M3 4.5L6 7.5L9 4.5",
            stroke: "currentColor",
            strokeWidth: "1.6",
            strokeLinecap: "round",
            strokeLinejoin: "round",
          }),
        }),
      }),
      open
        ? jsx("div", {
            ref: menuRef,
            id: menuId,
            role: "menu",
            "aria-label": "Split panel direction",
            className: "t3-toast-split-menu",
            "data-t3-toast-split-menu": "true",
            onKeyDown: handleMenuKeyDown,
            children: SPLIT_OPEN_OPTIONS.map((opt) =>
              jsx("button", {
                key: opt.zone,
                id: getSplitMenuOptionId(toastId, opt.zone),
                type: "button",
                role: "menuitem",
                tabIndex: -1,
                className: "t3-toast-split-item",
                "data-split-zone": opt.zone,
                onClick: (event) => handleSplitSelect(opt.zone, event),
                children: opt.label,
              }),
            ),
          })
        : null,
    ],
  });
}

/**
 * Settings row rendered inside T3 Settings -> Notifications.
 */
export function ToastDurationSettingsRow({ React, jsx, jsxs }) {
  const { useEffect, useState } = React;
  const [config, setConfig] = useState(() => readToastDurationConfig());
  const [customDraft, setCustomDraft] = useState(() => String(readToastDurationConfig().customSeconds));
  const [error, setError] = useState(null);

  useEffect(() => {
    return subscribeToastDurationConfig((next) => {
      setConfig(next);
      setCustomDraft(String(next.customSeconds));
      setError(null);
    });
  }, []);

  const activeSelect = selectValueFromConfig(config);

  const handleSelectChange = (event) => {
    const val = event?.target?.value;
    const next = configFromSelectValue(val, config);
    setConfig(next);
    setError(null);
    if (next.mode === "custom") {
      setCustomDraft(String(next.customSeconds));
    }
    writeToastDurationConfig(next);
  };

  const handleCustomChange = (event) => {
    const raw = String(event?.target?.value ?? "");
    setCustomDraft(raw);
    const check = validateCustomSeconds(raw);
    if (!check.valid) {
      setError(check.error);
      return;
    }
    setError(null);
    const next = { ...config, mode: "custom", customSeconds: check.value };
    setConfig(next);
    writeToastDurationConfig(next);
  };

  return jsxs("div", {
    className: "t3-toast-duration-setting",
    "data-t3-toast-duration-setting": "true",
    children: [
      jsxs("div", {
        className: "t3-toast-duration-info",
        children: [
          jsx("div", {
            className: "t3-toast-duration-title",
            children: "Toast duration",
          }),
          jsx("div", {
            className: "t3-toast-duration-desc",
            children: "How long in-app notification toasts stay visible before dismissing.",
          }),
        ],
      }),
      jsxs("div", {
        className: "t3-toast-duration-controls",
        children: [
          jsxs("select", {
            className: "t3-toast-duration-select",
            "aria-label": "Toast duration",
            value: activeSelect,
            onChange: handleSelectChange,
            children: [
              TOAST_DURATION_PRESETS.map((preset) =>
                jsx("option", { key: preset.id, value: preset.id, children: preset.label }),
              ),
              jsx("option", { value: "custom", children: "Custom" }),
              jsx("option", { value: "permanent", children: "Permanent" }),
            ],
          }),
          activeSelect === "custom"
            ? jsxs("div", {
                className: "t3-toast-duration-custom",
                children: [
                  jsx("input", {
                    type: "number",
                    className: "t3-toast-duration-input",
                    "aria-label": "Custom toast duration in seconds",
                    "aria-invalid": error ? "true" : "false",
                    min: CUSTOM_MIN_SECONDS,
                    step: 1,
                    value: customDraft,
                    onChange: handleCustomChange,
                  }),
                  jsx("span", {
                    className: "t3-toast-duration-unit",
                    children: "seconds",
                  }),
                ],
              })
            : null,
          error
            ? jsx("div", {
                className: "t3-toast-duration-error",
                role: "alert",
                children: error,
              })
            : null,
        ],
      }),
    ],
  });
}
