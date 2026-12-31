import test from "node:test";
import assert from "node:assert/strict";
import { createReloadGuard } from "../src/reload-guard.mjs";
import {
  WarmComposerEmbedLayer,
  createWarmEmbedHostRegistry,
  createEmbedWidgetStateCache,
} from "../src/composer-widget-slot.mjs";
import { NativeBottomPill } from "../src/native-bottom-pill.mjs";
import { startTranscriptCardObserver } from "../src/transcript-cards.mjs";

function makeHookHost() {
  let states = [];
  let refs = [];
  let memos = [];
  let effects = [];
  let layoutEffects = [];
  let stateIdx = 0;
  let refIdx = 0;
  let memoIdx = 0;
  let effectIdx = 0;
  let layoutEffectIdx = 0;
  let setStateCalls = 0;

  const React = {
    Fragment: Symbol.for("react.fragment"),
    useState(init) {
      const i = stateIdx++;
      if (!(i in states)) {
        states[i] = typeof init === "function" ? init() : init;
      }
      const setter = (val) => {
        setStateCalls += 1;
        const next = typeof val === "function" ? val(states[i]) : val;
        states[i] = next;
      };
      return [states[i], setter];
    },
    useRef(init) {
      const i = refIdx++;
      if (!(i in refs)) {
        refs[i] = { current: init };
      }
      return refs[i];
    },
    useMemo(factory, deps) {
      const i = memoIdx++;
      const prev = memos[i];
      const same = prev && deps && prev.deps
        && prev.deps.length === deps.length
        && prev.deps.every((d, idx) => Object.is(d, deps[idx]));
      if (same) return prev.value;
      const value = factory();
      memos[i] = { value, deps };
      return value;
    },
    useCallback(fn, deps) {
      return React.useMemo(() => fn, deps);
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      const same = prev && deps && prev.deps
        && prev.deps.length === deps.length
        && prev.deps.every((d, idx) => Object.is(d, deps[idx]));
      if (!same) {
        effects[i] = { fn, deps, cleanup: prev?.cleanup ?? null, pending: true };
      }
    },
    useLayoutEffect(fn, deps) {
      const i = layoutEffectIdx++;
      const prev = layoutEffects[i];
      const same = prev && deps && prev.deps
        && prev.deps.length === deps.length
        && prev.deps.every((d, idx) => Object.is(d, deps[idx]));
      if (!same) {
        layoutEffects[i] = { fn, deps, cleanup: prev?.cleanup ?? null, pending: true };
      }
    },
  };

  return {
    React,
    reset() {
      stateIdx = 0;
      refIdx = 0;
      memoIdx = 0;
      effectIdx = 0;
      layoutEffectIdx = 0;
    },
    getSetStateCalls() {
      return setStateCalls;
    },
    resetSetStateCalls() {
      setStateCalls = 0;
    },
    flushEffects() {
      for (const list of [layoutEffects, effects]) {
        for (const entry of list) {
          if (entry?.pending) {
            entry.pending = false;
            if (typeof entry.cleanup === "function") entry.cleanup();
            entry.cleanup = entry.fn() ?? null;
          }
        }
      }
    },
    cleanupAll() {
      for (const list of [layoutEffects, effects]) {
        for (const entry of list) {
          if (typeof entry?.cleanup === "function") entry.cleanup();
        }
      }
    },
  };
}

