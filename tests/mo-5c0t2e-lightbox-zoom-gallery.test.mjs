import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { NativeBottomPill } from "../src/native-bottom-pill.mjs";
import {
  RightPanelSurfaceFrame,
  WIDGET_PROTOCOL,
  handleRightPanelMessage,
  sanitizeRightPanelLightboxPayload,
} from "../src/right-panel-slot.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

function findNodes(tree, predicate, out = []) {
  if (!tree || typeof tree !== "object") return out;
  if (Array.isArray(tree)) {
    for (const child of tree) findNodes(child, predicate, out);
    return out;
  }
  if (predicate(tree)) out.push(tree);
  if (tree.props?.children !== undefined) {
    findNodes(tree.props.children, predicate, out);
  }
  return out;
}

function findOne(tree, predicate) {
  return findNodes(tree, predicate)[0] ?? null;
}

function makeStatefulReact() {
  const slots = [];
  const effects = [];
  const callbacks = [];
  let idx = 0;
  let effectIdx = 0;
  let cbIdx = 0;
  let dirty = false;
  let pendingJobs = [];
  const sameDeps = (a, b) => a && b && a.length === b.length && a.every((x, i) => Object.is(x, b[i]));

  const React = {
    useState(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = typeof init === "function" ? init() : init;
      }
      const setter = (next) => {
        const val = typeof next === "function" ? next(slots[i]) : next;
        if (!Object.is(val, slots[i])) {
          slots[i] = val;
          dirty = true;
        }
      };
      return [slots[i], setter];
    },
    useRef(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = { current: init };
      }
      return slots[i];
    },
    useCallback(fn, deps) {
      const i = cbIdx++;
      if (!callbacks[i] || !sameDeps(deps, callbacks[i].deps)) {
        callbacks[i] = { fn, deps };
      }
      return callbacks[i].fn;
    },
    useMemo(fn) {
      return fn();
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      const changed = !prev || !deps || !prev.deps || !sameDeps(deps, prev.deps);
      if (changed) {
        pendingJobs.push(() => {
          prev?.cleanup?.();
          const cleanup = fn();
          effects[i] = { deps, cleanup: typeof cleanup === "function" ? cleanup : null };
        });
      }
    },
    useLayoutEffect(fn, deps) {
      React.useEffect(fn, deps);
    },
    useSyncExternalStore(_sub, getSnap) {
      return getSnap();
    },
  };

  return {
    React,
    reset() {
      idx = 0;
      effectIdx = 0;
      cbIdx = 0;
      pendingJobs = [];
      dirty = false;
    },
    flush() {
      const jobs = pendingJobs;
      pendingJobs = [];
      for (const job of jobs) job();
    },
    isDirty() {
      return dirty;
    },
    cleanup() {
      for (const e of effects) e?.cleanup?.();
    },
  };
}

async function flushMicrotasks(count = 8) {
  for (let i = 0; i < count; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test("mo-5c0t2e: CSS sizes .mo-preview-lightbox-card.is-image and .is-zoomed to 96vw x 94vh with 2vh 2vw dialog padding and full-canvas stage/viewport", () => {
  const css = readFileSync(join(repoRoot, "src/native-bottom-pill.css"), "utf8");

  const dialogPadRule = css.match(
    /\.mo-preview-lightbox:has\(\.mo-preview-lightbox-card\.is-image\),\s*\.mo-preview-lightbox:has\(\.mo-preview-lightbox-card\.is-zoomed\),\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox:has\(\.mo-preview-lightbox-card\.is-image\),\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox:has\(\.mo-preview-lightbox-card\.is-zoomed\)\s*\{([^}]*)\}/,
  );
  assert.ok(dialogPadRule, "must define dialog padding rule for .is-image and .is-zoomed cards");
  assert.match(dialogPadRule[1], /padding:\s*2vh\s+2vw\s*;/);

  const cardExpanded = css.match(
    /\.mo-preview-lightbox-card\.is-image,\s*\.mo-preview-lightbox-card\.is-zoomed,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-image,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-zoomed\s*\{([^}]*)\}/,
  );
  assert.ok(cardExpanded, "must define .mo-preview-lightbox-card.is-image / .is-zoomed full-viewport rule");
  assert.match(cardExpanded[1], /width:\s*96vw\s*;/);
  assert.match(cardExpanded[1], /max-width:\s*96vw\s*;/);
  assert.match(cardExpanded[1], /height:\s*94vh\s*;/);
  assert.match(cardExpanded[1], /max-height:\s*94vh\s*;/);

  const stageExpanded = css.match(
    /\.mo-preview-lightbox-card\.is-image\s+\.mo-preview-lightbox-stage,\s*\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-stage,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-image\s+\.mo-preview-lightbox-stage,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-stage\s*\{([^}]*)\}/,
  );
  assert.ok(stageExpanded, "must define expanded .mo-preview-lightbox-stage rule for .is-image and .is-zoomed");
  assert.match(stageExpanded[1], /flex:\s*1\s+1\s+auto\s*;/);
  assert.match(stageExpanded[1], /width:\s*100%\s*;/);
  assert.match(stageExpanded[1], /height:\s*100%\s*;/);
  assert.match(stageExpanded[1], /max-width:\s*100%\s*;/);
  assert.match(stageExpanded[1], /max-height:\s*100%\s*;/);

  const viewportExpanded = css.match(
    /\.mo-preview-lightbox-card\.is-image\s+\.mo-preview-lightbox-viewport,\s*\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-viewport,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-image\s+\.mo-preview-lightbox-viewport,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-viewport\s*\{([^}]*)\}/,
  );
  assert.ok(viewportExpanded, "must define expanded .mo-preview-lightbox-viewport rule for .is-image and .is-zoomed");
  assert.match(viewportExpanded[1], /flex:\s*1\s+1\s+auto\s*;/);
  assert.match(viewportExpanded[1], /width:\s*100%\s*;/);
  assert.match(viewportExpanded[1], /height:\s*100%\s*;/);
  assert.match(viewportExpanded[1], /max-width:\s*100%\s*;/);
  assert.match(viewportExpanded[1], /max-height:\s*100%\s*;/);

  const imgExpanded = css.match(
    /\.mo-preview-lightbox-card\.is-image\s+\.mo-preview-lightbox-img,\s*\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-img,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-image\s+\.mo-preview-lightbox-img,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-img\s*\{([^}]*)\}/,
  );
  assert.ok(imgExpanded, "must define expanded .mo-preview-lightbox-img fit rule");
  assert.match(imgExpanded[1], /max-width:\s*100%\s*;/);
  assert.match(imgExpanded[1], /max-height:\s*100%\s*;/);
  assert.match(imgExpanded[1], /object-fit:\s*contain\s*;/);

  const cardBase = css.match(
    /\.mo-preview-lightbox-card,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\s*\{([^}]*)\}/,
  );
  assert.ok(cardBase, "base .mo-preview-lightbox-card rule must exist");
  assert.match(cardBase[1], /transition:/, "card should keep smooth transition");
});

