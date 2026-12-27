import test from "node:test";
import assert from "node:assert/strict";

import {
  LEGACY_MOMENTO_PILL_CHANGE_EVENT,
  LEGACY_MOMENTO_PILL_STORAGE_KEY,
  createLegacyMomentoPillSettingRow,
  createLegacyMomentoPillStore,
  readShowLegacyMomentoPill,
  writeShowLegacyMomentoPill,
} from "../src/legacy-pill-toggle.mjs";
import {
  ComposerWidgetSlot,
  EmbedWidgetFrame,
  WarmComposerEmbedLayer,
  createEmbedWidgetStateCache,
  createPinnedWidgetStore,
  createThemeStore,
  createWarmEmbedHostRegistry,
} from "../src/composer-widget-slot.mjs";
import { NativeBottomPill } from "../src/native-bottom-pill.mjs";
import { createHostApprovalsStore } from "../src/host-approvals.mjs";
import { createVoiceDockStore } from "../src/voice-dock.mjs";

function jsx(type, props, key) {
  return { type, props: props ?? {}, key: key ?? null };
}

function makeMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    dump() {
      return Object.fromEntries(map.entries());
    },
  };
}

function makeEventTargetWindow() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (!set) return true;
      for (const fn of [...set]) fn(event);
      return true;
    },
    listenerCount(type) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function makeStatefulReact() {
  const states = [];
  const refs = [];
  const effects = [];
  const layoutEffects = [];
  const externalStores = [];
  let stateIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;
  let layoutIdx = 0;
  let storeIdx = 0;

  const sameDeps = (a, b) =>
    Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]));

  const React = {
    useState(initial) {
      const idx = stateIdx++;
      if (!(idx in states)) {
        states[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        states[idx] = typeof next === "function" ? next(states[idx]) : next;
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refIdx++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useCallback(fn) {
      return fn;
    },
    useMemo(factory) {
      return factory();
    },
    useEffect(fn, deps) {
      const idx = effectIdx++;
      effects.push({ idx, fn, deps, kind: "effect" });
    },
    useLayoutEffect(fn, deps) {
      const idx = layoutIdx++;
      layoutEffects.push({ idx, fn, deps, kind: "layout" });
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const idx = storeIdx++;
      const entry = externalStores[idx];
      if (!entry) {
        const unsub = subscribe(() => {});
        externalStores[idx] = { unsub, subscribe };
      }
      return getSnapshot();
    },
  };

  const prevDeps = { effect: new Map(), layout: new Map() };
  const cleanups = { effect: new Map(), layout: new Map() };

  return {
    React,
    reset() {
      stateIdx = 0;
      refIdx = 0;
      effectIdx = 0;
      layoutIdx = 0;
      storeIdx = 0;
      effects.length = 0;
      layoutEffects.length = 0;
    },
    flush() {
      for (const batch of [layoutEffects, effects]) {
        for (const item of batch) {
          const oldDeps = prevDeps[item.kind].get(item.idx);
          if (!oldDeps || !sameDeps(oldDeps, item.deps)) {
            const prevCleanup = cleanups[item.kind].get(item.idx);
            if (typeof prevCleanup === "function") prevCleanup();
            const nextCleanup = item.fn();
            if (typeof nextCleanup === "function") {
              cleanups[item.kind].set(item.idx, nextCleanup);
            } else {
              cleanups[item.kind].delete(item.idx);
            }
            prevDeps[item.kind].set(item.idx, item.deps);
          }
        }
      }
    },
    cleanup() {
      for (const kind of ["layout", "effect"]) {
        for (const fn of cleanups[kind].values()) fn();
        cleanups[kind].clear();
        prevDeps[kind].clear();
      }
      for (const entry of externalStores) {
        if (typeof entry?.unsub === "function") entry.unsub();
      }
      externalStores.length = 0;
    },
  };
}

test("mo-6qitfr: default is OFF and malformed storage values fall back to false", () => {
  assert.equal(readShowLegacyMomentoPill(null), false);
  assert.equal(readShowLegacyMomentoPill(makeMemoryStorage()), false);
  assert.equal(readShowLegacyMomentoPill(makeMemoryStorage({ [LEGACY_MOMENTO_PILL_STORAGE_KEY]: "false" })), false);
  assert.equal(readShowLegacyMomentoPill(makeMemoryStorage({ [LEGACY_MOMENTO_PILL_STORAGE_KEY]: "0" })), false);
  assert.equal(readShowLegacyMomentoPill(makeMemoryStorage({ [LEGACY_MOMENTO_PILL_STORAGE_KEY]: "not-json" })), false);
  assert.equal(readShowLegacyMomentoPill(makeMemoryStorage({ [LEGACY_MOMENTO_PILL_STORAGE_KEY]: "true" })), true);
  assert.equal(readShowLegacyMomentoPill(makeMemoryStorage({ [LEGACY_MOMENTO_PILL_STORAGE_KEY]: "1" })), true);
});

test("mo-6qitfr: store persists across reloads and reacts to cross-tab storage and in-tab custom events", () => {
  const storage = makeMemoryStorage();
  const win = makeEventTargetWindow();
  const storeA = createLegacyMomentoPillStore({ storage, windowObj: win });
  const storeB = createLegacyMomentoPillStore({ storage, windowObj: win });

  let callsA = 0;
  let callsB = 0;
  const unsubA = storeA.subscribe(() => { callsA++; });
  const unsubB = storeB.subscribe(() => { callsB++; });

  assert.equal(storeA.getSnapshot(), false);
  assert.equal(storeB.getSnapshot(), false);
  assert.equal(win.listenerCount("storage"), 2);
  assert.equal(win.listenerCount(LEGACY_MOMENTO_PILL_CHANGE_EVENT), 2);

  // Toggle ON in storeA -> persists & notifies storeB in same tab via CustomEvent
  storeA.setEnabled(true);
  assert.equal(storage.getItem(LEGACY_MOMENTO_PILL_STORAGE_KEY), "true");
  assert.equal(storeA.getSnapshot(), true);
  assert.equal(storeB.getSnapshot(), true);
  assert.equal(callsA, 1);
  assert.equal(callsB, 1);

  // Simulated reload creates a fresh store reading persisted value
  const reloaded = createLegacyMomentoPillStore({ storage, windowObj: win });
  assert.equal(reloaded.getSnapshot(), true);

  // Unrelated storage key does not trigger listener
  win.dispatchEvent({ type: "storage", key: "unrelated:key" });
  assert.equal(callsA, 1);
  assert.equal(callsB, 1);

  // Cross-tab storage event turns it OFF
  storage.setItem(LEGACY_MOMENTO_PILL_STORAGE_KEY, "false");
  win.dispatchEvent({ type: "storage", key: LEGACY_MOMENTO_PILL_STORAGE_KEY });
  assert.equal(storeA.getSnapshot(), false);
  assert.equal(storeB.getSnapshot(), false);
  assert.equal(callsA, 2);
  assert.equal(callsB, 2);

  // Direct writeShowLegacyMomentoPill helper notifies subscribed stores
  writeShowLegacyMomentoPill(true, storage, win);
  assert.equal(storeA.getSnapshot(), true);
  assert.equal(storeB.getSnapshot(), true);

  unsubA();
  unsubB();
  assert.equal(win.listenerCount("storage"), 0);
  assert.equal(win.listenerCount(LEGACY_MOMENTO_PILL_CHANGE_EVENT), 0);
});

test("mo-6qitfr: createLegacyMomentoPillSettingRow renders Settings row and toggles store", () => {
  const storage = makeMemoryStorage();
  const win = makeEventTargetWindow();
  const store = createLegacyMomentoPillStore({ storage, windowObj: win });
  const host = makeStatefulReact();
  const SettingsRow = () => null;
  const Switch = () => null;

  const Row = createLegacyMomentoPillSettingRow({
    React: host.React,
    jsx,
    SettingsRow,
    Switch,
    store,
  });

  host.reset();
  let tree = Row();
  assert.equal(tree.type, SettingsRow);
  assert.equal(tree.props.id, "legacy-momento-pill");
  assert.equal(tree.props.title, "Show legacy top Momento pill");
  assert.equal(tree.props.devicePreference, true);
  assert.match(tree.props.description, /parity testing/i);
  assert.equal(tree.props.control.type, Switch);
  assert.equal(tree.props.control.props.checked, false);
  assert.equal(tree.props.control.props["data-t3-setting"], "show-legacy-momento-pill");

  tree.props.control.props.onCheckedChange(true);
  assert.equal(store.getSnapshot(), true);
  assert.equal(storage.getItem(LEGACY_MOMENTO_PILL_STORAGE_KEY), "true");

  host.reset();
  tree = Row();
  assert.equal(tree.props.control.props.checked, true);

  host.cleanup();
});

test("mo-6qitfr: ComposerWidgetSlot hides legacy top Momento pill by default, preserves generic widgets, and stacks when toggled ON", () => {
  const storage = makeMemoryStorage();
  const win = makeEventTargetWindow();
  const legacyPillStore = createLegacyMomentoPillStore({ storage, windowObj: win });
  const host = makeStatefulReact();
  const themeStore = createThemeStore({ documentObj: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  pinnedStore.pin("hq0:t-1", {
    id: "custom-html-card",
    title: "Status",
    html: "<div>OK</div>",
    height: 120,
  });
  pinnedStore.pin("hq0:t-1", {
    id: "custom-url-card",
    title: "External Tool",
    url: "https://tools.example.com/widget",
    height: 180,
  });
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [
      {
        widgetId: "momento-dock",
        kind: "url",
        title: "Momento",
        url: "https://momento.dynacom.dev/embed/pinned-feed?scope={scope}",
      },
      {
        widgetId: "generic-default",
        kind: "url",
        title: "Generic Default",
        url: "https://tools.example.com/default",
      },
    ],
  };
  const embedStateCache = createEmbedWidgetStateCache();
  embedStateCache.set("hq0:t-1", "momento-dock", { visible: true, height: 40, expanded: false });
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  warmEmbedRegistry.syncPanes([{ paneId: "pane-1", chatKeys: ["hq0:t-1"] }]);
  const voiceDockStore = createVoiceDockStore();
  const hostApprovalsStore = createHostApprovalsStore();

  const renderSlot = () => {
    host.reset();
    const tree = ComposerWidgetSlot({
      React: host.React,
      jsx,
      chatKey: "hq0:t-1",
      environmentId: "hq0",
      threadId: "t-1",
      projectKey: "ThomasMcFarlane/t3-infinity",
      threadTitle: "Feature thread",
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      warmEmbedRegistry,
      voiceDockStore,
      hostApprovalsStore,
      legacyPillStore,
    });
    host.flush();
    return tree;
  };

  // Default OFF: no legacy Momento placeholder/iframe registered; NativeBottomPill + generic widgets stay intact
  let tree = renderSlot();
  let widgetChildren = tree.props.children[0].props.children;
  assert.deepEqual(
    widgetChildren.map((c) => c.key),
    [
      "native-pill:momento-dock",
      "embed-placeholder:generic-default",
      "pinned:custom-html-card",
      "embed:hq0:t-1:custom-url-card",
    ],
  );
  assert.deepEqual(
    warmEmbedRegistry.getSlot("pane-1").widgets.map((w) => w.widgetId),
    ["generic-default"],
  );

  // WarmComposerEmbedLayer also excludes Momento when OFF, keeping generic-default
  const layerHost = makeStatefulReact();
  layerHost.reset();
  let layerTree = WarmComposerEmbedLayer({
    React: layerHost.React,
    jsx,
    paneId: "pane-1",
    chatKey: "hq0:t-1",
    warmEmbedRegistry,
    runtimeConfigStore,
    themeStore,
    embedStateCache,
    voiceDockStore,
    legacyPillStore,
  });
  layerHost.flush();
  assert.deepEqual(
    layerTree.props.children.filter(Boolean).map((c) => c.key),
    ["embed:default:generic-default"],
  );

  // Toggle ON -> legacy Momento placeholder + warm overlay mount immediately above NativeBottomPill
  legacyPillStore.setEnabled(true);
  tree = renderSlot();
  widgetChildren = tree.props.children[0].props.children;
  assert.deepEqual(
    widgetChildren.map((c) => c.key),
    [
      "embed-placeholder:momento-dock",
      "native-pill:momento-dock",
      "embed-placeholder:generic-default",
      "pinned:custom-html-card",
      "embed:hq0:t-1:custom-url-card",
    ],
  );
  assert.deepEqual(
    warmEmbedRegistry.getSlot("pane-1").widgets.map((w) => w.widgetId),
    ["momento-dock", "generic-default"],
  );

  layerHost.reset();
  layerTree = WarmComposerEmbedLayer({
    React: layerHost.React,
    jsx,
    paneId: "pane-1",
    chatKey: "hq0:t-1",
    warmEmbedRegistry,
    runtimeConfigStore,
    themeStore,
    embedStateCache,
    voiceDockStore,
    legacyPillStore,
  });
  layerHost.flush();
  assert.deepEqual(
    layerTree.props.children.filter(Boolean).map((c) => c.key),
    ["embed:default:momento-dock", "embed:default:generic-default"],
  );

  host.cleanup();
  layerHost.cleanup();
});

test("mo-6qitfr: non-hosted ComposerWidgetSlot mounts only NativeBottomPill by default and mounts EmbedWidgetFrame when toggled ON", () => {
  const storage = makeMemoryStorage();
  const win = makeEventTargetWindow();
  const legacyPillStore = createLegacyMomentoPillStore({ storage, windowObj: win });
  const host = makeStatefulReact();
  const themeStore = createThemeStore({ documentObj: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  const runtimeConfigStore = {
    subscribe: () => () => {},
    getSnapshot: () => [{
      widgetId: "momento-dock",
      kind: "url",
      title: "Momento",
      url: "https://momento.dynacom.dev/embed/pinned-feed?scope={scope}",
    }],
  };
  const embedStateCache = createEmbedWidgetStateCache();
  // Even if legacy cache says visible=true, default OFF must NOT show or count legacy pill
  embedStateCache.set("hq0:t-nonhost", "momento-dock", { visible: true, height: 40, expanded: false });
  const warmEmbedRegistry = createWarmEmbedHostRegistry();
  const voiceDockStore = createVoiceDockStore();
  const hostApprovalsStore = createHostApprovalsStore();

  const renderSlot = () => {
    host.reset();
    const tree = ComposerWidgetSlot({
      React: host.React,
      jsx,
      chatKey: "hq0:t-nonhost",
      environmentId: "hq0",
      threadId: "t-nonhost",
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      warmEmbedRegistry,
      voiceDockStore,
      hostApprovalsStore,
      legacyPillStore,
    });
    host.flush();
    return tree;
  };

  let tree = renderSlot();
  let widgetChildren = tree.props.children[0].props.children;
  assert.equal(widgetChildren.length, 1);
  assert.equal(widgetChildren[0].key, "native-pill:momento-dock");
  assert.equal(widgetChildren[0].type, NativeBottomPill);
  assert.equal(tree.props["data-has-visible"], "false");

  legacyPillStore.setEnabled(true);
  tree = renderSlot();
  widgetChildren = tree.props.children[0].props.children;
  assert.equal(widgetChildren.length, 2);
  assert.equal(widgetChildren[0].key, "embed:default:momento-dock");
  assert.equal(widgetChildren[0].type, EmbedWidgetFrame);
  assert.equal(widgetChildren[1].key, "native-pill:momento-dock");
  assert.equal(widgetChildren[1].type, NativeBottomPill);
  assert.equal(tree.props["data-has-visible"], "true");

  host.cleanup();
});

test("mo-6qitfr R1: getSnapshot() before cross-tab storage event never swallows subscriber notification", () => {
  const storage = makeMemoryStorage({ [LEGACY_MOMENTO_PILL_STORAGE_KEY]: "1" });
  const win = makeEventTargetWindow();
  const store = createLegacyMomentoPillStore({ storage, windowObj: win });

  assert.equal(store.getSnapshot(), true);
  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  // Simulate another tab toggling OFF in localStorage BEFORE the storage event arrives.
  storage.setItem(LEGACY_MOMENTO_PILL_STORAGE_KEY, "0");

  // A pane reads getSnapshot() before the browser delivers the storage event.
  assert.equal(store.getSnapshot(), false);
  assert.equal(notifications, 0);

  // Now the browser delivers the storage event: subscriber MUST still be notified so
  // useSyncExternalStore tears down mounted legacy iframe pills.
  win.dispatchEvent({ type: "storage", key: LEGACY_MOMENTO_PILL_STORAGE_KEY, newValue: "0" });
  assert.equal(notifications, 1);
  assert.equal(store.getSnapshot(), false);

  unsub();
});

test("mo-6qitfr R2: reconnecting after all subscribers detach refreshes baseline so subsequent toggle notifies", () => {
  const storage = makeMemoryStorage();
  const win = makeEventTargetWindow();
  const store = createLegacyMomentoPillStore({ storage, windowObj: win });

  // 1. Tab A subscribes (Labs open, value false), then unsubscribes (navigates to General).
  const unsubA1 = store.subscribe(() => {});
  assert.equal(store.getSnapshot(), false);
  unsubA1();
  assert.equal(win.listenerCount("storage"), 0);

  // 2. Tab B changes the preference to ON while Tab A has zero subscribers.
  storage.setItem(LEGACY_MOMENTO_PILL_STORAGE_KEY, "true");

  // 3. Tab A returns to Labs (re-subscribes), sees true, and toggles OFF.
  let notifications = 0;
  const unsubA2 = store.subscribe(() => {
    notifications += 1;
  });
  assert.equal(store.getSnapshot(), true);
  store.setEnabled(false);
  assert.equal(store.getSnapshot(), false);
  assert.equal(notifications, 1, "must notify reconnected subscriber when toggling back to pre-idle value");

  // 4. Verify reverse direction too (true -> idle -> Tab B sets false -> reconnect -> toggle true).
  store.setEnabled(true);
  unsubA2();
  storage.setItem(LEGACY_MOMENTO_PILL_STORAGE_KEY, "false");
  let notifications2 = 0;
  const unsubA3 = store.subscribe(() => {
    notifications2 += 1;
  });
  assert.equal(store.getSnapshot(), false);
  store.setEnabled(true);
  assert.equal(store.getSnapshot(), true);
  assert.equal(notifications2, 1, "must notify reconnected subscriber in reverse direction too");

  unsubA3();
});
