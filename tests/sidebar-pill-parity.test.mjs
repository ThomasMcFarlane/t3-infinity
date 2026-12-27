import test from "node:test";
import assert from "node:assert/strict";

import { createTrialPendingAtom } from "../src/pending-requests.js";
import {
  WIDGET_PROTOCOL,
  createWidgetAttentionStore,
  isAttentionEntryExpired,
  parseWidgetAttentionMessage,
} from "../src/widget-attention.mjs";
import {
  createMomentoApiClient,
  filterQuestionsByScope,
  resolveProjectKey,
} from "../src/momento-api-client.mjs";
import {
  NativeBottomPill,
  clearSharedMomentoApiClients,
} from "../src/native-bottom-pill.mjs";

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

function makeFakeAtom(initial) {
  let value = initial;
  const listeners = new Set();
  return {
    _isAtom: true,
    read: () => value,
    set(next) {
      value = typeof next === "function" ? next(value) : next;
      for (const fn of listeners) fn();
    },
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
  };
}

function makePendingHarness({ shells, projects = [], attentionStore }) {
  const atomValues = new Map();
  const makeAtom = (init) => {
    const a = { _init: init, isDerived: typeof init === "function" };
    if (!a.isDerived) atomValues.set(a, init);
    return a;
  };
  const registry = {
    set(a, val) {
      atomValues.set(a, val);
    },
    get(a) {
      if (a.isDerived) return a._init((dep) => registry.get(dep));
      return atomValues.get(a);
    },
  };
  const shellsAtom = makeAtom(shells);
  const connectedIdsAtom = makeAtom(shells.map((s) => s.environmentId));
  const knownIdsAtom = makeAtom(shells.map((s) => s.environmentId));
  const projectsAtom = makeAtom(projects);
  const detailMap = new Map();
  const detailAtom = (ref) => {
    const k = `${ref.environmentId}:${ref.threadId}`;
    if (!detailMap.has(k)) detailMap.set(k, makeAtom({ projection: null }));
    return detailMap.get(k);
  };
  const pendingAtom = createTrialPendingAtom(
    makeAtom,
    registry,
    shellsAtom,
    connectedIdsAtom,
    detailAtom,
    knownIdsAtom,
    attentionStore,
    projectsAtom,
  );
  return {
    readPending: () => registry.get(pendingAtom),
    dispose: () => pendingAtom.dispose?.(),
  };
}