test("mo-5c0t2e: NativeBottomPill keeps .is-image stable across zoom-in/out/Reset/slide nav, enforces 550ms dblclick guard, arrow guards, and pan re-clamp", async () => {
  const origin = "https://momento.example.ts.net";
  const client = {
    origin,
    async listQuestions() { return []; },
    async listTasks() { return []; },
    async fetchAttachmentBlob() {
      return { type: "image/png", size: 8 };
    },
    subscribe() { return () => {}; },
  };

  const question = {
    id: "q-zoom-expand",
    kind: "ask_user_question",
    title: "Zoom expand test",
    status: "open",
    thread_key: "hq0:t-zoom",
    prompts: [
      {
        id: "p1",
        prompt: "Inspect screenshots",
        media: [
          { kind: "image", url: "/api/v1/projects/org/repo/attachments/img-1", label: "Shot 1" },
          { kind: "image", url: "/api/v1/projects/org/repo/attachments/img-2", label: "Shot 2" },
        ],
      },
    ],
  };

  const origCreateObj = globalThis.URL?.createObjectURL;
  const origRevokeObj = globalThis.URL?.revokeObjectURL;
  const origWindow = globalThis.window;
  const origDateNow = Date.now;
  let fakeNow = 10_000;
  Date.now = () => fakeNow;

  let objSeq = 0;
  if (globalThis.URL) {
    globalThis.URL.createObjectURL = () => `blob:test/zoom-${++objSeq}`;
    globalThis.URL.revokeObjectURL = () => {};
  }

  const windowListeners = new Map();
  const rafQueue = [];
  let rafIdSeq = 0;
  globalThis.window = {
    innerWidth: 1440,
    innerHeight: 900,
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb) {
      const id = ++rafIdSeq;
      rafQueue.push({ id, cb, cancelled: false });
      return id;
    },
    cancelAnimationFrame(id) {
      const entry = rafQueue.find((r) => r.id === id);
      if (entry) entry.cancelled = true;
    },
  };

  const flushRaf = () => {
    const items = rafQueue.splice(0, rafQueue.length);
    for (const item of items) {
      if (!item.cancelled) item.cb();
    }
  };

  let mockImgWidth = 800;
  let mockImgHeight = 600;
  const fakeViewportEl = {
    get clientWidth() { return mockImgWidth; },
    get clientHeight() { return mockImgHeight; },
    getBoundingClientRect: () => ({ left: 100, top: 50, width: mockImgWidth, height: mockImgHeight }),
    addEventListener() {},
    removeEventListener() {},
  };
  const fakeImgEl = {
    get offsetWidth() { return mockImgWidth; },
    get offsetHeight() { return mockImgHeight; },
    setPointerCapture() {},
    releasePointerCapture() {},
  };

  const hooks = makeStatefulReact();
  const render = () => {
    hooks.reset();
    const tree = NativeBottomPill({
      React: hooks.React,
      jsx,
      momentoOrigin: origin,
      apiClient: client,
      widgetId: "w-zoom",
      context: { chatKey: "hq0:t-zoom", threadId: "t-zoom", environmentId: "hq0", scope: "thread" },
      initialQuestions: [question],
      initialExpanded: true,
      initialTab: "input",
      disableLiveUpdates: true,
      locale: "en-GB",
    });
    const vpNode = findOne(tree, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-viewport"));
    const imgNode = findOne(tree, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-img"));
    if (vpNode?.props?.ref) vpNode.props.ref.current = fakeViewportEl;
    if (imgNode?.props?.ref) imgNode.props.ref.current = fakeImgEl;
    hooks.flush();
    return tree;
  };
  const settle = () => {
    let tree;
    let guard = 0;
    do {
      tree = render();
    } while (hooks.isDirty() && ++guard < 10);
    return tree;
  };

  const dispatchWindowKey = (key, extra = {}) => {
    let prevented = false;
    for (const listener of [...(windowListeners.get("keydown") ?? [])]) {
      listener({
        key,
        ...extra,
        preventDefault() { prevented = true; },
        stopPropagation() {},
      });
    }
    return prevented;
  };

  try {
    let tree = settle();
    const rowBtn = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === question.id);
    assert.ok(rowBtn, "question row must render");
    rowBtn.props.onClick?.({ stopPropagation() {}, preventDefault() {} });

    settle();
    await flushMicrotasks(10);
    tree = settle();

    const thumbLinks = findNodes(tree, (n) => n.type === "a" && String(n.props?.className || "").includes("ast-qmedia-img-link"));
    assert.equal(thumbLinks.length, 2, "both gallery thumbnails must render");

    thumbLinks[0].props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    tree = settle();

    const getCard = (t) => findOne(t, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-card"));
    const getDialog = (t) => findOne(t, (n) => n.props?.["data-t3-pill-lightbox"] === "true");

    // Opens immediately as expanded full-viewport image modal (stable card size; no jump on zoom).
    let card = getCard(tree);
    assert.ok(card, "lightbox card must render");
    assert.equal(card.props.className.includes("is-image"), true, "image lightbox card must open with .is-image");
    assert.equal(card.props.className.includes("is-zoomed"), false, "unzoomed card must not have .is-zoomed");
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true", "image lightbox card must be expanded from open");

    // Click + -> adds .is-zoomed while keeping .is-image and expanded attribute
    findOne(tree, (n) => n.props?.["data-t3-pill-lightbox-zoom-in"] === "true").props.onClick?.({ stopPropagation() {} });
    tree = settle();
    card = getCard(tree);
    assert.equal(card.props.className.includes("is-image"), true);
    assert.equal(card.props.className.includes("is-zoomed"), true);
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-zoom"], "150%");

    // Click - -> returns to 100% Fit, removes .is-zoomed, keeps .is-image & expanded (buttons stay fixed under pointer)
    findOne(tree, (n) => n.props?.["data-t3-pill-lightbox-zoom-out"] === "true").props.onClick?.({ stopPropagation() {} });
    tree = settle();
    card = getCard(tree);
    assert.equal(card.props.className.includes("is-image"), true, "zooming out must keep .is-image so card never shrinks");
    assert.equal(card.props.className.includes("is-zoomed"), false);
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-zoom"], "100%");

    // Zoom in again then click Reset (Fit) -> keeps .is-image & expanded
    findOne(tree, (n) => n.props?.["data-t3-pill-lightbox-zoom-in"] === "true").props.onClick?.({ stopPropagation() {} });
    tree = settle();
    findOne(tree, (n) => n.props?.["data-t3-pill-lightbox-zoom-reset"] === "true").props.onClick?.({ stopPropagation() {} });
    tree = settle();
    card = getCard(tree);
    assert.equal(card.props.className.includes("is-image"), true, "Fit reset must keep .is-image");
    assert.equal(card.props.className.includes("is-zoomed"), false);
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");

    // Single-click off-center zooms to 250% with pan offset; post-zoom rAF re-clamps if viewport narrows.
    let imgNode = findOne(tree, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-img"));
    let stopped = false;
    // Viewport center is (500, 350). Clicking at clientX=880 -> focalX=+380 -> offsetX = -1.5*380 = -570 (within ±600 for 800px).
    imgNode.props.onClick?.({
      clientX: 880,
      clientY: 350,
      stopPropagation() { stopped = true; },
    });
    tree = settle();
    assert.equal(stopped, true, "clicking image must stop propagation");
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-zoom"], "250%");
    imgNode = findOne(tree, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-img"));
    assert.equal(imgNode.props.style.transform, "translate3d(-570.00px, 0.00px, 0px) scale(2.5000)");

    // Shrink viewport before rAF runs (400px -> maxOffsetX = (2.5 - 1) * 400 / 2 = 300) -> rAF must re-clamp offsetX to -300.
    mockImgWidth = 400;
    mockImgHeight = 300;
    flushRaf();
    tree = settle();
    imgNode = findOne(tree, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-img"));
    assert.equal(
      imgNode.props.style.transform,
      "translate3d(-300.00px, 0.00px, 0px) scale(2.5000)",
      "post-zoom rAF effect must re-clamp pan offset to current viewport bounds",
    );
    mockImgWidth = 800;
    mockImgHeight = 600;

    // 550ms dblclick bounce guard: 480ms after click zoom-in MUST NOT undo zoom.
    fakeNow += 480;
    imgNode.props.onDoubleClick?.({
      clientX: 500,
      clientY: 350,
      preventDefault() {},
      stopPropagation() {},
    });
    tree = settle();
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-zoom"], "250%", "dblclick within 550ms must not undo single-click zoom");

    // Stepping to next slide resets zoom to 100%, removes .is-zoomed, and keeps .is-image stable
    findOne(tree, (n) => n.props?.["data-t3-pill-lightbox-next"] === "true").props.onClick?.({
      stopPropagation() {},
      preventDefault() {},
    });
    tree = settle();
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-index"], "1");
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-zoom"], "100%");
    assert.equal(getCard(tree).props.className.includes("is-image"), true, "slide navigation must keep .is-image stable");
    assert.equal(getCard(tree).props.className.includes("is-zoomed"), false);
    assert.equal(getCard(tree).props["data-t3-pill-lightbox-expanded"], "true");

    // Arrow key modifier and editable/video target guards
    assert.equal(dispatchWindowKey("ArrowLeft", { altKey: true }), false);
    assert.equal(dispatchWindowKey("ArrowLeft", { ctrlKey: true }), false);
    assert.equal(dispatchWindowKey("ArrowRight", { metaKey: true }), false);
    assert.equal(dispatchWindowKey("ArrowLeft", { target: { tagName: "INPUT" } }), false);
    assert.equal(dispatchWindowKey("ArrowLeft", { target: { tagName: "TEXTAREA" } }), false);
    assert.equal(dispatchWindowKey("ArrowLeft", { target: { tagName: "SELECT" } }), false);
    assert.equal(dispatchWindowKey("ArrowLeft", { target: { tagName: "VIDEO" } }), false);
    assert.equal(dispatchWindowKey("ArrowLeft", { target: { tagName: "DIV", isContentEditable: true } }), false);
    tree = settle();
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-index"], "1", "guarded arrow keys must not change slide");

    // Plain ArrowLeft navigates back to index 0
    assert.equal(dispatchWindowKey("ArrowLeft"), true);
    tree = settle();
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-index"], "0");
  } finally {
    hooks.cleanup();
    Date.now = origDateNow;
    globalThis.window = origWindow;
    if (globalThis.URL) {
      globalThis.URL.createObjectURL = origCreateObj;
      globalThis.URL.revokeObjectURL = origRevokeObj;
    }
  }
});

test("mo-5c0t2e: sanitizeRightPanelLightboxPayload normalizes aliases, remaps rejected/filtered indices accurately, and windows 64 items around requested index", () => {
  const origin = "https://momento.dynacom.dev";

  // 1. Standard items + index
  const gallery1 = sanitizeRightPanelLightboxPayload(
    {
      items: [
        { src: "/api/v1/attachments/1.png", alt: "First", label: "One", caption: "Cap 1" },
        { src: "/api/v1/attachments/2.png", alt: "Second", label: "Two", caption: "Cap 2" },
        { src: "https://cdn.example.com/3.png", alt: "Third" },
      ],
      index: 1,
    },
    { expectedOrigin: origin },
  );
  assert.ok(gallery1);
  assert.equal(gallery1.items.length, 3);
  assert.equal(gallery1.index, 1);
  assert.equal(gallery1.src, "https://momento.dynacom.dev/api/v1/attachments/2.png");
  assert.equal(gallery1.label, "Two");
  assert.equal(gallery1.caption, "Cap 2");

  // 2. Aliases: images + activeIndex + clamping
  const gallery2 = sanitizeRightPanelLightboxPayload(
    {
      images: [
        { url: "/api/v1/attachments/a.png", alt: "A" },
        { url: "/api/v1/attachments/b.png", alt: "B" },
      ],
      activeIndex: 99,
    },
    { expectedOrigin: origin },
  );
  assert.equal(gallery2.items.length, 2);
  assert.equal(gallery2.index, 1);
  assert.equal(gallery2.src, "https://momento.dynacom.dev/api/v1/attachments/b.png");

  // Negative index clamps to 0
  const galleryNeg = sanitizeRightPanelLightboxPayload(
    {
      gallery: [
        "/api/v1/attachments/x.png",
        "/api/v1/attachments/y.png",
      ],
      index: -5,
    },
    { expectedOrigin: origin },
  );
  assert.equal(galleryNeg.items.length, 2);
  assert.equal(galleryNeg.index, 0);
  assert.equal(galleryNeg.src, "https://momento.dynacom.dev/api/v1/attachments/x.png");

  // 3. Strict index remapping across filtered invalid entries:
  // [invalid, valid0, invalid, valid1, valid2]
  const sparseItems = [
    { src: "javascript:alert(1)" },
    { src: "/api/v1/attachments/valid-0.png", alt: "Valid 0" },
    { src: "data:image/svg+xml;base64,PHN2Zz4=" },
    { src: "/api/v1/attachments/valid-1.png", alt: "Valid 1" },
    { src: "/api/v1/attachments/valid-2.png", alt: "Valid 2" },
  ];

  // Requesting index 3 (valid-1): only 1 valid item precedes it -> filtered index 1 (fails if raw index 3 clamped to 2!)
  const remapValid = sanitizeRightPanelLightboxPayload(
    { items: sparseItems, index: 3 },
    { expectedOrigin: origin },
  );
  assert.equal(remapValid.items.length, 3);
  assert.equal(remapValid.index, 1, "index 3 must remap to filtered index 1 (valid-1), not raw index 2");
  assert.equal(remapValid.src, "https://momento.dynacom.dev/api/v1/attachments/valid-1.png");

  // Requesting index 2 (rejected SVG): only 1 valid item strictly precedes it -> filtered index 1 (valid-1), NOT raw index 2 (valid-2)!
  const remapRejected = sanitizeRightPanelLightboxPayload(
    { items: sparseItems, index: 2 },
    { expectedOrigin: origin },
  );
  assert.equal(remapRejected.items.length, 3);
  assert.equal(remapRejected.index, 1, "rejected index 2 must remap by valid items strictly before it (index 1), not raw index 2");
  assert.equal(remapRejected.src, "https://momento.dynacom.dev/api/v1/attachments/valid-1.png");

  // 4. Cap at 64 items with window centred around requested index:
  const many = Array.from({ length: 80 }, (_, i) => ({
    src: `/api/v1/attachments/shot-${i}.png`,
    alt: `Shot ${i}`,
  }));

  // 80-item gallery opening at index 75 must window [16..80) and open shot-75 at index 59!
  const galleryTail = sanitizeRightPanelLightboxPayload(
    { items: many, index: 75 },
    { expectedOrigin: origin },
  );
  assert.equal(galleryTail.items.length, 64, "gallery items must be capped at 64");
  assert.equal(galleryTail.index, 59, "item 75 inside [16..80) window must be at index 59");
  assert.equal(galleryTail.src, "https://momento.dynacom.dev/api/v1/attachments/shot-75.png");
  assert.equal(galleryTail.items[0].src, "https://momento.dynacom.dev/api/v1/attachments/shot-16.png");
  assert.equal(galleryTail.items[63].src, "https://momento.dynacom.dev/api/v1/attachments/shot-79.png");

  // 80-item gallery opening at index 40 windows [8..72) and opens shot-40 at index 32!
  const galleryMid = sanitizeRightPanelLightboxPayload(
    { items: many, index: 40 },
    { expectedOrigin: origin },
  );
  assert.equal(galleryMid.items.length, 64);
  assert.equal(galleryMid.index, 32);
  assert.equal(galleryMid.src, "https://momento.dynacom.dev/api/v1/attachments/shot-40.png");

  // 5. Single valid item in items[] degrades to backward-compatible single item without items array
  const singleInArray = sanitizeRightPanelLightboxPayload(
    {
      items: [
        { src: "javascript:alert(1)" },
        { src: "/api/v1/attachments/only.png", alt: "Only" },
      ],
      index: 1,
    },
    { expectedOrigin: origin },
  );
  assert.equal(singleInArray.items, undefined);
  assert.equal(singleInArray.src, "https://momento.dynacom.dev/api/v1/attachments/only.png");

  // 6. All invalid items in items[] with valid top-level src falls back to top-level src; without returns null
  const fallbackTop = sanitizeRightPanelLightboxPayload(
    {
      items: [{ src: "javascript:alert(1)" }],
      src: "/api/v1/attachments/fallback.png",
    },
    { expectedOrigin: origin },
  );
  assert.equal(fallbackTop.src, "https://momento.dynacom.dev/api/v1/attachments/fallback.png");
  assert.equal(fallbackTop.items, undefined);

  const allBad = sanitizeRightPanelLightboxPayload(
    {
      items: [{ src: "javascript:alert(1)" }, { src: "blob:https://evil.example/1" }],
    },
    { expectedOrigin: origin },
  );
  assert.equal(allBad, null);

  // 7. Blob items validated inside gallery
  const pngBlob = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
  const svgBlob = new Blob(["<svg/>"], { type: "image/svg+xml" });
  const mp4Blob = new Blob([new Uint8Array([4, 5, 6])], { type: "video/mp4" });
  const blobGallery = sanitizeRightPanelLightboxPayload(
    {
      items: [
        { blob: pngBlob, filename: "one.png" },
        { blob: svgBlob, filename: "bad.svg" },
        { blob: mp4Blob, filename: "two.mp4" },
      ],
      index: 0,
    },
    { expectedOrigin: origin },
  );
  assert.equal(blobGallery.items.length, 2, "svg blob must be rejected inside gallery");
  assert.equal(blobGallery.items[0].kind, "image");
  assert.equal(blobGallery.items[1].kind, "video");
});

test("mo-5c0t2e: RightPanelSurfaceFrame keeps .is-image stable, supports gallery nav, 550ms dblclick guard, arrow guards, pan re-clamp, and blob URL cleanup", () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;
  const origDateNow = Date.now;
  let fakeNow = 20_000;
  Date.now = () => fakeNow;

  const windowListeners = new Map();
  const posted = [];
  const fakeIframeWin = { postMessage(msg, target) { posted.push({ msg, target }); } };
  const fakeBody = { nodeType: 1 };
  const createdUrls = [];
  const revokedUrls = [];
  let urlSeq = 0;
  const rafQueue = [];
  let rafIdSeq = 0;

  globalThis.URL.createObjectURL = (blob) => {
    const u = `blob:rp-gallery/${++urlSeq}`;
    createdUrls.push({ url: u, blob });
    return u;
  };
  globalThis.URL.revokeObjectURL = (u) => {
    revokedUrls.push(u);
  };
  globalThis.window = {
    innerWidth: 1440,
    innerHeight: 900,
    location: { origin: "https://t3.dynacom.dev" },
    addEventListener(type, fn) {
      if (!windowListeners.has(type)) windowListeners.set(type, new Set());
      windowListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb) {
      const id = ++rafIdSeq;
      rafQueue.push({ id, cb, cancelled: false });
      return id;
    },
    cancelAnimationFrame(id) {
      const entry = rafQueue.find((r) => r.id === id);
      if (entry) entry.cancelled = true;
    },
  };
  globalThis.document = {
    body: fakeBody,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
  };

  const flushRaf = () => {
    const items = rafQueue.splice(0, rafQueue.length);
    for (const item of items) {
      if (!item.cancelled) item.cb();
    }
  };

  let mockImgWidth = 800;
  let mockImgHeight = 600;
  const fakeViewportEl = {
    get clientWidth() { return mockImgWidth; },
    get clientHeight() { return mockImgHeight; },
    getBoundingClientRect: () => ({ left: 100, top: 50, width: mockImgWidth, height: mockImgHeight }),
    addEventListener() {},
    removeEventListener() {},
  };
  const fakeImgEl = {
    get offsetWidth() { return mockImgWidth; },
    get offsetHeight() { return mockImgHeight; },
    setPointerCapture() {},
    releasePointerCapture() {},
  };

  const hooks = makeStatefulReact();
  const portalNodes = [];
  const createPortal = (node, container) => {
    portalNodes.push({ node, container });
    return { type: "__PORTAL__", props: { node, container } };
  };
  const panel = {
    id: "momento",
    title: "Momento",
    url: "https://momento.dynacom.dev/embed/panel",
    widgetProtocol: true,
  };

  const renderOnce = () => {
    portalNodes.length = 0;
    hooks.reset();
    const tree = RightPanelSurfaceFrame({
      React: hooks.React,
      jsx,
      createPortal,
      surface: { id: "custom-panel:momento", kind: "custom-panel", panelId: "momento", title: "Momento" },
      visible: true,
      chatKey: "hq0:thr-gallery",
      environmentId: "hq0",
      threadId: "thr-gallery",
      panels: [panel],
      panelsLoaded: true,
      theme: "dark",
    });
    const dlg = portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
    if (dlg) {
      const vpNode = findOne(dlg, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-viewport"));
      const imgNode = findOne(dlg, (n) => n.type === "img");
      if (vpNode?.props?.ref) vpNode.props.ref.current = fakeViewportEl;
      if (imgNode?.props?.ref) imgNode.props.ref.current = fakeImgEl;
    }
    hooks.flush();
    return tree;
  };
  const settle = () => {
    let tree;
    let guard = 0;
    do {
      tree = renderOnce();
    } while (hooks.isDirty() && ++guard < 20);
    return tree;
  };

  const getDialog = () => portalNodes.map((p) => p.node).find((n) => n?.type === "dialog");
  const dispatchKey = (key, extra = {}) => {
    let prevented = false;
    for (const listener of [...(windowListeners.get("keydown") ?? [])]) {
      listener({
        key,
        ...extra,
        preventDefault() { prevented = true; },
        stopPropagation() {},
      });
    }
    return prevented;
  };

  try {
    const tree = settle();
    const iframe = findOne(tree, (n) => n.type === "iframe");
    iframe.props.ref({ contentWindow: fakeIframeWin });

    const blob1 = new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" });
    const blob3 = new Blob([new Uint8Array([7, 8, 9])], { type: "image/png" });

    // Open a 3-item gallery (blob, URL, blob) starting at index 0
    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          items: [
            { blob: blob1, label: "Slide 1", caption: "First shot", filename: "slide1.png" },
            { src: "/api/v1/projects/org/repo/attachments/slide2.png", label: "Slide 2", caption: "Second shot" },
            { blob: blob3, label: "Slide 3", caption: "Third shot", filename: "slide3.png" },
          ],
          index: 0,
        },
      });
    }
    settle();

    let dlg = getDialog();
    assert.ok(dlg, "gallery lightbox dialog must render");
    assert.equal(dlg.props["data-t3-pill-lightbox-count"], "3");
    assert.equal(dlg.props["data-t3-pill-lightbox-index"], "0");
    assert.equal(createdUrls.length, 1, "active blob slide 1 must create object URL");
    assert.equal(findOne(dlg, (n) => n.type === "img")?.props?.src, "blob:rp-gallery/1");

    // Gallery controls rendered: counter, prev, next, dots
    const counter = findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-counter"] === "true");
    assert.equal(counter?.props?.children, "1 / 3");
    assert.ok(findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-prev"] === "true"), "prev nav button must render");
    assert.ok(findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-next"] === "true"), "next nav button must render");
    const dots = findNodes(dlg, (n) => n.type === "button" && String(n.props?.className || "").includes("mo-preview-lightbox-dot"));
    assert.equal(dots.length, 3, "3 pagination dots must render");
    assert.equal(dots[0].props["aria-selected"], "true");

    // Card opens immediately with .is-image and data-t3-pill-lightbox-expanded="true"
    let card = findOne(dlg, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-card"));
    assert.equal(card.props.className.includes("is-image"), true, "image lightbox must open with .is-image");
    assert.equal(card.props.className.includes("is-zoomed"), false);
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");

    // Zoom in -> zoom out -> card stays .is-image and expanded (no shrink/jump under pointer)
    findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-zoom-in"] === "true").props.onClick({ stopPropagation() {} });
    settle();
    dlg = getDialog();
    card = findOne(dlg, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-card"));
    assert.equal(card.props.className.includes("is-image"), true);
    assert.equal(card.props.className.includes("is-zoomed"), true);
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");
    assert.equal(dlg.props["data-t3-pill-lightbox-zoom"], "150%");

    findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-zoom-out"] === "true").props.onClick({ stopPropagation() {} });
    settle();
    dlg = getDialog();
    card = findOne(dlg, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-card"));
    assert.equal(card.props.className.includes("is-image"), true, "zooming out must keep .is-image");
    assert.equal(card.props.className.includes("is-zoomed"), false);
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");
    assert.equal(dlg.props["data-t3-pill-lightbox-zoom"], "100%");

    // Zoom in then click Next -> advances to slide 2, resets zoom, keeps .is-image stable, revokes blob 1 URL
    findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-zoom-in"] === "true").props.onClick({ stopPropagation() {} });
    settle();
    dlg = getDialog();
    findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-next"] === "true").props.onClick({
      stopPropagation() {},
      preventDefault() {},
    });
    settle();

    dlg = getDialog();
    card = findOne(dlg, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-card"));
    assert.equal(dlg.props["data-t3-pill-lightbox-index"], "1");
    assert.equal(findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-counter"] === "true")?.props?.children, "2 / 3");
    assert.equal(findOne(dlg, (n) => n.type === "img")?.props?.src, "https://momento.dynacom.dev/api/v1/projects/org/repo/attachments/slide2.png");
    assert.equal(dlg.props["data-t3-pill-lightbox-zoom"], "100%", "slide change must reset zoom to 100%");
    assert.equal(card.props.className.includes("is-image"), true, "slide change must keep .is-image stable");
    assert.equal(card.props.className.includes("is-zoomed"), false);
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");
    assert.ok(revokedUrls.includes("blob:rp-gallery/1"), "leaving blob slide 1 must revoke its object URL");

    // Single-click off-center on slide 2 zooms to 250%, rAF re-clamps when viewport narrows, and 550ms dblclick guard protects zoom
    let slide2Img = findOne(dlg, (n) => n.type === "img");
    slide2Img.props.onClick({ clientX: 880, clientY: 350, stopPropagation() {} });
    settle();
    dlg = getDialog();
    assert.equal(dlg.props["data-t3-pill-lightbox-zoom"], "250%");
    slide2Img = findOne(dlg, (n) => n.type === "img");
    assert.equal(slide2Img.props.style.transform, "translate3d(-570.00px, 0.00px, 0px) scale(2.5000)");

    // Narrow viewport before rAF fires -> pan offset must re-clamp to -300
    mockImgWidth = 400;
    mockImgHeight = 300;
    flushRaf();
    settle();
    dlg = getDialog();
    slide2Img = findOne(dlg, (n) => n.type === "img");
    assert.equal(
      slide2Img.props.style.transform,
      "translate3d(-300.00px, 0.00px, 0px) scale(2.5000)",
      "right-panel post-zoom rAF must re-clamp pan offset to current viewport bounds",
    );
    mockImgWidth = 800;
    mockImgHeight = 600;

    // 480ms (< 550ms) dblclick must NOT undo single-click zoom
    fakeNow += 480;
    slide2Img.props.onDoubleClick({
      clientX: 500,
      clientY: 350,
      preventDefault() {},
      stopPropagation() {},
    });
    settle();
    dlg = getDialog();
    assert.equal(dlg.props["data-t3-pill-lightbox-zoom"], "250%", "right-panel dblclick within 550ms must not undo single-click zoom");

    // 600ms (>= 550ms) after click: dblclick resets back to Fit (100%) and keeps .is-image stable
    fakeNow += 200;
    slide2Img = findOne(dlg, (n) => n.type === "img");
    slide2Img.props.onDoubleClick({
      clientX: 500,
      clientY: 350,
      preventDefault() {},
      stopPropagation() {},
    });
    settle();
    dlg = getDialog();
    card = findOne(dlg, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-card"));
    assert.equal(dlg.props["data-t3-pill-lightbox-zoom"], "100%", "dblclick after 550ms resets zoom to Fit");
    assert.equal(card.props.className.includes("is-image"), true);
    assert.equal(card.props.className.includes("is-zoomed"), false);

    // Arrow key modifier and editable/video target guards
    assert.equal(dispatchKey("ArrowRight", { altKey: true }), false);
    assert.equal(dispatchKey("ArrowRight", { ctrlKey: true }), false);
    assert.equal(dispatchKey("ArrowLeft", { metaKey: true }), false);
    assert.equal(dispatchKey("ArrowRight", { target: { tagName: "INPUT" } }), false);
    assert.equal(dispatchKey("ArrowRight", { target: { tagName: "TEXTAREA" } }), false);
    assert.equal(dispatchKey("ArrowRight", { target: { tagName: "SELECT" } }), false);
    assert.equal(dispatchKey("ArrowRight", { target: { tagName: "VIDEO" } }), false);
    assert.equal(dispatchKey("ArrowRight", { target: { tagName: "DIV", isContentEditable: true } }), false);
    settle();
    assert.equal(getDialog().props["data-t3-pill-lightbox-index"], "1", "guarded arrow keys must not navigate gallery");

    // ArrowRight advances to slide 3 (blob3)
    assert.equal(dispatchKey("ArrowRight"), true, "ArrowRight must be handled for gallery");
    settle();
    dlg = getDialog();
    assert.equal(dlg.props["data-t3-pill-lightbox-index"], "2");
    assert.equal(findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-counter"] === "true")?.props?.children, "3 / 3");
    assert.equal(findOne(dlg, (n) => n.type === "img")?.props?.src, "blob:rp-gallery/2");

    // ArrowRight from last slide wraps around to index 0 (revoking blob3 URL)
    assert.equal(dispatchKey("ArrowRight"), true);
    settle();
    dlg = getDialog();
    assert.equal(dlg.props["data-t3-pill-lightbox-index"], "0");
    assert.ok(revokedUrls.includes("blob:rp-gallery/2"), "leaving blob slide 3 must revoke its object URL");

    // ArrowLeft from index 0 wraps around to index 2
    assert.equal(dispatchKey("ArrowLeft"), true);
    settle();
    dlg = getDialog();
    assert.equal(dlg.props["data-t3-pill-lightbox-index"], "2");

    // Clicking dot index 1 jumps directly to slide 2
    const dotsNow = findNodes(dlg, (n) => n.type === "button" && String(n.props?.className || "").includes("mo-preview-lightbox-dot"));
    dotsNow[1].props.onClick({ stopPropagation() {}, preventDefault() {} });
    settle();
    dlg = getDialog();
    assert.equal(dlg.props["data-t3-pill-lightbox-index"], "1");

    // Closing via Escape revokes active object URL (test from blob slide 3)
    dispatchKey("ArrowRight");
    settle();
    const activeUrlBeforeClose = findOne(getDialog(), (n) => n.type === "img")?.props?.src;
    assert.ok(activeUrlBeforeClose?.startsWith("blob:rp-gallery/"));
    dispatchKey("Escape");
    settle();
    assert.equal(getDialog(), undefined, "Escape must close gallery lightbox");
    assert.ok(revokedUrls.includes(activeUrlBeforeClose), "closing lightbox must revoke active blob object URL");

    // Single-item payload must NOT render gallery controls (counter, nav buttons, dots)
    for (const listener of windowListeners.get("message") ?? []) {
      listener({
        origin: "https://momento.dynacom.dev",
        source: fakeIframeWin,
        data: {
          protocol: WIDGET_PROTOCOL,
          type: "t3:open_lightbox",
          src: "/api/v1/projects/org/repo/attachments/single.png",
        },
      });
    }
    settle();
    dlg = getDialog();
    assert.equal(dlg.props["data-t3-pill-lightbox-count"], "1");
    assert.equal(findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-counter"] === "true"), null);
    assert.equal(findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-prev"] === "true"), null);
    assert.equal(findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-next"] === "true"), null);
    assert.equal(findNodes(dlg, (n) => n.type === "button" && String(n.props?.className || "").includes("mo-preview-lightbox-dot")).length, 0);
    assert.equal(dispatchKey("ArrowRight"), false, "ArrowRight should not be intercepted on single-item lightbox");

    hooks.cleanup();
  } finally {
    Date.now = origDateNow;
    globalThis.URL.createObjectURL = origCreateObjectURL;
    globalThis.URL.revokeObjectURL = origRevokeObjectURL;
    globalThis.window = origWindow;
    globalThis.document = origDocument;
  }
});

test("mo-5c0t2e: handleRightPanelMessage accepts t3:open_lightbox gallery payload and forwards normalized items/index", async () => {
  const origin = "https://momento.dynacom.dev";
  const posted = [];
  const fakeWin = { postMessage(msg, target) { posted.push({ msg, target }); } };
  let opened = null;

  const handled = await handleRightPanelMessage(
    {
      origin,
      source: fakeWin,
      data: {
        protocol: WIDGET_PROTOCOL,
        type: "t3:open_lightbox",
        items: [
          { src: "/api/v1/attachments/one.png", alt: "One" },
          { src: "/api/v1/attachments/two.png", alt: "Two" },
        ],
        index: 1,
      },
    },
    {
      iframe: { contentWindow: fakeWin },
      expectedOrigin: origin,
      visible: true,
      onOpenLightbox: (p) => { opened = p; },
      onCloseLightbox: () => {},
    },
  );

  assert.equal(handled, true);
  assert.ok(opened);
  assert.equal(opened.items.length, 2);
  assert.equal(opened.index, 1);
  assert.equal(opened.src, "https://momento.dynacom.dev/api/v1/attachments/two.png");
  assert.equal(posted.at(-1)?.msg?.type, "t3:lightbox_state");
  assert.equal(posted.at(-1)?.msg?.open, true);
});
