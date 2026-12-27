import test from "node:test";
import assert from "node:assert/strict";

import {
  CUSTOM_MAX_SECONDS,
  CUSTOM_MIN_SECONDS,
  DEFAULT_TOAST_DURATION_CONFIG,
  DEFAULT_TOAST_DURATION_MS,
  SPLIT_ADD_CHAT_EVENT,
  SPLIT_OPEN_OPTIONS,
  STORAGE_KEY_TOAST_DURATION,
  TOAST_DURATION_EVENT,
  TOAST_DURATION_PRESETS,
  buildSplitThreadKey,
  clearToastPauseState,
  configFromSelectValue,
  createToastCountdownController,
  dispatchOpenThreadSplit,
  formatToastDurationLabel,
  getConfiguredToastDurationMs,
  getSplitMenuOptionId,
  getToastEffectiveDurationMs,
  getToastPauseStateSize,
  isToastPaused,
  normalizeToastDurationConfig,
  presetIdForMs,
  readToastDurationConfig,
  resolveToastDurationMs,
  selectValueFromConfig,
  setToastHoverPaused,
  setToastMenuPaused,
  subscribeToastDurationConfig,
  subscribeToastPaused,
  ToastCountdownBar,
  ToastDurationSettingsRow,
  ToastSplitActionButton,
  validateCustomSeconds,
  writeToastDurationConfig,
} from "../src/toast-upgrade.mjs";

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map,
  };
}

function makeFakeWindow() {
  const listeners = new Map();
  const dispatched = [];
  return {
    dispatched,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      dispatched.push(event);
      for (const fn of listeners.get(event.type) ?? []) {
        fn(event);
      }
      return true;
    },
  };
}

test("presets include expected seconds and minutes durations", () => {
  const ids = TOAST_DURATION_PRESETS.map((p) => p.id);
  assert.deepEqual(ids, ["5s", "10s", "15s", "30s", "1m", "2m", "5m"]);
  assert.equal(resolveToastDurationMs({ mode: "preset", preset: "5s" }), 5000);
  assert.equal(resolveToastDurationMs({ mode: "preset", preset: "1m" }), 60000);
  assert.equal(resolveToastDurationMs({ mode: "preset", preset: "5m" }), 300000);
  assert.equal(presetIdForMs(15000), "15s");
  assert.equal(presetIdForMs(12345), null);
});

test("split open options match all four T3 split directions", () => {
  assert.deepEqual(SPLIT_OPEN_OPTIONS, [
    { zone: "left", label: "Open to the left" },
    { zone: "right", label: "Open to the right" },
    { zone: "top", label: "Open to the top" },
    { zone: "bottom", label: "Open to the bottom" },
  ]);
});

test("validateCustomSeconds enforces bounds and integer seconds", () => {
  assert.deepEqual(validateCustomSeconds("12"), { valid: true, value: 12, error: null });
  assert.deepEqual(validateCustomSeconds(CUSTOM_MIN_SECONDS), { valid: true, value: CUSTOM_MIN_SECONDS, error: null });
  assert.deepEqual(validateCustomSeconds(CUSTOM_MAX_SECONDS), { valid: true, value: CUSTOM_MAX_SECONDS, error: null });

  assert.equal(validateCustomSeconds("0").valid, false);
  assert.equal(validateCustomSeconds("-5").valid, false);
  assert.equal(validateCustomSeconds("3601").valid, false);
  assert.equal(validateCustomSeconds("2.5").valid, false);
  assert.equal(validateCustomSeconds("1.0000001").valid, false);
  assert.equal(validateCustomSeconds(1.0000001).valid, false);
  assert.equal(validateCustomSeconds("1.0").valid, false);
  assert.equal(validateCustomSeconds("1e2").valid, false);
  assert.equal(validateCustomSeconds("+5").valid, false);
  assert.equal(validateCustomSeconds(Number.NaN).valid, false);
  assert.equal(validateCustomSeconds(Number.POSITIVE_INFINITY).valid, false);
  assert.equal(validateCustomSeconds("abc").valid, false);
  assert.equal(validateCustomSeconds("").valid, false);
  assert.equal(validateCustomSeconds(null).valid, false);
  assert.equal(validateCustomSeconds(undefined).valid, false);
});