test("mo-1oa5z2: reload-guard ignores rapid style/class/visualizer/progressbar mutations (0 layout reads)", () => {
  const listeners = new Map();
  const bodyChildren = [];
  let layoutReads = 0;

  const makeEl = (tagName = "DIV", attrs = {}) => {
    const attrMap = new Map(Object.entries(attrs));
    const style = {
      setProperty(k, v) { this[k] = v; },
      removeProperty(k) { delete this[k]; },
      getPropertyValue(k) { return this[k] ?? ""; },
    };
    const el = {
      nodeType: 1,
      tagName,
      style,
      children: [],
      parentElement: null,
      getAttribute(k) { return attrMap.has(k) ? attrMap.get(k) : null; },
      setAttribute(k, v) { attrMap.set(k, String(v)); },
      removeAttribute(k) { attrMap.delete(k); },
      appendChild(c) { c.parentElement = el; el.children.push(c); return c; },
      remove() {
        const idx = bodyChildren.indexOf(el);
        if (idx >= 0) bodyChildren.splice(idx, 1);
      },
      contains(other) { return other === el || el.children.includes(other); },
      closest() { return null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      addEventListener() {},
      removeEventListener() {},
      getBoundingClientRect() {
        layoutReads += 1;
        return { left: 0, top: 0, width: 260, height: 800, right: 260, bottom: 800 };
      },
    };
    return el;
  };

  const body = makeEl("BODY");
  body.children = bodyChildren;
  const documentImpl = {
    body,
    documentElement: makeEl("HTML"),
    visibilityState: "visible",
    hidden: false,
    activeElement: null,
    createElement: (tag) => makeEl(tag.toUpperCase()),
    createElementNS: (_ns, tag) => makeEl(tag.toUpperCase()),
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
  };

  const observedMutations = [];
  const rafQueue = [];
  const windowImpl = {
    innerWidth: 1280,
    innerHeight: 800,
    location: { protocol: "https:", href: "https://t3.local/" },
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(cb) { rafQueue.push(cb); return rafQueue.length; },
    cancelAnimationFrame() {},
    ResizeObserver: class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
    MutationObserver: class {
      constructor(cb) { this.cb = cb; }
      observe(target, opts) { observedMutations.push({ target, opts, cb: this.cb }); }
      disconnect() {}
    },
  };

  const guard = createReloadGuard({ windowImpl, documentImpl, isVoiceActive: () => false });
  guard.install();
  guard.requestReload(() => true, { reason: "new-version", autoReload: false, version: "2.0.0" });

  assert.equal(observedMutations.length, 1);
  const filter = observedMutations[0].opts.attributeFilter;
  assert.ok(!filter.includes("style"), "reload-guard must NOT observe style attributes");
  assert.ok(!filter.includes("class"), "reload-guard must NOT observe class attributes");

  const rafBefore = rafQueue.length;
  const readsBefore = layoutReads;

  const hoverButton = makeEl("BUTTON");
  const loadingBar = makeEl("DIV");
  loadingBar.closest = (sel) => (sel.includes('role="progressbar"') ? loadingBar : null);

  // Simulate 120 frames (2 seconds at 60fps) of style/class/loading-bar mutations.
  const moCb = observedMutations[0].cb;
  for (let i = 0; i < 120; i += 1) {
    moCb([
      { type: "attributes", attributeName: "style", target: hoverButton },
      { type: "attributes", attributeName: "class", target: hoverButton },
      { type: "childList", target: loadingBar },
    ]);
  }

  assert.equal(rafQueue.length - rafBefore, 0, "style/class/progressbar mutations must schedule 0 rAF updates");
  assert.equal(layoutReads - readsBefore, 0, "style/class/progressbar mutations must trigger 0 layout reads");
  guard.uninstall();
});

test("mo-1oa5z2: WarmComposerEmbedLayer triggers 0 getBoundingClientRect calls on rapid style/class/loading-bar mutations and disconnects when hidden", () => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  const rafQueue = [];
  const mutationCalls = [];
  let rectReads = 0;

  try {
    globalThis.window = {
      requestAnimationFrame(cb) { rafQueue.push(cb); return rafQueue.length; },
      cancelAnimationFrame() {},
      addEventListener() {},
      removeEventListener() {},
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      MutationObserver: class {
        constructor(cb) { this.cb = cb; }
        observe(target, opts) { mutationCalls.push({ target, opts, cb: this.cb }); }
        disconnect() {}
      },
    };
    globalThis.document = { documentElement: {} };

    const paneHost = {
      nodeType: 1,
      tagName: "DIV",
      parentElement: null,
      getBoundingClientRect() { rectReads += 1; return { left: 0, top: 0, width: 600, height: 500, right: 600, bottom: 500 }; },
      addEventListener() {},
      removeEventListener() {},
      closest(sel) { return sel === "[data-t3-split-chat]" ? paneHost : null; },
    };
    const placeholderEl = {
      nodeType: 1,
      tagName: "DIV",
      isConnected: true,
      parentElement: paneHost,
      getBoundingClientRect() { rectReads += 1; return { left: 20, top: 400, width: 560, height: 48, right: 580, bottom: 448 }; },
      closest(sel) { return sel === "[data-t3-split-chat]" ? paneHost : null; },
    };
    const layerEl = {
      nodeType: 1,
      tagName: "DIV",
      contains() { return false; },
      closest() { return null; },
      getBoundingClientRect() { rectReads += 1; return { left: 0, top: 0, width: 600, height: 500, right: 600, bottom: 500 }; },
    };

    const warmEmbedRegistry = createWarmEmbedHostRegistry();
    const embedStateCache = createEmbedWidgetStateCache();
    embedStateCache.set("hq0:t-1", "momento-dock", { visible: true, height: 48, expanded: false });
    warmEmbedRegistry.syncPanes([{ paneId: "root", chatKeys: ["hq0:t-1"] }]);
    const widget = {
      widgetId: "momento-dock",
      kind: "url",
      title: "Momento",
      url: "https://momento.example.com/embed/pinned-feed?scope=thread",
      origin: "https://momento.example.com",
      urlTemplate: "https://momento.example.com/embed/pinned-feed?scope={scope}",
      isDefault: true,
      height: 48,
      collapsed: false,
    };
    warmEmbedRegistry.registerSlot("root", {
      chatKey: "hq0:t-1",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread", theme: "dark" },
      widgets: [widget],
      placeholders: new Map([["momento-dock", placeholderEl]]),
    });
    const runtimeConfigStore = {
      subscribe: () => () => {},
      getSnapshot: () => [{
        widgetId: "momento-dock",
        kind: "url",
        title: "Momento",
        url: "https://momento.example.com/embed/pinned-feed?scope={scope}",
      }],
    };
    const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
    const legacyPillStore = { subscribe: () => () => {}, getSnapshot: () => true };

    const layerHost = makeHookHost();
    const itemHost = makeHookHost();
    const render = (paneVisible = true) => {
      layerHost.reset();
      const layerTree = WarmComposerEmbedLayer({
        React: layerHost.React,
        jsx,
        paneId: "root",
        chatKey: "hq0:t-1",
        paneVisible,
        modalOpen: false,
        warmEmbedRegistry,
        runtimeConfigStore,
        themeStore,
        embedStateCache,
        legacyPillStore,
      });
      layerTree.props.ref.current = layerEl;
      const itemEl = layerTree.props.children[0];
      itemHost.reset();
      itemEl.type({ ...itemEl.props, React: itemHost.React, jsx });
      itemHost.flushEffects();
    };

    render(true);
    assert.equal(mutationCalls.length, 1);
    const filter = mutationCalls[0].opts.attributeFilter;
    assert.ok(!filter.includes("style"), "WarmEmbedOverlayItem must NOT observe style attributes on paneHost");
    assert.ok(!filter.includes("class"), "WarmEmbedOverlayItem must NOT observe class attributes on paneHost");

    const rafBefore = rafQueue.length;
    const readsBefore = rectReads;

    const spinnerEl = { nodeType: 1, tagName: "DIV", closest: () => null };
    const progressEl = {
      nodeType: 1,
      tagName: "DIV",
      closest: (sel) => (sel.includes('role="progressbar"') ? progressEl : null),
    };
    const moCb = mutationCalls[0].cb;
    for (let i = 0; i < 120; i += 1) {
      moCb([
        { type: "attributes", attributeName: "style", target: spinnerEl },
        { type: "attributes", attributeName: "class", target: spinnerEl },
        { type: "childList", target: progressEl },
      ]);
    }
    assert.equal(rafQueue.length - rafBefore, 0, "120 frames of style/class/progressbar mutations must schedule 0 rAFs");
    assert.equal(rectReads - readsBefore, 0, "120 frames of style/class/progressbar mutations must perform 0 getBoundingClientRect calls");

    // When paneVisible becomes false (forceHidden), effect cleans up without calling getBoundingClientRect.
    const readsBeforeHide = rectReads;
    render(false);
    assert.equal(rectReads - readsBeforeHide, 0, "hidden overlay must skip measureRect completely");

    itemHost.cleanupAll();
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});

test("mo-1oa5z2: NativeBottomPill triggers 0 top-level state re-renders across 1s live clock ticks while updating leaf <time> DOM nodes in place", (t) => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const baseNow = 1_700_000_000_000;
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: baseNow });

  const intervals = [];
  const leafTimeNode = {
    attrs: {
      "data-t3-live-clock": "duration",
      "data-t3-live-base-ms": "60000",
      "data-t3-live-anchor-ms": String(baseNow),
    },
    textContent: "1m 00s",
    getAttribute(k) { return this.attrs[k] ?? null; },
  };
  const fakeShell = {
    querySelectorAll(sel) {
      return sel === "[data-t3-live-clock]" ? [leafTimeNode] : [];
    },
    querySelector() { return null; },
  };

  try {
    globalThis.document = {
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval(cb, ms) {
        const id = globalThis.setInterval(cb, ms);
        intervals.push({ cb, ms, id });
        return id;
      },
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener() {},
      removeEventListener() {},
      location: { origin: "https://t3.local" },
    };

    const host = makeHookHost();
    const renderPill = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx,
        widgetId: "momento-perf-test",
        momentoOrigin: "https://momento.local",
        initialIssues: [{
          id: "mo-perf01",
          title: "Running build",
          status: "in_progress",
          started_at: new Date(baseNow - 60_000).toISOString(),
          project: "t3-infinity",
        }],
        context: {
          chatKey: "hq0:t-perf",
          threadId: "t-perf",
          threadTitle: "Perf thread",
          projectKey: "t3-infinity",
        },
        isVisible: true,
        disableLiveUpdates: false,
      });
      // Bind shellRef to fakeShell so leaf clock updater can find [data-t3-live-clock].
      const findShellRef = (node) => {
        if (!node || typeof node !== "object") return null;
        if (node.props?.className?.includes?.("ast-shell") && node.props?.ref) {
          return node.props.ref;
        }
        const ch = node.props?.children;
        if (Array.isArray(ch)) {
          for (const c of ch) {
            const found = findShellRef(c);
            if (found) return found;
          }
        } else if (ch && typeof ch === "object") {
          return findShellRef(ch);
        }
        return null;
      };
      const shellRef = findShellRef(tree);
      if (shellRef) shellRef.current = fakeShell;
      host.flushEffects();
      return tree;
    };

    renderPill();
    host.resetSetStateCalls();

    // Advance 10 full seconds (10 ticks of 1000ms).
    t.mock.timers.tick(10_000);

    assert.equal(
      host.getSetStateCalls(),
      0,
      "10 seconds of 1s live clock ticks must trigger 0 top-level setState re-renders in NativeBottomPill",
    );
    assert.equal(
      leafTimeNode.textContent,
      "1m 10s",
      "leaf <time data-t3-live-clock='duration'> DOM node must still advance from 1m 00s to 1m 10s",
    );

    host.cleanupAll();
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});

