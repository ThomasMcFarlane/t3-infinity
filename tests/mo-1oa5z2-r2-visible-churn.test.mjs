import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  buildThreadByKeyMap,
  getSidebarHoverVersion,
  getTrialLayoutAnimateSignature,
  getTrialLayoutSignature,
  notifySidebarUserAction,
  partitionSidebarThreads,
  reloadSidebarState,
  setSidebarHoverFrozen,
} from "../src/sidebar-sections.js";
import {
  notifyTranscriptCardsLiveStateChanged,
  startTranscriptCardObserver,
} from "../src/transcript-cards.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC_DIR = path.resolve(__dirname, "..", "src");

function makeFakeElement(tagName, doc) {
  const attrs = new Map();
  const children = [];
  const listeners = new Map();
  const el = {
    nodeType: 1,
    tagName: String(tagName).toUpperCase(),
    ownerDocument: doc,
    parentNode: null,
    get parentElement() {
      return this.parentNode;
    },
    children,
    childNodes: children,
    dataset: {},
    style: {},
    hidden: false,
    _text: "",
    get textContent() {
      if (children.length === 0) return this._text;
      return this._text + children.map((c) => c.textContent ?? "").join("");
    },
    set textContent(v) {
      this._text = String(v ?? "");
      children.length = 0;
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
    },
    getAttribute(k) {
      return attrs.has(k) ? attrs.get(k) : null;
    },
    hasAttribute(k) {
      return attrs.has(k);
    },
    removeAttribute(k) {
      attrs.delete(k);
    },
    appendChild(child) {
      if (child.parentNode) child.remove?.();
      child.parentNode = el;
      children.push(child);
      return child;
    },
    insertBefore(child, ref) {
      if (child.parentNode) child.remove?.();
      child.parentNode = el;
      const idx = ref ? children.indexOf(ref) : -1;
      if (idx >= 0) children.splice(idx, 0, child);
      else children.push(child);
      return child;
    },
    remove() {
      if (!el.parentNode) return;
      const idx = el.parentNode.children.indexOf(el);
      if (idx >= 0) el.parentNode.children.splice(idx, 1);
      el.parentNode = null;
    },
    contains(other) {
      let cur = other;
      while (cur) {
        if (cur === el) return true;
        cur = cur.parentNode;
      }
      return false;
    },
    matches(sel) {
      return String(sel)
        .split(",")
        .map((s) => s.trim())
        .some((part) => {
          if (!part) return false;
          if (part === "pre" || part === "button" || part === "summary") {
            return el.tagName.toLowerCase() === part;
          }
          const attrMatch = part.match(/^([a-z0-9_-]*)\[([a-z0-9_-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]$/i);
          if (attrMatch) {
            const [, tag, attr, v1, v2, v3] = attrMatch;
            if (tag && el.tagName.toLowerCase() !== tag.toLowerCase()) return false;
            if (!attrs.has(attr)) return false;
            const want = v1 ?? v2 ?? v3;
            return want === undefined ? true : attrs.get(attr) === want;
          }
          if (part.startsWith(".")) {
            const cls = (attrs.get("class") ?? "").split(/\s+/);
            return cls.includes(part.slice(1));
          }
          return false;
        });
    },
    closest(sel) {
      let cur = el;
      while (cur) {
        if (cur.matches?.(sel)) return cur;
        cur = cur.parentNode;
      }
      return null;
    },
    querySelectorAll(sel) {
      const out = [];
      const walk = (node) => {
        for (const child of node.children) {
          if (child.matches?.(sel)) out.push(child);
          walk(child);
        }
      };
      walk(el);
      return out;
    },
    querySelector(sel) {
      return el.querySelectorAll(sel)[0] ?? null;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
  };
  return el;
}

function makeFakeDoc() {
  const doc = {
    defaultView: globalThis,
    createElement(tag) {
      return makeFakeElement(tag, doc);
    },
  };
  return doc;
}

test("mo-1oa5z2 R2: notifyTranscriptCardsLiveStateChanged refreshes existing card badges without rescanning untouched Fibers", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("section");

  // 1. Mount an actual card row whose status will transition via liveState.
  const cardRow = root.appendChild(doc.createElement("article"));
  cardRow.setAttribute("data-timeline-row-id", "row-card");
  const cardPre = cardRow.appendChild(doc.createElement("pre"));
  cardPre.textContent = JSON.stringify({
    question_id: "moq-r2-live-1",
    title: "Confirm deployment window",
    question: "Proceed now?",
  });

  // 2. Mount 25 untouched ordinary <pre> rows with Fiber getters we instrument.
  let untouchedFiberReads = 0;
  for (let i = 0; i < 25; i += 1) {
    const row = root.appendChild(doc.createElement("article"));
    row.setAttribute("data-timeline-row-id", `row-plain-${i}`);
    const pre = row.appendChild(doc.createElement("pre"));
    pre.textContent = `const step_${i} = ${i};`;
    Object.defineProperty(pre, "__reactFiber$probe", {
      enumerable: true,
      get() {
        untouchedFiberReads += 1;
        return { memoizedProps: {} };
      },
    });
  }

  const resolvedStatuses = new Map();
  const stop = startTranscriptCardObserver({
    root,
    doc,
    chatKey: "hq0:thread-r2",
    getLiveState: () => ({ resolvedStatuses }),
    MutationObserverImpl: null,
  });
  try {
    const cards = root.querySelectorAll("[data-t3-transcript-card]");
    assert.equal(cards.length, 1);
    assert.equal(cards[0].getAttribute("data-t3-card-status"), "Open");
    assert.ok(untouchedFiberReads > 0, "initial mount scan inspects candidate rows");

    // Reset counter and fire 10 live-state notifications (simulating visible pill updates).
    untouchedFiberReads = 0;
    for (let tick = 0; tick < 9; tick += 1) {
      notifyTranscriptCardsLiveStateChanged("hq0:thread-r2");
    }
    resolvedStatuses.set("moq-r2-live-1", "Answered");
    notifyTranscriptCardsLiveStateChanged("hq0:thread-r2");

    assert.equal(
      untouchedFiberReads,
      0,
      "live-state notifications must NOT rescan untouched <pre> Fibers across the transcript",
    );
    assert.equal(cards[0].getAttribute("data-t3-card-status"), "Answered");
  } finally {
    stop();
  }
});

test("mo-1oa5z2 R2: partitionSidebarThreads avoids JSON.stringify and O(N) ancestor map rebuilds under 5,560 threads while preserving hover freeze", () => {
  reloadSidebarState();
  setSidebarHoverFrozen(false);

  const THREAD_COUNT = 5560;
  const ENVS = ["hq0", "hq1", "eu3", "eu4"];
  const allThreads = [];
  const active = [];
  const settled = [];
  const baseTs = Date.parse("2026-12-29T10:00:00Z");

  // Create an orchestrator parent and a pending child so ancestor lookup paths execute.
  const orchParent = {
    id: "orch-main",
    environmentId: "hq0",
    title: "Platform Orchestrator",
    updatedAt: new Date(baseTs + 10_000).toISOString(),
  };
  const pendingChild = {
    id: "worker-pending-1",
    environmentId: "hq0",
    title: "Worker Task",
    updatedAt: new Date(baseTs + 20_000).toISOString(),
    lineage: { parentEnvironmentId: "hq0", parentThreadId: "orch-main" },
  };
  allThreads.push(orchParent, pendingChild);
  active.push(orchParent, pendingChild);

  for (let i = 0; i < THREAD_COUNT - 2; i += 1) {
    const env = ENVS[i % ENVS.length];
    const isSettled = i >= 120;
    const thread = {
      id: `thr-${i}`,
      environmentId: env,
      title: `Thread ${i}`,
      updatedAt: new Date(baseTs - i * 1000).toISOString(),
      ...(isSettled ? { settledAt: new Date(baseTs - i * 1000).toISOString() } : {}),
    };
    allThreads.push(thread);
    if (isSettled) settled.push(thread);
    else active.push(thread);
  }

  const customGroups = {
    groups: [{ id: "cg-ops", name: "Ops", keepPendingInGroup: true }],
    assignments: { "hq0:orch-main": "cg-ops" },
  };
  const pendingKeys = new Set(["hq0:worker-pending-1"]);

  // Warm up index once.
  const first = partitionSidebarThreads({
    active,
    settled,
    allThreads,
    connectedEnvironmentIds: ENVS,
    pendingKeys,
    customGroups,
  });
  assert.ok(first.customGroupThreads.get("cg-ops").some((e) => e.key === "hq0:orch-main"));

  // Instrument JSON.stringify during 20 steady-state 1-shell WS deltas while !hoverFrozen.
  const origStringify = JSON.stringify;
  let stringifyCalls = 0;
  let maxStringifyLen = 0;
  JSON.stringify = (...args) => {
    stringifyCalls += 1;
    const out = origStringify(...args);
    if (typeof out === "string" && out.length > maxStringifyLen) maxStringifyLen = out.length;
    return out;
  };

  let curAll = allThreads;
  let curActive = active;
  const t0 = performance.now();
  try {
    for (let tick = 0; tick < 20; tick += 1) {
      const updated = { ...curAll[2], updatedAt: new Date(baseTs + 30_000 + tick * 1000).toISOString() };
      curAll = curAll.slice();
      curAll[2] = updated;
      curActive = curActive.slice();
      curActive[2] = updated;
      partitionSidebarThreads({
        active: curActive,
        settled,
        allThreads: curAll,
        connectedEnvironmentIds: ENVS,
        pendingKeys,
        customGroups,
      });
    }
  } finally {
    JSON.stringify = origStringify;
  }
  const elapsedMs = performance.now() - t0;

  assert.equal(
    stringifyCalls,
    0,
    `partitionSidebarThreads must not call JSON.stringify while !hoverFrozen (called ${stringifyCalls}x, maxLen=${maxStringifyLen})`,
  );
  assert.ok(
    elapsedMs < 3500,
    `20 ticks across 5,560 threads should complete well within budget (took ${elapsedMs.toFixed(1)}ms)`,
  );

  // Verify lazy hover-freeze still freezes ordering when hoverFrozen transitions false -> true.
  const beforeHover = partitionSidebarThreads({
    active: curActive,
    settled,
    allThreads: curAll,
    connectedEnvironmentIds: ENVS,
    pendingKeys,
    customGroups,
  });
  const frozenOrderBefore = beforeHover.active.slice(0, 5).map((t) => `${t.environmentId}:${t.id}`);

  setSidebarHoverFrozen(true);
  try {
    // Reorder a thread in active; while hovered, visible order must stay frozen.
    const moved = { ...curActive[10], updatedAt: new Date(baseTs + 999_000).toISOString() };
    const nextAll = curAll.slice();
    nextAll[10] = moved;
    const nextActive = [moved, ...curActive.filter((t) => t.id !== moved.id)];
    const whileHovered = partitionSidebarThreads({
      active: nextActive,
      settled,
      allThreads: nextAll,
      connectedEnvironmentIds: ENVS,
      pendingKeys,
      customGroups,
    });
    const frozenOrderDuring = whileHovered.active.slice(0, 5).map((t) => `${t.environmentId}:${t.id}`);
    assert.deepEqual(
      frozenOrderDuring,
      frozenOrderBefore,
      "lazy hover-freeze snapshot must preserve visible ordering when sidebar is hovered",
    );
  } finally {
    setSidebarHoverFrozen(false);
    reloadSidebarState();
  }
});

test("mo-1oa5z2 R2: buildThreadByKeyMap updates incrementally and lets loadedThreads override allThreads", () => {
  reloadSidebarState();
  const shells = Array.from({ length: 2000 }, (_, i) => ({
    id: `t-${i}`,
    environmentId: "hq0",
    title: `Shell ${i}`,
  }));
  const loaded = [{ id: "t-5", environmentId: "hq0", title: "Loaded 5" }];

  const v1 = buildThreadByKeyMap(shells, loaded);
  assert.equal(v1.get("hq0:t-5").title, "Loaded 5");
  assert.equal(v1.get("hq0:t-10").title, "Shell 10");

  // Single-shell delta
  const nextShells = shells.slice();
  nextShells[10] = { id: "t-10", environmentId: "hq0", title: "Shell 10 updated" };
  const v2 = buildThreadByKeyMap(nextShells, loaded);
  assert.notEqual(v2, v1, "returns fresh lightweight wrapper for memo invalidation");
  assert.equal(v2.get("hq0:t-10").title, "Shell 10 updated");
  assert.equal(v2.get("hq0:t-5").title, "Loaded 5");
});

test("mo-1oa5z2 R2: WeakMap-cached sidebar layout signatures avoid repeated JSON.stringify on unchanged refs", () => {
  const sections = {
    hoverFlushNonce: 1,
    multiSelectMode: false,
    selectedThreadKeys: ["hq0:a"],
    customGroups: { groups: [], assignments: {} },
    order: ["pending", "orchestrators", "everything"],
    pinnedGroups: [],
    pinnedThreads: {},
    threadOrder: {},
    sectionSortModes: {},
    expanded: { everything: true },
    orchestratorExpanded: {},
    subagentsExpanded: {},
    compactSections: {},
    hideWhenEmpty: {},
    hideOrchestratorSuffix: {},
    sectionInputLevels: {},
    customGroupIcons: {},
  };
  const drafts = new Set(["hq0:d2", "hq0:d1"]);
  const orchGroups = new Map([
    ["hq0:o1", { key: "hq0:o1", children: [{ key: "hq0:c1" }], expanded: true, subagentsExpanded: false, visibleChildren: [{ key: "hq0:c1", visibleChildren: [] }] }],
  ]);

  const s1 = getTrialLayoutSignature(sections, drafts, orchGroups);
  const a1 = getTrialLayoutAnimateSignature(sections, drafts);

  const origStringify = JSON.stringify;
  let calls = 0;
  JSON.stringify = (...args) => {
    calls += 1;
    return origStringify(...args);
  };
  try {
    for (let i = 0; i < 20; i += 1) {
      assert.equal(getTrialLayoutSignature(sections, drafts, orchGroups), s1);
      assert.equal(getTrialLayoutAnimateSignature(sections, drafts), a1);
    }
  } finally {
    JSON.stringify = origStringify;
  }
  assert.equal(calls, 0, "cached signatures must not call JSON.stringify on unchanged references");

  // Mutating to a new sections object invalidates cleanly.
  const nextSections = { ...sections, multiSelectMode: true };
  assert.notEqual(getTrialLayoutSignature(nextSections, drafts, orchGroups), s1);
  assert.notEqual(getTrialLayoutAnimateSignature(nextSections, drafts), a1);
});

test("mo-1oa5z2 R2: source guards verify rAF deferral, stable approval memos, composer MO filters, and hidden-tab clock gating", () => {
  const pillSrc = fs.readFileSync(path.join(SRC_DIR, "native-bottom-pill.mjs"), "utf8");
  assert.match(pillSrc, /const schedulePosition = \(\) => \{[\s\S]*requestAnimationFrame/);
  assert.match(pillSrc, /const scheduleResize = \(\) => \{[\s\S]*requestAnimationFrame/);
  assert.match(pillSrc, /const enrichedHostApprovalsRef = useRef\(EMPTY_LIST\)/);
  assert.match(pillSrc, /const momentoApprovalsRef = useRef\(EMPTY_LIST\)/);
  assert.match(pillSrc, /const expiredMomentoApprovalsRef = useRef\(EMPTY_LIST\)/);
  assert.match(pillSrc, /const scopedExpiredMomentoApprovalsRef = useRef\(EMPTY_LIST\)/);

  const composerSrc = fs.readFileSync(path.join(SRC_DIR, "composer-widget-slot.mjs"), "utf8");
  assert.ok(
    composerSrc.includes('[data-t3-transcript-rail], [data-t3-card-host], [data-slot="scroll-area-thumb"], [data-t3-runtime-status], [data-t3-runtime-resources]'),
    "WarmEmbedOverlayItem MutationObserver must ignore unrelated rail/card/scrollbar/runtime-status/runtime-resources DOM ticks",
  );

  const rtSrc = fs.readFileSync(path.join(SRC_DIR, "runtime-versions.mjs"), "utf8");
  assert.match(rtSrc, /function useGrantClock[\s\S]*!document\.hidden[\s\S]*visibilitychange/);
});

test("mo-1oa5z2 R2: getSidebarHoverVersion invalidates memoized partitionSidebarThreads on notifySidebarUserAction", () => {
  reloadSidebarState();
  const threadA = { id: "thr-a", environmentId: "hq0", title: "Thread A", updatedAt: "2026-12-29T10:00:00Z" };
  const threadB = { id: "thr-b", environmentId: "hq0", title: "Thread B", updatedAt: "2026-12-29T10:01:00Z" };
  const activeInitial = [threadA, threadB];
  const settledInitial = [];
  const allThreads = [threadA, threadB];
  const envs = ["hq0"];
  const pendingKeys = new Set();

  let memoDeps = null;
  let memoValue = null;
  let recomputeCount = 0;
  const runMemoized = (active, settled) => {
    const hoverVersion = getSidebarHoverVersion();
    const deps = [active, settled, allThreads, envs, pendingKeys, hoverVersion];
    const unchanged = memoDeps !== null && deps.every((d, i) => Object.is(d, memoDeps[i]));
    if (!unchanged) {
      memoDeps = deps;
      recomputeCount += 1;
      memoValue = partitionSidebarThreads({
        active,
        settled,
        allThreads,
        connectedEnvironmentIds: envs,
        pendingKeys,
      });
    }
    return memoValue;
  };

  try {
    // Initial render: both active (newest first).
    const r0 = runMemoized(activeInitial, settledInitial);
    assert.deepEqual(r0.active.map((t) => t.id), ["thr-b", "thr-a"]);
    assert.deepEqual(r0.settled.map((t) => t.id), []);
    assert.equal(recomputeCount, 1);

    // Hover freezes the sidebar -> version bumps, memo recomputes with snapshot.
    setSidebarHoverFrozen(true);
    const rHover = runMemoized(activeInitial, settledInitial);
    assert.deepEqual(rHover.active.map((t) => t.id), ["thr-b", "thr-a"]);
    assert.equal(recomputeCount, 2);

    // Thread B settles while hovered: frozen view keeps A and B in active.
    const activeAfterSettle = [threadA];
    const settledAfterSettle = [threadB];
    const rFrozen = runMemoized(activeAfterSettle, settledAfterSettle);
    assert.deepEqual(rFrozen.active.map((t) => t.id), ["thr-b", "thr-a"]);
    assert.deepEqual(rFrozen.settled.map((t) => t.id), []);
    assert.equal(recomputeCount, 3);

    // Explicit user action clears hover snapshot without changing active/settled refs.
    // Memo MUST invalidate because getSidebarHoverVersion() incremented.
    notifySidebarUserAction();
    const rAfterAction = runMemoized(activeAfterSettle, settledAfterSettle);
    assert.equal(recomputeCount, 4, "memo must recompute after notifySidebarUserAction()");
    assert.deepEqual(rAfterAction.active.map((t) => t.id), ["thr-a"]);
    assert.deepEqual(rAfterAction.settled.map((t) => t.id), ["thr-b"]);
  } finally {
    setSidebarHoverFrozen(false);
    reloadSidebarState();
  }
});

test("mo-1oa5z2 R2: live-state updates rescan on new question/approval IDs for reused rows and skip full scan on status-only updates", () => {
  const doc = makeFakeDoc();
  const root = doc.createElement("section");

  // Reused row that starts as plain text, then gets a question payload via text change
  // without an observed DOM mutation.
  const reusedRow = root.appendChild(doc.createElement("article"));
  reusedRow.setAttribute("data-timeline-row-id", "row-reused");
  const reusedPre = reusedRow.appendChild(doc.createElement("pre"));
  reusedPre.textContent = "working...";

  // Ordinary row whose Fiber getter tracks full CANDIDATE_SELECTOR scans.
  let untouchedFiberReads = 0;
  const plainRow = root.appendChild(doc.createElement("article"));
  plainRow.setAttribute("data-timeline-row-id", "row-plain");
  const plainPre = plainRow.appendChild(doc.createElement("pre"));
  plainPre.textContent = "const x = 1;";
  Object.defineProperty(plainPre, "__reactFiber$probe", {
    enumerable: true,
    get() {
      untouchedFiberReads += 1;
      return { memoizedProps: {} };
    },
  });

  const liveState = {
    regularQuestions: [],
    momentoApprovals: [],
    hostApprovals: [],
    resolvedStatuses: new Map(),
  };

  const stop = startTranscriptCardObserver({
    root,
    doc,
    chatKey: "hq0:thread-reused",
    getLiveState: () => liveState,
    MutationObserverImpl: null,
  });
  try {
    assert.equal(root.querySelectorAll("[data-t3-transcript-card]").length, 0);
    assert.ok(untouchedFiberReads > 0, "initial scan reads candidate Fibers");

    // (a) Newly appearing question ID with text-only change on reused row MUST mount card.
    untouchedFiberReads = 0;
    reusedPre.textContent = JSON.stringify({
      question_id: "moq-reused-new-1",
      title: "Approve rollout",
      question: "Ship to prod?",
    });
    liveState.regularQuestions = [{ id: "moq-reused-new-1" }];
    notifyTranscriptCardsLiveStateChanged("hq0:thread-reused");

    assert.ok(untouchedFiberReads > 0, "new live-state ID must trigger a full scan");
    const cards = root.querySelectorAll("[data-t3-transcript-card]");
    assert.equal(cards.length, 1);
    assert.equal(cards[0].getAttribute("data-t3-card-status"), "Open");

    // (b) Status-only update with the SAME IDs must NOT trigger a full scan.
    untouchedFiberReads = 0;
    liveState.resolvedStatuses.set("moq-reused-new-1", "Answered");
    notifyTranscriptCardsLiveStateChanged("hq0:thread-reused");

    assert.equal(untouchedFiberReads, 0, "status-only update must not trigger a full CANDIDATE_SELECTOR scan");
    assert.equal(cards[0].getAttribute("data-t3-card-status"), "Answered");
  } finally {
    stop();
  }
});