test("normalize/resolve/select helpers handle preset, custom, permanent, and invalid input", () => {
  assert.deepEqual(normalizeToastDurationConfig(null), DEFAULT_TOAST_DURATION_CONFIG);
  assert.equal(resolveToastDurationMs({ mode: "permanent" }), null);
  assert.equal(selectValueFromConfig({ mode: "permanent" }), "permanent");
  assert.equal(formatToastDurationLabel({ mode: "permanent" }), "Permanent");

  const custom = configFromSelectValue("custom", { mode: "preset", preset: "5s", customSeconds: 45 });
  assert.deepEqual(custom, { mode: "custom", preset: "5s", customSeconds: 45 });
  assert.equal(resolveToastDurationMs(custom), 45000);
  assert.equal(selectValueFromConfig(custom), "custom");
  assert.equal(formatToastDurationLabel(custom), "45 seconds");
  assert.equal(formatToastDurationLabel({ mode: "custom", customSeconds: 1 }), "1 second");

  const preset = configFromSelectValue("30s", custom);
  assert.deepEqual(preset, { mode: "preset", preset: "30s", customSeconds: 45 });
  assert.equal(resolveToastDurationMs(preset), 30000);
  assert.equal(selectValueFromConfig(preset), "30s");

  assert.deepEqual(configFromSelectValue("unknown-val"), DEFAULT_TOAST_DURATION_CONFIG);
});

test("localStorage persistence and cross-tab / in-tab subscription sync", () => {
  const storage = makeMemoryStorage();
  const win = makeFakeWindow();
  const seen = [];
  const unsubscribe = subscribeToastDurationConfig((next) => seen.push(next), win, storage);

  assert.deepEqual(readToastDurationConfig(storage), DEFAULT_TOAST_DURATION_CONFIG);
  assert.equal(getConfiguredToastDurationMs(storage), DEFAULT_TOAST_DURATION_MS);

  writeToastDurationConfig({ mode: "custom", customSeconds: 25 }, storage, STORAGE_KEY_TOAST_DURATION, win);
  assert.deepEqual(readToastDurationConfig(storage), { mode: "custom", preset: "5s", customSeconds: 25 });
  assert.equal(getConfiguredToastDurationMs(storage), 25000);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].customSeconds, 25);
  assert.equal(win.dispatched[0].type, TOAST_DURATION_EVENT);

  // Simulated cross-tab storage event
  storage.setItem(STORAGE_KEY_TOAST_DURATION, JSON.stringify({ mode: "permanent" }));
  win.dispatchEvent({ type: "storage", key: STORAGE_KEY_TOAST_DURATION });
  assert.equal(seen.length, 2);
  assert.equal(seen[1].mode, "permanent");
  assert.equal(getConfiguredToastDurationMs(storage), null);

  // Irrelevant key ignored
  win.dispatchEvent({ type: "storage", key: "unrelated-key" });
  assert.equal(seen.length, 2);

  unsubscribe();
  writeToastDurationConfig({ mode: "preset", preset: "10s" }, storage, STORAGE_KEY_TOAST_DURATION, win);
  assert.equal(seen.length, 2);
});

test("getToastEffectiveDurationMs respects permanent, notification toasts, and explicit overrides", () => {
  // Patched notification toasts set Base UI timeout: 0 to suppress Base UI's own timer;
  // effective duration must still follow the configured duration.
  assert.equal(getToastEffectiveDurationMs({ timeout: 0, data: { t3NotificationToast: true } }, 5000), 5000);
  assert.equal(getToastEffectiveDurationMs({ timeout: 0, data: { t3NotificationToast: true } }, 10000), 10000);
  assert.equal(getToastEffectiveDurationMs({ timeout: 0, data: { t3NotificationToast: true } }, null), null);
  assert.equal(getToastEffectiveDurationMs({ timeout: 0, data: { t3NotificationToast: true, t3Permanent: true } }, 5000), null);
  assert.equal(getToastEffectiveDurationMs({ timeout: 0 }, 5000), null);
  assert.equal(getToastEffectiveDurationMs({ data: { t3NotificationToast: true } }, null), null);
  assert.equal(getToastEffectiveDurationMs({ data: { t3NotificationToast: true } }, 12000), 12000);
  assert.equal(getToastEffectiveDurationMs({ data: { dismissAfterVisibleMs: 7000 } }, 5000), 7000);
  assert.equal(getToastEffectiveDurationMs({}, null), null);
  assert.equal(getToastEffectiveDurationMs({}, 10000), 10000);
});

