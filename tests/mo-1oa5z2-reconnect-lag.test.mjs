import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import test from "node:test";

import { createTrialPendingAtom } from "../src/pending-requests.js";
import { NativeBottomPill } from "../src/native-bottom-pill.mjs";
import {
  ComposerWidgetSlot,
  MAX_CONCURRENT_FAVICON_SUBS,
  MAX_RESOLVED_FAVICONS,
  buildProjectIconsMetadata,
  buildThreadProjectMetaMap,
  buildThreadTitlesMap,
  collectThreadChainKeys,
  createEmbedWidgetStateCache,
  createPinnedWidgetStore,
  createThemeStore,
  createWarmEmbedHostRegistry,
  serialiseStringRecordSignature,
} from "../src/composer-widget-slot.mjs";
import {
  RightPanelSurfaceFrame,
  buildRightPanelThreadTitlesMap,
} from "../src/right-panel-slot.mjs";
import {
  T3TranscriptRail,
  buildThreadLookup,
} from "../src/t3-transcript-rail.mjs";
import {
  autoSeedOrchestratorThreads,
  partitionSidebarThreads,
} from "../src/sidebar-sections.js";
import { createRuntimeVersionsStore } from "../src/runtime-versions.mjs";

const ENVS = ["hq0", "hq1", "eu3", "eu4"];

function createMultiEnvFixture(shellCount = 5600) {
  const projects = [];
  for (let i = 0; i < 60; i += 1) {
    projects.push({
      id: `proj-${i}`,
      environmentId: ENVS[i % ENVS.length],
      title: `Project ${i}`,
      workspaceRoot: `/home/Storage/Projects/repositories/DynacomSolutions/project-${i}`,
      repositoryIdentity: { nameWithOwner: `DynacomSolutions/project-${i}` },
      iconUrl: `data:image/png;base64,${"A".repeat(1024)}`,
    });
  }
  const shells = [];
  for (let i = 0; i < shellCount; i += 1) {
    const env = ENVS[i % ENVS.length];
    shells.push({
      id: `mcp:launch:${i.toString(16).padStart(16, "0")}`,
      environmentId: env,
      projectId: `proj-${i % 60}`,
      title: i === 0 ? "Inbox" : (i < 25 ? `Project ${i} Orchestrator` : `Task ${i} work`),
      updatedAt: 1_700_000_000_000 + i * 1000,
      createdAt: 1_700_000_000_000 + i * 1000,
      workspaceRoot: `/home/Storage/Projects/repositories/DynacomSolutions/project-${i % 60}`,
      archivedAt: null,
    });
  }
  return { projects, shells };
}

