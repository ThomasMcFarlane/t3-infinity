import assert from "node:assert/strict";
import test from "node:test";

import {
  ComposerWidgetSlot,
  MAX_RESOLVED_FAVICONS,
  buildProjectIconsMetadata,
  buildThreadProjectMetaMap,
  buildThreadTitlesMap,
  buildWidgetContextMessage,
  createEmbedWidgetStateCache,
  createPinnedWidgetStore,
  createThemeStore,
  createWarmEmbedHostRegistry,
  serialiseStringRecordSignature,
} from "../src/composer-widget-slot.mjs";
import {
  buildRightPanelContextMessage,
  buildRightPanelThreadTitlesMap,
} from "../src/right-panel-slot.mjs";
import { T3TranscriptRail } from "../src/t3-transcript-rail.mjs";
import { createMomentoApiClient } from "../src/momento-api-client.mjs";

function makeFakeBase64Favicon(seed, byteLen = 22_000) {
  const prefix = `data:image/webp;base64,UklGR${String(seed).padStart(6, "0")}`;
  const padLen = Math.max(0, byteLen - prefix.length);
  return prefix + "A".repeat(padLen);
}

function createFakeReactHarness() {
  let hookIdx = 0;
  const states = [];
  const stateUpdates = [];
  const memos = [];
  const effects = [];
  let stateSetCount = 0;
  const React = {
    useState(init) {
      const idx = hookIdx++;
      if (!(idx in states)) {
        states[idx] = typeof init === "function" ? init() : init;
        stateUpdates[idx] = 0;
      }
      const setter = (next) => {
        stateSetCount += 1;
        stateUpdates[idx] = (stateUpdates[idx] ?? 0) + 1;
        states[idx] = typeof next === "function" ? next(states[idx]) : next;
      };
      return [states[idx], setter];
    },
    useRef(init) {
      const idx = hookIdx++;
      if (!(idx in states)) {
        states[idx] = { current: init };
      }
      return states[idx];
    },
    useMemo(fn, deps) {
      const idx = hookIdx++;
      const prev = memos[idx];
      const same = prev
        && Array.isArray(deps)
        && Array.isArray(prev.deps)
        && deps.length === prev.deps.length
        && deps.every((d, i) => Object.is(d, prev.deps[i]));
      if (same) return prev.value;
      const value = fn();
      memos[idx] = { deps, value };
      return value;
    },
    useCallback(fn) {
      hookIdx++;
      return fn;
    },
    useEffect(fn, deps) {
      const idx = hookIdx++;
      effects.push({ idx, fn, deps });
    },
    useLayoutEffect(fn, deps) {
      const idx = hookIdx++;
      effects.push({ idx, fn, deps });
    },
    useSyncExternalStore(_sub, getSnap) {
      hookIdx++;
      return getSnap();
    },
    useImperativeHandle() {
      hookIdx++;
    },
  };
  return {
    React,
    states,
    stateUpdates,
    resetRender() {
      hookIdx = 0;
      effects.length = 0;
    },
    getStateSetCount() {
      return stateSetCount;
    },
    flushEffects() {
      const cleanups = [];
      for (const eff of effects) {
        const cleanup = eff.fn();
        if (typeof cleanup === "function") cleanups.push(cleanup);
      }
      return cleanups;
    },
  };
}

test("mo-vgzlgj: serialiseStringRecordSignature returns compact digest independent of key order and detects 1-char changes", () => {
  assert.equal(serialiseStringRecordSignature(null), "");
  assert.equal(serialiseStringRecordSignature({}), "");

  const iconsA = {};
  const iconsB = {};
  for (let i = 0; i < 150; i += 1) {
    iconsA[`org/repo-${String(i).padStart(3, "0")}`] = makeFakeBase64Favicon(i, 24_000);
  }
  for (let i = 149; i >= 0; i -= 1) {
    iconsB[`org/repo-${String(i).padStart(3, "0")}`] = makeFakeBase64Favicon(i, 24_000);
  }

  const sigA = serialiseStringRecordSignature(iconsA);
  const sigB = serialiseStringRecordSignature(iconsB);
  assert.equal(sigA, sigB);
  assert.ok(sigA.length > 0 && sigA.length < 64, `Expected compact signature (<64 bytes), got ${sigA.length}`);

  const iconsMutated = { ...iconsA, "org/repo-075": `${iconsA["org/repo-075"].slice(0, -1)}B` };
  const sigMutated = serialiseStringRecordSignature(iconsMutated);
  assert.notEqual(sigMutated, sigA);
});