test("mo-1oa5z2: startTranscriptCardObserver ignores composer-stack, voice-dock, and runtime-status mutations and clicks", () => {
  const frames = [];
  const listeners = new Map();
  let deliver = null;
  let scanQueries = 0;

  const doc = {
    defaultView: {
      requestAnimationFrame(cb) { frames.push(cb); return frames.length; },
      cancelAnimationFrame() {},
    },
  };
  const root = {
    contains: () => true,
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type) { listeners.delete(type); },
    querySelectorAll() { scanQueries += 1; return []; },
  };
  class FakeObserver {
    constructor(cb) { deliver = cb; }
    observe() {}
    disconnect() {}
  }

  const stop = startTranscriptCardObserver({ root, doc, MutationObserverImpl: FakeObserver });
  const initialQueries = scanQueries;

  const makeIgnoredEl = (matchedSelector) => ({
    nodeType: 1,
    tagName: "DIV",
    matches: () => false,
    closest: (sel) => (sel === matchedSelector ? {} : null),
    querySelector: () => null,
  });

  const composerStackEl = makeIgnoredEl("[data-chat-composer-stack]");
  const voiceDockEl = makeIgnoredEl(".t3-composer-voice-dock");
  const runtimeEl = makeIgnoredEl("[data-t3-runtime-status]");

  deliver([
    { type: "attributes", target: composerStackEl, attributeName: "data-status" },
    { type: "attributes", target: voiceDockEl, attributeName: "aria-label" },
    { type: "childList", target: runtimeEl, addedNodes: [runtimeEl], removedNodes: [] },
  ]);
  assert.equal(frames.length, 0, "composer-stack, voice-dock, and runtime-status mutations must schedule 0 transcript scans");

  const onInteraction = listeners.get("click");
  onInteraction?.({ target: composerStackEl });
  onInteraction?.({ target: voiceDockEl });
  onInteraction?.({ target: runtimeEl });
  assert.equal(scanQueries - initialQueries, 0, "clicks inside composer-stack, voice-dock, and runtime-status must trigger 0 full transcript scans");

  stop();
});