function createFakeReactHarness() {
  let hookIdx = 0;
  const states = [];
  const memos = [];
  const memoComputeCounts = [];
  const activeEffects = new Map();
  let pendingEffects = [];

  const React = {
    useState(init) {
      const idx = hookIdx++;
      if (!(idx in states)) {
        states[idx] = typeof init === "function" ? init() : init;
      }
      const setter = (next) => {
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
      memoComputeCounts[idx] = (memoComputeCounts[idx] ?? 0) + 1;
      return value;
    },
    useCallback(fn, deps) {
      return React.useMemo(() => fn, deps);
    },
    useEffect(fn, deps) {
      const idx = hookIdx++;
      pendingEffects.push({ idx, fn, deps });
    },
    useLayoutEffect(fn, deps) {
      const idx = hookIdx++;
      pendingEffects.push({ idx, fn, deps });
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
    memos,
    memoComputeCounts,
    render(fn) {
      hookIdx = 0;
      pendingEffects = [];
      const out = fn();
      for (const eff of pendingEffects) {
        const prev = activeEffects.get(eff.idx);
        const same = prev
          && Array.isArray(eff.deps)
          && Array.isArray(prev.deps)
          && eff.deps.length === prev.deps.length
          && eff.deps.every((d, i) => Object.is(d, prev.deps[i]));
        if (same) continue;
        if (typeof prev?.cleanup === "function") prev.cleanup();
        const cleanup = eff.fn();
        activeEffects.set(eff.idx, { deps: eff.deps, cleanup });
      }
      return out;
    },
    unmount() {
      for (const entry of activeEffects.values()) {
        if (typeof entry.cleanup === "function") entry.cleanup();
      }
      activeEffects.clear();
    },
  };
}

function createFakeAtomRegistry() {
  const values = new Map();
  const makeAtom = (init) => {
    const atom = typeof init === "function" ? { read: init } : { value: init };
    if (!atom.read) values.set(atom, init);
    return atom;
  };
  const registry = {
    get(atom) {
      return atom.read ? atom.read((dep) => registry.get(dep)) : values.get(atom);
    },
    set(atom, next) {
      values.set(atom, next);
    },
  };
  return { makeAtom, registry };
}

test("mo-1oa5z2: pending-requests stops 5600-shell metadata eviction storms across hq0 disconnect/reconnect and keeps bounded pruning", async () => {
  const prevWin = globalThis.window;
  const prevEvent = globalThis.Event;
  const prevMeta = globalThis.__t3ThreadMetadata;

  let metaEvents = 0;
  globalThis.window = {
    dispatchEvent(ev) {
      if (ev?.type === "t3-thread-metadata") metaEvents += 1;
    },
  };
  globalThis.Event = class Event {
    constructor(type) {
      this.type = type;
    }
  };
  globalThis.__t3ThreadMetadata = new Map();

  try {
    const { projects, shells: initialShells } = createMultiEnvFixture(5600);
    const { makeAtom, registry } = createFakeAtomRegistry();

    const shellsAtom = makeAtom(initialShells);
    const connectedAtom = makeAtom(["hq1", "eu3", "eu4"]); // hq0 disconnected initially (envCount=3)
    const knownAtom = makeAtom(["hq0", "hq1", "eu3", "eu4"]);
    const projectsAtom = makeAtom(projects);

    let detailValue = null;
    const detailAtoms = new Map();
    const detailAtom = (ref) => {
      const k = `${ref.environmentId}:${ref.threadId}`;
      if (!detailAtoms.has(k)) {
        detailAtoms.set(k, makeAtom(detailValue));
      }
      return detailAtoms.get(k);
    };

    let attentionSnapshot = [];
    const attentionListeners = new Set();
    const attentionStore = {
      subscribe(fn) {
        attentionListeners.add(fn);
        return () => attentionListeners.delete(fn);
      },
      getSnapshot() {
        return attentionSnapshot;
      },
    };

    const pendingAtom = createTrialPendingAtom(
      makeAtom,
      registry,
      shellsAtom,
      connectedAtom,
      detailAtom,
      knownAtom,
      attentionStore,
      projectsAtom,
      { publishGlobalApprovals: () => {} },
    );

    // 1. Before hq0 reconnect (envCount: 3)
    registry.get(pendingAtom);
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(globalThis.__t3ThreadMetadata.size <= 512);

    // 2. hq0 reconnects (envCount: 3 -> 4), then disconnect -> reconnect again
    registry.set(connectedAtom, ["hq0", "hq1", "eu3", "eu4"]);
    registry.get(pendingAtom);
    registry.set(connectedAtom, ["hq1", "eu3", "eu4"]);
    registry.get(pendingAtom);
    registry.set(connectedAtom, ["hq0", "hq1", "eu3", "eu4"]);
    registry.get(pendingAtom);
    await new Promise((r) => setTimeout(r, 0));
    metaEvents = 0;

    // 3. 50 streaming timestamp ticks on hq0 after reconnect must produce ZERO
    // metadata eviction thrashing and ZERO t3-thread-metadata event storms.
    let currentShells = initialShells;
    for (let tick = 1; tick <= 50; tick += 1) {
      const next = currentShells.slice();
      const idx = 1000 + tick * 4; // hq0 shell (index % 4 === 0)
      next[idx] = { ...next[idx], updatedAt: next[idx].updatedAt + 1000 };
      currentShells = next;
      registry.set(shellsAtom, currentShells);
      registry.get(pendingAtom);
    }
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(metaEvents, 0, `Expected 0 t3-thread-metadata events across 50 steady ticks, got ${metaEvents}`);
    assert.ok(
      globalThis.__t3ThreadMetadata.size <= 512,
      `Expected __t3ThreadMetadata.size <= 512, got ${globalThis.__t3ThreadMetadata.size}`,
    );

    // 4. Incremental path still detects pending flag transitions on a watched hq0 shell.
    const targetIdx = 40; // hq0 shell
    const targetShell = currentShells[targetIdx];
    const targetDetail = detailAtom({ environmentId: targetShell.environmentId, threadId: targetShell.id });
    registry.set(targetDetail, {
      projection: {
        updatedAt: 1_700_000_999_000,
        thread: { id: targetShell.id, title: targetShell.title },
        runtimeRequests: [
          { id: "req-hq0-1", kind: "approval", status: "pending", createdAt: 1_700_000_999_000 },
        ],
        messages: [],
        runs: [],
        turnItems: [],
      },
    });
    const flagged = currentShells.slice();
    flagged[targetIdx] = { ...targetShell, hasPendingApprovals: true };
    currentShells = flagged;
    registry.set(shellsAtom, currentShells);
    const withReq = registry.get(pendingAtom);
    assert.equal(withReq.length, 1);
    assert.equal(withReq[0].threadKey, `hq0:${targetShell.id}`);

    // Clear flag and verify request drops cleanly.
    const unflagged = currentShells.slice();
    unflagged[targetIdx] = { ...targetShell, hasPendingApprovals: false };
    registry.set(targetDetail, {
      projection: {
        updatedAt: 1_700_001_000_000,
        thread: { id: targetShell.id, title: targetShell.title },
        runtimeRequests: [
          { id: "req-hq0-1", kind: "approval", status: "resolved", resolvedAt: 1_700_001_000_000 },
        ],
        messages: [],
        runs: [],
        turnItems: [],
      },
    });
    currentShells = unflagged;
    registry.set(shellsAtom, currentShells);
    assert.equal(registry.get(pendingAtom).length, 0);

    // 5. Lazy project index still resolves project-routed widget attention accurately on demand.
    attentionSnapshot = [{
      key: "att-proj-1",
      state: "needs_input",
      project: "DynacomSolutions/project-4",
      title: "Needs owner decision",
      createdAt: Date.now(),
    }];
    for (const fn of attentionListeners) fn();
    const withAttention = registry.get(pendingAtom);
    assert.equal(withAttention.length, 1);
    assert.equal(withAttention[0].kind, "widget_attention");
    assert.equal(withAttention[0].threadKey, `hq0:${currentShells[4].id}`);

    // Clear attention before shrinking test.
    attentionSnapshot = [];
    for (const fn of attentionListeners) fn();

    // 6. Shrinking to last 10 shells prunes removed connected entries cleanly and populates all 10.
    const last10 = currentShells.slice(-10);
    registry.set(shellsAtom, last10);
    registry.get(pendingAtom);
    assert.equal(globalThis.__t3ThreadMetadata.size, 10);
  } finally {
    globalThis.window = prevWin;
    globalThis.Event = prevEvent;
    if (prevMeta === undefined) delete globalThis.__t3ThreadMetadata;
    else globalThis.__t3ThreadMetadata = prevMeta;
  }
});

test("mo-1oa5z2: composer and right-panel derived maps reuse object references across 5600-shell status ticks and invalidate on real mutations", () => {
  const { projects, shells: initialShells } = createMultiEnvFixture(5600);
  // Add a parent -> child lineage edge to exercise collectThreadChainKeys.
  initialShells[200] = {
    ...initialShells[200],
    delegatedFrom: { environmentId: initialShells[100].environmentId, threadId: initialShells[100].id },
  };
  const projectIcons = buildProjectIconsMetadata(projects);

  const titles0 = buildThreadTitlesMap(initialShells);
  const sig0 = serialiseStringRecordSignature(titles0);
  const projMeta0 = buildThreadProjectMetaMap(initialShells, projectIcons.projectMetaById);
  const chain0 = collectThreadChainKeys(initialShells, {
    chatKey: `${initialShells[100].environmentId}:${initialShells[100].id}`,
    threadId: initialShells[100].id,
    environmentId: initialShells[100].environmentId,
  });
  const rpTitles0 = buildRightPanelThreadTitlesMap(initialShells);
  const rpSig0 = serialiseStringRecordSignature(rpTitles0);

  assert.ok(chain0.includes(`${initialShells[200].environmentId}:${initialShells[200].id}`));

  // 50 streaming non-structural updates (updatedAt only) must reuse exact references.
  let shells = initialShells;
  for (let tick = 1; tick <= 50; tick += 1) {
    const next = shells.slice();
    const idx = 500 + tick;
    next[idx] = { ...next[idx], updatedAt: next[idx].updatedAt + 500 };
    shells = next;

    const titles = buildThreadTitlesMap(shells);
    assert.strictEqual(titles, titles0, `buildThreadTitlesMap rebuilt unnecessarily on tick ${tick}`);
    assert.equal(serialiseStringRecordSignature(titles), sig0);

    const projMeta = buildThreadProjectMetaMap(shells, projectIcons.projectMetaById);
    assert.strictEqual(projMeta, projMeta0, `buildThreadProjectMetaMap rebuilt unnecessarily on tick ${tick}`);

    const chain = collectThreadChainKeys(shells, {
      chatKey: `${initialShells[100].environmentId}:${initialShells[100].id}`,
      threadId: initialShells[100].id,
      environmentId: initialShells[100].environmentId,
    });
    assert.strictEqual(chain, chain0, `collectThreadChainKeys rebuilt unnecessarily on tick ${tick}`);

    const rpTitles = buildRightPanelThreadTitlesMap(shells);
    assert.strictEqual(rpTitles, rpTitles0, `buildRightPanelThreadTitlesMap rebuilt unnecessarily on tick ${tick}`);
    assert.equal(serialiseStringRecordSignature(rpTitles), rpSig0);
  }

  // Real mutations immediately invalidate each respective cache.
  const renamed = shells.slice();
  renamed[501] = { ...renamed[501], title: "Renamed Live Thread" };
  const titlesRenamed = buildThreadTitlesMap(renamed);
  const rpTitlesRenamed = buildRightPanelThreadTitlesMap(renamed);
  assert.notStrictEqual(titlesRenamed, titles0);
  assert.equal(titlesRenamed[`${renamed[501].environmentId}:${renamed[501].id}`], "Renamed Live Thread");
  assert.notStrictEqual(rpTitlesRenamed, rpTitles0);
  assert.equal(rpTitlesRenamed[`${renamed[501].environmentId}:${renamed[501].id}`], "Renamed Live Thread");
  assert.notEqual(serialiseStringRecordSignature(titlesRenamed), sig0);
  assert.notEqual(serialiseStringRecordSignature(rpTitlesRenamed), rpSig0);

  const reproj = renamed.slice();
  reproj[501] = { ...reproj[501], projectId: "proj-59" };
  const projMetaUpdated = buildThreadProjectMetaMap(reproj, projectIcons.projectMetaById);
  assert.notStrictEqual(projMetaUpdated, projMeta0);
  assert.notEqual(projMetaUpdated.threadProjectMetaSignature, projMeta0.threadProjectMetaSignature);

  const relinked = reproj.slice();
  relinked[300] = {
    ...relinked[300],
    delegatedFrom: { environmentId: relinked[200].environmentId, threadId: relinked[200].id },
  };
  const chainUpdated = collectThreadChainKeys(relinked, {
    chatKey: `${relinked[100].environmentId}:${relinked[100].id}`,
    threadId: relinked[100].id,
    environmentId: relinked[100].environmentId,
  });
  assert.notStrictEqual(chainUpdated, chain0);
  assert.ok(chainUpdated.includes(`${relinked[300].environmentId}:${relinked[300].id}`));

  // Disconnect (length shrinks) and reconnect (length restores) both update cleanly and settle back to reuse.
  const withoutHq0 = relinked.filter((s) => s.environmentId !== "hq0");
  const titlesNoHq0 = buildThreadTitlesMap(withoutHq0);
  assert.notStrictEqual(titlesNoHq0, titlesRenamed);
  assert.equal(titlesNoHq0[`hq0:${relinked[0].id}`], undefined);

  const reconnected = relinked.slice();
  const titlesBack = buildThreadTitlesMap(reconnected);
  const titlesBackTick2 = buildThreadTitlesMap(
    reconnected.map((s, idx) => (idx === 4 ? { ...s, updatedAt: s.updatedAt + 1 } : s)),
  );
  assert.strictEqual(titlesBackTick2, titlesBack);
});

test("mo-1oa5z2: RightPanelSurfaceFrame keeps window message listener stable across context updates and delivers latest context", async () => {
  const prevWin = globalThis.window;
  let addCount = 0;
  let removeCount = 0;
  const messageListeners = new Set();
  globalThis.window = {
    location: { origin: "https://t3.example.test" },
    __T3_INFINITY_CONFIG__: { momentoUrl: "https://momento.example.test" },
    addEventListener(type, fn) {
      if (type === "message") {
        addCount += 1;
        messageListeners.add(fn);
      }
    },
    removeEventListener(type, fn) {
      if (type === "message") {
        removeCount += 1;
        messageListeners.delete(fn);
      }
    },
  };

  try {
    const harness = createFakeReactHarness();
    const jsx = (type, props) => ({ type, props });
    const themeStore = createThemeStore({ documentObj: null });
    const pinnedStore = createPinnedWidgetStore({ storage: null });
    const panel = {
      id: "momento",
      title: "Momento",
      url: "https://momento.example.test/embed/panel",
      widgetProtocol: true,
    };
    const posted = [];
    const fakeIframeWindow = {
      postMessage(payload, origin) {
        posted.push({ payload, origin });
      },
    };
    const shellsAtom = {
      value: [{ id: "thr-1", environmentId: "hq0", title: "Initial Title" }],
    };

    const renderWithTitle = (title) => harness.render(() => RightPanelSurfaceFrame({
      React: harness.React,
      jsx,
      surface: { panelId: "momento" },
      visible: true,
      chatKey: "hq0:thr-1",
      environmentId: "hq0",
      threadId: "thr-1",
      threadTitle: title,
      threadShellsAtom: shellsAtom,
      useAtomValue: (a) => a.value,
      themeStore,
      pinnedStore,
      panels: [panel],
      panelsLoaded: true,
    }));

    const tree = renderWithTitle("Initial Title");
    // Attach fake iframe ref via the rendered iframe's ref callback.
    const findIframe = (node) => {
      if (!node || typeof node !== "object") return null;
      if (node.type === "iframe") return node;
      const children = node.props?.children;
      if (Array.isArray(children)) {
        for (const child of children) {
          const hit = findIframe(child);
          if (hit) return hit;
        }
      } else if (children && typeof children === "object") {
        return findIframe(children);
      }
      return null;
    };
    const iframeNode = findIframe(tree);
    assert.ok(iframeNode && typeof iframeNode.props?.ref === "function");
    iframeNode.props.ref({ contentWindow: fakeIframeWindow });

    assert.equal(addCount, 1);
    assert.equal(removeCount, 0);

    // Re-render 20 times with changing threadShells and threadTitle.
    for (let i = 1; i <= 20; i += 1) {
      shellsAtom.value = [{ id: "thr-1", environmentId: "hq0", title: `Title ${i}`, updatedAt: i }];
      renderWithTitle(`Title ${i}`);
    }

    // Listener must NOT have been torn down and re-attached on context/title updates.
    assert.equal(addCount, 1, `Expected 1 message listener attachment, got ${addCount}`);
    assert.equal(removeCount, 0, `Expected 0 listener removals before unmount, got ${removeCount}`);

    // Dispatch t3:widget_ready and confirm the single listener serves the LATEST context ("Title 20").
    posted.length = 0;
    for (const listener of messageListeners) {
      listener({
        source: fakeIframeWindow,
        origin: "https://momento.example.test",
        data: { protocol: "t3.widget.v1", type: "t3:widget_ready" },
      });
    }
    assert.equal(posted.length, 1);
    assert.equal(posted[0].payload.threadTitle, "Title 20");

    harness.unmount();
    assert.equal(removeCount, 1);
  } finally {
    globalThis.window = prevWin;
  }
});

test("mo-1oa5z2: T3TranscriptRail avoids model rebuilds on non-Inbox shell ticks and reuses Inbox lookup on timestamp-only ticks", () => {
  const jsx = (type, props) => ({ type, props });
  const projects = [{
    id: "proj-1",
    environmentId: "hq0",
    title: "Alpha",
    workspaceRoot: "/repos/DynacomSolutions/alpha",
    repositoryIdentity: { nameWithOwner: "DynacomSolutions/alpha" },
  }];
  const rows = [
    {
      kind: "message",
      id: "row-1",
      message: {
        id: "m-1",
        role: "user",
        text: '[T3 Code: the agent in T3 thread "child-1" sent this message, not the user.]\nUpdate.',
        createdAt: "2026-12-29T10:00:00Z",
      },
    },
    {
      kind: "message",
      id: "row-2",
      message: {
        id: "m-2",
        role: "assistant",
        text: "Acknowledged.",
        createdAt: "2026-12-29T10:00:05Z",
      },
    },
  ];

  // Case A: Non-Inbox thread should not recompute rail model when threadShells updates.
  const regularHarness = createFakeReactHarness();
  const regularShellsAtom = {
    value: [
      { id: "inbox-1", environmentId: "hq0", title: "Inbox" },
      { id: "task-1", environmentId: "hq0", title: "Regular Task", projectId: "proj-1", updatedAt: 1 },
      { id: "child-1", environmentId: "hq0", title: "Alpha Orchestrator", projectId: "proj-1", updatedAt: 1 },
    ],
  };
  const projectsAtom = { value: projects };
  const emptyAttention = [];
  const attentionStore = { subscribe: () => () => {}, getSnapshot: () => emptyAttention };

  const renderRegular = () => regularHarness.render(() => T3TranscriptRail({
    React: regularHarness.React,
    jsx,
    rows,
    threadKey: "hq0:task-1",
    projectsAtom,
    threadShellsAtom: regularShellsAtom,
    useAtomValue: (a) => a.value,
    attentionStore,
  }));

  renderRegular();
  const regularModelMemoIdx = regularHarness.memos.findIndex((m) => m?.value && Array.isArray(m.value.turns));
  assert.ok(regularModelMemoIdx >= 0, "Expected model useMemo hook");
  const initialRegularBuilds = regularHarness.memoComputeCounts[regularModelMemoIdx];

  for (let tick = 1; tick <= 20; tick += 1) {
    regularShellsAtom.value = regularShellsAtom.value.map((s, idx) =>
      idx === 2 ? { ...s, updatedAt: 1 + tick } : s,
    );
    renderRegular();
  }
  assert.equal(
    regularHarness.memoComputeCounts[regularModelMemoIdx],
    initialRegularBuilds,
    "Non-Inbox T3TranscriptRail must not recompute model on threadShells updates",
  );
  regularHarness.unmount();

  // Case B: Inbox thread reuses lookup on timestamp-only updates and rebuilds when a title changes.
  const inboxHarness = createFakeReactHarness();
  const inboxShellsAtom = {
    value: [
      { id: "inbox-1", environmentId: "hq0", title: "Inbox" },
      { id: "child-1", environmentId: "hq0", title: "Alpha Orchestrator", projectId: "proj-1", updatedAt: 1 },
    ],
  };
  const renderInbox = () => inboxHarness.render(() => T3TranscriptRail({
    React: inboxHarness.React,
    jsx,
    rows,
    threadKey: "hq0:inbox-1",
    projectsAtom,
    threadShellsAtom: inboxShellsAtom,
    useAtomValue: (a) => a.value,
    attentionStore,
  }));

  renderInbox();
  const inboxModelMemoIdx = inboxHarness.memos.findIndex((m) => m?.value && Array.isArray(m.value.turns));
  assert.ok(inboxModelMemoIdx >= 0);
  const initialInboxBuilds = inboxHarness.memoComputeCounts[inboxModelMemoIdx];

  for (let tick = 1; tick <= 20; tick += 1) {
    inboxShellsAtom.value = inboxShellsAtom.value.map((s, idx) =>
      idx === 1 ? { ...s, updatedAt: 1 + tick } : s,
    );
    renderInbox();
  }
  assert.equal(
    inboxHarness.memoComputeCounts[inboxModelMemoIdx],
    initialInboxBuilds,
    "Inbox T3TranscriptRail must not rebuild model on timestamp-only shell ticks",
  );

  // Changing a shell's title invalidates the lookup and rebuilds the Inbox model.
  inboxShellsAtom.value = [
    inboxShellsAtom.value[0],
    { ...inboxShellsAtom.value[1], title: "Renamed Orchestrator" },
  ];
  renderInbox();
  assert.equal(inboxHarness.memoComputeCounts[inboxModelMemoIdx], initialInboxBuilds + 1);
  inboxHarness.unmount();

  // buildThreadLookup caches by array reference.
  const lookup1 = buildThreadLookup(inboxShellsAtom.value);
  const lookup2 = buildThreadLookup(inboxShellsAtom.value);
  assert.strictEqual(lookup1, lookup2);
});

test("mo-1oa5z2: sidebar autoSeed skips localStorage on steady ticks and partitionSidebarThreads handles incremental updates & reconnect", () => {
  const prevStorage = globalThis.localStorage;
  const backing = new Map();
  let getItemCalls = 0;
  globalThis.localStorage = {
    getItem(k) {
      getItemCalls += 1;
      return backing.has(k) ? backing.get(k) : null;
    },
    setItem(k, v) {
      backing.set(k, String(v));
    },
    removeItem(k) {
      backing.delete(k);
    },
  };

  try {
    const { projects, shells: initialShells } = createMultiEnvFixture(1200);
    // Initial seed finds orchestrators and marks them seen.
    assert.equal(autoSeedOrchestratorThreads(initialShells), true);
    const readsAfterInitialSeed = getItemCalls;

    // 30 streaming ticks with already-seen orchestrators must do ZERO localStorage reads.
    let shells = initialShells;
    for (let tick = 1; tick <= 30; tick += 1) {
      const next = shells.slice();
      next[100 + tick] = { ...next[100 + tick], updatedAt: next[100 + tick].updatedAt + 1000 };
      shells = next;
      assert.equal(autoSeedOrchestratorThreads(shells), false);
    }
    assert.equal(
      getItemCalls,
      readsAfterInitialSeed,
      `Expected 0 localStorage.getItem calls on steady ticks, got ${getItemCalls - readsAfterInitialSeed}`,
    );

    // Adding a brand-new unseen orchestrator still seeds cleanly.
    const withNewOrch = [
      ...shells,
      {
        id: "mcp:launch:deadbeef00000001",
        environmentId: "hq0",
        projectId: "proj-1",
        title: "BrandNew Orchestrator",
        updatedAt: Date.now(),
        archivedAt: null,
      },
    ];
    assert.equal(autoSeedOrchestratorThreads(withNewOrch), true);

    // partitionSidebarThreads stays accurate across hq0 disconnect, reconnect,
    // incremental child delegation, and archiving.
    const orch = withNewOrch[4]; // hq0 Project 4 Orchestrator
    const subChild = {
      ...withNewOrch[40], // hq0 regular shell
      delegatedFrom: { environmentId: orch.environmentId, threadId: orch.id },
      isSubagent: true,
    };
    const withChild = withNewOrch.slice();
    withChild[40] = subChild;

    // Disconnect hq0 (envCount 4 -> 3): hq0 Inbox hidden.
    const disconnectedPart = partitionSidebarThreads({
      allThreads: withChild,
      active: withChild.slice(0, 60),
      projects,
      connectedEnvironmentIds: ["hq1", "eu3", "eu4"],
    });
    assert.equal(disconnectedPart.inboxKey, null);

    // Reconnect hq0 (envCount 3 -> 4): hq0 Inbox returns and subChild nests under orch.
    const reconnectedPart = partitionSidebarThreads({
      allThreads: withChild,
      active: withChild.slice(0, 60),
      projects,
      connectedEnvironmentIds: ENVS,
    });
    assert.equal(reconnectedPart.inboxKey, `hq0:${withChild[0].id}`);
    const orchGroup = reconnectedPart.orchestratorGroupsByKey.get(`hq0:${orch.id}`);
    assert.ok(orchGroup, "Expected hq0 orchestrator group");
    assert.ok(
      orchGroup.children.some((c) => c.key === `hq0:${subChild.id}`),
      "Expected delegated subagent nested under hq0 orchestrator",
    );

    // Incremental archive of subChild removes it on the very next tick without stale index retention.
    const archivedChildList = withChild.slice();
    archivedChildList[40] = { ...subChild, archivedAt: Date.now() };
    const afterArchivePart = partitionSidebarThreads({
      allThreads: archivedChildList,
      active: archivedChildList.slice(0, 60),
      projects,
      connectedEnvironmentIds: ENVS,
    });
    const orchGroupAfter = afterArchivePart.orchestratorGroupsByKey.get(`hq0:${orch.id}`);
    assert.ok(
      !orchGroupAfter.children.some((c) => c.key === `hq0:${subChild.id}`),
      "Expected archived subagent excluded immediately after incremental update",
    );
  } finally {
    globalThis.localStorage = prevStorage;
  }
});

test("mo-1oa5z2: runtime-versions store does not multiply timers or visibility listeners across repeated hq0 disconnect/reconnect cycles", async () => {
  let activeIntervals = 0;
  let totalIntervalsCreated = 0;
  let visibilityAdds = 0;
  let visibilityRemoves = 0;
  const fakeDoc = {
    visibilityState: "visible",
    addEventListener(type) {
      if (type === "visibilitychange") visibilityAdds += 1;
    },
    removeEventListener(type) {
      if (type === "visibilitychange") visibilityRemoves += 1;
    },
  };
  const fakeWin = {
    location: { origin: "https://t3.example.test" },
  };
  const store = createRuntimeVersionsStore({
    win: fakeWin,
    doc: fakeDoc,
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      json: async () => ({ generatedAt: "2026-12-29T10:30:00Z", nodes: {}, threads: {} }),
    }),
    setIntervalImpl(fn, ms) {
      activeIntervals += 1;
      totalIntervalsCreated += 1;
      return { id: totalIntervalsCreated, fn, ms };
    },
    clearIntervalImpl() {
      activeIntervals -= 1;
    },
    candidateUrls: ["https://t3.example.test/api/runtime-versions"],
  });

  const unsub = store.subscribe(() => {});
  // Simulate 10 hq0 disconnect/reconnect environment-list updates + start() calls.
  for (let i = 0; i < 10; i += 1) {
    store.setOrigins?.(["https://hq1.example.test", "https://eu3.example.test", "https://eu4.example.test"]);
    store.start?.();
    store.setOrigins?.([
      "https://hq0.example.test",
      "https://hq1.example.test",
      "https://eu3.example.test",
      "https://eu4.example.test",
    ]);
    store.start?.();
  }
  await new Promise((r) => setTimeout(r, 10));

  assert.equal(activeIntervals, 1, `Expected exactly 1 active poll interval, got ${activeIntervals}`);
  assert.equal(totalIntervalsCreated, 1, `Expected 1 interval created total, got ${totalIntervalsCreated}`);
  assert.equal(visibilityAdds, 1, `Expected 1 visibilitychange listener, got ${visibilityAdds}`);

  unsub();
  store.stop?.();
  assert.equal(activeIntervals, 0);
  assert.equal(visibilityRemoves, 1);
});