test("mo-8dwwz6: external/Inbox project question badging Orchestrator or non-Orchestrator fallback thread always renders in NativeBottomPill", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const project = {
    id: "proj-1",
    environmentId: "hq0",
    slug: "ThomasMcFarlane/t3-infinity",
    workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
  };

  // Case A: Live Orchestrator exists
  const orchShell = {
    id: "t-orch",
    environmentId: "hq0",
    projectId: "proj-1",
    title: "T3 Infinity Orchestrator",
    ref: { environmentId: "hq0", threadId: "t-orch" },
    source: { updatedAt: "2026-12-27T15:00:00Z" },
  };
  const inboxShell = {
    id: "t-inbox",
    environmentId: "hq0",
    projectId: "proj-inbox",
    title: "Inbox",
    ref: { environmentId: "hq0", threadId: "t-inbox" },
    source: { updatedAt: "2026-12-27T15:00:00Z" },
  };

  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        chatKey: "hq0:t-inbox",
        project: "ThomasMcFarlane/t3-infinity",
        state: "needs_input",
        count: 1,
        label: "Approve rollout?",
      },
    ],
  });

  const h1 = makePendingHarness({
    shells: [orchShell, inboxShell],
    projects: [project],
    attentionStore,
  });
  const pending1 = h1.readPending();
  const orchEntries = pending1.filter((r) => r.ref?.threadId === "t-orch");
  assert.equal(orchEntries.length, 1, "sidebar badges the project Orchestrator");
  assert.deepEqual(attentionStore.getRoutedProjectsForChat("hq0:t-orch"), ["ThomasMcFarlane/t3-infinity"]);

  const question = {
    id: "q-inbox-proj-1",
    title: "Approve rollout?",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:t-inbox",
    status: "open",
  };
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions() { return [question]; },
  };

  const hostA = makeStatefulReact();
  const renderA = () => {
    hostA.reset();
    const tree = NativeBottomPill({
      React: hostA.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:t-orch",
        threadId: "t-orch",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "project",
      },
      initialIssues: [],
      initialQuestions: [question],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "questions",
    });
    hostA.flush();
    return tree;
  };
  const treeA = renderA();
  assert.ok(
    findOne(treeA, (n) => n.props?.["data-t3-pill-question-id"] === "q-inbox-proj-1" || String(n.props?.children ?? "").includes("Approve rollout?")),
    "Orchestrator NativeBottomPill displays the project-scoped Inbox question",
  );
  hostA.cleanup();
  h1.dispose();

  // Case B: NO Orchestrator — sidebar falls back to non-Orchestrator live thread ("Fix auth bug")
  const fallbackShell = {
    id: "t-worker-1",
    environmentId: "hq0",
    projectId: "proj-1",
    title: "Fix auth bug",
    ref: { environmentId: "hq0", threadId: "t-worker-1" },
    source: { updatedAt: "2026-12-27T15:05:00Z" },
  };
  const h2 = makePendingHarness({
    shells: [fallbackShell, inboxShell],
    projects: [project],
    attentionStore,
  });
  const pending2 = h2.readPending();
  const fallbackEntries = pending2.filter((r) => r.ref?.threadId === "t-worker-1");
  assert.equal(fallbackEntries.length, 1, "sidebar falls back to non-Orchestrator live thread");
  assert.deepEqual(
    attentionStore.getRoutedProjectsForChat("hq0:t-worker-1"),
    ["ThomasMcFarlane/t3-infinity"],
    "attentionStore publishes routedProjects for the non-Orchestrator fallback thread",
  );

  // Clicking the fallback thread mounts NativeBottomPill with scope="thread".
  // Without routedProjects parity, scope="thread" would filter OUT q-inbox-proj-1!
  const hostB = makeStatefulReact();
  const renderB = () => {
    hostB.reset();
    const tree = NativeBottomPill({
      React: hostB.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:t-worker-1",
        threadId: "t-worker-1",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialIssues: [],
      initialQuestions: [question],
      disableLiveUpdates: true,
      initialExpanded: true,
      initialTab: "questions",
    });
    hostB.flush();
    return tree;
  };
  const treeB = renderB();
  assert.ok(
    findOne(treeB, (n) => n.props?.["data-t3-pill-question-id"] === "q-inbox-proj-1" || String(n.props?.children ?? "").includes("Approve rollout?")),
    "Non-Orchestrator fallback thread NativeBottomPill (scope=thread) MUST display the sidebar-routed project question",
  );
  hostB.cleanup();
  h2.dispose();
});