test("mo-vgzlgj: buildThreadProjectMetaMap handles 25,000 threads x 150 base64 favicons without RangeError or multi-MB signatures and shares WeakMap cache", () => {
  const projects = [];
  for (let i = 0; i < 150; i += 1) {
    projects.push({
      id: `proj-${i}`,
      title: `Repo ${i}`,
      environmentId: "hq0",
      workspaceRoot: `/repos/org/repo-${i}`,
      repositoryIdentity: { nameWithOwner: `org/repo-${i}` },
      iconUrl: makeFakeBase64Favicon(i, 22_000),
    });
  }
  const meta1 = buildProjectIconsMetadata(projects);
  const threads = [];
  for (let i = 0; i < 25_000; i += 1) {
    threads.push({
      id: `thr-${i}`,
      environmentId: "hq0",
      projectId: `proj-${i % 150}`,
      title: `Thread ${i}`,
    });
  }

  const first = buildThreadProjectMetaMap(threads, meta1.projectMetaById);
  assert.equal(first.threadProjectMeta.size, 50_000);
  assert.ok(
    first.threadProjectMetaSignature.length > 0 && first.threadProjectMetaSignature.length < 64,
    `Expected compact signature (<64 bytes), got ${first.threadProjectMetaSignature.length}`,
  );
  // Multi-pane WeakMap reuse returns the exact same object and Map reference.
  const second = buildThreadProjectMetaMap(threads, meta1.projectMetaById);
  assert.strictEqual(second, first);
  assert.strictEqual(second.threadProjectMeta, first.threadProjectMeta);

  // Mutating a single project's favicon produces a new signature.
  const updatedProjects = projects.slice();
  updatedProjects[7] = { ...updatedProjects[7], iconUrl: makeFakeBase64Favicon(999999, 22_000) };
  const meta2 = buildProjectIconsMetadata(updatedProjects);
  const third = buildThreadProjectMetaMap(threads, meta2.projectMetaById);
  assert.notEqual(third.threadProjectMetaSignature, first.threadProjectMetaSignature);
});

test("mo-vgzlgj: WeakMap caching and pre-sanitised fast paths avoid re-cloning while still sanitising untrusted records", () => {
  const threads = [
    { id: "thr-1", environmentId: "hq0", title: "Deploy Cluster" },
    { id: "thr-2", environmentId: "hq1", title: "Audit Memory" },
  ];
  const projects = [
    {
      id: "p1",
      title: "Cluster",
      environmentId: "hq0",
      workspaceRoot: "/repos/DynacomSolutions/cluster",
      repositoryIdentity: { nameWithOwner: "DynacomSolutions/cluster" },
      iconUrl: "data:image/png;base64,AAAA",
    },
  ];

  const titles1 = buildThreadTitlesMap(threads);
  const titles2 = buildThreadTitlesMap(threads);
  assert.strictEqual(titles1, titles2);

  const meta = buildProjectIconsMetadata(projects);
  const ctx = buildWidgetContextMessage({
    threadTitles: titles1,
    projectIcons: meta.projectIcons,
  });
  // Pre-sanitised maps are reused directly without cloning.
  assert.strictEqual(ctx.threadTitles, titles1);
  assert.strictEqual(ctx.projectIcons, meta.projectIcons);

  // Untrusted caller objects still get sanitised cleanly.
  const untrustedCtx = buildWidgetContextMessage({
    threadTitles: {
      __proto__: "bad",
      "hq0:thr-1": "  Clean Title  ",
      "hq0:thr-2": "hq0:thr-2",
    },
    projectIcons: {
      "org/good": "https://cdn.example.test/icon.png",
      "org/bad": "javascript:alert(1)",
    },
  });
  assert.deepEqual(untrustedCtx.threadTitles, { "hq0:thr-1": "Clean Title" });
  assert.deepEqual(untrustedCtx.projectIcons, { "org/good": "https://cdn.example.test/icon.png" });

  // Right-panel thread title cache & pre-sanitised fast path.
  const rpTitles1 = buildRightPanelThreadTitlesMap(threads);
  const rpTitles2 = buildRightPanelThreadTitlesMap(threads);
  assert.strictEqual(rpTitles1, rpTitles2);
  const rpCtx = buildRightPanelContextMessage({ threadTitles: rpTitles1 });
  assert.strictEqual(rpCtx.threadTitles, rpTitles1);

  const rpUntrusted = buildRightPanelContextMessage({
    threadTitles: {
      constructor: "evil",
      "hq0:thr-1": "  Real Title ",
      "hq0:thr-2": "thr-2",
    },
  });
  assert.deepEqual(rpUntrusted.threadTitles, { "hq0:thr-1": "Real Title" });
});