test("mo-1oa5z2: ComposerWidgetSlot shares bounded one-shot favicon subscriptions across split panes and leaves 0 active fibers/timers after settle", async () => {
  const jsx = (type, props) => ({ type, props });

  // Simulate live Desktop topology: 548 projects across 4 environments (166 on hq0).
  const allProjects = [];
  const peekCache = new Map();
  const syncAtomValues = new Map();
  const asyncResolvableKeys = new Set();

  for (let i = 0; i < 548; i += 1) {
    const env = i < 166 ? "hq0" : ENVS[1 + (i % 3)];
    const cwd = `/repos/org/proj-${i}`;
    const faviconPath = i < 530 ? "favicon.png" : null;
    allProjects.push({
      id: `proj-${i}`,
      title: `Proj ${i}`,
      environmentId: env,
      workspaceRoot: cwd,
      faviconPath,
      repositoryIdentity: { nameWithOwner: `org/proj-${i}` },
    });
    const key = `${env}::${cwd}::${faviconPath ?? ""}`;
    if (i < 200) {
      // Already cached in IndexedDB faviconCache: must NEVER touch faviconAtomFamily.
      peekCache.set(key, `data:image/png;base64,CACHED_${i}`);
    } else if (i < 350) {
      // Already resolved synchronously in atomRegistry.get(): must NEVER subscribe.
      syncAtomValues.set(key, `data:image/png;base64,SYNC_${i}`);
    } else if (i < 530) {
      // Arrives asynchronously when subscribed.
      asyncResolvableKeys.add(key);
    }
    // i = 530..547 have no favicon at all (must settle negative via timeout and unsubscribe).
  }

  const faviconCache = {
    hydrate: () => Promise.resolve(),
    peek: ({ environmentId, cwd, faviconPath }) => (
      peekCache.get(`${environmentId}::${cwd}::${faviconPath ?? ""}`) ?? null
    ),
  };

  let atomFamilyCallsForCached = 0;
  let totalSubscribeCalls = 0;
  let peakActiveSubscriptions = 0;
  const activeListeners = new Map();

  const faviconAtomFamily = ({ environmentId, cwd, faviconPath }) => {
    const key = `${environmentId}::${cwd}::${faviconPath ?? ""}`;
    if (peekCache.has(key)) atomFamilyCallsForCached += 1;
    return { key };
  };

  const atomRegistry = {
    get: (atom) => syncAtomValues.get(atom.key) ?? null,
    subscribe: (atom, cb) => {
      totalSubscribeCalls += 1;
      activeListeners.set(atom.key, cb);
      if (activeListeners.size > peakActiveSubscriptions) {
        peakActiveSubscriptions = activeListeners.size;
      }
      return () => {
        activeListeners.delete(atom.key);
      };
    },
  };

  const projectsAtom = { value: allProjects.filter((p) => p.environmentId !== "hq0") };
  const threadShellsAtom = { value: [{ id: "thr-1", environmentId: "hq1", projectId: "proj-200", title: "Main" }] };
  const runtimeConfigStore = { subscribe: () => () => {}, getSnapshot: () => [] };
  const themeStore = createThemeStore({ documentObj: null });
  const pinnedStore = createPinnedWidgetStore({ storage: null });
  const embedStateCache = createEmbedWidgetStateCache();
  const warmEmbedRegistry = createWarmEmbedHostRegistry();

  // Mount 3 simultaneous split panes sharing atomRegistry.
  const panes = [0, 1, 2].map((paneIdx) => ({
    harness: createFakeReactHarness(),
    chatKey: `hq1:thr-${paneIdx}`,
    threadId: `thr-${paneIdx}`,
  }));

  const renderAllPanes = () => {
    for (const pane of panes) {
      pane.harness.render(() => ComposerWidgetSlot({
        React: pane.harness.React,
        jsx,
        chatKey: pane.chatKey,
        environmentId: "hq1",
        threadId: pane.threadId,
        threadTitle: "Main",
        projectsAtom,
        threadShellsAtom,
        useAtomValue: (a) => a.value,
        faviconCache,
        faviconAtomFamily,
        atomRegistry,
        themeStore,
        pinnedStore,
        runtimeConfigStore,
        embedStateCache,
        warmEmbedRegistry,
        faviconSettleTimeoutMs: 30,
      }));
    }
  };

  // Phase 1: Initial mount (3 envs, 382 projects) across 3 split panes.
  renderAllPanes();
  assert.equal(atomFamilyCallsForCached, 0, "faviconCache.peek hits must never wake faviconAtomFamily");
  assert.ok(
    peakActiveSubscriptions <= MAX_CONCURRENT_FAVICON_SUBS,
    `Expected <= ${MAX_CONCURRENT_FAVICON_SUBS} concurrent subs, got ${peakActiveSubscriptions}`,
  );

  // Drain all async-resolvable subscriptions in batches; each delivery must self-unsubscribe and pump next.
  let safety = 0;
  while (safety < 100) {
    safety += 1;
    const resolvableNow = [...activeListeners.entries()].filter(([k]) => asyncResolvableKeys.has(k));
    if (resolvableNow.length === 0) break;
    for (const [key, cb] of resolvableNow) {
      cb(`data:image/png;base64,ASYNC_${key}`);
    }
    assert.ok(
      activeListeners.size <= MAX_CONCURRENT_FAVICON_SUBS,
      `Active subs exceeded cap after drain: ${activeListeners.size}`,
    );
  }
  // Wait for the 18 missing-favicon projects to hit their 30ms settle timeout.
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(activeListeners.size, 0, `Expected 0 active subscriptions at steady state, got ${activeListeners.size}`);

  // Phase 2: hq0 reconnects (382 -> 548 projects) across all 3 split panes.
  const subsBeforeReconnect = totalSubscribeCalls;
  projectsAtom.value = allProjects;
  renderAllPanes();
  // All 166 hq0 projects were in peekCache (0..165), so hq0 reconnect must trigger 0 new subscriptions!
  assert.equal(
    totalSubscribeCalls,
    subsBeforeReconnect,
    `Expected 0 new subs when hq0 reconnects with cached icons, got ${totalSubscribeCalls - subsBeforeReconnect}`,
  );
  assert.equal(activeListeners.size, 0);

  // Phase 3: Repeated hq0 disconnect/reconnect cycles must NOT re-subscribe settled/evicted keys.
  for (let cycle = 0; cycle < 3; cycle += 1) {
    projectsAtom.value = allProjects.filter((p) => p.environmentId !== "hq0");
    renderAllPanes();
    projectsAtom.value = allProjects;
    renderAllPanes();
  }
  assert.equal(totalSubscribeCalls, subsBeforeReconnect, "Settled/evicted keys must never re-subscribe or thrash LRU");
  assert.equal(activeListeners.size, 0, "Zero leaked favicon subscriptions after reconnect cycles");

  for (const pane of panes) pane.harness.unmount();
});

