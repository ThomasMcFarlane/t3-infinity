import assert from "node:assert/strict";
import test from "node:test";

import {
  createSplitWorkspace,
  dropZoneLabel,
  getSidebarDraggedThreadKey,
  isSidebarThreadDrag,
  sidebarBulkThreadDragType,
  sidebarSectionDragType,
  sidebarThreadDragType,
} from "../src/chat-splits.mjs";
import {
  sectionDragType,
  sectionDragWrap,
  threadDragType,
  threadDragWrap,
  bulkThreadDragType,
} from "../src/sidebar-sections.js";

const STORAGE_KEY = "t3code:hosted-chat-splits:v1";

function createDataTransfer(initial = {}, { restrictGetData = false } = {}) {
  const store = new Map(Object.entries(initial));
  return {
    effectAllowed: "none",
    dropEffect: "none",
    get types() {
      return [...store.keys()];
    },
    setData(type, value) {
      store.set(type, String(value));
    },
    getData(type) {
      if (restrictGetData) return "";
      return store.get(type) ?? "";
    },
    setDragImage() {},
    _store: store,
  };
}

function createSplitHarness() {
  const listeners = new Map();
  const storage = new Map();
  const docAttrs = new Map();

  const docEl = {
    setAttribute(name, value) {
      docAttrs.set(name, String(value));
    },
    getAttribute(name) {
      return docAttrs.get(name) ?? null;
    },
    hasAttribute(name) {
      return docAttrs.has(name);
    },
    removeAttribute(name) {
      docAttrs.delete(name);
    },
  };

  const win = {
    location: { pathname: "/" },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (!set) return;
      for (const fn of [...set]) fn(event);
    },
  };

  const doc = {
    documentElement: docEl,
    activeElement: null,
    querySelector() { return null; },
    querySelectorAll() { return []; },
    elementsFromPoint() { return []; },
  };

  const localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, String(value)); },
    removeItem: (key) => { storage.delete(key); },
    _map: storage,
  };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevStorage = globalThis.localStorage;
  const prevLocation = globalThis.location;
  const prevDragged = globalThis.__t3DraggedThread;
  globalThis.window = win;
  globalThis.document = doc;
  globalThis.localStorage = localStorage;
  globalThis.location = win.location;
  globalThis.__t3DraggedThread = null;

  let currentFiber = null;
  let hookIndex = 0;
  let rootFiber = null;
  let rootElement = null;
  let pendingEffects = [];
  let pendingLayoutEffects = [];
  let pendingStateUpdates = [];
  const contextStack = new Map();

  function jsx(type, props, key = null) {
    return { type, props: props ?? {}, key };
  }

  function sameKey(a, b) {
    return a.type === b.type && (a.key ?? null) === (b.key ?? null);
  }

  function flattenChildren(children) {
    const out = [];
    const walk = (item) => {
      if (item == null || item === false || item === true) return;
      if (Array.isArray(item)) {
        for (const c of item) walk(c);
        return;
      }
      out.push(item);
    };
    walk(children);
    return out;
  }

  function unmountFiber(fiber) {
    if (!fiber) return;
    for (const child of fiber.children ?? []) unmountFiber(child);
    for (const hook of fiber.hooks ?? []) {
      if (hook?.cleanup) {
        hook.cleanup();
        hook.cleanup = null;
      }
    }
  }

  function renderElement(element, prevFiber) {
    if (element == null || element === false || element === true) {
      if (prevFiber) unmountFiber(prevFiber);
      return null;
    }
    if (typeof element !== "object") {
      if (prevFiber) unmountFiber(prevFiber);
      return { type: "#text", text: String(element), props: {}, key: null, hooks: [], children: [] };
    }
    const reusable = prevFiber && sameKey(prevFiber, element) ? prevFiber : null;
    if (prevFiber && !reusable) unmountFiber(prevFiber);

    if (typeof element.type === "function") {
      const fiber = reusable ?? { type: element.type, key: element.key ?? null, hooks: [], children: [] };
      fiber.props = element.props;
      currentFiber = fiber;
      hookIndex = 0;
      const output = element.type(element.props);
      currentFiber = null;
      const outChildren = flattenChildren(output);
      fiber.children = outChildren.map((c, idx) => renderElement(c, fiber.children[idx] ?? null));
      return fiber;
    }

    if (element.type && element.type._isContextProvider) {
      const ctx = element.type._ctx;
      const prev = contextStack.get(ctx);
      contextStack.set(ctx, element.props.value);
      const fiber = reusable ?? { type: element.type, key: element.key ?? null, hooks: [], children: [] };
      fiber.props = element.props;
      const outChildren = flattenChildren(element.props.children);
      fiber.children = outChildren.map((c, idx) => renderElement(c, fiber.children[idx] ?? null));
      if (prev === undefined) contextStack.delete(ctx);
      else contextStack.set(ctx, prev);
      return fiber;
    }

    const fiber = reusable ?? { type: element.type, key: element.key ?? null, hooks: [], children: [] };
    fiber.props = element.props;
    const outChildren = flattenChildren(element.props.children);
    fiber.children = outChildren.map((c, idx) => renderElement(c, fiber.children[idx] ?? null));
    return fiber;
  }

  function nextHook() {
    const fiber = currentFiber;
    const idx = hookIndex++;
    if (!fiber.hooks[idx]) fiber.hooks[idx] = {};
    return { fiber, hook: fiber.hooks[idx] };
  }

  function depsEqual(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }

  const React = {
    createContext(defaultValue) {
      const ctx = { defaultValue };
      const Provider = { _isContextProvider: true, _ctx: ctx };
      ctx.Provider = Provider;
      return ctx;
    },
    use(ctx) {
      return contextStack.has(ctx) ? contextStack.get(ctx) : ctx?.defaultValue;
    },
    useContext(ctx) {
      return contextStack.has(ctx) ? contextStack.get(ctx) : ctx?.defaultValue;
    },
    useState(init) {
      const { hook } = nextHook();
      if (!("value" in hook)) {
        hook.value = typeof init === "function" ? init() : init;
      }
      const setState = (next) => {
        if (typeof next === "function") {
          pendingStateUpdates.push({ hook, updater: next });
        } else {
          pendingStateUpdates.push({ hook, value: next });
        }
      };
      return [hook.value, setState];
    },
    useCallback(fn, deps) {
      const { hook } = nextHook();
      if (!hook.initialized || !depsEqual(hook.deps, deps)) {
        hook.deps = deps;
        hook.value = fn;
        hook.initialized = true;
      }
      return hook.value;
    },
    useMemo(fn, deps) {
      const { hook } = nextHook();
      if (!hook.initialized || !depsEqual(hook.deps, deps)) {
        hook.deps = deps;
        hook.value = fn();
        hook.initialized = true;
      }
      return hook.value;
    },
    useRef(init) {
      const { hook } = nextHook();
      if (!("ref" in hook)) hook.ref = { current: init };
      return hook.ref;
    },
    useEffect(fn, deps) {
      const { hook } = nextHook();
      if (!hook.initialized || !depsEqual(hook.deps, deps)) {
        hook.deps = deps;
        hook.initialized = true;
        pendingEffects.push({ hook, fn });
      }
    },
    useLayoutEffect(fn, deps) {
      const { hook } = nextHook();
      if (!hook.initialized || !depsEqual(hook.deps, deps)) {
        hook.deps = deps;
        hook.initialized = true;
        pendingLayoutEffects.push({ hook, fn });
      }
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const { hook } = nextHook();
      if (!hook.subscribed) {
        hook.subscribed = true;
        hook.cleanup = subscribe(() => {});
      }
      return getSnapshot();
    },
    Children: { toArray: flattenChildren },
    isValidElement: (v) => Boolean(v && typeof v === "object" && "type" in v),
    cloneElement: (el, props, ...children) => ({
      ...el,
      props: { ...el.props, ...(props ?? {}), ...(children.length ? { children } : {}) },
    }),
  };

  function flushEffects() {
    while (pendingLayoutEffects.length || pendingEffects.length) {
      const layoutBatch = pendingLayoutEffects.splice(0);
      for (const { hook, fn } of layoutBatch) {
        hook.cleanup?.();
        const cleanup = fn();
        hook.cleanup = typeof cleanup === "function" ? cleanup : null;
      }
      const effectBatch = pendingEffects.splice(0);
      for (const { hook, fn } of effectBatch) {
        hook.cleanup?.();
        const cleanup = fn();
        hook.cleanup = typeof cleanup === "function" ? cleanup : null;
      }
    }
  }

  function flushStateUpdates() {
    while (pendingStateUpdates.length) {
      const batch = pendingStateUpdates.splice(0);
      for (const item of batch) {
        const { hook } = item;
        const val = "updater" in item ? item.updater(hook.value) : item.value;
        if (!Object.is(val, hook.value)) {
          hook.value = val;
        }
      }
    }
  }

  function render(el) {
    rootElement = el;
    flushStateUpdates();
    rootFiber = renderElement(el, rootFiber);
    flushEffects();
    return rootFiber;
  }

  function rerender() {
    if (!rootElement) return rootFiber;
    return render(rootElement);
  }

  function findAll(predicate, fiber = rootFiber, out = []) {
    if (!fiber) return out;
    if (predicate(fiber)) out.push(fiber);
    for (const c of fiber.children ?? []) findAll(predicate, c, out);
    return out;
  }

  function cleanup() {
    if (rootFiber) unmountFiber(rootFiber);
    rootFiber = null;
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    globalThis.localStorage = prevStorage;
    globalThis.location = prevLocation;
    globalThis.__t3DraggedThread = prevDragged;
  }

  const navigated = [];
  const ComposerContext = React.createContext(null);
  ComposerContext.Provider = { _isContextProvider: true, _ctx: ComposerContext };
  const SidebarInset = (props) => jsx("div", { className: props.className, children: props.children });
  const ThreadRouteView = () => jsx("div", { className: "mock-thread-view" });
  const useNavigate = () => (args) => { navigated.push(args); };

  const SplitWorkspace = createSplitWorkspace({
    React,
    jsx,
    SidebarInset,
    ThreadRouteView,
    useNavigate,
    ComposerContext,
    warmEmbedRegistry: {
      syncPanes() {},
      flushPaneMapping() {},
      subscribe: () => () => {},
      getSnapshot: () => [],
      getPaneSnapshot: () => [],
      getVersion: () => 0,
    },
    runtimeConfigStore: {
      load: async () => {},
      subscribe: () => () => {},
      getSnapshot: () => ({}),
    },
    themeStore: {
      subscribe: () => () => {},
      getSnapshot: () => ({}),
    },
    embedStateCache: {
      get: () => null,
      set() {},
      subscribe: () => () => {},
    },
  });

  function wireSplitRootBounds(boundsByPane = {}) {
    const splitRoots = findAll((f) => f.props?.className === "t3-split-root");
    assert.equal(splitRoots.length, 1, "expected one .t3-split-root");
    const splitRootFiber = splitRoots[0];
    const chromes = findAll((f) => f.props?.className === "t3-split-chrome");
    const chromeNodes = chromes.map((fiber) => {
      const paneKey = fiber.props["data-t3-split-pane"];
      const rect = boundsByPane[paneKey] ?? { left: 0, top: 0, width: 1000, height: 800 };
      const node = {
        dataset: { t3SplitPane: paneKey },
        classList: { contains: (cls) => cls === "t3-split-chrome" },
        getAttribute: (name) => (name === "data-t3-split-pane" ? paneKey : null),
        getBoundingClientRect: () => rect,
        closest: (sel) => (sel === ".t3-split-chrome" ? node : null),
      };
      return { fiber, paneKey, node, rect };
    });
    const rootNode = {
      contains: (el) => el === rootNode || chromeNodes.some((c) => c.node === el),
      querySelector: (sel) => {
        if (sel.includes("focused")) return chromeNodes[0]?.node ?? null;
        return chromeNodes[0]?.node ?? null;
      },
      getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
    };
    if (splitRootFiber.props?.ref) {
      // SplitWorkspace assigns root ref via useRef; attach directly via the ref created on first render.
      splitRootFiber.props.ref.current = rootNode;
    }
    // Wait: React.useRef won't be auto-populated without real DOM, so ensure it is populated.
    if (splitRootFiber.props?.ref?.current !== rootNode) {
      splitRootFiber.props.ref.current = rootNode;
    }
    return { splitRootFiber, chromeNodes, rootNode };
  }

  return {
    win,
    doc,
    docEl,
    docAttrs,
    localStorage,
    navigated,
    React,
    jsx,
    SplitWorkspace,
    render,
    rerender,
    findAll,
    wireSplitRootBounds,
    cleanup,
  };
}