test("mo-vgzlgj: ComposerWidgetSlot batches initial favicon sync loop, coalesces async burst, and enforces LRU cap", async () => {
  const harness = createFakeReactHarness();
  const jsx = (type, props) => ({ type, props });

  const projects = [];
  const atomValues = new Map();
  const listeners = new Map();
  const syncCount = MAX_RESOLVED_FAVICONS + 12;
  const totalCount = syncCount + 10;
  for (let i = 0; i < totalCount; i += 1) {
    projects.push({
      id: `proj-${i}`,
      title: `Proj ${i}`,
      environmentId: "hq0",
      workspaceRoot: `/repos/org/proj-${i}`,
      faviconPath: null,
      repositoryIdentity: { nameWithOwner: `org/proj-${i}` },
    });
    const key = `hq0::/repos/org/proj-${i}::`;
    // First syncCount already resolved synchronously on mount; last 10 arrive asynchronously.
    if (i < syncCount) {
      atomValues.set(key, `data:image/png;base64,ICON${i}`);
    }
  }
  const faviconAtomFamily = ({ environmentId, cwd, faviconPath }) => ({
    key: `${environmentId}::${cwd}::${faviconPath ?? ""}`,
  });
  const atomRegistry = {
    get: (atom) => atomValues.get(atom.key) ?? null,
    subscribe: (atom, cb) => {
      listeners.set(atom.key, cb);
      return () => listeners.delete(atom.key);
    },
  };

  const projectsAtom = { value: projects };
  const threadShellsAtom = { value: [{ id: "thr-1", environmentId: "hq0", projectId: `proj-${syncCount - 1}`, title: "Main" }] };
  const runtimeConfigStore = { subscribe: () => () => {}, getSnapshot: () => [] };
  const themeStore = createThemeStore({ documentObj: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  const embedStateCache = createEmbedWidgetStateCache();
  const warmEmbedRegistry = createWarmEmbedHostRegistry();

  harness.resetRender();
  ComposerWidgetSlot({
    React: harness.React,
    jsx,
    chatKey: "hq0:thr-1",
    environmentId: "hq0",
    threadId: "thr-1",
    threadTitle: "Main",
    projectsAtom,
    threadShellsAtom,
    useAtomValue: (a) => a.value,
    faviconAtomFamily,
    atomRegistry,
    themeStore,
    pinnedStore,
    runtimeConfigStore,
    embedStateCache,
    warmEmbedRegistry,
  });

  const cleanups = harness.flushEffects();
  // Locate the resolvedFaviconsRef Map (created right after faviconRevision state hook).
  const favMapIdx = harness.states.findIndex((s) => s && typeof s === "object" && s.current instanceof Map && s.current.size > 0);
  assert.ok(favMapIdx > 0, "Expected resolvedFaviconsRef Map hook");
  const favRevIdx = favMapIdx - 1;
  // 140 synchronous favicons must trigger exactly ONE faviconRevision bump, not 140.
  assert.equal(harness.stateUpdates[favRevIdx], 1, `Expected 1 batched sync bump, got ${harness.stateUpdates[favRevIdx]}`);
  assert.equal(harness.states[favRevIdx], 1);
  // Bounded LRU cap keeps resolvedFaviconsRef <= MAX_RESOLVED_FAVICONS (512).
  assert.equal(harness.states[favMapIdx].current.size, MAX_RESOLVED_FAVICONS);

  // Rapid burst of 10 async favicon arrivals coalesces into ONE batched bump.
  const beforeAsync = harness.stateUpdates[favRevIdx];
  for (let i = syncCount; i < totalCount; i += 1) {
    const key = `hq0::/repos/org/proj-${i}::`;
    listeners.get(key)?.(`data:image/png;base64,ASYNC${i}`);
  }
  assert.equal(harness.stateUpdates[favRevIdx] - beforeAsync, 0, "Expected async burst to defer into batch timer");
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(harness.stateUpdates[favRevIdx] - beforeAsync, 1, "Expected 1 coalesced bump for 10 async arrivals");
  assert.equal(harness.states[favMapIdx].current.size, MAX_RESOLVED_FAVICONS);

  for (const fn of cleanups) fn();
});

test("mo-vgzlgj: T3TranscriptRail batches initial immediate favicon loop into a single revision bump", () => {
  const harness = createFakeReactHarness();
  const jsx = (type, props) => ({ type, props });

  const projects = [];
  const threadShells = [{ id: "inbox-1", environmentId: "hq0", title: "Inbox Orchestrator" }];
  const rows = [];
  for (let i = 0; i < 20; i += 1) {
    projects.push({
      id: `proj-${i}`,
      environmentId: "hq0",
      title: `Proj${i}`,
      workspaceRoot: `/repos/org/proj-${i}`,
      faviconPath: null,
      repositoryIdentity: { nameWithOwner: `org/proj-${i}` },
    });
    threadShells.push({
      id: `child-${i}`,
      environmentId: "hq0",
      title: `Proj${i} Orchestrator`,
      projectId: `proj-${i}`,
    });
    rows.push({
      kind: "message",
      message: {
        id: `m-${i}`,
        role: "user",
        text: `[T3 Code: the agent in T3 thread "child-${i}" sent this message, not the user.]\nPing ${i}.`,
        createdAt: `2026-12-29T00:00:${String(i).padStart(2, "0")}Z`,
      },
    });
  }

  const listeners = new Map();
  const faviconAtomFamily = ({ environmentId, cwd, faviconPath }) => ({
    key: `${environmentId}::${cwd}::${faviconPath ?? ""}`,
  });
  const atomRegistry = {
    subscribe: (atom, cb, opts) => {
      listeners.set(atom.key, cb);
      if (opts?.immediate) {
        cb(`data:image/png;base64,SYNC_${atom.key}`);
      }
      return () => listeners.delete(atom.key);
    },
  };

  harness.resetRender();
  T3TranscriptRail({
    React: harness.React,
    jsx,
    rows,
    threadTitle: "Inbox Orchestrator",
    threadKey: "hq0:inbox-1",
    projectsAtom: { value: projects },
    threadShellsAtom: { value: threadShells },
    useAtomValue: (a) => a.value,
    faviconAtomFamily,
    atomRegistry,
    scrollElement: null,
  });

  const beforeEffects = harness.getStateSetCount();
  const cleanups = harness.flushEffects();
  const afterEffects = harness.getStateSetCount();
  assert.equal(listeners.size, 20);
  // 20 immediate favicon callbacks during initial subscription loop must coalesce into 1 state bump.
  assert.equal(afterEffects - beforeEffects, 1, `Expected 1 batched sync bump, got ${afterEffects - beforeEffects}`);

  // Late post-mount arrival still triggers an immediate bump.
  const beforeLate = harness.getStateSetCount();
  const [firstKey, firstCb] = [...listeners.entries()][0];
  firstCb(`data:image/png;base64,LATE_${firstKey}`);
  assert.equal(harness.getStateSetCount() - beforeLate, 1);

  for (const fn of cleanups) fn();
});

test("mo-vgzlgj: momento-api-client iconDataUriCache evicts LRU entries past cap and refuses oversized icons", async () => {
  const fetchCounts = new Map();
  const tinyPng = Buffer.from("tiny-png-payload");
  const hugePng = Buffer.alloc(10 * 1024 * 1024 + 1, 0x42);

  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: Date.now() + 60_000 }),
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      fetchCounts.set(path, (fetchCounts.get(path) ?? 0) + 1);
      const body = path.includes("huge") ? hugePng : tinyPng;
      return {
        ok: true,
        status: 200,
        headers: { get: (name) => (name.toLowerCase() === "content-type" ? "image/png" : null) },
        arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength),
      };
    },
  });

  // Oversized (> 10 MiB) icon is rejected and not pinned in memory.
  const hugeResult = await client.fetchProjectIconDataUri("/api/v1/icons/huge.png");
  assert.equal(hugeResult, null);

  // Fill past 512-entry LRU cap (520 unique icons).
  for (let i = 0; i < 520; i += 1) {
    const uri = await client.fetchProjectIconDataUri(`/api/v1/icons/p-${i}.png`);
    assert.ok(uri && uri.startsWith("data:image/png;base64,"));
  }
  assert.equal(fetchCounts.get("/api/v1/icons/p-0.png"), 1);
  assert.equal(fetchCounts.get("/api/v1/icons/p-519.png"), 1);

  // Most recent key (p-519) is still cached -> fetch count stays 1.
  await client.fetchProjectIconDataUri("/api/v1/icons/p-519.png");
  assert.equal(fetchCounts.get("/api/v1/icons/p-519.png"), 1);

  // Oldest evicted key (p-0) must be re-fetched -> fetch count increments to 2.
  await client.fetchProjectIconDataUri("/api/v1/icons/p-0.png");
  assert.equal(fetchCounts.get("/api/v1/icons/p-0.png"), 2);
});