test("buildSplitThreadKey and dispatchOpenThreadSplit emit t3-split-add-chat", () => {
  assert.equal(buildSplitThreadKey({ environmentId: "env-1", threadId: "thr-2" }), "env-1:thr-2");
  assert.equal(buildSplitThreadKey({ environmentId: "", threadId: "thr-2" }), null);
  assert.equal(buildSplitThreadKey(null), null);

  const win = makeFakeWindow();
  assert.equal(dispatchOpenThreadSplit({ environmentId: "env-1", threadId: "thr-2" }, "left", win), true);
  assert.equal(win.dispatched.length, 1);
  assert.equal(win.dispatched[0].type, SPLIT_ADD_CHAT_EVENT);
  assert.deepEqual(win.dispatched[0].detail, { key: "env-1:thr-2", zone: "left", allowFromModal: true });

  // Invalid zone falls back cleanly to right
  assert.equal(dispatchOpenThreadSplit({ environmentId: "env-1", threadId: "thr-2" }, "diagonal", win), true);
  assert.deepEqual(win.dispatched[1].detail, { key: "env-1:thr-2", zone: "right", allowFromModal: true });

  assert.equal(dispatchOpenThreadSplit(null, "top", win), false);
  assert.equal(getSplitMenuOptionId("t1", "bottom"), "t3-toast-split-t1-bottom");
});

test("toast pause registry coordinates hover and dropdown menu open states", () => {
  const id = "toast-pause-test";
  clearToastPauseState(id);
  const transitions = [];
  const unsub = subscribeToastPaused(id, (paused) => transitions.push(paused));

  assert.equal(isToastPaused(id), false);
  setToastHoverPaused(id, true);
  assert.equal(isToastPaused(id), true);
  setToastMenuPaused(id, true);
  assert.equal(isToastPaused(id), true);

  // Leaving hover while menu is still open must remain paused
  setToastHoverPaused(id, false);
  assert.equal(isToastPaused(id), true);

  // Closing menu resumes
  setToastMenuPaused(id, false);
  assert.equal(isToastPaused(id), false);
  assert.deepEqual(transitions, [true, false]);

  unsub();
  clearToastPauseState(id);
});

test("createToastCountdownController pauses accurately and resumes with remaining time", () => {
  let nowMs = 1000;
  let nextId = 1;
  const timers = new Map();
  let expiredCount = 0;

  const controller = createToastCountdownController({
    durationMs: 5000,
    onExpire: () => { expiredCount += 1; },
    now: () => nowMs,
    setTimer: (fn, ms) => {
      const id = nextId++;
      timers.set(id, { fn, ms });
      return id;
    },
    clearTimer: (id) => {
      timers.delete(id);
    },
  });

  controller.start();
  assert.equal(timers.size, 1);
  assert.equal([...timers.values()][0].ms, 5000);

  // Hover after 1.8s
  nowMs = 2800;
  controller.pause();
  assert.equal(timers.size, 0);
  assert.equal(controller.getRemainingMs(), 3200);
  assert.equal(controller.isPaused(), true);
  assert.equal(expiredCount, 0);

  // Time passes while hovered — remaining stays frozen at 3200ms
  nowMs = 9000;
  assert.equal(controller.getRemainingMs(), 3200);

  // Resume schedules the remaining 3200ms
  controller.resume();
  assert.equal(controller.isPaused(), false);
  assert.equal(timers.size, 1);
  const finalTimer = [...timers.values()][0];
  assert.equal(finalTimer.ms, 3200);

  finalTimer.fn();
  assert.equal(expiredCount, 1);
  assert.equal(controller.isExpired(), true);
  assert.equal(controller.getRemainingMs(), 0);
});