test("mo-1oa5z2: buildProjectIconsMetadata avoids WeakMap bloat via non-enumerable symbol hash and reuses stable references", () => {
  const makeProjects = (iconSuffix = "v1") => Array.from({ length: 40 }, (_, i) => ({
    id: `proj-${i}`,
    title: `Project ${i}`,
    environmentId: ENVS[i % ENVS.length],
    workspaceRoot: `/repos/org/proj-${i}`,
    repositoryIdentity: { nameWithOwner: `org/proj-${i}` },
    iconUrl: `data:image/png;base64,ICON_${i}_${iconSuffix}`,
  }));

  const shells = Array.from({ length: 200 }, (_, i) => ({
    id: `thr-${i}`,
    environmentId: ENVS[i % ENVS.length],
    projectId: `proj-${i % 40}`,
    title: `Thread ${i}`,
  }));

  const meta1 = buildProjectIconsMetadata(makeProjects("v1"), { hostOrigin: "https://t3.example.test" });
  const entry = meta1.projectMetaById.get("proj-0");
  assert.deepEqual(Object.keys(entry).sort(), ["projectIconUrl", "projectKey", "projectName"]);
  assert.equal(
    JSON.stringify(entry),
    JSON.stringify({
      projectKey: "org/proj-0",
      projectName: "Project 0",
      projectIconUrl: "data:image/png;base64,ICON_0_v1",
    }),
  );

  const threadMeta1 = buildThreadProjectMetaMap(shells, meta1.projectMetaById);

  // Fresh projects array with identical content must reuse exact projectMetaById and projectIcons refs.
  const meta2 = buildProjectIconsMetadata(makeProjects("v1"), { hostOrigin: "https://t3.example.test" });
  assert.strictEqual(meta2.projectMetaById, meta1.projectMetaById);
  assert.strictEqual(meta2.projectIcons, meta1.projectIcons);

  const threadMeta2 = buildThreadProjectMetaMap(shells, meta2.projectMetaById);
  assert.strictEqual(threadMeta2, threadMeta1);

  // Genuine icon change invalidates both projectMetaById and threadProjectMetaSignature.
  const meta3 = buildProjectIconsMetadata(makeProjects("v2"), { hostOrigin: "https://t3.example.test" });
  assert.notStrictEqual(meta3.projectMetaById, meta1.projectMetaById);
  assert.notStrictEqual(meta3.projectIcons, meta1.projectIcons);
  const threadMeta3 = buildThreadProjectMetaMap(shells, meta3.projectMetaById);
  assert.notEqual(threadMeta3.threadProjectMetaSignature, threadMeta1.threadProjectMetaSignature);
});

