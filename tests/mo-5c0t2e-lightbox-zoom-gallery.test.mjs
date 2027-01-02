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

test("mo-5c0t2e: CSS expands .mo-preview-lightbox-card.is-zoomed to 96vw x 94vh with full-canvas stage and viewport", () => {
  const css = readFileSync(join(repoRoot, "src/native-bottom-pill.css"), "utf8");

  const cardZoomed = css.match(
    /\.mo-preview-lightbox-card\.is-zoomed,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-zoomed\s*\{([^}]*)\}/,
  );
  assert.ok(cardZoomed, "must define .mo-preview-lightbox-card.is-zoomed rule");
  assert.match(cardZoomed[1], /width:\s*96vw\s*;/);
  assert.match(cardZoomed[1], /max-width:\s*96vw\s*;/);
  assert.match(cardZoomed[1], /height:\s*94vh\s*;/);
  assert.match(cardZoomed[1], /max-height:\s*94vh\s*;/);

  const stageZoomed = css.match(
    /\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-stage,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-stage\s*\{([^}]*)\}/,
  );
  assert.ok(stageZoomed, "must define zoomed .mo-preview-lightbox-stage expansion rule");
  assert.match(stageZoomed[1], /flex:\s*1\s+1\s+auto\s*;/);
  assert.match(stageZoomed[1], /width:\s*100%\s*;/);
  assert.match(stageZoomed[1], /height:\s*100%\s*;/);
  assert.match(stageZoomed[1], /max-width:\s*100%\s*;/);
  assert.match(stageZoomed[1], /max-height:\s*100%\s*;/);

  const viewportZoomed = css.match(
    /\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-viewport,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-viewport\s*\{([^}]*)\}/,
  );
  assert.ok(viewportZoomed, "must define zoomed .mo-preview-lightbox-viewport expansion rule");
  assert.match(viewportZoomed[1], /flex:\s*1\s+1\s+auto\s*;/);
  assert.match(viewportZoomed[1], /width:\s*100%\s*;/);
  assert.match(viewportZoomed[1], /height:\s*100%\s*;/);
  assert.match(viewportZoomed[1], /max-width:\s*100%\s*;/);
  assert.match(viewportZoomed[1], /max-height:\s*100%\s*;/);

  const imgZoomed = css.match(
    /\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-img,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\.is-zoomed\s+\.mo-preview-lightbox-img\s*\{([^}]*)\}/,
  );
  assert.ok(imgZoomed, "must define zoomed .mo-preview-lightbox-img max-size rule");
  assert.match(imgZoomed[1], /max-width:\s*100%\s*;/);
  assert.match(imgZoomed[1], /max-height:\s*100%\s*;/);

  const cardBase = css.match(
    /\.mo-preview-lightbox-card,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-card\s*\{([^}]*)\}/,
  );
  assert.ok(cardBase, "base .mo-preview-lightbox-card rule must exist");
  assert.match(cardBase[1], /transition:/, "card should animate width/height smoothly when expanding");
});