test("mo-1oa5z2: HostedInsetVoiceDock re-measures when only overlay item style.left changes", () => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;

  const rafQueue = [];
  const mutationObservers = [];
  let overlayLeft = 20;
  let overlayRectReads = 0;

  try {
    globalThis.window = {
      requestAnimationFrame(cb) { rafQueue.push(cb); return rafQueue.length; },
      cancelAnimationFrame() {},
      addEventListener() {},
      removeEventListener() {},
      ResizeObserver: class {
        observe() {}
        disconnect() {}
      },
      MutationObserver: class {
        constructor(cb) { this.cb = cb; this.observed = []; mutationObservers.push(this); }
        observe(target, opts) { this.observed.push({ target, opts }); }
        disconnect() {}
      },
    };
    globalThis.document = { documentElement: {} };

    const overlayItem = {
      nodeType: 1,
      tagName: "DIV",
      style: {
        left: "20px",
        bottom: "10px",
        top: "400px",
        height: "48px",
        width: "560px",
        display: "block",
        visibility: "visible",
      },
      getAttribute(k) { return k === "data-visible" ? "true" : null; },
      getBoundingClientRect() {
        overlayRectReads += 1;
        return {
          left: overlayLeft,
          top: 400,
          width: 560,
          height: 48,
          right: overlayLeft + 560,
          bottom: 448,
        };
      },
    };
    const layerEl = {
      nodeType: 1,
      tagName: "DIV",
      contains() { return false; },
      closest() { return null; },
      querySelectorAll(sel) { return sel === ".t3-warm-embed-item" ? [overlayItem] : []; },
      getBoundingClientRect() {
        return { left: 0, top: 0, width: 800, height: 500, right: 800, bottom: 500 };
      },
    };

    const warmEmbedRegistry = createWarmEmbedHostRegistry();
    const embedStateCache = createEmbedWidgetStateCache();
    warmEmbedRegistry.syncPanes([{ paneId: "root", chatKeys: ["hq0:t-1"] }]);
    warmEmbedRegistry.registerSlot("root", {
      chatKey: "hq0:t-1",
      context: { chatKey: "hq0:t-1", threadId: "t-1", environmentId: "hq0", scope: "thread", theme: "dark" },
      widgets: [],
      placeholders: new Map(),
      insetVoiceDock: {
        active: true,
        voiceSlotRect: { left: 20, top: 8, width: 140, height: 32 },
        dockWidth: 136,
        transcriptOpen: false,
      },
    });
    const runtimeConfigStore = { subscribe: () => () => {}, getSnapshot: () => [] };
    const themeStore = { subscribe: () => () => {}, getSnapshot: () => "dark" };
    const legacyPillStore = { subscribe: () => () => {}, getSnapshot: () => true };

    const layerHost = makeHookHost();
    const dockHost = makeHookHost();

    layerHost.reset();
    const layerTree = WarmComposerEmbedLayer({
      React: layerHost.React,
      jsx,
      paneId: "root",
      chatKey: "hq0:t-1",
      paneVisible: true,
      modalOpen: false,
      warmEmbedRegistry,
      runtimeConfigStore,
      themeStore,
      embedStateCache,
      legacyPillStore,
    });
    const dockNode = layerTree.props.children.find((c) => c?.key === "hosted-inset-voice-dock");
    assert.ok(dockNode, "WarmComposerEmbedLayer must render HostedInsetVoiceDock when insetVoiceDock.active is true");
    dockNode.props.layerRef.current = layerEl;

    const renderDock = () => {
      dockHost.reset();
      const tree = dockNode.type({ ...dockNode.props, React: dockHost.React, jsx });
      dockHost.flushEffects();
      return tree;
    };

    renderDock();
    const initialReads = overlayRectReads;
    const dockMo = mutationObservers.find((mo) => mo.observed.some((o) => o.target === overlayItem));
    assert.ok(dockMo, "HostedInsetVoiceDock must observe overlayItem style mutations");

    // Change ONLY style.left while keeping bottom/top/height/width/display/visibility identical.
    overlayLeft = 120;
    overlayItem.style.left = "120px";
    dockMo.cb([{ type: "attributes", attributeName: "style", target: overlayItem }]);

    while (rafQueue.length > 0) {
      const cb = rafQueue.shift();
      cb();
    }

    assert.ok(
      overlayRectReads > initialReads,
      "changing only style.left on overlay item must trigger re-measure in HostedInsetVoiceDock",
    );

    const updatedTree = renderDock();
    assert.equal(
      updatedTree?.props?.style?.left,
      "140px",
      "HostedInsetVoiceDock style.left must shift by +100px (120px overlay + 20px slot offset)",
    );

    dockHost.cleanupAll();
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});