test("mo-87r530: drag MIME types stay in exact sync between chat-splits and sidebar-sections", () => {
  assert.equal(sidebarSectionDragType, sectionDragType);
  assert.equal(sidebarThreadDragType, threadDragType);
  assert.equal(sidebarBulkThreadDragType, bulkThreadDragType);
});

test("mo-87r530: isSidebarThreadDrag, getSidebarDraggedThreadKey, and dropZoneLabel helpers", () => {
  const prev = globalThis.__t3DraggedThread;
  try {
    globalThis.__t3DraggedThread = null;

    // Section drag is never treated as a thread drag.
    assert.equal(
      isSidebarThreadDrag({ dataTransfer: createDataTransfer({ [sectionDragType]: "working" }) }),
      false,
    );
    assert.equal(
      isSidebarThreadDrag({
        dataTransfer: createDataTransfer({ [sectionDragType]: "working", [threadDragType]: "env1:t1" }),
      }),
      false,
    );

    // Thread drag via MIME type works even when getData is restricted during dragover.
    const restrictedThreadDt = createDataTransfer({ [threadDragType]: "env1:t2" }, { restrictGetData: true });
    assert.equal(isSidebarThreadDrag({ dataTransfer: restrictedThreadDt }), true);
    assert.equal(getSidebarDraggedThreadKey({ dataTransfer: restrictedThreadDt }), null);

    // Fallback to __t3DraggedThread works during dragover and drop for reading the key.
    globalThis.__t3DraggedThread = { key: "env1:t3", keys: ["env1:t3"], sectionId: "working" };
    assert.equal(getSidebarDraggedThreadKey({ dataTransfer: restrictedThreadDt }), "env1:t3");

    // Stale __t3DraggedThread alone never makes an unrelated drag count as a thread drag.
    assert.equal(
      isSidebarThreadDrag({ dataTransfer: createDataTransfer({ Files: "" }) }),
      false,
    );
    assert.equal(
      isSidebarThreadDrag({ dataTransfer: createDataTransfer({ "text/plain": "hello" }) }),
      false,
    );
    assert.equal(
      isSidebarThreadDrag({ dataTransfer: createDataTransfer({}) }),
      false,
    );

    // Direct MIME data takes precedence over fallback.
    const openDt = createDataTransfer({ [threadDragType]: "env1:t4" });
    assert.equal(getSidebarDraggedThreadKey({ dataTransfer: openDt }), "env1:t4");

    // Labels for every drop zone.
    assert.equal(dropZoneLabel("left"), "+ Split left");
    assert.equal(dropZoneLabel("right"), "+ Split right");
    assert.equal(dropZoneLabel("top"), "+ Split top");
    assert.equal(dropZoneLabel("bottom"), "+ Split bottom");
    assert.equal(dropZoneLabel("centre"), "Open here");
    assert.equal(dropZoneLabel("unknown"), null);
  } finally {
    globalThis.__t3DraggedThread = prev;
  }
});