test("mo-5c0t2e: NativeBottomPill lightbox adds is-zoomed + data-t3-pill-lightbox-expanded on zoom-in, single-click, and resets on Fit or slide change", async () => {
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
  let objSeq = 0;
  if (globalThis.URL) {
    globalThis.URL.createObjectURL = () => `blob:test/zoom-${++objSeq}`;
    globalThis.URL.revokeObjectURL = () => {};
  }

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

    let card = getCard(tree);
    assert.ok(card, "lightbox card must render");
    assert.equal(card.props.className.includes("is-zoomed"), false, "unzoomed card must not have is-zoomed");
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], undefined);

    // Click + button -> expands card
    const zoomInBtn = findOne(tree, (n) => n.props?.["data-t3-pill-lightbox-zoom-in"] === "true");
    assert.ok(zoomInBtn, "zoom in button must render");
    zoomInBtn.props.onClick?.({ stopPropagation() {} });
    tree = settle();

    card = getCard(tree);
    assert.equal(card.props.className.includes("is-zoomed"), true, "zoomed card must have is-zoomed class");
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-zoom"], "150%");

    // Click Fit / Reset button -> collapses card
    const zoomResetBtn = findOne(tree, (n) => n.props?.["data-t3-pill-lightbox-zoom-reset"] === "true");
    zoomResetBtn.props.onClick?.({ stopPropagation() {} });
    tree = settle();

    card = getCard(tree);
    assert.equal(card.props.className.includes("is-zoomed"), false, "reset card must remove is-zoomed class");
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], undefined);
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-zoom"], "100%");

    // Single-clicking the unzoomed image expands the modal and does NOT close the dialog
    let imgNode = findOne(tree, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-img"));
    assert.ok(imgNode, "lightbox img must render");
    let stopped = false;
    imgNode.props.onClick?.({
      clientX: 200,
      clientY: 200,
      stopPropagation() { stopped = true; },
    });
    tree = settle();

    assert.equal(stopped, true, "clicking image must stop propagation so dialog backdrop does not close");
    card = getCard(tree);
    assert.ok(card, "dialog must stay open after clicking image");
    assert.equal(card.props.className.includes("is-zoomed"), true, "single-clicking image must expand card");
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-zoom"], "250%");

    // An immediate dblclick right after single-click zoom-in must NOT immediately undo zoom
    imgNode = findOne(tree, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-img"));
    imgNode.props.onDoubleClick?.({
      clientX: 200,
      clientY: 200,
      preventDefault() {},
      stopPropagation() {},
    });
    tree = settle();
    assert.equal(getCard(tree).props.className.includes("is-zoomed"), true, "immediate dblclick after click zoom-in must stay zoomed");

    // Stepping to next slide resets zoom and removes is-zoomed
    const nextBtn = findOne(tree, (n) => n.props?.["data-t3-pill-lightbox-next"] === "true");
    nextBtn.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    tree = settle();
    assert.equal(getDialog(tree).props["data-t3-pill-lightbox-index"], "1");
    assert.equal(getCard(tree).props.className.includes("is-zoomed"), false, "slide change must reset zoom and collapse card");
    assert.equal(getCard(tree).props["data-t3-pill-lightbox-expanded"], undefined);
  } finally {
    hooks.cleanup();
    if (globalThis.URL) {
      globalThis.URL.createObjectURL = origCreateObj;
      globalThis.URL.revokeObjectURL = origRevokeObj;
    }
  }
});

