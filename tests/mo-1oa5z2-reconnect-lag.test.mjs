import assert from "node:assert/strict";
import test from "node:test";

import { createTrialPendingAtom } from "../src/pending-requests.js";
import {
  buildProjectIconsMetadata,
  buildThreadProjectMetaMap,
  buildThreadTitlesMap,
  collectThreadChainKeys,
  createPinnedWidgetStore,
  createThemeStore,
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