test("mo-8dwwz6: repo-path vs Momento-slug mismatch resolves across filterQuestionsByScope, loadPinnedFeedData, and NativeBottomPill without cross-org leaks", async () => {
  const qs = [
    { id: "q-cf", title: "Custom frontend deploy?", project: "ThomasMcFarlane/t3-custom-frontend", thread_key: "hq0:t-inbox" },
    { id: "q-other-org", title: "Other org question", project: "OtherOrg/t3-custom-frontend", thread_key: "hq0:t-inbox" },
  ];

  // filterQuestionsByScope with projectAliases matches ThomasMcFarlane/t3-custom-frontend from t3-infinity worktree,
  // while strictly blocking OtherOrg/t3-custom-frontend.
  const filtered = filterQuestionsByScope(qs, {
    scope: "project",
    projectKey: "ThomasMcFarlane/t3-infinity",
    projectAliases: ["ThomasMcFarlane/t3-custom-frontend"],
  });
  assert.deepEqual(filtered.map((q) => q.id), ["q-cf"]);

  // resolveProjectKey matches alias/repo in knownProjects.
  const knownProjects = [
    {
      slug: "ThomasMcFarlane/t3-custom-frontend",
      repo: "ThomasMcFarlane/t3-infinity",
      aliases: ["t3-infinity"],
    },
  ];
  assert.equal(
    resolveProjectKey({ projectKey: "ThomasMcFarlane/t3-infinity" }, knownProjects),
    "ThomasMcFarlane/t3-custom-frontend",
  );

  // loadPinnedFeedData falls back to listProjects() on 404 for worktree repo slug.
  const requestedUrls = [];
  const makeResp = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body); },
    async json() { return body; },
  });
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    fetchImpl: async (url) => {
      const u = String(url);
      requestedUrls.push(u);
      if (u.includes("/api/v1/auth/tailscale-widget-token")) {
        return makeResp(200, { token: "test-widget-token", expires_at: "2099-01-01T00:00:00Z" });
      }
      if (u.endsWith("/api/v1/projects")) {
        return makeResp(200, { items: knownProjects });
      }
      if (u.includes("/orchestrator-status") && (u.includes("t3-infinity"))) {
        return makeResp(404, { error: "not_found" });
      }
      if (u.includes("/orchestrator-status") && (u.includes("t3-custom-frontend"))) {
        return makeResp(200, {
          project: "ThomasMcFarlane/t3-custom-frontend",
          status: "running",
          active_tasks: [{ id: "mo-8dwwz6", title: "Fix parity", status: "in_progress" }],
        });
      }
      return makeResp(200, { items: [] });
    },
  });
  const feedData = await client.loadPinnedFeedData({
    scope: "project",
    projectKey: "ThomasMcFarlane/t3-infinity",
  });
  assert.ok(
    requestedUrls.some((u) => u.includes("/api/v1/projects")),
    "loadPinnedFeedData queries /api/v1/projects after 404 on worktree slug",
  );
  assert.equal(feedData.project, "ThomasMcFarlane/t3-custom-frontend");
  assert.equal(feedData.allItems?.length >= 0, true);

  // NativeBottomPill fetches unfiltered questions (project: null) and displays q-cf via projectAliases.
  let seenQueryProject = "UNSET";
  const host = makeStatefulReact();
  const pillClient = {
    async listIssues() { return []; },
    async listQuestions(opts = {}) {
      seenQueryProject = opts.project ?? null;
      return qs;
    },
    startLiveUpdates() { return () => {}; },
  };
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: pillClient,
      context: {
        chatKey: "hq0:t-orch",
        threadId: "t-orch",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        projectAliases: ["ThomasMcFarlane/t3-custom-frontend"],
        scope: "project",
      },
      initialIssues: [],
      initialQuestions: [],
      disableLiveUpdates: false,
      initialExpanded: true,
      initialTab: "questions",
    });
    host.flush();
    return t;
  };
  render();
  await new Promise((r) => setTimeout(r, 15));
  const afterFetch = render();
  assert.equal(seenQueryProject, null, "listQuestions must not pre-filter by raw worktree projectKey");
  assert.ok(
    findOne(afterFetch, (n) => String(n.props?.children ?? "").includes("Custom frontend deploy?")),
    "NativeBottomPill displays aliased Momento project question",
  );
  assert.equal(
    findOne(afterFetch, (n) => String(n.props?.children ?? "").includes("Other org question")),
    null,
    "NativeBottomPill never leaks questions from a different org",
  );
  host.cleanup();
});