test("mo-1oa5z2: NativeBottomPill, ComposerWidgetSlot, and T3TranscriptRail do not retain stale contexts/shells in V8 useCallback scopes", () => {
  const repoRoot = fileURLToPath(new URL("..", import.meta.url));
  const script = `
    import assert from "node:assert/strict";
    import {
      ComposerWidgetSlot,
      createThemeStore,
      createPinnedWidgetStore,
      createEmbedWidgetStateCache,
      createWarmEmbedHostRegistry,
    } from "./src/composer-widget-slot.mjs";
    import { NativeBottomPill } from "./src/native-bottom-pill.mjs";
    import { T3TranscriptRail } from "./src/t3-transcript-rail.mjs";

    function makeStatefulReact() {
      const hooks = [];
      let idx = 0;
      const sameDeps = (a, b) => (
        Array.isArray(a) && Array.isArray(b) && a.length === b.length
        && a.every((v, i) => Object.is(v, b[i]))
      );
      return {
        hooks,
        reset() { idx = 0; },
        React: {
          useState(init) {
            const i = idx++;
            if (i >= hooks.length) hooks.push(typeof init === "function" ? init() : init);
            return [hooks[i], (v) => { hooks[i] = typeof v === "function" ? v(hooks[i]) : v; }];
          },
          useRef(init) {
            const i = idx++;
            if (i >= hooks.length) hooks.push({ current: init });
            return hooks[i];
          },
          useMemo(fn, deps) {
            const i = idx++;
            if (i >= hooks.length || !sameDeps(hooks[i].deps, deps)) {
              hooks[i] = { value: fn(), deps };
            }
            return hooks[i].value;
          },
          useCallback(fn, deps) {
            const i = idx++;
            if (i >= hooks.length || !sameDeps(hooks[i].deps, deps)) {
              hooks[i] = { value: fn, deps };
            }
            return hooks[i].value;
          },
          useEffect() {},
          useLayoutEffect() {},
          useImperativeHandle() {},
          useSyncExternalStore(_s, g) { return g(); },
        },
      };
    }

    const jsx = (type, props) => ({ type, props });

    // 1. NativeBottomPill
    const pillReact = makeStatefulReact();
    const staleContexts = [];
    const staleTitles = [];
    const client = {
      listQuestions: async () => [],
      listActiveAndWaitingIssues: async () => [],
      subscribeEvents: () => () => {},
    };
    for (let r = 0; r < 5; r += 1) {
      let titles = { ["hq0:t-" + r]: "Title " + r };
      let ctx = {
        chatKey: "hq0:t-main",
        scope: "thread",
        projectKey: "org/repo",
        threadId: "t-main",
        environmentId: "hq0",
        threadTitles: titles,
        projectIcons: { "org/repo": "data:image/png;base64,ICON_" + r },
        projectIconsSignature: "sig-" + r,
      };
      if (r < 4) {
        staleContexts.push(new WeakRef(ctx));
        staleTitles.push(new WeakRef(titles));
      }
      pillReact.reset();
      NativeBottomPill({
        React: pillReact.React,
        jsx,
        momentoOrigin: "https://momento.example.test",
        context: ctx,
        apiClient: client,
        disableLiveUpdates: true,
      });
      ctx = null;
      titles = null;
    }

    // 2. ComposerWidgetSlot
    const slotReact = makeStatefulReact();
    const staleSlotProjects = [];
    const staleSlotShells = [];
    const themeStore = createThemeStore({ documentObj: null });
    const pinnedStore = createPinnedWidgetStore({ storage: null });
    const runtimeConfigStore = { subscribe: () => () => {}, getSnapshot: () => [] };
    const embedStateCache = createEmbedWidgetStateCache();
    const warmEmbedRegistry = createWarmEmbedHostRegistry();
    const projectsAtom = { value: [] };
    const threadShellsAtom = { value: [] };
    for (let r = 0; r < 5; r += 1) {
      let projects = [{ id: "p-" + r, title: "Proj " + r, environmentId: "hq0", workspaceRoot: "/r/p-" + r }];
      let shells = [{ id: "t-" + r, environmentId: "hq0", projectId: "p-" + r, title: "Thread " + r }];
      if (r < 4) {
        staleSlotProjects.push(new WeakRef(projects));
        staleSlotShells.push(new WeakRef(shells));
      }
      projectsAtom.value = projects;
      threadShellsAtom.value = shells;
      slotReact.reset();
      ComposerWidgetSlot({
        React: slotReact.React,
        jsx,
        chatKey: "hq0:t-main",
        environmentId: "hq0",
        threadId: "t-main",
        threadTitle: "Main",
        projectsAtom,
        threadShellsAtom,
        useAtomValue: (a) => a.value,
        themeStore,
        pinnedStore,
        runtimeConfigStore,
        embedStateCache,
        warmEmbedRegistry,
      });
      projects = null;
      shells = null;
    }

    // 3. T3TranscriptRail
    const railReact = makeStatefulReact();
    const staleRailProjects = [];
    const staleRailShells = [];
    const railProjectsAtom = { value: [] };
    const railShellsAtom = { value: [] };
    for (let r = 0; r < 5; r += 1) {
      let projects = [{ id: "rp-" + r, title: "RProj " + r, environmentId: "hq0", workspaceRoot: "/r/rp-" + r }];
      let shells = [{ id: "rt-" + r, environmentId: "hq0", projectId: "rp-" + r, title: "RThread " + r }];
      if (r < 4) {
        staleRailProjects.push(new WeakRef(projects));
        staleRailShells.push(new WeakRef(shells));
      }
      railProjectsAtom.value = projects;
      railShellsAtom.value = shells;
      railReact.reset();
      T3TranscriptRail({
        React: railReact.React,
        jsx,
        rows: [{ kind: "message", message: { id: "m-" + r, role: "user", text: "Hello " + r } }],
        threadTitle: "Regular Thread",
        threadKey: "hq0:rt-" + r,
        projectsAtom: railProjectsAtom,
        threadShellsAtom: railShellsAtom,
        useAtomValue: (a) => a.value,
        scrollElement: null,
      });
      projects = null;
      shells = null;
    }

    globalThis.gc();
    await new Promise((r) => setTimeout(r, 15));
    globalThis.gc();

    assert.deepEqual(staleContexts.map((w) => Boolean(w.deref())), [false, false, false, false], "Stale NativeBottomPill contexts leaked");
    assert.deepEqual(staleTitles.map((w) => Boolean(w.deref())), [false, false, false, false], "Stale NativeBottomPill threadTitles leaked");
    assert.deepEqual(staleSlotProjects.map((w) => Boolean(w.deref())), [false, false, false, false], "Stale ComposerWidgetSlot projects leaked");
    assert.deepEqual(staleSlotShells.map((w) => Boolean(w.deref())), [false, false, false, false], "Stale ComposerWidgetSlot threadShells leaked");
    assert.deepEqual(staleRailProjects.map((w) => Boolean(w.deref())), [false, false, false, false], "Stale T3TranscriptRail projects leaked");
    assert.deepEqual(staleRailShells.map((w) => Boolean(w.deref())), [false, false, false, false], "Stale T3TranscriptRail threadShells leaked");
  `;
  execFileSync(process.execPath, ["--expose-gc", "--input-type=module", "-e", script], {
    cwd: repoRoot,
    stdio: "pipe",
  });
});