test("mo-1oa5z2: numeric approval expiry keeps 'Expires in ...' label across 1s+ leaf clock ticks", (t) => {
  const jsx = (type, props, key) => ({ type, props: props ?? {}, key });
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const baseNow = 1_700_000_000_000;
  const expiresAtMs = baseNow + 5 * 60_000;
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: baseNow });

  const makeExpiryLeaf = (attrVal, initialText) => {
    const classSet = new Set();
    return {
      attrs: {
        "data-t3-live-clock": "expiry",
        "data-t3-live-expires": attrVal,
      },
      textContent: initialText,
      classList: {
        toggle(cls, force) {
          if (force) classSet.add(cls);
          else classSet.delete(cls);
        },
        contains(cls) { return classSet.has(cls); },
      },
      getAttribute(k) { return this.attrs[k] ?? null; },
    };
  };

  try {
    globalThis.document = {
      hidden: false,
      addEventListener() {},
      removeEventListener() {},
    };
    globalThis.window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      setInterval: globalThis.setInterval.bind(globalThis),
      clearInterval: globalThis.clearInterval.bind(globalThis),
      addEventListener() {},
      removeEventListener() {},
      location: { origin: "https://t3.local" },
    };

    const renderedLeafRef = { node: null };
    const rawNumericLeaf = makeExpiryLeaf(String(expiresAtMs), "Expires in 5m");
    const fakeShell = {
      querySelectorAll(sel) {
        if (sel !== "[data-t3-live-clock]") return [];
        return renderedLeafRef.node ? [renderedLeafRef.node, rawNumericLeaf] : [rawNumericLeaf];
      },
      querySelector() { return null; },
    };

    const host = makeHookHost();
    const findNodes = (node, acc = {}) => {
      if (!node || typeof node !== "object") return acc;
      if (node.props?.className?.includes?.("ast-shell") && node.props?.ref) {
        acc.shellRef = node.props.ref;
      }
      if (node.props?.["data-t3-live-clock"] === "expiry") {
        acc.expiryNode = node;
      }
      if (
        node.props?.["data-t3-pill-approval-row"] === "momento:mo-exp01"
        && typeof node.props?.onClick === "function"
      ) {
        acc.approvalRow = node;
      }
      const ch = node.props?.children;
      if (Array.isArray(ch)) {
        for (const c of ch) findNodes(c, acc);
      } else if (ch && typeof ch === "object") {
        findNodes(ch, acc);
      }
      return acc;
    };
    const renderPill = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx,
        widgetId: "momento-expiry-test",
        momentoOrigin: "https://momento.local",
        initialExpanded: true,
        initialTab: "approval",
        initialQuestions: [{
          id: "mo-exp01",
          status: "open",
          thread_key: "hq0:t-exp",
          title: "Approve action",
          approval: {
            title: "Approve action",
            action: "ssh",
            expires_at: expiresAtMs,
          },
          created_at: new Date(baseNow - 60_000).toISOString(),
          prompts: [{
            id: "p1",
            question: "Approve SSH?",
            options: [{ id: "allow", label: "Allow" }],
          }],
        }],
        context: {
          chatKey: "hq0:t-exp",
          threadId: "t-exp",
          threadTitle: "Expiry thread",
          projectKey: "t3-infinity",
        },
        isVisible: true,
        disableLiveUpdates: false,
      });

      const found = findNodes(tree);
      if (found.expiryNode) {
        renderedLeafRef.node = makeExpiryLeaf(
          found.expiryNode.props["data-t3-live-expires"],
          found.expiryNode.props.children,
        );
      }
      if (found.shellRef) found.shellRef.current = fakeShell;
      host.flushEffects();
      return found;
    };

    let found = renderPill();
    if (!found.expiryNode && found.approvalRow) {
      found.approvalRow.props.onClick({ preventDefault() {}, stopPropagation() {} });
      found = renderPill();
    }
    host.resetSetStateCalls();

    t.mock.timers.tick(2_000);

    assert.equal(
      rawNumericLeaf.textContent,
      "Expires in 4m 58s",
      "raw numeric epoch string in data-t3-live-expires must count down to 'Expires in 4m 58s'",
    );
    assert.notEqual(rawNumericLeaf.textContent, "No expiry");
    assert.ok(found.expiryNode, "NativeBottomPill must render the approval expiry clock node");
    assert.ok(
      Number.isFinite(Date.parse(found.expiryNode.props["data-t3-live-expires"])),
      "rendered data-t3-live-expires for numeric expiry must be stored as a parseable ISO string",
    );
    assert.equal(renderedLeafRef.node.textContent, "Expires in 4m 58s");
    assert.notEqual(renderedLeafRef.node.textContent, "No expiry");

    host.cleanupAll();
  } finally {
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
  }
});