test("mo-5c0t2e: sanitizeRightPanelLightboxPayload normalizes items/images/gallery aliases, remaps index, filters unsafe items, and enforces 64-item cap", () => {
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

  // 3. Unsafe items filtered while preserving selected item index mapping
  const galleryFiltered = sanitizeRightPanelLightboxPayload(
    {
      items: [
        { src: "javascript:alert(1)" },
        { src: "blob:https://evil.example/uuid" },
        { src: "data:image/svg+xml;base64,PHN2Zz4=" },
        { src: "/api/v1/attachments/good-1.png", alt: "Good 1" },
        { src: "data:text/html,<script>1</script>" },
        { src: "/api/v1/attachments/good-2.png", alt: "Good 2" },
      ],
      index: 5,
    },
    { expectedOrigin: origin },
  );
  assert.equal(galleryFiltered.items.length, 2);
  assert.equal(galleryFiltered.index, 1, "index must remap from raw index 5 to filtered index 1");
  assert.equal(galleryFiltered.src, "https://momento.dynacom.dev/api/v1/attachments/good-2.png");

  // 4. Cap at 64 items
  const many = Array.from({ length: 80 }, (_, i) => ({
    src: `/api/v1/attachments/shot-${i}.png`,
    alt: `Shot ${i}`,
  }));
  const galleryCapped = sanitizeRightPanelLightboxPayload(
    { items: many, index: 75 },
    { expectedOrigin: origin },
  );
  assert.equal(galleryCapped.items.length, 64, "gallery items must be capped at 64");
  assert.equal(galleryCapped.index, 63, "index beyond cap must clamp to 63");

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

test("mo-5c0t2e: RightPanelSurfaceFrame supports gallery navigation (buttons, ArrowLeft/Right, dots), zoom expansion, zoom reset on slide change, and blob URL cleanup", () => {
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origCreateObjectURL = globalThis.URL.createObjectURL;
  const origRevokeObjectURL = globalThis.URL.revokeObjectURL;

  const windowListeners = new Map();
  const posted = [];
  const fakeIframeWin = { postMessage(msg, target) { posted.push({ msg, target }); } };
  const fakeBody = { nodeType: 1 };
  const createdUrls = [];
  const revokedUrls = [];
  let urlSeq = 0;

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
  };
  globalThis.document = {
    body: fakeBody,
    activeElement: null,
    addEventListener() {},
    removeEventListener() {},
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
    const prevBtn = findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-prev"] === "true");
    const nextBtn = findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-next"] === "true");
    const dots = findNodes(dlg, (n) => n.type === "button" && String(n.props?.className || "").includes("mo-preview-lightbox-dot"));
    assert.ok(prevBtn, "prev nav button must render");
    assert.ok(nextBtn, "next nav button must render");
    assert.equal(dots.length, 3, "3 pagination dots must render");
    assert.equal(dots[0].props["aria-selected"], "true");

    // Card starts unzoomed, click + expands card to full modal
    let card = findOne(dlg, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-card"));
    assert.equal(card.props.className.includes("is-zoomed"), false);
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], undefined);

    const zoomInBtn = findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-zoom-in"] === "true");
    zoomInBtn.props.onClick({ stopPropagation() {} });
    settle();

    dlg = getDialog();
    card = findOne(dlg, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-card"));
    assert.equal(card.props.className.includes("is-zoomed"), true, "zooming in must add is-zoomed to card");
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");
    assert.equal(dlg.props["data-t3-pill-lightbox-zoom"], "150%");

    // Clicking Next advances to slide 2 (index 1), resets zoom, collapses card, and revokes blob 1 URL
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
    assert.equal(card.props.className.includes("is-zoomed"), false, "slide change must collapse zoomed card");
    assert.ok(revokedUrls.includes("blob:rp-gallery/1"), "leaving blob slide 1 must revoke its object URL");

    // Single-click on image on slide 2 zooms to 250% and expands card
    const slide2Img = findOne(dlg, (n) => n.type === "img");
    slide2Img.props.onClick({ clientX: 500, clientY: 400, stopPropagation() {} });
    settle();
    dlg = getDialog();
    card = findOne(dlg, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-card"));
    assert.equal(dlg.props["data-t3-pill-lightbox-zoom"], "250%");
    assert.equal(card.props.className.includes("is-zoomed"), true);
    assert.equal(card.props["data-t3-pill-lightbox-expanded"], "true");

    // ArrowRight advances to slide 3 (blob3), resets zoom, creates object URL #2
    assert.equal(dispatchKey("ArrowRight"), true, "ArrowRight must be handled for gallery");
    settle();
    dlg = getDialog();
    card = findOne(dlg, (n) => String(n.props?.className || "").includes("mo-preview-lightbox-card"));
    assert.equal(dlg.props["data-t3-pill-lightbox-index"], "2");
    assert.equal(findOne(dlg, (n) => n.props?.["data-t3-pill-lightbox-counter"] === "true")?.props?.children, "3 / 3");
    assert.equal(findOne(dlg, (n) => n.type === "img")?.props?.src, "blob:rp-gallery/2");
    assert.equal(dlg.props["data-t3-pill-lightbox-zoom"], "100%");
    assert.equal(card.props.className.includes("is-zoomed"), false);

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