test("mo-8dwwz6: project:null broker approval matches direct thread or descendant lineage without leaking to unrelated threads", async () => {
  const approvalOnChild = {
    id: "qa-broker-null-1",
    title: "Approve SSH to hq0",
    project: null,
    thread_key: "hq0:t-child-7",
    approval: {
      action: "host_ssh",
      title: "Approve SSH to hq0",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
    },
  };
  const unrelatedApproval = {
    id: "qa-broker-null-2",
    title: "Unrelated SSH",
    project: null,
    thread_key: "hq0:t-other-99",
    approval: {
      action: "host_ssh",
      title: "Unrelated SSH",
      expires_at: new Date(Date.now() + 300_000).toISOString(),
    },
  };

  // Direct match in thread scope
  assert.deepEqual(
    filterQuestionsByScope([approvalOnChild, unrelatedApproval], {
      scope: "thread",
      chatKey: "hq0:t-child-7",
      threadId: "t-child-7",
      projectKey: "ThomasMcFarlane/t3-infinity",
    }).map((q) => q.id),
    ["qa-broker-null-1"],
  );

  // Descendant lineage match in project scope
  assert.deepEqual(
    filterQuestionsByScope([approvalOnChild, unrelatedApproval], {
      scope: "project",
      chatKey: "hq0:t-orch",
      threadId: "t-orch",
      projectKey: "ThomasMcFarlane/t3-infinity",
      subtaskThreadKeys: ["hq0:t-child-7"],
    }).map((q) => q.id),
    ["qa-broker-null-1"],
  );
});

test("mo-8dwwz6: expired approvals and answered/empty Momento polls never leave ghost sidebar badges", async () => {
  const pastIso = new Date(Date.now() - 60_000).toISOString();
  const futureIso = new Date(Date.now() + 300_000).toISOString();
  assert.equal(isAttentionEntryExpired({ expiresAt: Date.parse(pastIso) }), true);
  assert.equal(isAttentionEntryExpired({ expiresAt: Date.parse(futureIso) }), false);

  const attentionStore = createWidgetAttentionStore({ storage: null });
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        chatKey: "hq0:t-1",
        project: "ThomasMcFarlane/t3-infinity",
        state: "needs_input",
        count: 1,
        label: "Already expired",
        expires_at: pastIso,
      },
      {
        chatKey: "hq0:t-2",
        project: "ThomasMcFarlane/t3-infinity",
        state: "needs_input",
        count: 1,
        label: "Still live",
        expires_at: futureIso,
      },
    ],
  });

  assert.equal(attentionStore.getNeedsInputForChat("hq0:t-1").length, 0, "expired item is dropped on apply");
  assert.equal(attentionStore.getNeedsInputForChat("hq0:t-2").length, 1, "live item is retained");

  // Pending atom also skips expired entries if one ages past expiresAt before timer fires
  const shells = [
    {
      id: "t-2",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker 2",
      ref: { environmentId: "hq0", threadId: "t-2" },
      source: { updatedAt: "2026-12-27T15:00:00Z" },
    },
  ];
  const harness = makePendingHarness({ shells, projects: [], attentionStore });
  assert.equal(harness.readPending().length, 1);

  // Now simulate NativeBottomPill refreshing and discovering Momento has 0 open questions
  // (e.g. answered/dismissed/expired elsewhere): reconciliation must clear the ghost badge.
  const host = makeStatefulReact();
  const emptyClient = {
    async listIssues() { return []; },
    async listQuestions() { return []; },
    startLiveUpdates() { return () => {}; },
  };
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: emptyClient,
      attentionStore,
      context: {
        chatKey: "hq0:t-2",
        threadId: "t-2",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "project",
      },
      initialIssues: [],
      initialQuestions: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return t;
  };
  render();
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(
    attentionStore.getNeedsInputForChat("hq0:t-2").length,
    0,
    "refreshData reconciles stale sidebar attention when Momento has 0 open questions",
  );
  assert.equal(harness.readPending().length, 0, "sidebar has 0 ghost badges after reconciliation");
  host.cleanup();
  harness.dispose();
});