test("React component exports are callable and render expected structure", () => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const jsxs = (type, props, key) => ({ type, props: props ?? {}, key });
  const fakeReact = {
    useState: (init) => [typeof init === "function" ? init() : init, () => {}],
    useEffect: () => {},
    useRef: (init) => ({ current: init }),
  };

  // Permanent hides countdown bar
  const perm = ToastCountdownBar({
    React: fakeReact,
    jsx,
    toastId: "t-perm",
    durationMs: null,
    onDismiss: () => {},
    toastType: "info",
  });
  assert.equal(perm, null);

  // Timed renders countdown bar with GPU transform animation
  const timed = ToastCountdownBar({
    React: fakeReact,
    jsx,
    toastId: "t-timed",
    durationMs: 10000,
    onDismiss: () => {},
    toastType: "success",
  });
  assert.equal(timed.props["data-t3-toast-countdown"], "true");
  assert.equal(timed.props.children.props.style.animationDuration, "10000ms");
  assert.equal(timed.props.children.props.style.animationPlayState, "running");

  // Split action button renders primary button + aria-haspopup toggle
  const split = ToastSplitActionButton({
    React: fakeReact,
    jsx,
    jsxs,
    toastId: "t-split",
    label: "Open thread",
    threadRef: { environmentId: "env", threadId: "thr" },
    onPrimaryClick: () => {},
    onClose: () => {},
  });
  assert.equal(split.props["data-t3-toast-split"], "true");
  const [primary, toggle] = split.props.children;
  assert.equal(primary.props.children, "Open thread");
  assert.equal(toggle.props["aria-haspopup"], "menu");
  assert.equal(toggle.props["aria-expanded"], "false");

  // Settings row renders select with presets, Custom, and Permanent
  const settings = ToastDurationSettingsRow({ React: fakeReact, jsx, jsxs });
  assert.equal(settings.props["data-t3-toast-duration-setting"], "true");
});

function createMiniReactHarness() {
  let states = [];
  let refs = [];
  let effects = [];
  let stateIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;
  let lastRender = null;
  let renderFn = null;

  const depsChanged = (prev, next) => {
    if (!prev || !next) return true;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  };

  const React = {
    useState(init) {
      const idx = stateIdx++;
      if (!(idx in states)) {
        states[idx] = typeof init === "function" ? init() : init;
      }
      const setState = (val) => {
        const next = typeof val === "function" ? val(states[idx]) : val;
        if (!Object.is(states[idx], next)) {
          states[idx] = next;
        }
      };
      return [states[idx], setState];
    },
    useRef(init) {
      const idx = refIdx++;
      if (!(idx in refs)) {
        refs[idx] = { current: init };
      }
      return refs[idx];
    },
    useEffect(fn, deps) {
      const idx = effectIdx++;
      const prev = effects[idx];
      if (!prev || depsChanged(prev.deps, deps)) {
        effects[idx] = { fn, deps, cleanup: prev?.cleanup, pending: true };
      }
    },
  };

  const runEffects = () => {
    for (const eff of effects) {
      if (eff && eff.pending) {
        eff.pending = false;
        if (typeof eff.cleanup === "function") eff.cleanup();
        const result = eff.fn();
        eff.cleanup = typeof result === "function" ? result : undefined;
      }
    }
  };

  const render = (fn) => {
    renderFn = fn;
    stateIdx = 0;
    refIdx = 0;
    effectIdx = 0;
    lastRender = fn(React);
    runEffects();
    return lastRender;
  };

  const rerender = () => render(renderFn);

  const unmount = () => {
    for (const eff of effects) {
      if (eff && typeof eff.cleanup === "function") {
        eff.cleanup();
        eff.cleanup = undefined;
      }
    }
  };

  return { render, rerender, unmount };
}