test("mo-1oa5z2 R2: favicon coordinator recovers on reconnect, drains queued sync/cache hits, and serves evicted icons to new panes without thrashing", async () => {
  const jsx = (type, props) => ({ type, props });

  // 1. Cold mount only wakes <= MAX_CONCURRENT_FAVICON_SUBS atoms AND resolves items that become ready while queued.
  {
    const projects = Array.from({ length: 40 }, (_, i) => ({
      id: `p-${i}`,
      title: `Proj ${i}`,
      environmentId: "hq0",
      workspaceRoot: `/repo/p-${i}`,
      faviconPath: `/repo/p-${i}/favicon.png`,
    }));
    const atomValues = new Map();
    const activeListeners = new Map();
    let atomFamilyCalls = 0;
    let peakSubs = 0;
    const faviconAtomFamily = ({ environmentId, cwd }) => {
      atomFamilyCalls += 1;
      return { key: `${environmentId}:${cwd}` };
    };
    const atomRegistry = {
      get(atom) {
        return atomValues.get(atom.key) ?? null;
      },
      subscribe(atom, cb) {
        activeListeners.set(atom.key, cb);
        if (activeListeners.size > peakSubs) peakSubs = activeListeners.size;
        return () => activeListeners.delete(atom.key);
      },
    };
    const pane = createFakeReactHarness();
    const projectsAtom = { value: projects };
    const threadShellsAtom = { value: [{ id: "t-1", environmentId: "hq0", projectId: "p-0", title: "Main" }] };
    const runtimeConfigStore = { subscribe: () => () => {}, getSnapshot: () => [] };
    const themeStore = createThemeStore({ documentObj: null });
    const pinnedStore = createPinnedWidgetStore({ storage: null });
    const embedStateCache = createEmbedWidgetStateCache();
    const warmEmbedRegistry = createWarmEmbedHostRegistry();
    let lastTree = null;
    const renderPane = () => {
      lastTree = pane.render(() => ComposerWidgetSlot({
        React: pane.React,
        jsx,
        chatKey: "hq0:t-1",
        environmentId: "hq0",
        threadId: "t-1",
        threadTitle: "Main",
        projectsAtom,
        threadShellsAtom,
        useAtomValue: (a) => a.value,
        faviconCache: { peek: () => null },
        faviconAtomFamily,
        atomRegistry,
        themeStore,
        pinnedStore,
        runtimeConfigStore,
        embedStateCache,
        warmEmbedRegistry,
        faviconSettleTimeoutMs: 40,
      }));
    };
    renderPane();
    assert.equal(atomFamilyCalls, 16, `Cold mount must lazily call faviconAtomFamily only for active window (16), got ${atomFamilyCalls}`);
    assert.equal(peakSubs, 16, `Peak concurrent subscriptions must stay <= 16, got ${peakSubs}`);

    // While items 16..39 are still queued, their atoms resolve synchronously in atomRegistry.
    for (let i = 16; i < 40; i += 1) {
      atomValues.set(`hq0:/repo/p-${i}`, `data:image/png;base64,Q_${i}`);
    }
    // Resolve the first 16 active subscriptions; pumpQueue() must drain 16..39 via atomRegistry.get() without missing any.
    for (const [key, cb] of [...activeListeners.entries()]) {
      atomValues.set(key, `data:image/png;base64,A_${key}`);
      cb(`data:image/png;base64,A_${key}`);
    }
    assert.equal(activeListeners.size, 0, "All 40 items must settle with 0 active subscriptions");
    assert.equal(atomFamilyCalls, 40, "All 40 items must be visited as queue drains");
    renderPane();
    pane.unmount();
  }

  // 2. Environment connects after initial settle timeout: single retryTimer recovers all 5 icons.
  {
    const projects = Array.from({ length: 5 }, (_, i) => ({
      id: `r-${i}`,
      title: `Reconn ${i}`,
      environmentId: "hq0",
      workspaceRoot: `/reconn/r-${i}`,
      faviconPath: `/reconn/r-${i}/favicon.png`,
    }));
    let envOnline = false;
    const activeListeners = new Map();
    const resolvedByPane = new Map();
    const faviconAtomFamily = ({ environmentId, cwd }) => ({ key: `${environmentId}:${cwd}` });
    const atomRegistry = {
      get(atom) {
        return envOnline ? `data:image/png;base64,ONLINE_${atom.key}` : null;
      },
      subscribe(atom, cb) {
        activeListeners.set(atom.key, cb);
        if (envOnline) cb(`data:image/png;base64,ONLINE_${atom.key}`);
        return () => activeListeners.delete(atom.key);
      },
    };
    const pane = createFakeReactHarness();
    const projectsAtom = { value: projects };
    const threadShellsAtom = { value: [{ id: "t-r", environmentId: "hq0", projectId: "r-0", title: "Main" }] };
    const runtimeConfigStore = { subscribe: () => () => {}, getSnapshot: () => [] };
    const themeStore = createThemeStore({ documentObj: null });
    const pinnedStore = createPinnedWidgetStore({ storage: null });
    const embedStateCache = createEmbedWidgetStateCache();
    const warmEmbedRegistry = createWarmEmbedHostRegistry();
    const renderPane = () => pane.render(() => ComposerWidgetSlot({
      React: pane.React,
      jsx,
      chatKey: "hq0:t-r",
      environmentId: "hq0",
      threadId: "t-r",
      threadTitle: "Main",
      projectsAtom,
      threadShellsAtom,
      useAtomValue: (a) => a.value,
      faviconCache: { peek: () => null },
      faviconAtomFamily,
      atomRegistry,
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      warmEmbedRegistry,
      faviconSettleTimeoutMs: 15,
    }));
    renderPane();
    // Wait for initial 15ms settle timeout while env is offline.
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(activeListeners.size, 0, "Timed-out offline subscriptions must be torn down");
    // Now env reconnects; wait for retryTimer (15 * 10 = 150ms).
    envOnline = true;
    await new Promise((r) => setTimeout(r, 200));
    // Mount a second pane to verify coordinator has all 5 recovered URLs cached without re-subscribing.
    let secondPaneSubs = 0;
    const origSubscribe = atomRegistry.subscribe;
    atomRegistry.subscribe = (...args) => {
      secondPaneSubs += 1;
      return origSubscribe(...args);
    };
    const pane2 = createFakeReactHarness();
    pane2.render(() => ComposerWidgetSlot({
      React: pane2.React,
      jsx,
      chatKey: "hq0:t-r2",
      environmentId: "hq0",
      threadId: "t-r2",
      threadTitle: "Main",
      projectsAtom,
      threadShellsAtom,
      useAtomValue: (a) => a.value,
      faviconCache: { peek: () => null },
      faviconAtomFamily,
      atomRegistry,
      themeStore,
      pinnedStore,
      runtimeConfigStore,
      embedStateCache,
      warmEmbedRegistry,
      faviconSettleTimeoutMs: 15,
    }));
    assert.equal(secondPaneSubs, 0, "Second pane must get recovered icons with 0 new subscriptions");
    pane.unmount();
    pane2.unmount();
    resolvedByPane.clear();
  }
});