test("mo-87r530: dropping a sidebar thread onto the centre of an existing pane replaces and focuses it", () => {
  const h = createSplitHarness();
  try {
    const target = { kind: "server", threadRef: { environmentId: "hq0", threadId: "t-a" } };
    h.render(h.jsx(h.SplitWorkspace, { target, modalOpen: false }));
    const { splitRootFiber, chromeNodes } = h.wireSplitRootBounds();

    const dt = createDataTransfer({ [threadDragType]: "hq0:t-b" }, { restrictGetData: true });
    let prevented = false;
    splitRootFiber.props.onDragOver({
      target: chromeNodes[0].node,
      clientX: 500,
      clientY: 400,
      dataTransfer: dt,
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, true);
    assert.equal(dt.dropEffect, "move");
    assert.equal(h.docEl.hasAttribute("data-t3-split-thread-dragging"), true);

    h.rerender();
    const afterHover = h.findAll((f) => f.props?.className === "t3-split-chrome");
    assert.equal(afterHover[0].props["data-drop-zone"], "centre");
    assert.equal(afterHover[0].props["data-drop-source"], "thread");
    const badge = h.findAll((f) => f.props?.className === "t3-split-drop-badge");
    assert.equal(badge.length, 1);
    assert.equal(badge[0].props.children, "Open here");

    // Now drop with full dataTransfer access.
    const dropDt = createDataTransfer({ [threadDragType]: "hq0:t-b" });
    let dropPrevented = false;
    splitRootFiber.props.onDrop({
      target: chromeNodes[0].node,
      clientX: 500,
      clientY: 400,
      dataTransfer: dropDt,
      preventDefault() { dropPrevented = true; },
      stopPropagation() {},
    });
    assert.equal(dropPrevented, true);
    assert.equal(h.docEl.hasAttribute("data-t3-split-thread-dragging"), false);

    h.rerender();
    const saved = JSON.parse(h.localStorage.getItem(STORAGE_KEY));
    assert.equal(saved.active, "hq0:t-b");
    assert.deepEqual(saved.tree, { tabs: ["hq0:t-b"], selected: "hq0:t-b" });
    assert.equal(h.navigated.at(-1)?.params?.threadId, "t-b");
  } finally {
    h.cleanup();
  }
});

test("mo-87r530: dropping a sidebar thread onto left/right/top/bottom edges opens a new split pane", () => {
  const cases = [
    { zone: "right", x: 960, y: 400, axis: "x", first: "hq0:t-a", second: "hq0:t-b", label: "+ Split right" },
    { zone: "left", x: 40, y: 400, axis: "x", first: "hq0:t-b", second: "hq0:t-a", label: "+ Split left" },
    { zone: "top", x: 500, y: 40, axis: "y", first: "hq0:t-b", second: "hq0:t-a", label: "+ Split top" },
    { zone: "bottom", x: 500, y: 760, axis: "y", first: "hq0:t-a", second: "hq0:t-b", label: "+ Split bottom" },
  ];

  for (const c of cases) {
    const h = createSplitHarness();
    try {
      const target = { kind: "server", threadRef: { environmentId: "hq0", threadId: "t-a" } };
      h.render(h.jsx(h.SplitWorkspace, { target, modalOpen: false }));
      const { splitRootFiber, chromeNodes } = h.wireSplitRootBounds();

      const dt = createDataTransfer({ [threadDragType]: "hq0:t-b" });
      splitRootFiber.props.onDragOver({
        target: chromeNodes[0].node,
        clientX: c.x,
        clientY: c.y,
        dataTransfer: dt,
        preventDefault() {},
      });
      h.rerender();
      const badge = h.findAll((f) => f.props?.className === "t3-split-drop-badge");
      assert.equal(badge[0]?.props.children, c.label, `badge for ${c.zone}`);

      splitRootFiber.props.onDrop({
        target: chromeNodes[0].node,
        clientX: c.x,
        clientY: c.y,
        dataTransfer: dt,
        preventDefault() {},
        stopPropagation() {},
      });
      h.rerender();

      const saved = JSON.parse(h.localStorage.getItem(STORAGE_KEY));
      assert.equal(saved.active, "hq0:t-b", `active for ${c.zone}`);
      assert.equal(saved.tree.axis, c.axis, `axis for ${c.zone}`);
      assert.equal(saved.tree.ratio, 0.5, `ratio for ${c.zone}`);
      assert.equal(saved.tree.first.selected, c.first, `first pane for ${c.zone}`);
      assert.equal(saved.tree.second.selected, c.second, `second pane for ${c.zone}`);
      assert.equal(h.navigated.at(-1)?.params?.threadId, "t-b", `navigated for ${c.zone}`);
      assert.equal(h.docEl.hasAttribute("data-t3-split-thread-dragging"), false);
    } finally {
      h.cleanup();
    }
  }
});

test("mo-87r530: section drag is ignored by split workspace and dragend/Escape cleans up state", () => {
  const h = createSplitHarness();
  try {
    const target = { kind: "server", threadRef: { environmentId: "hq0", threadId: "t-a" } };
    h.render(h.jsx(h.SplitWorkspace, { target, modalOpen: false }));
    const { splitRootFiber, chromeNodes } = h.wireSplitRootBounds();

    // Section dragover must be ignored.
    const sectionDt = createDataTransfer({ [sectionDragType]: "working" });
    let prevented = false;
    splitRootFiber.props.onDragOver({
      target: chromeNodes[0].node,
      clientX: 960,
      clientY: 400,
      dataTransfer: sectionDt,
      preventDefault() { prevented = true; },
    });
    assert.equal(prevented, false);
    assert.equal(h.docEl.hasAttribute("data-t3-split-thread-dragging"), false);

    // Start a thread drag, then cancel with Escape.
    const threadDt = createDataTransfer({ [threadDragType]: "hq0:t-z" });
    splitRootFiber.props.onDragOver({
      target: chromeNodes[0].node,
      clientX: 960,
      clientY: 400,
      dataTransfer: threadDt,
      preventDefault() {},
    });
    assert.equal(h.docEl.hasAttribute("data-t3-split-thread-dragging"), true);

    h.win.dispatchEvent({ type: "keydown", key: "Escape" });
    assert.equal(h.docEl.hasAttribute("data-t3-split-thread-dragging"), false);
    h.rerender();
    const afterEscape = h.findAll((f) => f.props?.className === "t3-split-chrome");
    assert.equal(afterEscape[0].props["data-drop-zone"], undefined);

    // Start again, then clean up via dragend.
    h.win.dispatchEvent({ type: "t3-sidebar-thread-drag", detail: { phase: "start", key: "hq0:t-z" } });
    assert.equal(h.docEl.hasAttribute("data-t3-split-thread-dragging"), true);
    h.win.dispatchEvent({ type: "dragend" });
    assert.equal(h.docEl.hasAttribute("data-t3-split-thread-dragging"), false);
  } finally {
    h.cleanup();
  }
});

test("mo-87r530: sidebar thread and section drag-and-drop wiring remains intact", () => {
  const prevWin = globalThis.window;
  const prevDragged = globalThis.__t3DraggedThread;
  const dispatched = [];
  globalThis.window = {
    dispatchEvent(event) {
      dispatched.push({ type: event.type, detail: event.detail });
    },
  };
  globalThis.__t3DraggedThread = null;

  try {
    const jsx = (type, props, key = null) => ({ type, props: props ?? {}, key });

    // Thread wrapper sets dataTransfer and notifies split workspace on start/end.
    const threadEl = threadDragWrap(jsx, "hq0:t-100", jsx("div", { children: "Thread 100" }), {
      sectionId: "working",
    });
    const threadDt = createDataTransfer();
    threadEl.props.onDragStart({ dataTransfer: threadDt });
    assert.equal(threadDt.getData(threadDragType), "hq0:t-100");
    assert.equal(globalThis.__t3DraggedThread?.key, "hq0:t-100");
    assert.equal(dispatched.at(-1)?.type, "t3-sidebar-thread-drag");
    assert.equal(dispatched.at(-1)?.detail?.phase, "start");

    threadEl.props.onDragEnd();
    assert.equal(globalThis.__t3DraggedThread, null);
    assert.equal(dispatched.at(-1)?.detail?.phase, "end");

    // Section wrapper sets sectionDragType and clears any active thread drag state.
    const secEl = sectionDragWrap(jsx, "working", jsx("div", { children: "Working" }));
    const secDt = createDataTransfer();
    secEl.props.onDragStart({ dataTransfer: secDt });
    assert.equal(secDt.getData(sectionDragType), "working");
    assert.equal(globalThis.__t3DraggedThread, null);
    secEl.props.onDragEnd();
  } finally {
    globalThis.window = prevWin;
    globalThis.__t3DraggedThread = prevDragged;
  }
});