test("ToastCountdownBar follows live duration changes, keeps timer across inline callbacks, syncs blur pause, and clears pause state on unmount", () => {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevCustomEvent = globalThis.CustomEvent;
  const prevSetTimeout = globalThis.setTimeout;
  const prevClearTimeout = globalThis.clearTimeout;

  const storage = makeMemoryStorage();
  const win = makeFakeWindow();
  win.localStorage = storage;

  const docListeners = new Map();
  let docFocused = true;
  const doc = {
    visibilityState: "visible",
    hasFocus: () => docFocused,
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of docListeners.get(event.type) ?? []) fn(event);
    },
  };

  let nextTimerId = 1;
  const activeTimers = new Map();
  let clearedTimerCount = 0;

  globalThis.window = win;
  globalThis.document = doc;
  globalThis.CustomEvent = class FakeCustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  globalThis.setTimeout = (fn, ms) => {
    const id = nextTimerId++;
    activeTimers.set(id, { fn, ms });
    return id;
  };
  globalThis.clearTimeout = (id) => {
    if (activeTimers.delete(id)) clearedTimerCount += 1;
  };

  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

  try {
    // Start in Permanent mode
    writeToastDurationConfig({ mode: "permanent" }, storage, STORAGE_KEY_TOAST_DURATION, win);
    const harness = createMiniReactHarness();
    let dismissCalls = [];
    let currentOnDismiss = (id) => dismissCalls.push({ source: "v1", id });

    const renderBar = (React) =>
      ToastCountdownBar({
        React,
        jsx,
        toastId: "live-toast",
        durationMs: null,
        followConfiguredDuration: true,
        onDismiss: currentOnDismiss,
        toastType: "success",
      });

    let tree = harness.render(renderBar);
    assert.equal(tree, null);
    assert.equal(activeTimers.size, 0);

    // Switch live from Permanent -> 1s custom
    writeToastDurationConfig({ mode: "custom", customSeconds: 1 }, storage, STORAGE_KEY_TOAST_DURATION, win);
    tree = harness.rerender();
    assert.equal(tree.props["data-t3-toast-countdown"], "true");
    assert.equal(tree.props.children.props.style.animationDuration, "1000ms");
    assert.equal(tree.props.children.key, "1000");
    assert.equal(activeTimers.size, 1);
    assert.equal([...activeTimers.values()][0].ms, 1000);

    // Inline callback identity change must NOT tear down or restart the timer
    const timerIdBeforeRerender = [...activeTimers.keys()][0];
    const clearedBefore = clearedTimerCount;
    currentOnDismiss = (id) => dismissCalls.push({ source: "v2", id });
    tree = harness.rerender();
    assert.equal([...activeTimers.keys()][0], timerIdBeforeRerender);
    assert.equal(clearedTimerCount, clearedBefore);

    // Window blur pauses BOTH the JS timer and the CSS countdown bar
    docFocused = false;
    win.dispatchEvent({ type: "blur" });
    tree = harness.rerender();
    assert.equal(activeTimers.size, 0);
    assert.equal(tree.props["data-t3-toast-paused"], "true");
    assert.equal(tree.props.children.props.style.animationPlayState, "paused");

    // Window focus resumes BOTH
    docFocused = true;
    win.dispatchEvent({ type: "focus" });
    tree = harness.rerender();
    assert.equal(activeTimers.size, 1);
    assert.equal(tree.props["data-t3-toast-paused"], "false");
    assert.equal(tree.props.children.props.style.animationPlayState, "running");

    // Expiring calls the LATEST inline callback (v2)
    const finalTimer = [...activeTimers.values()][0];
    finalTimer.fn();
    assert.deepEqual(dismissCalls, [{ source: "v2", id: "live-toast" }]);

    // Hover and then unmount (manual dismissal) must clear pause map entry
    setToastHoverPaused("live-toast", true);
    assert.equal(isToastPaused("live-toast"), true);
    harness.unmount();
    assert.equal(isToastPaused("live-toast"), false);
    assert.equal(getToastPauseStateSize(), 0);

    // Leaving hover after cleanup must NOT recreate a stale record
    setToastHoverPaused("live-toast", false);
    setToastMenuPaused("live-toast", false);
    assert.equal(getToastPauseStateSize(), 0);
  } finally {
    clearToastPauseState("live-toast");
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.CustomEvent = prevCustomEvent;
    globalThis.setTimeout = prevSetTimeout;
    globalThis.clearTimeout = prevClearTimeout;
  }
});