test("mo-1oa5z2 R3: NativeBottomPill icon fetch effect uses memoized allEnrichedHostApprovals and does not re-fetch failing icons across re-renders", async () => {
  const jsx = (type, props) => ({ type, props });
  const harness = createFakeReactHarness();
  let fetchCalls = 0;
  const fakeClient = {
    async fetchProjectIconDataUri(_url, signal) {
      fetchCalls += 1;
      await new Promise((r) => setTimeout(r, 5));
      if (signal?.aborted) throw new Error("Aborted");
      throw new Error("HTTP 503");
    },
    async listOpenQuestions() {
      return [];
    },
    async listIssues() {
      return [];
    },
  };
  const hostApprovals = [
    {
      requestId: "req-1",
      threadId: "t-1",
      environmentId: "hq0",
      projectKey: "DynacomSolutions/.cluster",
      title: "SSH approval",
      expiresAt: Date.now() + 60_000,
    },
  ];
  const baseProps = {
    React: harness.React,
    jsx,
    apiClient: fakeClient,
    disableLiveUpdates: true,
    hostApprovals,
    context: {
      scope: "inbox",
      environmentId: "hq0",
      threadId: "t-1",
      chatKey: "hq0:t-1",
      projectKey: "DynacomSolutions/.cluster",
      projectIcons: {
        "DynacomSolutions/.cluster": "/api/v1/projects/DynacomSolutions/.cluster/icon",
      },
    },
  };

  // Render repeatedly (simulating unrelated re-renders / clock ticks) while icon fetches fail with 503.
  for (let i = 0; i < 6; i += 1) {
    harness.render(() => NativeBottomPill(baseProps));
    await new Promise((r) => setTimeout(r, 15));
  }
  assert.equal(
    fetchCalls,
    1,
    `Expected exactly 1 fetchProjectIconDataUri call across 6 re-renders with stable hostApprovals, got ${fetchCalls}`,
  );
  harness.unmount();
});
