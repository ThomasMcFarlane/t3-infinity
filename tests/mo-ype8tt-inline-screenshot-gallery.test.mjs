import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  MAX_QUESTION_MEDIA_ITEMS,
  collectAuthorizedMediaEntries,
  collectOrderedPromptMediaItems,
  sanitizeMediaUrl,
} from "../src/momento-api-client.mjs";
import { NativeBottomPill, getPillCopy } from "../src/native-bottom-pill.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

function makeStatefulReact() {
  const slots = [];
  const effects = [];
  let idx = 0;
  let effectIdx = 0;

  const React = {
    useState(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = typeof init === "function" ? init() : init;
      }
      const setter = (next) => {
        slots[i] = typeof next === "function" ? next(slots[i]) : next;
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
    useCallback(fn) {
      return fn;
    },
    useMemo(fn) {
      return fn();
    },
    useEffect(fn, deps) {
      const i = effectIdx++;
      const prev = effects[i];
      const changed = !prev || !deps || !prev.deps || deps.length !== prev.deps.length
        || deps.some((d, j) => !Object.is(d, prev.deps[j]));
      if (changed) {
        effects[i] = { fn, deps, cleanup: prev?.cleanup ?? null, dirty: true };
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
    },
    flush() {
      for (const e of effects) {
        if (e && e.dirty) {
          e.cleanup?.();
          e.dirty = false;
          const cleanup = e.fn();
          e.cleanup = typeof cleanup === "function" ? cleanup : null;
        }
      }
    },
    cleanup() {
      for (const e of effects) {
        e?.cleanup?.();
      }
    },
  };
}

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

async function flushMicrotasks(count = 6) {
  for (let i = 0; i < count; i += 1) {
    await new Promise((resolve) => setImmediate(resolve));
  }
}

test("mo-ype8tt: collectAuthorizedMediaEntries includes question-level media and image attachments alongside prompts[].media[]", () => {
  const origin = "https://momento.example.ts.net";
  const q = {
    id: "q-gallery-1",
    media: [
      { kind: "image", url: "/api/v1/projects/org/repo/attachments/att-top-1", label: "Top 1" },
    ],
    attachments: [
      { content_type: "image/png", url: "/api/v1/projects/org/repo/attachments/att-top-2" },
      { content_type: "application/pdf", url: "/api/v1/projects/org/repo/attachments/att-doc-1" },
    ],
    prompts: [
      {
        id: "p1",
        prompt: "Review screenshots",
        media: [
          { kind: "image", url: "/api/v1/projects/org/repo/attachments/att-p1-1" },
          { kind: "audio", url: "/api/v1/projects/org/repo/attachments/att-aud-1" },
        ],
      },
    ],
  };

  const entries = collectAuthorizedMediaEntries(q, origin, { promptIndex: 0 });
  const urls = entries.map((e) => e.url);
  assert.ok(urls.includes("/api/v1/projects/org/repo/attachments/att-top-1"));
  assert.ok(urls.includes("/api/v1/projects/org/repo/attachments/att-top-2"));
  assert.ok(urls.includes("/api/v1/projects/org/repo/attachments/att-p1-1"));
  assert.ok(urls.includes("/api/v1/projects/org/repo/attachments/att-aud-1"));
  assert.ok(!urls.includes("/api/v1/projects/org/repo/attachments/att-doc-1"));
});

test("mo-ype8tt: sanitizeMediaUrl rejects unsafe schemes, traversal, and cross-origin URLs", () => {
  const origin = "https://momento.example.ts.net";
  assert.equal(sanitizeMediaUrl("javascript:alert(1)", { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl("file:///etc/passwd", { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl("data:text/html;base64,PHNjcmlwdD4=", { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl("/api/v1/projects/org/repo/attachments/../../secret", { allowedOrigin: origin }), null);
  assert.equal(sanitizeMediaUrl("https://evil.example.com/api/v1/projects/org/repo/attachments/abc", { allowedOrigin: origin }), null);
  assert.equal(
    sanitizeMediaUrl("/api/v1/projects/org/repo/attachments/abc-123", { allowedOrigin: origin }),
    "/api/v1/projects/org/repo/attachments/abc-123",
  );
  assert.equal(
    sanitizeMediaUrl(`${origin}/api/v1/projects/org/repo/attachments/abc-123`, { allowedOrigin: origin }),
    `${origin}/api/v1/projects/org/repo/attachments/abc-123`,
  );
});

test("mo-ype8tt: desktop pillCopy provides en-GB and th gallery and lightbox strings", () => {
  const en = getPillCopy("en-GB");
  assert.equal(en.galleryLabel, "Screenshots");
  assert.equal(en.galleryCount(1), "1 screenshot");
  assert.equal(en.galleryCount(4), "4 screenshots");
  assert.equal(en.galleryCounter(2, 4), "2 / 4");
  assert.equal(en.galleryPrev, "Previous image");
  assert.equal(en.galleryNext, "Next image");
  assert.equal(en.galleryClose, "Close preview");
  assert.equal(en.galleryRetry, "Retry");

  const th = getPillCopy("th");
  assert.equal(th.galleryLabel, "ภาพหน้าจอ");
  assert.equal(th.galleryCount(4), "4 ภาพหน้าจอ");
  assert.equal(th.galleryCounter(2, 4), "2 / 4");
  assert.equal(th.galleryPrev, "ภาพก่อนหน้า");
  assert.equal(th.galleryNext, "ภาพถัดไป");
  assert.equal(th.galleryClose, "ปิดภาพตัวอย่าง");
  assert.equal(th.galleryRetry, "ลองอีกครั้ง");
  assert.equal(th.galleryImagePreview, "ตัวอย่างภาพ");
});

test("mo-ype8tt: desktop CSS defines horizontal thumbnail strip, lightbox min-width: 0 (B1), and scoped close button (B2)", () => {
  const css = readFileSync(join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  assert.match(css, /\.ast-qmedia-strip\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.ast-qmedia-thumb-card\s*\{/);
  assert.match(css, /\.ast-qmedia-gallery-badge\s*\{/);
  assert.match(css, /\.mo-preview-lightbox-topbar/);
  assert.match(css, /\.mo-preview-lightbox-nav/);
  assert.match(css, /\.mo-preview-lightbox-counter/);
  assert.match(css, /\.mo-preview-lightbox-dots/);

  // B1: lightbox image inside flex stage must allow shrinking so Prev/Next stay visible.
  const imgMatch = css.match(/\.mo-preview-lightbox-img,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-img\s*\{([^}]*)\}/);
  assert.ok(imgMatch, "must define .mo-preview-lightbox-img rule");
  assert.match(imgMatch[1], /min-width:\s*0\s*;/, "B1: .mo-preview-lightbox-img must include min-width: 0;");

  // B2: base close button stays position: absolute for right-panel-slot.mjs; topbar scopes position: relative.
  const baseCloseMatch = css.match(/^\.mo-preview-lightbox-close,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-close\s*\{([^}]*)\}/m);
  assert.ok(baseCloseMatch, "must define base .mo-preview-lightbox-close rule");
  assert.match(baseCloseMatch[1], /position:\s*absolute\s*;/, "B2: base .mo-preview-lightbox-close must remain position: absolute;");
  assert.match(baseCloseMatch[1], /top:\s*10px\s*;/);
  assert.match(baseCloseMatch[1], /right:\s*10px\s*;/);

  const topbarCloseMatch = css.match(/\.mo-preview-lightbox-topbar\s+\.mo-preview-lightbox-close,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox-topbar\s+\.mo-preview-lightbox-close\s*\{([^}]*)\}/);
  assert.ok(topbarCloseMatch, "B2: must define .mo-preview-lightbox-topbar .mo-preview-lightbox-close override");
  assert.match(topbarCloseMatch[1], /position:\s*relative\s*;/, "B2: topbar close button must be position: relative;");
});

test("mo-ype8tt: collectOrderedPromptMediaItems and collectAuthorizedMediaEntries agree on 12 question-level + 8 prompt images", () => {
  const origin = "https://momento.example.ts.net";
  const q = {
    id: "q-cap-align",
    media: Array.from({ length: 12 }, (_, i) => ({
      kind: "image",
      url: `/api/v1/projects/org/repo/attachments/q-top-${i + 1}`,
      label: `Top ${i + 1}`,
      caption: `Top caption ${i + 1}`,
    })),
    prompts: [
      {
        id: "p1",
        prompt: "Check screenshots",
        media: Array.from({ length: 8 }, (_, i) => ({
          kind: "image",
          url: `/api/v1/projects/org/repo/attachments/p1-${i + 1}`,
          label: `Prompt ${i + 1}`,
          caption: `Prompt caption ${i + 1}`,
        })),
      },
    ],
  };

  const ordered = collectOrderedPromptMediaItems(q, origin, { promptIndex: 0 });
  const authorized = collectAuthorizedMediaEntries(q, origin, { promptIndex: 0 });

  assert.equal(ordered.length, MAX_QUESTION_MEDIA_ITEMS);
  assert.equal(authorized.length, MAX_QUESTION_MEDIA_ITEMS);
  // Active prompt media MUST come first (all 8 prompt images included), then first 8 question-level images.
  assert.deepEqual(
    ordered.map((e) => e.url),
    authorized.map((e) => e.url),
  );
  for (let i = 1; i <= 8; i += 1) {
    assert.equal(ordered[i - 1].url, `/api/v1/projects/org/repo/attachments/p1-${i}`);
  }
  for (let i = 1; i <= 8; i += 1) {
    assert.equal(ordered[8 + i - 1].url, `/api/v1/projects/org/repo/attachments/q-top-${i}`);
  }
});

test("mo-ype8tt: Desktop pill renders question-level media/attachments, aligns 12+8 cap, supports Retry, and traps Tab/Arrow keys including lightbox dots", async () => {
  const origin = "https://momento.example.ts.net";
  const fetchedUrls = [];
  let failTop1Once = true;

  const client = {
    origin,
    async listQuestions() { return []; },
    async listTasks() { return []; },
    async fetchAttachmentBlob(url) {
      fetchedUrls.push(url);
      if (url.endsWith("/q-top-1") && failTop1Once) {
        failTop1Once = false;
        return null;
      }
      return { type: "image/png", size: 4 };
    },
    subscribe() { return () => {}; },
  };

  const question = {
    id: "q-desktop-gallery",
    kind: "ask_user_question",
    title: "Gallery test",
    status: "open",
    thread_key: "hq0:t-g",
    media: Array.from({ length: 10 }, (_, i) => ({
      kind: "image",
      url: `/api/v1/projects/org/repo/attachments/q-top-${i + 1}`,
      label: `Top ${i + 1}`,
    })),
    attachments: [
      { content_type: "image/png", url: "/api/v1/projects/org/repo/attachments/q-att-1" },
      { content_type: "image/png", url: "/api/v1/projects/org/repo/attachments/q-att-2" },
    ],
    prompts: [
      {
        id: "p1",
        prompt: "Inspect screenshots",
        media: Array.from({ length: 8 }, (_, i) => ({
          kind: "image",
          url: `/api/v1/projects/org/repo/attachments/p1-${i + 1}`,
          label: `Prompt ${i + 1}`,
        })),
      },
    ],
  };

  const origCreateObj = globalThis.URL?.createObjectURL;
  const origRevokeObj = globalThis.URL?.revokeObjectURL;
  let objCounter = 0;
  if (globalThis.URL) {
    globalThis.URL.createObjectURL = () => `blob:test/${++objCounter}`;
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
      widgetId: "w-gallery",
      context: { chatKey: "hq0:t-g", threadId: "t-g", environmentId: "hq0", scope: "thread" },
      initialQuestions: [question],
      initialExpanded: true,
      initialTab: "input",
      disableLiveUpdates: true,
      locale: "en-GB",
    });
    hooks.flush();
    return tree;
  };

  try {
    let tree = render();
    // Open the question detail row so activeMediaQuestion is set.
    const rowBtn = findOne(tree, (n) => n.props?.["data-t3-pill-question-row"] === question.id);
    assert.ok(rowBtn, "question row must render");
    rowBtn.props.onClick?.({ stopPropagation() {}, preventDefault() {} });

    tree = render();
    await flushMicrotasks(10);
    tree = render();

    // All 8 prompt images + first 8 question-level images = 16 fetched; none of the 8 prompt images stuck loading.
    const uniqueFetched = new Set(fetchedUrls);
    assert.equal(uniqueFetched.size, MAX_QUESTION_MEDIA_ITEMS);
    for (let i = 1; i <= 8; i += 1) {
      assert.ok(uniqueFetched.has(`/api/v1/projects/org/repo/attachments/p1-${i}`), `prompt image p1-${i} must be fetched`);
    }
    assert.ok(uniqueFetched.has("/api/v1/projects/org/repo/attachments/q-top-1"), "question-level media q-top-1 must be fetched");

    // Failed q-top-1 should show a Retry button; clicking Retry re-fetches and resolves it.
    const retryBtn = findOne(tree, (n) => n.props?.className === "ast-qmedia-retry-btn");
    assert.ok(retryBtn, "failed image must render Retry button");
    retryBtn.props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    tree = render();
    await flushMicrotasks(10);
    tree = render();

    const retryCalls = fetchedUrls.filter((u) => u.endsWith("/q-top-1")).length;
    assert.equal(retryCalls, 2, "Retry button must re-fetch the failed image");

    // Open lightbox from the first rendered thumbnail link.
    const galleryEl = findOne(tree, (n) => n.props?.["data-t3-pill-gallery"] === "true");
    assert.ok(galleryEl, "gallery container must render");
    assert.equal(galleryEl.props["data-t3-pill-gallery-count"], String(MAX_QUESTION_MEDIA_ITEMS));

    const thumbLinks = findNodes(galleryEl, (n) => n.type === "a" && String(n.props?.className || "").includes("ast-qmedia-img-link"));
    assert.equal(thumbLinks.length, MAX_QUESTION_MEDIA_ITEMS, "all 16 images (8 prompt + 8 question-level) must be rendered and ready");

    thumbLinks[0].props.onClick?.({ stopPropagation() {}, preventDefault() {} });
    tree = render();

    let lightboxEl = findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true");
    assert.ok(lightboxEl, "lightbox dialog must open");
    assert.equal(lightboxEl.props["data-t3-pill-lightbox-index"], "0");

    // ArrowLeft from index 0 wraps around to index 15.
    lightboxEl.props.onKeyDown?.({ key: "ArrowLeft", stopPropagation() {}, preventDefault() {} });
    tree = render();
    lightboxEl = findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true");
    assert.equal(lightboxEl.props["data-t3-pill-lightbox-index"], String(MAX_QUESTION_MEDIA_ITEMS - 1));

    // ArrowRight wraps back to index 0.
    lightboxEl.props.onKeyDown?.({ key: "ArrowRight", stopPropagation() {}, preventDefault() {} });
    tree = render();
    lightboxEl = findOne(tree, (n) => n.props?.["data-t3-pill-lightbox"] === "true");
    assert.equal(lightboxEl.props["data-t3-pill-lightbox-index"], "0");

    // Verify lightbox dots are reachable in Tab order and Enter/Space on a dot is not prevented.
    const focused = [];
    const mkFocusable = (name) => ({
      disabled: false,
      focus() { focused.push(name); },
      classList: { contains: (c) => c === "mo-preview-lightbox-dot" && name.startsWith("dot-") },
      getAttribute: (attr) => (attr === "role" && name.startsWith("dot-") ? "tab" : null),
    });
    const prevBtn = mkFocusable("prev");
    const nextBtn = mkFocusable("next");
    const closeBtn = mkFocusable("close");
    const dot0 = mkFocusable("dot-0");
    const dot1 = mkFocusable("dot-1");
    lightboxEl.props.ref.current = {
      querySelectorAll: (sel) => (sel === ".mo-preview-lightbox-dot" ? [dot0, dot1] : []),
    };
    const prevBtnNode = findOne(lightboxEl, (n) => n.props?.["data-t3-pill-lightbox-prev"] === "true");
    const nextBtnNode = findOne(lightboxEl, (n) => n.props?.["data-t3-pill-lightbox-next"] === "true");
    const closeBtnNode = findOne(lightboxEl, (n) => n.props?.className === "mo-preview-lightbox-close");
    prevBtnNode.props.ref.current = prevBtn;
    nextBtnNode.props.ref.current = nextBtn;
    closeBtnNode.props.ref.current = closeBtn;

    const origDoc = globalThis.document;
    globalThis.document = { activeElement: prevBtn };
    try {
      lightboxEl.props.onKeyDown?.({ key: "Tab", shiftKey: false, stopPropagation() {}, preventDefault() {} });
      assert.deepEqual(focused, ["dot-0"], "Tab from prev button must move focus to first lightbox dot");

      let enterPrevented = false;
      lightboxEl.props.onKeyDown?.({
        key: "Enter",
        target: dot0,
        stopPropagation() {},
        preventDefault() { enterPrevented = true; },
      });
      assert.equal(enterPrevented, false, "Enter on a role=tab lightbox dot must not be prevented");

      let spacePrevented = false;
      lightboxEl.props.onKeyDown?.({
        key: " ",
        target: dot1,
        stopPropagation() {},
        preventDefault() { spacePrevented = true; },
      });
      assert.equal(spacePrevented, false, "Space on a role=tab lightbox dot must not be prevented");
    } finally {
      globalThis.document = origDoc;
    }
  } finally {
    hooks.cleanup();
    if (globalThis.URL) {
      globalThis.URL.createObjectURL = origCreateObj;
      globalThis.URL.revokeObjectURL = origRevokeObj;
    }
  }
});
