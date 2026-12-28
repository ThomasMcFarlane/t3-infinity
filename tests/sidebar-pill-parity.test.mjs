import test from "node:test";
import assert from "node:assert/strict";

import { createTrialPendingAtom } from "../src/pending-requests.js";
import {
  WIDGET_PROTOCOL,
  createWidgetAttentionStore,
  isAttentionEntryExpired,
  parseWidgetAttentionMessage,
  setHostThreadIdResolver,
} from "../src/widget-attention.mjs";
import {
  createMomentoApiClient,
  filterQuestionsByScope,
  resolveProjectKey,
} from "../src/momento-api-client.mjs";
import {
  NativeBottomPill,
  buildQuestionAttentionItems,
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

  // Resolve the worktree alias before the first status read.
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
    requestedUrls.some((u) => u.endsWith("/api/v1/projects")),
    "loadPinnedFeedData queries the authoritative directory",
  );
  assert.ok(!requestedUrls.some((u) => u.includes("t3-infinity/orchestrator-status")));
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

test("mo-8dwwz6 R1 #1: cross-org isolation blocks bare repo alias leakage across orgs in filterQuestionsByScope and resolveProjectKey", () => {
  const qs = [
    { id: "target", title: "OrgA worktree", project: "OrgA/worktree" },
    { id: "same-org", title: "OrgA foo", project: "OrgA/foo" },
    { id: "cross-org", title: "OrgB foo", project: "OrgB/foo" },
    { id: "bare", title: "Bare foo", project: "foo" },
  ];

  // Explicit org OrgA/worktree + bare alias "foo" MUST NEVER admit OrgB/foo.
  const filtered = filterQuestionsByScope(qs, {
    scope: "project",
    projectKey: "OrgA/worktree",
    projectAliases: ["foo"],
  });
  assert.deepEqual(
    filtered.map((q) => q.id),
    ["target", "same-org", "bare"],
    "OrgB/foo is strictly blocked while same-org OrgA/foo and bare foo match",
  );

  // Explicit org OrgA/foo + bare alias "foo" MUST NEVER admit OrgB/foo.
  const filteredSame = filterQuestionsByScope(qs, {
    scope: "project",
    projectKey: "OrgA/foo",
    projectAliases: ["foo"],
  });
  assert.deepEqual(
    filteredSame.map((q) => q.id),
    ["same-org", "bare"],
    "OrgA/foo with bare alias foo never leaks OrgB/foo",
  );

  // Exact full owner/repo alias still matches.
  const exactAliasFiltered = filterQuestionsByScope(
    [
      { id: "cf", project: "ThomasMcFarlane/t3-custom-frontend" },
      { id: "other-cf", project: "OtherOrg/t3-custom-frontend" },
    ],
    {
      scope: "project",
      projectKey: "ThomasMcFarlane/t3-infinity",
      projectAliases: ["ThomasMcFarlane/t3-custom-frontend"],
    },
  );
  assert.deepEqual(exactAliasFiltered.map((q) => q.id), ["cf"]);

  // resolveProjectKey with bare "foo" and duplicate aliases across OrgA/foo & OrgB/foo fails closed.
  const duplicateKnown = [
    { slug: "OrgA/foo", aliases: ["foo"] },
    { slug: "OrgB/foo", aliases: ["foo"] },
  ];
  assert.equal(
    resolveProjectKey({ projectKey: "foo" }, duplicateKnown),
    null,
    "bare ambiguous alias across orgs fails closed instead of picking an arbitrary org",
  );
  assert.equal(
    resolveProjectKey({ projectKey: "OrgB/worktree", projectName: "foo" }, [
      { slug: "OrgA/foo", aliases: ["foo"] },
    ]),
    null,
    "bare fallback projectName never resolves to a different org than explicit projectKey",
  );
  assert.equal(
    resolveProjectKey({ projectKey: "OrgA/worktree", projectName: "foo" }, duplicateKnown),
    "OrgA/foo",
    "explicit OrgA context disambiguates same-org OrgA/foo",
  );
});

test("mo-8dwwz6 R1 #2: routedProjects thread scoping excludes sibling threads and foreign environments", () => {
  const qs = [
    { id: "unattached", title: "Project-wide question", project: "ThomasMcFarlane/t3-infinity" },
    { id: "self", title: "Own thread question", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:worker" },
    { id: "child", title: "Descendant question", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:child-1" },
    { id: "peer", title: "Sibling thread question", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:peer" },
    { id: "remote", title: "Foreign env question", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq1:elsewhere" },
    { id: "remote-unattached", title: "Foreign env project question", project: "ThomasMcFarlane/t3-infinity", environment_id: "hq1" },
  ];

  // Direct filterQuestionsByScope with routedProjects only admits unattached + own + lineage.
  const directFiltered = filterQuestionsByScope(qs, {
    scope: "thread",
    chatKey: "hq0:worker",
    threadId: "worker",
    environmentId: "hq0",
    subtaskThreadKeys: ["hq0:child-1"],
    routedProjects: ["ThomasMcFarlane/t3-infinity"],
  });
  assert.deepEqual(
    directFiltered.map((q) => q.id),
    ["unattached", "self", "child"],
    "sibling thread and foreign environment questions are strictly excluded",
  );

  // End-to-end sidebar routing + NativeBottomPill: Inbox question routed to hq0:worker
  // displays ONLY the routed Inbox question, never sibling hq0:peer or foreign hq1:elsewhere.
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const projects = [
    {
      id: "proj-1",
      environmentId: "hq0",
      slug: "ThomasMcFarlane/t3-infinity",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
    },
    {
      id: "proj-1-hq1",
      environmentId: "hq1",
      slug: "ThomasMcFarlane/t3-infinity",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
    },
  ];
  const shells = [
    {
      id: "inbox",
      environmentId: "hq0",
      projectId: "proj-inbox",
      title: "Inbox",
      ref: { environmentId: "hq0", threadId: "inbox" },
      source: { updatedAt: "2026-12-27T15:00:00Z" },
    },
    {
      id: "worker",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker A",
      ref: { environmentId: "hq0", threadId: "worker" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
    {
      id: "peer",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker Peer",
      ref: { environmentId: "hq0", threadId: "peer" },
      source: { updatedAt: "2026-12-27T15:01:00Z" },
    },
    {
      id: "elsewhere",
      environmentId: "hq1",
      projectId: "proj-1-hq1",
      title: "Remote Worker",
      ref: { environmentId: "hq1", threadId: "elsewhere" },
      source: { updatedAt: "2026-12-27T15:02:00Z" },
    },
  ];
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { chatKey: "hq0:inbox", project: "ThomasMcFarlane/t3-infinity", state: "needs_input", count: 1, label: "Inbox routed" },
      { chatKey: "hq0:peer", project: "ThomasMcFarlane/t3-infinity", state: "needs_input", count: 1, label: "Peer question" },
      { chatKey: "hq1:elsewhere", project: "ThomasMcFarlane/t3-infinity", state: "needs_input", count: 1, label: "Remote question" },
    ],
  });
  const harness = makePendingHarness({ shells, projects, attentionStore });
  const pending = harness.readPending();
  assert.ok(pending.some((r) => r.threadKey === "hq0:worker"), "worker receives routed Inbox badge");

  const allQuestions = [
    { id: "inbox", title: "Inbox routed", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:inbox", status: "open" },
    { id: "peer", title: "Peer question", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:peer", status: "open" },
    { id: "remote", title: "Remote question", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq1:elsewhere", status: "open" },
  ];
  const host = makeStatefulReact();
  host.reset();
  const tree = NativeBottomPill({
    React: host.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    apiClient: { async listIssues() { return []; }, async listQuestions() { return allQuestions; } },
    attentionStore,
    context: {
      chatKey: "hq0:worker",
      threadId: "worker",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
      scope: "thread",
    },
    initialIssues: [],
    initialQuestions: allQuestions,
    disableLiveUpdates: true,
    initialExpanded: true,
    initialTab: "questions",
  });
  host.flush();
  assert.ok(
    findOne(tree, (n) => String(n.props?.children ?? "").includes("Inbox routed")),
    "routed Inbox question is displayed on worker pill",
  );
  assert.equal(
    findOne(tree, (n) => String(n.props?.children ?? "").includes("Peer question")),
    null,
    "sibling thread question is NOT leaked into worker pill",
  );
  assert.equal(
    findOne(tree, (n) => String(n.props?.children ?? "").includes("Remote question")),
    null,
    "foreign environment question is NOT leaked into worker pill",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R1 #3: partial refresh failure (global fetch fails while direct succeeds) never clears live routed badges", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const project = {
    id: "proj-1",
    environmentId: "hq0",
    slug: "ThomasMcFarlane/t3-infinity",
    workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
  };
  const shells = [
    {
      id: "inbox",
      environmentId: "hq0",
      projectId: "proj-inbox",
      title: "Inbox",
      ref: { environmentId: "hq0", threadId: "inbox" },
      source: { updatedAt: "2026-12-27T15:00:00Z" },
    },
    {
      id: "worker",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker A",
      ref: { environmentId: "hq0", threadId: "worker" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
  ];
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { chatKey: "hq0:inbox", project: "ThomasMcFarlane/t3-infinity", state: "needs_input", count: 1, label: "Routed live" },
    ],
  });
  const harness = makePendingHarness({ shells, projects: [project], attentionStore });
  assert.ok(harness.readPending().some((r) => r.threadKey === "hq0:worker"));

  const makeResp = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body); },
    async json() { return body; },
  });
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    fetchImpl: async (url) => {
      const u = new URL(String(url));
      if (u.pathname === "/api/v1/auth/tailscale-widget-token") {
        return makeResp(200, { token: "tok", expires_at: "2099-01-01T00:00:00Z" });
      }
      if (u.pathname === "/api/v1/questions") {
        // Direct thread_key queries succeed with [], while global & project queries fail with 500.
        if (u.searchParams.get("thread_key")) {
          return makeResp(200, { items: [] });
        }
        return makeResp(500, { error: "upstream_failure" });
      }
      return makeResp(200, { items: [] });
    },
  });
  client.startLiveUpdates = () => () => {};
  client.loadPinnedFeedData = undefined;
  client.listIssues = async () => [];

  const initialQ = { id: "q-routed", title: "Routed live", project: "ThomasMcFarlane/t3-infinity", thread_key: "hq0:inbox", status: "open" };
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      attentionStore,
      context: {
        chatKey: "hq0:worker",
        threadId: "worker",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialIssues: [],
      initialQuestions: [initialQ],
      disableLiveUpdates: false,
      initialExpanded: true,
      initialTab: "questions",
    });
    host.flush();
    return t;
  };
  render();
  await new Promise((r) => setTimeout(r, 25));
  const afterPartial = render();

  assert.equal(
    attentionStore.getSnapshot().length,
    1,
    "failed global fetch must NEVER clear live routed sidebar attention entries",
  );
  assert.ok(
    harness.readPending().some((r) => r.threadKey === "hq0:worker"),
    "routed sidebar badge remains intact after partial refresh failure",
  );
  assert.ok(
    findOne(afterPartial, (n) => String(n.props?.children ?? "").includes("Routed live")),
    "previously loaded routed question stays visible in pill on partial refresh failure",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R1 #4: pagination >100 keeps live routed question visible on both pill and sidebar", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const project = {
    id: "proj-1",
    environmentId: "hq0",
    slug: "ThomasMcFarlane/t3-infinity",
    workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
  };
  const shells = [
    {
      id: "inbox",
      environmentId: "hq0",
      projectId: "proj-inbox",
      title: "Inbox",
      ref: { environmentId: "hq0", threadId: "inbox" },
      source: { updatedAt: "2026-12-27T15:00:00Z" },
    },
    {
      id: "worker",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker A",
      ref: { environmentId: "hq0", threadId: "worker" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
  ];
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { chatKey: "hq0:inbox", project: "ThomasMcFarlane/t3-infinity", state: "needs_input", count: 1, label: "Question 101" },
    ],
  });
  const harness = makePendingHarness({ shells, projects: [project], attentionStore });
  assert.ok(harness.readPending().some((r) => r.threadKey === "hq0:worker"));

  // First 100 global open questions belong to unrelated projects; #101 is on ThomasMcFarlane/t3-infinity.
  const first100 = Array.from({ length: 100 }, (_, i) => ({
    id: `q-noise-${i}`,
    title: `Noise ${i}`,
    project: "OtherOrg/noise",
    thread_key: `hq0:noise-${i}`,
    status: "open",
  }));
  const q101 = {
    id: "q-101",
    title: "Question 101",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:inbox",
    status: "open",
  };
  const makeResp = (status, body) => ({
    ok: status >= 200 && status < 300,
    status,
    async text() { return JSON.stringify(body); },
    async json() { return body; },
  });
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    fetchImpl: async (url) => {
      const u = new URL(String(url));
      if (u.pathname === "/api/v1/auth/tailscale-widget-token") {
        return makeResp(200, { token: "tok", expires_at: "2099-01-01T00:00:00Z" });
      }
      if (u.pathname === "/api/v1/questions") {
        const proj = u.searchParams.get("project");
        const tk = u.searchParams.get("thread_key");
        if (tk) return makeResp(200, { items: [] });
        if (proj === "ThomasMcFarlane/t3-infinity") return makeResp(200, { items: [q101] });
        return makeResp(200, { items: first100 });
      }
      return makeResp(200, { items: [] });
    },
  });
  client.startLiveUpdates = () => () => {};
  client.loadPinnedFeedData = undefined;
  client.listIssues = async () => [];

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: client,
      attentionStore,
      context: {
        chatKey: "hq0:worker",
        threadId: "worker",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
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
  await new Promise((r) => setTimeout(r, 25));
  const afterFetch = render();

  assert.ok(
    findOne(afterFetch, (n) => String(n.props?.children ?? "").includes("Question 101")),
    "live routed question beyond 100th global item renders in NativeBottomPill",
  );
  assert.ok(
    harness.readPending().some((r) => r.threadKey === "hq0:worker"),
    "live routed question beyond 100th global item keeps its sidebar badge",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R1 #5: refresh race where older empty response arrives after newer refresh starts never wipes newer badge or pill", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const shells = [
    {
      id: "worker",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker A",
      ref: { environmentId: "hq0", threadId: "worker" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
  ];
  const harness = makePendingHarness({ shells, projects: [], attentionStore });

  let callCount = 0;
  let resolveFirst;
  let resolveSecond;
  const firstPromise = new Promise((r) => { resolveFirst = r; });
  const secondPromise = new Promise((r) => { resolveSecond = r; });

  const newQ = {
    id: "q-new",
    title: "Freshly opened question",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:worker",
    status: "open",
  };
  const raceClient = {
    async listIssues() { return []; },
    listQuestions() {
      callCount += 1;
      if (callCount === 1) return firstPromise;
      return secondPromise;
    },
    startLiveUpdates() { return () => {}; },
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: raceClient,
      attentionStore,
      context: {
        chatKey: "hq0:worker",
        threadId: "worker",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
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

  // Mount starts Refresh #1 (in flight, will return []).
  render();
  assert.equal(callCount, 1);

  // While Refresh #1 is still in flight, a new question badge arrives in attentionStore,
  // queuing coalesced Refresh #2 (which will return [newQ] once Refresh #1 settles).
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { chatKey: "hq0:worker", project: "ThomasMcFarlane/t3-infinity", state: "needs_input", count: 1, label: "Freshly opened question" },
    ],
  });

  // Older Refresh #1 resolves FIRST with empty []!
  resolveFirst([]);
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(callCount, 2, "attentionStore update triggers coalesced Refresh #2");
  assert.equal(
    attentionStore.getNeedsInputForChat("hq0:worker").length,
    1,
    "superseded empty Refresh #1 must NOT clear newly opened sidebar badge",
  );

  // Now newer Refresh #2 resolves with [newQ].
  resolveSecond([newQ]);
  await new Promise((r) => setTimeout(r, 15));
  const afterRace = render();

  assert.equal(
    attentionStore.getNeedsInputForChat("hq0:worker").length,
    1,
    "sidebar badge stays intact after Refresh #2",
  );
  assert.equal(harness.readPending().length, 1, "pending sidebar row stays intact");
  assert.ok(
    findOne(afterRace, (n) => String(n.props?.children ?? "").includes("Freshly opened question")),
    "pill displays the newly opened question",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R1 #6a: projectless approval expiry on a shared chat does not clear another project's live badge", async () => {
  clearSharedMomentoApiClients();
  const baseNow = Date.now();
  let fakeNow = baseNow;
  const attentionStore = createWidgetAttentionStore({ storage: null, now: () => fakeNow });

  const projectQuestion = {
    id: "q-plain",
    title: "Live project question",
    project: "OrgA/proj",
    thread_key: "hq0:worker",
    status: "open",
  };
  const expiringApproval = {
    id: "qa-null-proj",
    title: "Short-lived projectless approval",
    project: null,
    thread_key: "hq0:worker",
    status: "open",
    approval: {
      action: "host_ssh",
      title: "Short-lived projectless approval",
      expires_at: new Date(baseNow - 1000).toISOString(),
    },
  };

  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { chatKey: "hq0:worker", project: "OrgA/proj", state: "needs_input", count: 1, label: "Live project question" },
      { chatKey: "hq0:worker", project: null, state: "needs_approval", count: 1, label: "Short-lived projectless approval", expiresAt: baseNow + 60_000 },
    ],
  });
  assert.equal(attentionStore.getNeedsInputForChat("hq0:worker").length, 2);

  // Direct store patch clearing project: null must spare OrgA/proj on the same chat.
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "patch",
    items: [
      { chatKey: "hq0:worker", project: null, state: "none" },
    ],
  });
  const remainingAfterDirectPatch = attentionStore.getNeedsInputForChat("hq0:worker");
  assert.equal(remainingAfterDirectPatch.length, 1, "only projectless entry is cleared");
  assert.equal(remainingAfterDirectPatch[0].project, "OrgA/proj", "project-scoped live badge survives");

  // Re-add projectless entry and verify NativeBottomPill expiry effect also spares OrgA/proj.
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "patch",
    items: [
      { chatKey: "hq0:worker", project: null, state: "needs_approval", count: 1, label: "Short-lived projectless approval", expiresAt: baseNow + 60_000 },
    ],
  });
  assert.equal(attentionStore.getNeedsInputForChat("hq0:worker").length, 2);

  const host = makeStatefulReact();
  host.reset();
  NativeBottomPill({
    React: host.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    apiClient: {
      async listIssues() { return []; },
      async listQuestions() { return [projectQuestion, expiringApproval]; },
      startLiveUpdates() { return () => {}; },
    },
    attentionStore,
    context: {
      chatKey: "hq0:worker",
      threadId: "worker",
      environmentId: "hq0",
      projectKey: "OrgA/proj",
      scope: "project",
    },
    initialIssues: [],
    initialQuestions: [projectQuestion, expiringApproval],
    disableLiveUpdates: false,
    initialExpanded: false,
  });
  host.flush();
  await new Promise((r) => setTimeout(r, 20));

  const remainingAfterPillExpiry = attentionStore.getNeedsInputForChat("hq0:worker");
  assert.equal(remainingAfterPillExpiry.length, 1, "NativeBottomPill expiry removes only the expired projectless entry");
  assert.equal(remainingAfterPillExpiry[0].project, "OrgA/proj", "another project's live badge on the same chat is preserved");
  host.cleanup();
});

test("mo-8dwwz6 R1 #6b: grouped expiry drops expired approval count at its own deadline for both staggered approvals and mixed question+approval", () => {
  const baseNow = 1_800_000_000_000;
  let fakeNow = baseNow;

  // Case A: Two approvals with staggered deadlines (T+1000 and T+5000)
  const staggeredStore = createWidgetAttentionStore({ storage: null, now: () => fakeNow });
  const staggeredItems = buildQuestionAttentionItems([
    {
      id: "a1",
      title: "Approval 1",
      thread_key: "hq0:worker",
      status: "open",
      approval: { action: "host_ssh", expires_at: new Date(baseNow + 1000).toISOString() },
    },
    {
      id: "a2",
      title: "Approval 2",
      thread_key: "hq0:worker",
      status: "open",
      approval: { action: "host_ssh", expires_at: new Date(baseNow + 5000).toISOString() },
    },
  ], baseNow);

  staggeredStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: staggeredItems,
  });
  assert.equal(staggeredStore.getSnapshot()[0]?.count, 2);
  assert.equal(staggeredStore.getSnapshot()[0]?.state, "needs_approval");

  // Advance to first deadline T+1000
  fakeNow = baseNow + 1000;
  staggeredStore.pruneExpired();
  const afterFirst = staggeredStore.getSnapshot();
  assert.equal(afterFirst.length, 1, "second approval remains live");
  assert.equal(afterFirst[0].state, "needs_approval");
  assert.equal(afterFirst[0].count, 1, "expired approval count drops immediately at T+1000");
  assert.equal(afterFirst[0].expiresAt, baseNow + 5000, "remaining expiresAt reflects the live approval");

  // Advance to second deadline T+5000
  fakeNow = baseNow + 5000;
  staggeredStore.pruneExpired();
  assert.equal(staggeredStore.getSnapshot().length, 0, "group clears completely when final approval expires");

  // Case B: Mixed non-expiring question + expiring approval (T+1000)
  fakeNow = baseNow;
  const mixedStore = createWidgetAttentionStore({ storage: null, now: () => fakeNow });
  const mixedItems = buildQuestionAttentionItems([
    {
      id: "q1",
      title: "Regular question",
      thread_key: "hq0:worker",
      status: "open",
    },
    {
      id: "a1",
      title: "Expiring approval",
      thread_key: "hq0:worker",
      status: "open",
      approval: { action: "host_ssh", expires_at: new Date(baseNow + 1000).toISOString() },
    },
  ], baseNow);

  mixedStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: mixedItems,
  });
  assert.equal(mixedStore.getSnapshot()[0]?.state, "both");
  assert.equal(mixedStore.getSnapshot()[0]?.count, 2);

  // Advance to approval's deadline T+1000
  fakeNow = baseNow + 1000;
  mixedStore.pruneExpired();
  const afterMixedExpiry = mixedStore.getSnapshot();
  assert.equal(afterMixedExpiry.length, 1, "live question survives");
  assert.equal(afterMixedExpiry[0].state, "needs_input", "state transitions from both to needs_input");
  assert.equal(afterMixedExpiry[0].count, 1, "expired approval count drops immediately while live question remains");
  assert.equal(afterMixedExpiry[0].expiresAt, null, "non-expiring question has no expiresAt");
});

test("mo-8dwwz6 R2 #1: bare thread_key with explicit conflicting environment_id is rejected in both pill and sidebar matchers", () => {
  const ctx = { scope: "thread", chatKey: "hq0:worker", threadId: "worker", environmentId: "hq0" };

  // Exact R2 reproduction case
  const foreignBare = {
    id: "foreign-bare",
    project: "ThomasMcFarlane/t3-infinity",
    title: "Foreign bare thread",
    thread_key: "worker",
    environment_id: "hq1",
    status: "open",
  };
  assert.deepEqual(
    filterQuestionsByScope([foreignBare], ctx).map((q) => q.id),
    [],
    "bare thread_key with explicit conflicting environment_id must not leak into hq0:worker",
  );

  // Additional explicit env carriers + self-conflicting env metadata
  const foreignEnvId = {
    id: "foreign-env-id",
    project: "ThomasMcFarlane/t3-infinity",
    title: "Foreign env_id",
    thread_key: "worker",
    env_id: "hq1",
    status: "open",
  };
  const foreignHostCtx = {
    id: "foreign-host-ctx",
    project: "ThomasMcFarlane/t3-infinity",
    title: "Foreign host_context env",
    thread_key: "worker",
    host_context: { environment_id: "hq1", thread_id: "worker" },
    status: "open",
  };
  const foreignSubjectEnv = {
    id: "foreign-subject-env",
    project: "ThomasMcFarlane/t3-infinity",
    title: "Foreign subject env",
    thread_key: "worker",
    approval: { action: "host_ssh", subject: { environment_id: "hq1" } },
    status: "open",
  };
  const selfConflicting = {
    id: "self-conflicting",
    project: "ThomasMcFarlane/t3-infinity",
    title: "Self conflicting envs",
    thread_key: "hq0:worker",
    environment_id: "hq1",
    status: "open",
  };
  const matchingEnv = {
    id: "matching-env",
    project: "ThomasMcFarlane/t3-infinity",
    title: "Matching env",
    thread_key: "worker",
    environment_id: "hq0",
    status: "open",
  };
  const unscopedBare = {
    id: "unscoped-bare",
    project: "ThomasMcFarlane/t3-infinity",
    title: "Unscoped bare thread",
    thread_key: "worker",
    status: "open",
  };

  const matched = filterQuestionsByScope(
    [foreignBare, foreignEnvId, foreignHostCtx, foreignSubjectEnv, selfConflicting, matchingEnv, unscopedBare],
    ctx,
  ).map((q) => q.id);
  assert.deepEqual(matched, ["matching-env", "unscoped-bare"]);

  // Project scope thread fallback also rejects conflicting explicit environment_id
  const projFallbackMatched = filterQuestionsByScope(
    [foreignBare, selfConflicting, matchingEnv],
    {
      scope: "project",
      projectKey: "ThomasMcFarlane/other-repo",
      chatKey: "hq0:worker",
      threadId: "worker",
      environmentId: "hq0",
    },
  ).map((q) => q.id);
  assert.deepEqual(projFallbackMatched, ["matching-env"]);

  // Sidebar attention target builder preserves explicit environment_id as scoped chatKey
  // and drops self-conflicting questions so sidebar & pill stay in strict parity.
  const foreignSidebarItems = buildQuestionAttentionItems([foreignBare]);
  assert.equal(foreignSidebarItems.length, 1);
  assert.equal(foreignSidebarItems[0].chatKey, "hq1:worker");

  const selfConflictingSidebarItems = buildQuestionAttentionItems([selfConflicting]);
  assert.equal(selfConflictingSidebarItems.length, 0);

  const matchingSidebarItems = buildQuestionAttentionItems([matchingEnv]);
  assert.equal(matchingSidebarItems.length, 1);
  assert.equal(matchingSidebarItems[0].chatKey, "hq0:worker");
});

test("mo-8dwwz6 R2 #2: listQuestions paginates beyond 20 pages cleanly and guards cursor cycles/stalls", async () => {
  // 25 full pages (2500 items) should all be fetched with complete: true, truncated: false.
  const totalPages = 25;
  const pageSize = 100;
  let fetchCalls = 0;
  const client25 = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-25", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      fetchCalls += 1;
      const parsed = new URL(url);
      const cursorParam = parsed.searchParams.get("cursor");
      const pageIdx = cursorParam ? Number(cursorParam.replace("c-", "")) : 0;
      const items = Array.from({ length: pageSize }, (_, i) => ({
        id: `q-${pageIdx * pageSize + i}`,
        title: `Question ${pageIdx * pageSize + i}`,
        status: "open",
      }));
      const hasNext = pageIdx < totalPages - 1;
      return new Response(
        JSON.stringify({
          items,
          next_cursor: hasNext ? `c-${pageIdx + 1}` : null,
          has_more: hasNext,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });

  const allItems = await client25.listQuestions({ status: "open", limit: pageSize });
  assert.equal(fetchCalls, totalPages);
  assert.equal(allItems.length, totalPages * pageSize);
  assert.equal(allItems[0].id, "q-0");
  assert.equal(allItems[allItems.length - 1].id, `q-${totalPages * pageSize - 1}`);
  assert.equal(allItems.__fetchMeta?.complete, true);
  assert.equal(allItems.__fetchMeta?.truncated, false);
  assert.equal(allItems.__fetchMeta?.failedCount, 0);

  // Cyclic cursor (c-1 -> c-1) terminates immediately with truncated: true.
  let cycleCalls = 0;
  const clientCycle = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-cycle", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async () => {
      cycleCalls += 1;
      return new Response(
        JSON.stringify({
          items: [{ id: `cycle-${cycleCalls}`, title: "Cycle", status: "open" }],
          next_cursor: "c-1",
          has_more: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const cycleItems = await clientCycle.listQuestions({ status: "open", limit: 1 });
  assert.equal(cycleCalls, 2);
  assert.equal(cycleItems.__fetchMeta?.complete, false);
  assert.equal(cycleItems.__fetchMeta?.truncated, true);

  // Empty page with next_cursor terminates immediately with truncated: true.
  let emptyCalls = 0;
  const clientEmpty = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-empty", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async () => {
      emptyCalls += 1;
      return new Response(
        JSON.stringify({
          items: [],
          next_cursor: `e-${emptyCalls}`,
          has_more: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const emptyItems = await clientEmpty.listQuestions({ status: "open", limit: 10 });
  assert.equal(emptyCalls, 1);
  assert.equal(emptyItems.length, 0);
  assert.equal(emptyItems.__fetchMeta?.complete, false);
  assert.equal(emptyItems.__fetchMeta?.truncated, true);

  // Duplicate-only page with advancing cursor terminates immediately with truncated: true.
  let dupCalls = 0;
  const clientDup = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-dup", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async () => {
      dupCalls += 1;
      return new Response(
        JSON.stringify({
          items: [{ id: "same-id", title: "Dup", status: "open" }],
          next_cursor: `d-${dupCalls}`,
          has_more: true,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const dupItems = await clientDup.listQuestions({ status: "open", limit: 1 });
  assert.equal(dupCalls, 2);
  assert.equal(dupItems.length, 1);
  assert.equal(dupItems.__fetchMeta?.complete, false);
  assert.equal(dupItems.__fetchMeta?.truncated, true);
});

test("mo-8dwwz6 R3 #1: foreign-bare with missing hq1 shell never leaks to hq0 direct or project fallback sidebar rows", () => {
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const foreignBare = {
    id: "foreign-bare",
    title: "Foreign bare thread",
    status: "open",
    thread_key: "worker",
    environment_id: "hq1",
    project: "ThomasMcFarlane/t3-infinity",
  };

  // Pill rejects foreign-bare for hq0:worker.
  assert.deepEqual(
    filterQuestionsByScope([foreignBare], {
      scope: "thread",
      chatKey: "hq0:worker",
      threadId: "worker",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
    }),
    [],
  );

  // Build sidebar attention items and apply to store.
  const items = buildQuestionAttentionItems([foreignBare]);
  assert.equal(items.length, 1);
  assert.equal(items[0].chatKey, "hq1:worker");
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items,
  });

  // Only hq0 shells loaded (missing hq1 shell): neither direct nor project fallback may badge hq0!
  const hq0Projects = [{
    id: "proj-1",
    environmentId: "hq0",
    name: "t3-infinity",
    workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
  }];
  const hq0Shells = [
    {
      id: "worker",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Local Worker",
      ref: { environmentId: "hq0", threadId: "worker" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
    {
      id: "orch",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Orchestrator",
      ref: { environmentId: "hq0", threadId: "orch" },
      source: { updatedAt: "2026-12-27T15:06:00Z" },
    },
  ];
  const harnessMissing = makePendingHarness({ shells: hq0Shells, projects: hq0Projects, attentionStore });
  const pendingMissing = harnessMissing.readPending();
  assert.equal(
    pendingMissing.length,
    0,
    "missing hq1 shell must NOT fall back to hq0:worker or hq0 project orchestrator",
  );
  harnessMissing.dispose();

  // When both hq0:worker and hq1:worker shells are loaded, ONLY hq1:worker is badged.
  const bothShells = [
    ...hq0Shells,
    {
      id: "worker",
      environmentId: "hq1",
      projectId: "proj-1-hq1",
      title: "Remote Worker",
      ref: { environmentId: "hq1", threadId: "worker" },
      source: { updatedAt: "2026-12-27T15:07:00Z" },
    },
  ];
  const harnessBoth = makePendingHarness({
    shells: bothShells,
    projects: [
      ...hq0Projects,
      {
        id: "proj-1-hq1",
        environmentId: "hq1",
        name: "t3-infinity",
        workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
      },
    ],
    attentionStore,
  });
  const pendingBoth = harnessBoth.readPending();
  assert.equal(pendingBoth.length, 1);
  assert.equal(pendingBoth[0].threadKey, "hq1:worker");
  assert.equal(pendingBoth[0].ref.environmentId, "hq1");
  harnessBoth.dispose();
});

test("mo-8dwwz6 R3 #2: contradictory approval.subject and subject thread references are dropped by sidebar and pill", () => {
  const conflictingApprovalSubject = {
    id: "conflict-approval-subject",
    title: "Conflicting approval subject",
    status: "open",
    thread_key: "hq0:worker",
    approval: {
      action: "host_ssh",
      subject: { thread: "hq1:worker" },
    },
  };
  const conflictingTopSubject = {
    id: "conflict-top-subject",
    title: "Conflicting top-level subject",
    status: "open",
    thread_key: "hq0:worker",
    subject: { thread_key: "hq1:worker" },
  };
  const ctx = {
    scope: "thread",
    chatKey: "hq0:worker",
    threadId: "worker",
    environmentId: "hq0",
  };
  assert.deepEqual(
    filterQuestionsByScope([conflictingApprovalSubject, conflictingTopSubject], ctx),
    [],
    "pill rejects contradictory approval.subject and subject thread references",
  );
  assert.deepEqual(
    buildQuestionAttentionItems([conflictingApprovalSubject, conflictingTopSubject]),
    [],
    "sidebar attention builder also rejects contradictory approval.subject and subject thread references",
  );
});

test("mo-8dwwz6 R3 #3: complete empty project refresh clears both direct Orchestrator and routed Inbox badges", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const projects = [
    { id: "proj-inbox", environmentId: "hq0", name: "Inbox", workspaceRoot: "/home/Storage/Inbox" },
    { id: "proj-1", environmentId: "hq0", name: "t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
  ];
  const shells = [
    {
      id: "inbox",
      environmentId: "hq0",
      projectId: "proj-inbox",
      title: "Inbox",
      ref: { environmentId: "hq0", threadId: "inbox" },
      source: { updatedAt: "2026-12-27T15:00:00Z" },
    },
    {
      id: "orch",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Orchestrator",
      ref: { environmentId: "hq0", threadId: "orch" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
  ];
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { chatKey: "hq0:orch", project: "ThomasMcFarlane/t3-infinity", state: "needs_input", count: 1, label: "Direct Orch Q" },
      { chatKey: "hq0:inbox", project: "ThomasMcFarlane/t3-infinity", state: "needs_input", count: 1, label: "Routed Inbox Q" },
    ],
  });
  const harness = makePendingHarness({ shells, projects, attentionStore });
  assert.ok(harness.readPending().some((r) => r.threadKey === "hq0:orch"), "initial badges present on orch");

  // Simulate real client.listQuestions returning an empty array with listQuestions's __fetchMeta shape
  // (complete: true, truncated: false, failedCount: 0, without globalComplete/directComplete).
  const emptyComplete = [];
  Object.defineProperty(emptyComplete, "__fetchMeta", {
    value: Object.freeze({ complete: true, truncated: false, failedCount: 0 }),
    enumerable: false,
    configurable: true,
  });

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    return NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions() { return emptyComplete; },
        startLiveUpdates() { return () => {}; },
      },
      attentionStore,
      context: {
        chatKey: "hq0:orch",
        threadId: "orch",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "project",
      },
      disableLiveUpdates: false,
      initialExpanded: true,
      initialTab: "questions",
    });
  };
  render();
  host.flush();
  await new Promise((r) => setTimeout(r, 25));
  render();

  assert.equal(
    attentionStore.getSnapshot().length,
    0,
    "complete empty project refresh must clear both direct Orchestrator and routed Inbox badges",
  );
  assert.equal(harness.readPending().length, 0);
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R3 #4: truncated refresh (truncated: true, failedCount: 0) preserves cached open questions in pill", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const projects = [
    { id: "proj-inbox", environmentId: "hq0", name: "Inbox", workspaceRoot: "/home/Storage/Inbox" },
    { id: "proj-1", environmentId: "hq0", name: "t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
  ];
  const shells = [
    {
      id: "inbox",
      environmentId: "hq0",
      projectId: "proj-inbox",
      title: "Inbox",
      ref: { environmentId: "hq0", threadId: "inbox" },
      source: { updatedAt: "2026-12-27T15:00:00Z" },
    },
    {
      id: "worker",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker",
      ref: { environmentId: "hq0", threadId: "worker" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
  ];
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      { chatKey: "hq0:inbox", project: "ThomasMcFarlane/t3-infinity", state: "needs_input", count: 1, label: "Cached Inbox Question" },
    ],
  });
  const harness = makePendingHarness({ shells, projects, attentionStore });
  assert.ok(harness.readPending().some((r) => r.threadKey === "hq0:worker"));

  const cachedQ = {
    id: "q-cached-inbox",
    title: "Cached Inbox Question",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:inbox",
    status: "open",
  };

  const truncatedEmpty = [];
  Object.defineProperty(truncatedEmpty, "__fetchMeta", {
    value: Object.freeze({
      complete: false,
      globalComplete: false,
      directComplete: true,
      truncated: true,
      completedProjects: new Set(),
      failedCount: 0,
    }),
    enumerable: false,
    configurable: true,
  });

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    return NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestionsForThread() { return truncatedEmpty; },
        startLiveUpdates() { return () => {}; },
      },
      attentionStore,
      context: {
        chatKey: "hq0:worker",
        threadId: "worker",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [cachedQ],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: true,
      initialTab: "questions",
    });
  };
  render();
  host.flush();
  await new Promise((r) => setTimeout(r, 25));
  const afterTree = render();
  assert.ok(
    findOne(afterTree, (n) => String(n.props?.children ?? "").includes("Cached Inbox Question")),
    "truncated refresh with failedCount === 0 must preserve cached open question instead of wiping to empty",
  );
  assert.equal(attentionStore.getSnapshot().length, 1, "sidebar badge also stays intact on truncated refresh");
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R3 #5: extra project read 403/401 auth errors propagate and surface sync paused error", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const truncatedPrimary = Array.from({ length: 100 }, (_, i) => ({
    id: `other-${i}`,
    title: `Other ${i}`,
    project: "Other/Repo",
    status: "open",
  }));
  Object.defineProperty(truncatedPrimary, "__fetchMeta", {
    value: Object.freeze({ complete: false, truncated: true, failedCount: 0 }),
    enumerable: false,
    configurable: true,
  });
  const cachedProjectQ = {
    id: "q-cached-proj",
    title: "Cached project question",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
  };

  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    return NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions(params) {
          if (params?.project) {
            const err = new Error("Momento sync paused — sign in again (HTTP 403)");
            err.status = 403;
            throw err;
          }
          return truncatedPrimary;
        },
        startLiveUpdates() { return () => {}; },
      },
      attentionStore,
      context: {
        chatKey: "hq0:orch",
        threadId: "orch",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "project",
      },
      initialQuestions: [cachedProjectQ],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: true,
      initialTab: "questions",
    });
  };
  render();
  host.flush();
  await new Promise((r) => setTimeout(r, 25));
  const afterTree = render();
  assert.ok(
    findOne(afterTree, (n) => String(n.props?.children ?? "").includes("Momento sync paused")),
    "403 auth error from extra project read must surface Momento sync paused instead of being swallowed",
  );
  host.cleanup();
});

test("mo-8dwwz6 R3 #6: expiring first member of mixed group updates label and jump metadata to surviving member", () => {
  let fakeNow = 1_700_000_000_000;
  const attentionStore = createWidgetAttentionStore({ storage: null, now: () => fakeNow });
  const expiringApproval = {
    id: "expiring",
    title: "Expiring approval",
    status: "open",
    thread_key: "hq0:worker",
    approval: {
      action: "host_ssh",
      expires_at: new Date(fakeNow + 10_000).toISOString(),
    },
  };
  const plainQuestion = {
    id: "plain",
    title: "Plain question",
    status: "open",
    thread_key: "hq0:worker",
  };
  const items = buildQuestionAttentionItems([expiringApproval, plainQuestion], fakeNow);
  assert.equal(items.length, 1);
  assert.equal(items[0].count, 2);
  assert.equal(items[0].state, "both");
  assert.equal(items[0].approvalId, "expiring");
  assert.equal(items[0].members.length, 2);
  assert.equal(items[0].members[1].questionId, "plain");
  assert.equal(items[0].members[1].label, "Plain question");

  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items,
  });

  // Advance clock past approval expiry and prune.
  fakeNow += 20_000;
  attentionStore.pruneExpired();

  const snap = attentionStore.getSnapshot();
  assert.equal(snap.length, 1);
  assert.equal(snap[0].count, 1);
  assert.equal(snap[0].state, "needs_input");
  assert.equal(snap[0].label, "Plain question");
  assert.equal(snap[0].questionId, "plain");
  assert.equal(snap[0].itemId, "plain");
  assert.equal(snap[0].itemKind, "question");
  assert.equal(snap[0].approvalId, null);

  // Verify pending atom also exposes the surviving question's jump metadata.
  const harness = makePendingHarness({
    shells: [{
      id: "worker",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker",
      ref: { environmentId: "hq0", threadId: "worker" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    }],
    projects: [{ id: "proj-1", environmentId: "hq0", name: "t3-infinity" }],
    attentionStore,
  });
  const pending = harness.readPending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].kind, "widget_attention");
  assert.equal(pending[0].itemId, "plain");
  assert.equal(pending[0].itemKind, "question");
  assert.equal(pending[0].label, "Plain question");
  assert.equal(pending[0].approvalId, undefined);
  harness.dispose();
});

test("mo-8dwwz6 R3 #7: exact full single terminal page (100 items, total 100, has_more false) is complete and not truncated", async () => {
  let calls = 0;
  const clientExact = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-exact", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async () => {
      calls += 1;
      const items = Array.from({ length: 100 }, (_, i) => ({
        id: `exact-${i}`,
        title: `Exact ${i}`,
        status: "open",
      }));
      return new Response(
        JSON.stringify({ items, total: 100, has_more: false, next_cursor: null }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const exactItems = await clientExact.listQuestions({ status: "open", limit: 100 });
  assert.equal(calls, 1);
  assert.equal(exactItems.length, 100);
  assert.equal(exactItems.__fetchMeta?.complete, true);
  assert.equal(exactItems.__fetchMeta?.truncated, false);
  assert.equal(exactItems.__fetchMeta?.failedCount, 0);

  // Inconclusive 100-item page (no has_more, no total, no next_cursor) still falls back to truncated: true.
  const clientInconclusive = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-inc", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async () => {
      const items = Array.from({ length: 100 }, (_, i) => ({
        id: `inc-${i}`,
        title: `Inc ${i}`,
        status: "open",
      }));
      return new Response(
        JSON.stringify({ items }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  const incItems = await clientInconclusive.listQuestions({ status: "open", limit: 100 });
  assert.equal(incItems.length, 100);
  assert.equal(incItems.__fetchMeta?.complete, false);
  assert.equal(incItems.__fetchMeta?.truncated, true);
});

test("mo-8dwwz6 R4 #1: contradictory subject references are rejected in Thread, Project, and Inbox scopes as well as sidebar", () => {
  const conflictingApprovalSubject = {
    id: "r4-conflict-approval-subject",
    title: "Conflicting approval subject",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
    thread_key: "hq0:worker",
    approval: {
      action: "host_ssh",
      subject: { thread: "hq1:worker" },
    },
  };
  const conflictingLineageEnv = {
    id: "r4-conflict-lineage-env",
    title: "Conflicting lineage env",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
    environment_id: "hq0",
    approval: {
      action: "host_ssh",
      subject: { lineage: [{ environment_id: "hq1", thread_id: "parent" }] },
    },
  };
  const validApproval = {
    id: "r4-valid-approval",
    title: "Valid hq0 approval",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
    thread_key: "hq0:worker",
    approval: {
      action: "host_ssh",
      subject: { thread: "hq0:worker" },
    },
  };
  const allItems = [conflictingApprovalSubject, conflictingLineageEnv, validApproval];

  const threadFiltered = filterQuestionsByScope(allItems, {
    scope: "thread",
    chatKey: "hq0:worker",
    threadId: "worker",
    environmentId: "hq0",
  });
  assert.deepEqual(threadFiltered.map((q) => q.id), ["r4-valid-approval"], "Thread scope drops contradictory approvals");

  const projectFiltered = filterQuestionsByScope(allItems, {
    scope: "project",
    projectKey: "ThomasMcFarlane/t3-infinity",
    chatKey: "hq0:orch",
    threadId: "orch",
    environmentId: "hq0",
  });
  assert.deepEqual(projectFiltered.map((q) => q.id), ["r4-valid-approval"], "Project scope drops contradictory approvals");

  const inboxFiltered = filterQuestionsByScope(allItems, { scope: "inbox" });
  assert.deepEqual(inboxFiltered.map((q) => q.id), ["r4-valid-approval"], "Inbox scope drops contradictory approvals");

  const allScopeFiltered = filterQuestionsByScope(allItems, { scope: "all" });
  assert.deepEqual(allScopeFiltered.map((q) => q.id), ["r4-valid-approval"], "All scope drops contradictory approvals");

  const sidebarItems = buildQuestionAttentionItems(allItems);
  assert.equal(sidebarItems.length, 1, "Sidebar aggregation also keeps only the non-contradictory approval");
  assert.equal(sidebarItems[0].approvalId, "r4-valid-approval");
});

test("mo-8dwwz6 R4 #2: foreign hq1 project-only item with no thread key never leaks onto local hq0:worker sidebar row", () => {
  const foreignProjectOnlyQuestion = {
    id: "r4-hq1-proj-only",
    title: "HQ1 project-only question",
    project: "ThomasMcFarlane/t3-infinity",
    environment_id: "hq1",
    status: "open",
  };
  const built = buildQuestionAttentionItems([foreignProjectOnlyQuestion]);
  assert.equal(built.length, 1);
  assert.equal(built[0].environmentId, "hq1", "buildQuestionAttentionItems preserves environmentId on project-only items");
  assert.equal(built[0].project, "ThomasMcFarlane/t3-infinity");

  const attentionStore = createWidgetAttentionStore({ storage: null });
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: built,
  });
  const snap = attentionStore.getSnapshot();
  assert.equal(snap.length, 1);
  assert.equal(snap[0].environmentId, "hq1", "attentionStore preserves environmentId on project-only entries");

  // Only local hq0 shell exists for this project -> foreign hq1 item must NOT route to hq0:worker.
  const hq0Project = {
    id: "proj-hq0",
    environmentId: "hq0",
    slug: "ThomasMcFarlane/t3-infinity",
    workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
  };
  const hq0Worker = {
    id: "worker",
    environmentId: "hq0",
    projectId: "proj-hq0",
    title: "Worker",
    ref: { environmentId: "hq0", threadId: "worker" },
    source: { updatedAt: "2026-12-27T15:05:00Z" },
  };
  const harnessLocalOnly = makePendingHarness({
    shells: [hq0Worker],
    projects: [hq0Project],
    attentionStore,
  });
  assert.deepEqual(
    harnessLocalOnly.readPending(),
    [],
    "foreign hq1 project-only item must not create an hq0:worker sidebar row",
  );
  harnessLocalOnly.dispose();

  // When a matching hq1 shell exists for the project, it routes exclusively to hq1.
  const hq1Project = {
    id: "proj-hq1",
    environmentId: "hq1",
    slug: "ThomasMcFarlane/t3-infinity",
    workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
  };
  const hq1Worker = {
    id: "worker",
    environmentId: "hq1",
    projectId: "proj-hq1",
    title: "HQ1 Worker",
    ref: { environmentId: "hq1", threadId: "worker" },
    source: { updatedAt: "2026-12-27T15:06:00Z" },
  };
  const harnessBoth = makePendingHarness({
    shells: [hq0Worker, hq1Worker],
    projects: [hq0Project, hq1Project],
    attentionStore,
  });
  const pendingBoth = harnessBoth.readPending();
  assert.equal(pendingBoth.length, 1);
  assert.equal(pendingBoth[0].threadKey, "hq1:worker", "project-only hq1 item routes only to matching hq1 shell");
  harnessBoth.dispose();
});

test("mo-8dwwz6 R4 #3: complete empty project refresh clears all pill counters in lockstep with sidebar rows even when global list is truncated", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const projects = [
    { id: "proj-1", environmentId: "hq0", name: "t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
  ];
  const shells = [
    {
      id: "orch",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Orchestrator",
      ref: { environmentId: "hq0", threadId: "orch" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
  ];
  const initialQ = {
    id: "r4-q-1",
    title: "Stale project question",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:orch",
    status: "open",
  };
  const initialApproval = {
    id: "r4-ap-1",
    title: "Stale project approval",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:orch",
    status: "open",
    approval: {
      action: "host_ssh",
      title: "Stale project approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: buildQuestionAttentionItems([initialQ, initialApproval]),
  });
  const harness = makePendingHarness({ shells, projects, attentionStore });
  assert.ok(harness.readPending().length > 0, "sidebar starts with pending rows");

  // Global list is truncated (100 other-project items), while the targeted project query
  // returns a complete empty [] response.
  const truncatedGlobal = Array.from({ length: 100 }, (_, i) => ({
    id: `other-global-${i}`,
    title: `Other global ${i}`,
    project: "OtherOrg/other-repo",
    status: "open",
  }));
  Object.defineProperty(truncatedGlobal, "__fetchMeta", {
    value: Object.freeze({ complete: false, truncated: true, failedCount: 0 }),
    enumerable: false,
    configurable: true,
  });
  const completeEmptyProject = [];
  Object.defineProperty(completeEmptyProject, "__fetchMeta", {
    value: Object.freeze({ complete: true, truncated: false, failedCount: 0 }),
    enumerable: false,
    configurable: true,
  });

  let refreshCb = null;
  let returnEmptyProject = false;
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions(params) {
          if (params?.project) {
            return returnEmptyProject ? completeEmptyProject : [initialQ, initialApproval];
          }
          return truncatedGlobal;
        },
        startLiveUpdates({ onRefresh }) {
          refreshCb = onRefresh;
          return () => {};
        },
      },
      attentionStore,
      context: {
        chatKey: "hq0:orch",
        threadId: "orch",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "project",
      },
      initialQuestions: [initialQ, initialApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return t;
  };

  // Initial render has both question (1 needs you) and approval (1 needs approval) counters.
  const beforeTree = render();
  assert.ok(findOne(beforeTree, (n) => n.props?.["aria-label"] === "1 question"), "starts with 1 question counter");
  assert.ok(findOne(beforeTree, (n) => n.props?.["aria-label"] === "1 needs approval"), "starts with 1 approval counter");

  // Trigger a complete empty project refresh while global list remains truncated.
  returnEmptyProject = true;
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 30));
  const afterTree = render();

  assert.equal(attentionStore.getSnapshot().length, 0, "sidebar attention entries cleared");
  assert.equal(harness.readPending().length, 0, "sidebar pending rows cleared");
  assert.equal(
    findOne(afterTree, (n) => String(n.props?.["aria-label"] ?? "").includes("question")),
    null,
    "question pill counter cleared to 0",
  );
  assert.equal(
    findOne(afterTree, (n) => String(n.props?.["aria-label"] ?? "").includes("approval")),
    null,
    "approval pill counter cleared to 0",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R5 #1: foreign hq1 approval never appears in local hq0 project pill while local sidebar shows zero", async () => {
  clearSharedMomentoApiClients();
  const foreignThreadApproval = {
    id: "r5-hq1-thread-ap",
    title: "Foreign HQ1 thread approval",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq1:worker",
    status: "open",
    approval: {
      action: "host_ssh",
      title: "Foreign HQ1 thread approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };
  const foreignProjectOnlyApproval = {
    id: "r5-hq1-proj-ap",
    title: "Foreign HQ1 project-only approval",
    project: "ThomasMcFarlane/t3-infinity",
    environment_id: "hq1",
    status: "open",
    approval: {
      action: "host_ssh",
      title: "Foreign HQ1 project-only approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };
  const localApproval = {
    id: "r5-hq0-ap",
    title: "Local HQ0 approval",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:worker",
    status: "open",
    approval: {
      action: "host_ssh",
      title: "Local HQ0 approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };

  const filtered = filterQuestionsByScope(
    [foreignThreadApproval, foreignProjectOnlyApproval, localApproval],
    {
      scope: "project",
      projectKey: "ThomasMcFarlane/t3-infinity",
      chatKey: "hq0:orch",
      threadId: "orch",
      environmentId: "hq0",
    },
  );
  assert.deepEqual(
    filtered.map((q) => q.id),
    ["r5-hq0-ap"],
    "project scope rejects foreign hq1 approvals before accepting project matches",
  );

  // End-to-end parity: with only foreign hq1 approvals, both local hq0 sidebar and hq0 project pill show 0.
  const attentionStore = createWidgetAttentionStore({ storage: null });
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: buildQuestionAttentionItems([foreignThreadApproval, foreignProjectOnlyApproval]),
  });
  const projects = [
    { id: "proj-hq0", environmentId: "hq0", slug: "ThomasMcFarlane/t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
  ];
  const shells = [
    {
      id: "orch",
      environmentId: "hq0",
      projectId: "proj-hq0",
      title: "Orchestrator",
      ref: { environmentId: "hq0", threadId: "orch" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
  ];
  const harness = makePendingHarness({ shells, projects, attentionStore });
  assert.equal(harness.readPending().length, 0, "local hq0 sidebar shows zero pending items for foreign hq1 approvals");

  const host = makeStatefulReact();
  host.reset();
  const tree = NativeBottomPill({
    React: host.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    apiClient: {
      async listIssues() { return []; },
      async listQuestions() { return [foreignThreadApproval, foreignProjectOnlyApproval]; },
    },
    attentionStore,
    context: {
      chatKey: "hq0:orch",
      threadId: "orch",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
      scope: "project",
    },
    initialQuestions: [foreignThreadApproval, foreignProjectOnlyApproval],
    initialIssues: [],
    disableLiveUpdates: true,
    initialExpanded: false,
  });
  host.flush();
  assert.equal(
    findOne(tree, (n) => String(n.props?.["aria-label"] ?? "").includes("approval")),
    null,
    "local hq0 project pill shows zero approvals for foreign hq1 approvals",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R5 #2: contradictory nested lineage.ancestors on host_context and subject are rejected across all scopes and sidebar aggregation", () => {
  const mkApproval = (id, extra) => ({
    id,
    title: `Approval ${id}`,
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
    thread_key: "hq0:worker",
    approval: {
      action: "host_ssh",
      title: `Approval ${id}`,
      expires_at: new Date(Date.now() + 600_000).toISOString(),
      ...(extra.approval ?? {}),
    },
    ...extra.root,
  });

  const contradictoryItems = [
    mkApproval("r5-anc-host-thread-key", {
      root: { host_context: { lineage: { ancestors: [{ thread_key: "hq1:orch" }] } } },
    }),
    mkApproval("r5-anc-host-chat-key", {
      root: { host_context: { lineage: { ancestors: [{ chat_key: "hq1:orch" }] } } },
    }),
    mkApproval("r5-anc-host-env-id", {
      root: { host_context: { lineage: { ancestors: [{ environment_id: "hq1" }] } } },
    }),
    mkApproval("r5-anc-host-thread-link", {
      root: { host_context: { lineage: { ancestors: [{ thread_link: "t3-thread://v2/hq1/orch" }] } } },
    }),
    mkApproval("r5-anc-subject-thread-key", {
      root: { subject: { lineage: { ancestors: [{ thread_key: "hq1:orch" }] } } },
    }),
    mkApproval("r5-anc-approval-subject-chat-key", {
      approval: { subject: { lineage: { ancestors: [{ chat_key: "hq1:orch" }] } } },
    }),
  ];
  const validItem = mkApproval("r5-anc-valid-hq0", {
    root: { host_context: { lineage: { ancestors: [{ thread_key: "hq0:orch" }] } } },
  });
  const all = [...contradictoryItems, validItem];

  assert.deepEqual(
    filterQuestionsByScope(all, { scope: "thread", chatKey: "hq0:worker", threadId: "worker", environmentId: "hq0" }).map((q) => q.id),
    ["r5-anc-valid-hq0"],
    "thread scope rejects contradictory nested ancestors",
  );
  assert.deepEqual(
    filterQuestionsByScope(all, { scope: "project", projectKey: "ThomasMcFarlane/t3-infinity", chatKey: "hq0:orch", threadId: "orch", environmentId: "hq0" }).map((q) => q.id),
    ["r5-anc-valid-hq0"],
    "project scope rejects contradictory nested ancestors",
  );
  assert.deepEqual(
    filterQuestionsByScope(all, { scope: "inbox" }).map((q) => q.id),
    ["r5-anc-valid-hq0"],
    "inbox scope rejects contradictory nested ancestors",
  );
  assert.deepEqual(
    filterQuestionsByScope(all, { scope: "all" }).map((q) => q.id),
    ["r5-anc-valid-hq0"],
    "all scope rejects contradictory nested ancestors",
  );
  const built = buildQuestionAttentionItems(all);
  assert.equal(built.length, 1, "sidebar aggregation rejects all contradictory nested ancestors");
  assert.equal(built[0].approvalId, "r5-anc-valid-hq0");
});

test("mo-8dwwz6 R5 #3: complete refresh returning only a question evicts stale approval badge and updates sidebar count from 2 to 1", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const projects = [
    { id: "proj-1", environmentId: "hq0", slug: "ThomasMcFarlane/t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
  ];
  const shells = [
    {
      id: "orch",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Orchestrator",
      ref: { environmentId: "hq0", threadId: "orch" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
  ];
  const questionOnly = {
    id: "r5-q-keep",
    title: "Remaining open question",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:orch",
    status: "open",
  };
  const removedApproval = {
    id: "r5-ap-gone",
    title: "Resolved approval",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:orch",
    status: "open",
    approval: {
      action: "host_ssh",
      title: "Resolved approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: buildQuestionAttentionItems([questionOnly, removedApproval]),
  });
  const harness = makePendingHarness({ shells, projects, attentionStore });
  assert.equal(attentionStore.getSnapshot()[0].state, "both", "starts with both question and approval badges");
  assert.equal(attentionStore.getSnapshot()[0].count, 2, "starts with count 2");

  let refreshCb = null;
  let approvalRemoved = false;
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions() {
          const list = approvalRemoved ? [questionOnly] : [questionOnly, removedApproval];
          Object.defineProperty(list, "__fetchMeta", {
            value: Object.freeze({ complete: true, globalComplete: true, directComplete: true, truncated: false, failedCount: 0, completedProjects: new Set(["thomasmcfarlane/t3-infinity"]) }),
            enumerable: false,
            configurable: true,
          });
          return list;
        },
        startLiveUpdates({ onRefresh }) {
          refreshCb = onRefresh;
          return () => {};
        },
      },
      attentionStore,
      context: {
        chatKey: "hq0:orch",
        threadId: "orch",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "project",
      },
      initialQuestions: [questionOnly, removedApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return t;
  };

  const beforeTree = render();
  assert.ok(findOne(beforeTree, (n) => n.props?.["aria-label"] === "1 question"), "starts with 1 question in pill");
  assert.ok(findOne(beforeTree, (n) => n.props?.["aria-label"] === "1 needs approval"), "starts with 1 approval in pill");

  approvalRemoved = true;
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 30));
  const afterTree = render();

  const snap = attentionStore.getSnapshot();
  assert.equal(snap.length, 1, "sidebar retains the single remaining question entry");
  assert.equal(snap[0].state, "needs_input", "stale approval badge evicted; state downgraded from both to needs_input");
  assert.equal(snap[0].count, 1, "sidebar count decremented from 2 to 1");
  assert.equal(snap[0].approvalId, null, "stale approvalId cleared");
  assert.equal(snap[0].questionId, "r5-q-keep", "remaining questionId preserved");

  const pending = harness.readPending();
  assert.equal(pending.length, 1);
  assert.equal(pending[0].count, 1);
  assert.equal(pending[0].kind, "widget_attention");
  assert.equal(
    pending.some((r) => r.kind === "widget_approval"),
    false,
    "sidebar pending rows no longer include widget_approval",
  );

  assert.ok(findOne(afterTree, (n) => n.props?.["aria-label"] === "1 question"), "pill still shows 1 question");
  assert.equal(
    findOne(afterTree, (n) => String(n.props?.["aria-label"] ?? "").includes("approval")),
    null,
    "pill approval counter cleared to 0",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R5 #4: sibling thread question never preserves a removed project-only badge on a worker whose pill shows zero", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const projects = [
    { id: "proj-1", environmentId: "hq0", slug: "ThomasMcFarlane/t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
  ];
  const shells = [
    {
      id: "worker-a",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker A",
      ref: { environmentId: "hq0", threadId: "worker-a" },
      source: { updatedAt: "2026-12-27T15:10:00Z" },
    },
    {
      id: "worker-b",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker B",
      ref: { environmentId: "hq0", threadId: "worker-b" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
  ];
  const removedProjectOnlyQ = {
    id: "r5-proj-only-gone",
    title: "Project-only question routed to Worker A",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
  };
  const siblingThreadQ = {
    id: "r5-sibling-q",
    title: "Sibling question on Worker B",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq0:worker-b",
    status: "open",
  };
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: buildQuestionAttentionItems([removedProjectOnlyQ, siblingThreadQ]),
  });
  const harness = makePendingHarness({ shells, projects, attentionStore });
  const initialPending = harness.readPending();
  assert.ok(initialPending.some((r) => r.threadKey === "hq0:worker-a"), "Worker A starts with routed project-only badge");
  assert.ok(initialPending.some((r) => r.threadKey === "hq0:worker-b"), "Worker B starts with its own thread badge");

  let refreshCb = null;
  let projectOnlyRemoved = false;
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestionsForThread() {
          const list = projectOnlyRemoved ? [siblingThreadQ] : [removedProjectOnlyQ, siblingThreadQ];
          Object.defineProperty(list, "__fetchMeta", {
            value: Object.freeze({
              complete: true,
              globalComplete: true,
              directComplete: true,
              truncated: false,
              failedCount: 0,
              completedProjects: new Set(["thomasmcfarlane/t3-infinity"]),
            }),
            enumerable: false,
            configurable: true,
          });
          return list;
        },
        startLiveUpdates({ onRefresh }) {
          refreshCb = onRefresh;
          return () => {};
        },
      },
      attentionStore,
      context: {
        chatKey: "hq0:worker-a",
        threadId: "worker-a",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [removedProjectOnlyQ, siblingThreadQ],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return t;
  };

  const beforeTree = render();
  assert.ok(findOne(beforeTree, (n) => n.props?.["aria-label"] === "1 question"), "Worker A pill starts with 1 routed project-only question");

  projectOnlyRemoved = true;
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 30));
  const afterTree = render();

  const afterPending = harness.readPending();
  assert.equal(
    afterPending.some((r) => r.threadKey === "hq0:worker-a"),
    false,
    "removed project-only badge on Worker A is evicted even though sibling Worker B still has a question",
  );
  assert.equal(
    afterPending.some((r) => r.threadKey === "hq0:worker-b"),
    true,
    "sibling Worker B badge remains intact",
  );
  assert.equal(
    findOne(afterTree, (n) => String(n.props?.["aria-label"] ?? "").includes("question")),
    null,
    "Worker A pill shows 0 questions in lockstep with sidebar",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R5 #5: partial refresh evicts host_context.chat_key-only question identically from pill and sidebar", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const projects = [
    { id: "proj-1", environmentId: "hq0", slug: "ThomasMcFarlane/t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
  ];
  const shells = [
    {
      id: "worker",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker",
      ref: { environmentId: "hq0", threadId: "worker" },
      source: { updatedAt: "2026-12-27T15:05:00Z" },
    },
  ];
  const hostCtxOnlyQuestion = {
    id: "r5-host-ctx-only",
    title: "Host-context chat_key only question",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
    host_context: { chat_key: "hq0:worker" },
  };
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: buildQuestionAttentionItems([hostCtxOnlyQuestion]),
  });
  const harness = makePendingHarness({ shells, projects, attentionStore });
  assert.equal(harness.readPending().length, 1, "sidebar starts with 1 pending row for host_context.chat_key question");

  let refreshCb = null;
  let partialCleared = false;
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestionsForThread() {
          if (!partialCleared) {
            const init = [hostCtxOnlyQuestion];
            Object.defineProperty(init, "__fetchMeta", {
              value: Object.freeze({ complete: true, globalComplete: true, directComplete: true, truncated: false, failedCount: 0, completedProjects: new Set() }),
              enumerable: false,
              configurable: true,
            });
            return init;
          }
          // Partial refresh: direct thread query completed cleanly with 0 items,
          // while the global query was truncated (so fetchIncomplete is true).
          const partial = [];
          Object.defineProperty(partial, "__fetchMeta", {
            value: Object.freeze({
              complete: false,
              globalComplete: false,
              directComplete: true,
              truncated: true,
              failedCount: 0,
              completedProjects: new Set(),
            }),
            enumerable: false,
            configurable: true,
          });
          return partial;
        },
        startLiveUpdates({ onRefresh }) {
          refreshCb = onRefresh;
          return () => {};
        },
      },
      attentionStore,
      context: {
        chatKey: "hq0:worker",
        threadId: "worker",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [hostCtxOnlyQuestion],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return t;
  };

  const beforeTree = render();
  assert.ok(findOne(beforeTree, (n) => n.props?.["aria-label"] === "1 question"), "pill starts with 1 host_context.chat_key question");

  partialCleared = true;
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 30));
  const afterTree = render();

  assert.equal(attentionStore.getSnapshot().length, 0, "sidebar badge cleared on partial refresh with complete direct thread query");
  assert.equal(harness.readPending().length, 0, "sidebar pending rows cleared");
  assert.equal(
    findOne(afterTree, (n) => String(n.props?.["aria-label"] ?? "").includes("question")),
    null,
    "pill also evicts host_context.chat_key-only question on partial refresh (strict parity)",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R6 #1: conflicting host_context thread keys are rejected across thread, project, inbox scopes and sidebar aggregation", () => {
  const conflictingChatAndThread = {
    id: "r6-host-conflict-1",
    title: "Conflicting host chat_key vs thread_key approval",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
    host_context: { chat_key: "hq0:worker", thread_key: "hq1:worker" },
    approval: { id: "ap-r6-1", action: "host_ssh" },
  };
  const conflictingCamelAndId = {
    id: "r6-host-conflict-2",
    title: "Conflicting host chatKey vs thread_id approval",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
    host_context: { chatKey: "hq0:worker", thread_id: "hq1:worker" },
    approval: { id: "ap-r6-2", action: "host_ssh" },
  };
  const conflictingChatAndEnv = {
    id: "r6-host-conflict-3",
    title: "Conflicting host chat_key vs environment_id approval",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
    host_context: { chat_key: "hq0:worker", environment_id: "hq1", thread_id: "worker" },
    approval: { id: "ap-r6-3", action: "host_ssh" },
  };
  const allConflicting = [conflictingChatAndThread, conflictingCamelAndId, conflictingChatAndEnv];

  assert.deepEqual(
    filterQuestionsByScope(allConflicting, {
      scope: "thread",
      chatKey: "hq0:worker",
      threadId: "worker",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
    }),
    [],
    "thread scope rejects approvals with conflicting host_context thread keys",
  );
  assert.deepEqual(
    filterQuestionsByScope(allConflicting, {
      scope: "project",
      chatKey: "hq0:orch",
      threadId: "orch",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
    }),
    [],
    "project scope rejects approvals with conflicting host_context thread keys",
  );
  assert.deepEqual(
    filterQuestionsByScope(allConflicting, { scope: "inbox" }),
    [],
    "inbox scope rejects approvals with conflicting host_context thread keys",
  );
  assert.deepEqual(
    buildQuestionAttentionItems(allConflicting),
    [],
    "sidebar aggregation drops approvals with conflicting host_context thread keys",
  );
});

test("mo-8dwwz6 R6 #2: settled remote hq1 child rolled up to local hq0 orchestrator renders in hq0 project pill while unrouted hq1 sibling stays excluded", () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const projects = [
    { id: "proj-hq0", environmentId: "hq0", slug: "ThomasMcFarlane/t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
    { id: "proj-hq1", environmentId: "hq1", slug: "ThomasMcFarlane/t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
  ];
  const hq0Orch = {
    id: "orch-hq0",
    environmentId: "hq0",
    projectId: "proj-hq0",
    title: "Orchestrator",
    ref: { environmentId: "hq0", threadId: "orch-hq0" },
    source: { updatedAt: "2026-12-28T01:00:00Z" },
  };
  const hq1SettledChild = {
    id: "child-hq1",
    environmentId: "hq1",
    projectId: "proj-hq1",
    title: "Remote Worker",
    settledOverride: "settled",
    ref: { environmentId: "hq1", threadId: "child-hq1" },
    source: {
      updatedAt: "2026-12-28T01:05:00Z",
      settledOverride: "settled",
      delegatedBy: "hq0:orch-hq0",
    },
  };
  const hq1LiveSibling = {
    id: "live-hq1",
    environmentId: "hq1",
    projectId: "proj-hq1",
    title: "Live Remote Sibling",
    ref: { environmentId: "hq1", threadId: "live-hq1" },
    source: { updatedAt: "2026-12-28T01:06:00Z" },
  };
  const remoteChildQuestion = {
    id: "r6-remote-settled-child",
    title: "Remote settled child question",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq1:child-hq1",
    status: "open",
  };
  const remoteLiveSiblingQuestion = {
    id: "r6-remote-live-sibling",
    title: "Unrouted live remote sibling question",
    project: "ThomasMcFarlane/t3-infinity",
    thread_key: "hq1:live-hq1",
    status: "open",
  };
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: buildQuestionAttentionItems([remoteChildQuestion, remoteLiveSiblingQuestion]),
  });

  const harness = makePendingHarness({
    shells: [hq0Orch, hq1SettledChild, hq1LiveSibling],
    projects,
    attentionStore,
  });
  const pending = harness.readPending();
  assert.equal(
    pending.some((r) => r.threadKey === "hq0:orch-hq0"),
    true,
    "settled remote hq1 child rolls up onto local hq0 orchestrator sidebar row",
  );
  assert.equal(
    pending.some((r) => r.threadKey === "hq1:live-hq1"),
    true,
    "live remote hq1 sibling stays on its own hq1 sidebar row",
  );

  const routedTargets = attentionStore.getRoutedTargetsForChat("hq0:orch-hq0");
  const scoped = filterQuestionsByScope([remoteChildQuestion, remoteLiveSiblingQuestion], {
    scope: "project",
    chatKey: "hq0:orch-hq0",
    threadId: "orch-hq0",
    environmentId: "hq0",
    projectKey: "ThomasMcFarlane/t3-infinity",
    routedTargets,
  });
  assert.deepEqual(
    scoped.map((q) => q.id),
    ["r6-remote-settled-child"],
    "local hq0 project scope surfaces the rolled-up hq1 child question while excluding unrouted hq1 live sibling",
  );

  const host = makeStatefulReact();
  host.reset();
  const tree = NativeBottomPill({
    React: host.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    apiClient: {
      async listIssues() { return []; },
      async listQuestionsForThread() { return [remoteChildQuestion, remoteLiveSiblingQuestion]; },
    },
    attentionStore,
    context: {
      chatKey: "hq0:orch-hq0",
      threadId: "orch-hq0",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
      scope: "project",
    },
    initialQuestions: [remoteChildQuestion, remoteLiveSiblingQuestion],
    initialIssues: [],
    disableLiveUpdates: true,
    initialExpanded: false,
  });
  host.flush();
  assert.ok(
    findOne(tree, (n) => n.props?.["aria-label"] === "1 question"),
    "local hq0 orchestrator pill renders 1 question matching its sidebar badge (never empty pill)",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R6 #3: subject-only approval (approval.subject.thread) routes only to the named worker, never a sibling worker", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const projects = [
    { id: "proj-1", environmentId: "hq0", slug: "ThomasMcFarlane/t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
  ];
  const workerA = {
    id: "worker-a",
    environmentId: "hq0",
    projectId: "proj-1",
    title: "Worker A",
    ref: { environmentId: "hq0", threadId: "worker-a" },
    source: { updatedAt: "2026-12-28T01:10:00Z" },
  };
  const workerB = {
    id: "worker-b",
    environmentId: "hq0",
    projectId: "proj-1",
    title: "Worker B",
    ref: { environmentId: "hq0", threadId: "worker-b" },
    source: { updatedAt: "2026-12-28T01:00:00Z" },
  };
  const subjectOnlyApproval = {
    id: "r6-subj-approval",
    title: "Subject-only worker B approval",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
    approval: {
      id: "ap-r6-subj",
      action: "host_ssh",
      subject: { thread: "hq0:worker-b" },
    },
  };

  const built = buildQuestionAttentionItems([subjectOnlyApproval]);
  assert.equal(built.length, 1);
  assert.equal(built[0].chatKey, "hq0:worker-b", "buildQuestionAttentionItems preserves approval.subject.thread as chatKey");
  assert.equal(built[0].state, "needs_approval");

  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: built,
  });
  const harness = makePendingHarness({ shells: [workerA, workerB], projects, attentionStore });
  const pending = harness.readPending();
  assert.equal(pending.length, 1, "only one worker receives the approval shield badge");
  assert.equal(pending[0].threadKey, "hq0:worker-b", "named worker B receives the shield badge");
  assert.equal(pending.some((r) => r.threadKey === "hq0:worker-a"), false, "sibling worker A receives no shield badge");

  // Worker A pill shows 0 approvals (parity with 0 badge).
  const hostA = makeStatefulReact();
  hostA.reset();
  const treeA = NativeBottomPill({
    React: hostA.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    apiClient: {
      async listIssues() { return []; },
      async listQuestionsForThread() { return [subjectOnlyApproval]; },
    },
    attentionStore,
    context: {
      chatKey: "hq0:worker-a",
      threadId: "worker-a",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
      scope: "thread",
    },
    initialQuestions: [subjectOnlyApproval],
    initialIssues: [],
    disableLiveUpdates: true,
    initialExpanded: false,
  });
  hostA.flush();
  assert.equal(
    findOne(treeA, (n) => String(n.props?.["aria-label"] ?? "").includes("question") || String(n.props?.["aria-label"] ?? "").includes("approval")),
    null,
    "sibling worker A pill shows 0 approvals in lockstep with sidebar",
  );
  hostA.cleanup();

  // Worker B pill shows 1 approval (parity with 1 shield badge).
  const hostB = makeStatefulReact();
  hostB.reset();
  const treeB = NativeBottomPill({
    React: hostB.React,
    jsx,
    momentoOrigin: "https://momento.dynacom.dev",
    apiClient: {
      async listIssues() { return []; },
      async listQuestionsForThread() { return [subjectOnlyApproval]; },
    },
    attentionStore,
    context: {
      chatKey: "hq0:worker-b",
      threadId: "worker-b",
      environmentId: "hq0",
      projectKey: "ThomasMcFarlane/t3-infinity",
      scope: "thread",
    },
    initialQuestions: [subjectOnlyApproval],
    initialIssues: [],
    disableLiveUpdates: true,
    initialExpanded: false,
  });
  hostB.flush();
  assert.ok(
    findOne(treeB, (n) => n.props?.["aria-label"] === "1 needs approval"),
    "named worker B pill shows 1 approval in lockstep with sidebar",
  );
  hostB.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R6 #4: partial refresh evicts thread_link-only question identically from pill and sidebar", async () => {
  clearSharedMomentoApiClients();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const projects = [
    { id: "proj-1", environmentId: "hq0", slug: "ThomasMcFarlane/t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
  ];
  const shells = [
    {
      id: "worker",
      environmentId: "hq0",
      projectId: "proj-1",
      title: "Worker",
      ref: { environmentId: "hq0", threadId: "worker" },
      source: { updatedAt: "2026-12-28T01:05:00Z" },
    },
  ];
  const threadLinkOnlyQuestion = {
    id: "r6-thread-link-only",
    title: "Thread-link only question",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
    thread_link: "t3-thread://v2/hq0/worker",
  };
  attentionStore.applyMessage("feed:momento", {
    protocol: WIDGET_PROTOCOL,
    type: "t3:widget_attention",
    mode: "replace",
    items: buildQuestionAttentionItems([threadLinkOnlyQuestion]),
  });
  const harness = makePendingHarness({ shells, projects, attentionStore });
  assert.equal(harness.readPending().length, 1, "sidebar starts with 1 pending row for thread_link-only question");

  let refreshCb = null;
  let partialCleared = false;
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const t = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestionsForThread() {
          if (!partialCleared) {
            const init = [threadLinkOnlyQuestion];
            Object.defineProperty(init, "__fetchMeta", {
              value: Object.freeze({ complete: true, globalComplete: true, directComplete: true, truncated: false, failedCount: 0, completedProjects: new Set() }),
              enumerable: false,
              configurable: true,
            });
            return init;
          }
          const partial = [];
          Object.defineProperty(partial, "__fetchMeta", {
            value: Object.freeze({
              complete: false,
              globalComplete: false,
              directComplete: true,
              truncated: true,
              failedCount: 0,
              completedProjects: new Set(),
            }),
            enumerable: false,
            configurable: true,
          });
          return partial;
        },
        startLiveUpdates({ onRefresh }) {
          refreshCb = onRefresh;
          return () => {};
        },
      },
      attentionStore,
      context: {
        chatKey: "hq0:worker",
        threadId: "worker",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [threadLinkOnlyQuestion],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return t;
  };

  const beforeTree = render();
  assert.ok(findOne(beforeTree, (n) => n.props?.["aria-label"] === "1 question"), "pill starts with 1 thread_link-only question");

  partialCleared = true;
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 30));
  const afterTree = render();

  assert.equal(attentionStore.getSnapshot().length, 0, "sidebar badge cleared on partial refresh");
  assert.equal(harness.readPending().length, 0, "sidebar pending rows cleared");
  assert.equal(
    findOne(afterTree, (n) => String(n.props?.["aria-label"] ?? "").includes("question")),
    null,
    "pill also evicts thread_link-only question on partial refresh (strict parity)",
  );
  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R6 #5: project reconciliation clearing either env-scoped or envless project question preserves the other badge (both directions)", async () => {
  const qEnv = {
    id: "r6-proj-env",
    title: "Env-scoped project question",
    project: "ThomasMcFarlane/t3-infinity",
    environment_id: "hq0",
    status: "open",
  };
  const qBare = {
    id: "r6-proj-bare",
    title: "Envless project question",
    project: "ThomasMcFarlane/t3-infinity",
    status: "open",
  };

  const runDirection = async (remainingQuestion, expectedRemainingEnv, label) => {
    clearSharedMomentoApiClients();
    const attentionStore = createWidgetAttentionStore({ storage: null });
    const projects = [
      { id: "proj-1", environmentId: "hq0", slug: "ThomasMcFarlane/t3-infinity", workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity" },
    ];
    const shells = [
      {
        id: "orch",
        environmentId: "hq0",
        projectId: "proj-1",
        title: "Orchestrator",
        ref: { environmentId: "hq0", threadId: "orch" },
        source: { updatedAt: "2026-12-28T01:05:00Z" },
      },
    ];
    attentionStore.applyMessage("feed:momento", {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: buildQuestionAttentionItems([qEnv, qBare]),
    });
    assert.equal(attentionStore.getSnapshot().length, 2, `${label}: store starts with both project entries (hq0 and null)`);

    const harness = makePendingHarness({ shells, projects, attentionStore });
    assert.equal(harness.readPending().length, 1, `${label}: sidebar starts badged`);

    let refreshCb = null;
    let clearedOne = false;
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const t = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: {
          async listIssues() { return []; },
          async listQuestions() {
            const list = clearedOne ? [remainingQuestion] : [qEnv, qBare];
            Object.defineProperty(list, "__fetchMeta", {
              value: Object.freeze({
                complete: true,
                globalComplete: true,
                directComplete: true,
                truncated: false,
                failedCount: 0,
                completedProjects: new Set(["thomasmcfarlane/t3-infinity"]),
              }),
              enumerable: false,
              configurable: true,
            });
            return list;
          },
          async listQuestionsForThread() {
            return this.listQuestions();
          },
          startLiveUpdates({ onRefresh }) {
            refreshCb = onRefresh;
            return () => {};
          },
        },
        attentionStore,
        context: {
          chatKey: "hq0:orch",
          threadId: "orch",
          environmentId: "hq0",
          projectKey: "ThomasMcFarlane/t3-infinity",
          scope: "project",
        },
        initialQuestions: [qEnv, qBare],
        initialIssues: [],
        disableLiveUpdates: false,
        initialExpanded: false,
      });
      host.flush();
      return t;
    };

    const beforeTree = render();
    assert.ok(findOne(beforeTree, (n) => n.props?.["aria-label"] === "2 questions"), `${label}: pill starts with 2 questions`);

    clearedOne = true;
    refreshCb?.();
    await new Promise((r) => setTimeout(r, 30));
    const afterTree = render();

    const snap = attentionStore.getSnapshot();
    assert.equal(snap.length, 1, `${label}: exactly 1 project attention entry survives reconciliation`);
    assert.equal(snap[0].environmentId ?? null, expectedRemainingEnv, `${label}: surviving entry has expected environmentId`);
    const afterPending = harness.readPending();
    assert.equal(afterPending.length, 1, `${label}: sidebar badge stays lit for surviving project question`);
    assert.equal(afterPending[0].count, 1, `${label}: sidebar badge count updates to 1`);
    assert.ok(
      findOne(afterTree, (n) => n.props?.["aria-label"] === "1 question"),
      `${label}: pill shows 1 surviving question in lockstep with sidebar`,
    );
    host.cleanup();
    harness.dispose();
  };

  // Direction A: clear env-scoped (hq0), keep envless (null).
  await runDirection(qBare, null, "clear env-scoped -> keep envless");
  // Direction B: clear envless (null), keep env-scoped (hq0).
  await runDirection(qEnv, "hq0", "clear envless -> keep env-scoped");
});

test("mo-8dwwz6 R7 #1: settled remote child approval rolled up onto local orchestrator stays in parity across repeated refreshes and clears cleanly", async () => {
  clearSharedMomentoApiClients();
  const projects = [
    {
      id: "proj-t3-hq0",
      environmentId: "hq0",
      title: "t3-infinity",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
      repositoryIdentity: { owner: "ThomasMcFarlane", name: "t3-infinity" },
    },
    {
      id: "proj-t3-hq1",
      environmentId: "hq1",
      title: "t3-infinity",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
      repositoryIdentity: { owner: "ThomasMcFarlane", name: "t3-infinity" },
    },
  ];
  const shells = [
    {
      id: "orch-hq0",
      environmentId: "hq0",
      projectId: "proj-t3-hq0",
      title: "Orchestrator",
      archivedAt: null,
      settledAt: null,
    },
    {
      id: "child-hq1",
      environmentId: "hq1",
      projectId: "proj-t3-hq1",
      title: "Remote Worker",
      archivedAt: null,
      settledOverride: "settled",
      delegatedBy: "hq0:orch-hq0",
    },
  ];

  // Test both with project set and with project: null (pure approval thread rollup).
  for (const projectValue of ["ThomasMcFarlane/t3-infinity", null]) {
    const label = projectValue ? "with project" : "project=null";
    const attentionStore = createWidgetAttentionStore();
    const approvalQuestion = {
      id: "q-r7-remote-approval",
      kind: "approval",
      status: "open",
      project: projectValue,
      title: "Approve remote child deploy",
      prompt: "Proceed with rollout?",
      thread_key: "hq1:child-hq1",
      approval: {
        id: "ap-r7-1",
        status: "pending",
        subject: { thread: "hq1:child-hq1" },
      },
      options: [{ id: "yes", label: "Approve" }],
    };

    attentionStore.applyMessage("momento-dock", {
      protocol: "t3.widget.v1",
      type: "t3:widget_attention",
      mode: "replace",
      items: [
        {
          chatKey: "hq1:child-hq1",
          threadId: "child-hq1",
          environmentId: "hq1",
          project: projectValue,
          state: "needs_input",
          count: 1,
          label: approvalQuestion.title,
        },
      ],
    });

    const harness = makePendingHarness({ shells, projects, attentionStore });
    const initialPending = harness.readPending();
    assert.equal(initialPending.length, 1, `${label}: sidebar rolls up settled remote child onto local orchestrator`);
    assert.equal(initialPending[0].ref.environmentId, "hq0", `${label}: rolled up to local hq0`);
    assert.equal(initialPending[0].ref.threadId, "orch-hq0", `${label}: rolled up to orch-hq0`);
    const routed = attentionStore.getRoutedTargetsForChat("hq0:orch-hq0");
    assert.equal(routed.length, 1, `${label}: routed target recorded for hq0:orch-hq0`);
    assert.equal(routed[0].chatKey, "hq1:child-hq1", `${label}: routed target preserves scoped chatKey`);

    let openQuestions = [approvalQuestion];
    let refreshCb = null;
    const queriedThreadKeys = [];
    const host = makeStatefulReact();
    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: {
          async listIssues() { return []; },
          async listQuestions() {
            const list = [...openQuestions];
            Object.defineProperty(list, "__fetchMeta", {
              value: Object.freeze({
                complete: true,
                globalComplete: true,
                directComplete: true,
                truncated: false,
                failedCount: 0,
                completedProjects: new Set(["thomasmcfarlane/t3-infinity"]),
              }),
              enumerable: false,
              configurable: true,
            });
            return list;
          },
          async listQuestionsForThread({ chatKey, threadId, routedTargets = [] }) {
            queriedThreadKeys.push({ chatKey, threadId, routedCount: routedTargets.length });
            return this.listQuestions();
          },
          startLiveUpdates({ onRefresh }) {
            refreshCb = onRefresh;
            return () => {};
          },
        },
        attentionStore,
        context: {
          chatKey: "hq0:orch-hq0",
          threadId: "orch-hq0",
          environmentId: "hq0",
          projectKey: "ThomasMcFarlane/t3-infinity",
          scope: "thread",
        },
        initialQuestions: [approvalQuestion],
        initialIssues: [],
        disableLiveUpdates: false,
        initialExpanded: false,
      });
      host.flush();
      return tree;
    };

    // Initial render + two repeated open refreshes: pill and sidebar stay in parity.
    const t0 = render();
    assert.ok(findOne(t0, (n) => n.props?.["aria-label"] === "1 needs approval"), `${label}: initial pill shows 1 approval`);
    assert.equal(harness.readPending().length, 1, `${label}: initial sidebar shows 1`);

    for (let i = 1; i <= 2; i += 1) {
      refreshCb?.();
      await new Promise((r) => setTimeout(r, 25));
      const tRefresh = render();
      assert.ok(findOne(tRefresh, (n) => n.props?.["aria-label"] === "1 needs approval"), `${label}: refresh #${i} pill still shows 1 approval`);
      assert.equal(harness.readPending().length, 1, `${label}: refresh #${i} sidebar still shows 1`);
    }
    assert.ok(queriedThreadKeys.some((q) => q.routedCount === 1), `${label}: listQuestionsForThread received routedTargets`);

    // Refresh #3: approval is settled/closed -> BOTH pill and sidebar clear to 0 (no orphaned badge).
    openQuestions = [];
    refreshCb?.();
    await new Promise((r) => setTimeout(r, 30));
    const tCleared = render();
    assert.equal(
      findOne(tCleared, (n) => String(n.props?.["aria-label"] ?? "").includes("needs approval")),
      null,
      `${label}: pill clears after approval settles`,
    );
    assert.equal(attentionStore.getSnapshot().length, 0, `${label}: attentionStore evicts settled remote child entry`);
    assert.equal(harness.readPending().length, 0, `${label}: sidebar badge clears with zero orphan`);

    host.cleanup();
    harness.dispose();
  }
});

test("mo-8dwwz6 R7 #2: mixed-key cancellation evicts both pill item and sidebar attention entry while sparing foreign env", async () => {
  clearSharedMomentoApiClients();
  const projects = [
    {
      id: "proj-t3-hq0",
      environmentId: "hq0",
      title: "t3-infinity",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
      repositoryIdentity: { owner: "ThomasMcFarlane", name: "t3-infinity" },
    },
    {
      id: "proj-t3-hq1",
      environmentId: "hq1",
      title: "t3-infinity",
      workspaceRoot: "/home/Storage/Projects/repositories/ThomasMcFarlane/t3-infinity",
      repositoryIdentity: { owner: "ThomasMcFarlane", name: "t3-infinity" },
    },
  ];
  const shells = [
    { id: "worker-mix", environmentId: "hq0", projectId: "proj-t3-hq0", title: "Worker hq0", archivedAt: null, settledAt: null },
    { id: "worker-mix", environmentId: "hq1", projectId: "proj-t3-hq1", title: "Worker hq1", archivedAt: null, settledAt: null },
  ];

  // Store holds bare key (no chatKey/env) for local worker plus scoped foreign hq1 worker.
  const attentionStore = createWidgetAttentionStore();
  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        threadId: "worker-mix",
        project: "ThomasMcFarlane/t3-infinity",
        state: "needs_input",
        count: 1,
        label: "Local worker question",
      },
      {
        chatKey: "hq1:worker-mix",
        threadId: "worker-mix",
        environmentId: "hq1",
        project: "ThomasMcFarlane/t3-infinity",
        state: "needs_input",
        count: 1,
        label: "Foreign worker question",
      },
    ],
  });

  const qLocal = {
    id: "q-mix-hq0",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    title: "Local worker question",
    chat_key: "hq0:worker-mix",
    options: [{ id: "ok", label: "OK" }],
  };

  let openQuestions = [qLocal];
  let refreshCb = null;
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        async listIssues() { return []; },
        async listQuestions() {
          const list = [...openQuestions];
          Object.defineProperty(list, "__fetchMeta", {
            value: Object.freeze({
              complete: true,
              globalComplete: false,
              directComplete: true,
              truncated: false,
              failedCount: 0,
              completedProjects: new Set(),
            }),
            enumerable: false,
            configurable: true,
          });
          return list;
        },
        async listQuestionsForThread() {
          return this.listQuestions();
        },
        startLiveUpdates({ onRefresh }) {
          refreshCb = onRefresh;
          return () => {};
        },
      },
      attentionStore,
      context: {
        chatKey: "hq0:worker-mix",
        threadId: "worker-mix",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [qLocal],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  const t0 = render();
  assert.ok(findOne(t0, (n) => n.props?.["aria-label"] === "1 question"), "pill starts with 1 question");

  // Cancel qLocal via refresh on scoped hq0:worker-mix -> must evict bare threadId:"worker-mix" entry
  // from attentionStore while sparing foreign hq1:worker-mix.
  openQuestions = [];
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 30));
  const t1 = render();
  assert.equal(
    findOne(t1, (n) => String(n.props?.["aria-label"] ?? "").includes("question")),
    null,
    "pill clears cancelled mixed-key question",
  );
  const snap = attentionStore.getSnapshot();
  assert.equal(snap.length, 1, "only foreign hq1:worker-mix entry remains in attentionStore");
  assert.equal(snap[0].chatKey, "hq1:worker-mix", "foreign hq1 entry is preserved");
  assert.equal(snap[0].environmentId, "hq1");

  const harness = makePendingHarness({ shells, projects, attentionStore });
  const pending = harness.readPending();
  assert.equal(pending.length, 1, "sidebar shows only foreign hq1 worker badge");
  assert.equal(pending[0].ref.environmentId, "hq1", "local hq0 worker has no orphaned sidebar badge");

  host.cleanup();
  harness.dispose();
});

test("mo-8dwwz6 R8 #1: unscoped project question in routedTargets never leaks unrelated foreign-environment approval in project or thread scope", () => {
  const unscopedProjectQuestion = {
    id: "q-unscoped-proj",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    title: "Unscoped project question",
    options: [{ id: "yes", label: "Yes" }],
  };
  const foreignProjectApproval = {
    id: "appr-foreign-hq1",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    environment_id: "hq1",
    title: "Foreign hq1 approval",
    approval: {
      kind: "resource_raise",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };
  const localProjectApproval = {
    id: "appr-local-hq0",
    status: "open",
    project: "ThomasMcFarlane/t3-infinity",
    environment_id: "hq0",
    title: "Local hq0 approval",
    approval: {
      kind: "resource_raise",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };
  const routedTargets = [
    {
      project: "ThomasMcFarlane/t3-infinity",
      chatKey: null,
      threadId: null,
      environmentId: null,
    },
  ];

  // Project scope on hq0: must include unscoped question + local approval, reject foreign hq1 approval.
  const projectFiltered = filterQuestionsByScope(
    [unscopedProjectQuestion, foreignProjectApproval, localProjectApproval],
    {
      scope: "project",
      projectKey: "ThomasMcFarlane/t3-infinity",
      chatKey: "hq0:proj-orch",
      threadId: "proj-orch",
      environmentId: "hq0",
      routedProjects: ["ThomasMcFarlane/t3-infinity"],
      routedTargets,
    },
  );
  assert.deepEqual(
    projectFiltered.map((q) => q.id),
    ["q-unscoped-proj", "appr-local-hq0"],
    "project scope must reject unrelated foreign-environment approval even when an unscoped project question is routed",
  );

  // Thread scope on hq0: same fail-closed isolation.
  const threadFiltered = filterQuestionsByScope(
    [unscopedProjectQuestion, foreignProjectApproval, localProjectApproval],
    {
      scope: "thread",
      projectKey: "ThomasMcFarlane/t3-infinity",
      chatKey: "hq0:local-worker",
      threadId: "local-worker",
      environmentId: "hq0",
      routedProjects: ["ThomasMcFarlane/t3-infinity"],
      routedTargets,
    },
  );
  assert.deepEqual(
    threadFiltered.map((q) => q.id),
    ["q-unscoped-proj", "appr-local-hq0"],
    "thread scope must reject unrelated foreign-environment approval even when an unscoped project question is routed",
  );
});

test("mo-8dwwz6 R8 #2: projectless remote child approval is cleared after complete empty child queries even when global response is truncated", async () => {
  const remoteChildApproval = {
    id: "appr-remote-child-projectless",
    status: "open",
    project: null,
    title: "Approve remote child command",
    chat_key: "hq1:remote-child-1",
    thread_key: "remote-child-1",
    environment_id: "hq1",
    approval: {
      kind: "tool_approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };

  const attentionStore = createWidgetAttentionStore();
  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        chatKey: "hq1:remote-child-1",
        threadId: "remote-child-1",
        environmentId: "hq1",
        project: null,
        state: "needs_approval",
        count: 1,
        label: "Approve remote child command",
      },
    ],
  });
  attentionStore.setRoutedTargets(new Map([
    [
      "hq0:parent-1",
      [
        {
          project: null,
          chatKey: "hq1:remote-child-1",
          threadId: "remote-child-1",
          environmentId: "hq1",
        },
      ],
    ],
  ]));

  // Build a truncated 100-item global page (unrelated items) while direct child queries return [].
  const truncatedGlobalPage = Array.from({ length: 100 }, (_, i) => ({
    id: `q-other-${i}`,
    status: "open",
    project: "other/repo",
    chat_key: `hq2:other-${i}`,
    title: `Other ${i}`,
  }));

  const queriedThreadKeys = [];
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({
      token: "tok-r8-2",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }),
    fetchImpl: async (url) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === "/api/v1/questions") {
        const tk = parsed.searchParams.get("thread_key");
        if (tk) {
          queriedThreadKeys.push(tk);
          return new Response(JSON.stringify({ questions: [] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ items: truncatedGlobalPage, questions: truncatedGlobalPage, has_more: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response(JSON.stringify({ issues: [] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    },
  });

  // Verify listQuestionsForThread exposes completedThreadKeys for the remote child even though global is truncated.
  const directCheck = await client.listQuestionsForThread({
    status: "open",
    project: null,
    chatKey: "hq0:parent-1",
    threadId: "parent-1",
    environmentId: "hq0",
    routedTargets: attentionStore.getRoutedTargetsForChat("hq0:parent-1"),
  });
  assert.equal(directCheck.__fetchMeta.globalComplete, false, "global query is truncated");
  assert.equal(directCheck.__fetchMeta.truncated, true, "merged fetch is marked truncated");
  assert.equal(directCheck.__fetchMeta.directComplete, true, "all direct child queries completed cleanly");
  assert.ok(
    directCheck.__fetchMeta.completedThreadKeys.has("hq1:remote-child-1"),
    "completedThreadKeys includes remote child scoped chatKey",
  );

  let refreshCb = null;
  const host = makeStatefulReact();
  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: {
        listIssues: async () => [],
        listQuestions: client.listQuestions,
        listQuestionsForThread: client.listQuestionsForThread,
        startLiveUpdates({ onRefresh }) {
          refreshCb = onRefresh;
          return () => {};
        },
      },
      attentionStore,
      context: {
        chatKey: "hq0:parent-1",
        threadId: "parent-1",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [remoteChildApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  const t0 = render();
  assert.ok(
    findOne(t0, (n) => n.props?.["aria-label"] === "1 needs approval"),
    "pill starts with cached projectless remote child approval",
  );

  // Trigger live refresh: child queries return complete empty [], global returns truncated 100 items.
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const t1 = render();
  assert.equal(
    findOne(t1, (n) => String(n.props?.["aria-label"] ?? "").includes("approval")),
    null,
    "cancelled projectless remote child approval must be cleared after complete empty child queries despite truncated global page",
  );
  assert.equal(
    attentionStore.getSnapshot().length,
    0,
    "sidebar attention entry for cancelled projectless remote child approval must also be reconciled out",
  );
  assert.ok(queriedThreadKeys.includes("hq1:remote-child-1"), "remote child chatKey was directly queried");

  host.cleanup();
});

test("mo-8dwwz6 R8 #3: composer-widget-slot binds window.requestAnimationFrame/cancelAnimationFrame for all ResizeObserver callbacks", async () => {
  const fs = await import("node:fs");
  const path = await import("node:path");
  const slotSrc = fs.readFileSync(
    path.resolve(path.dirname(new URL(import.meta.url).pathname), "../src/composer-widget-slot.mjs"),
    "utf8",
  );
  assert.equal(
    slotSrc.includes("const raf = win?.requestAnimationFrame ?? globalThis.requestAnimationFrame;"),
    false,
    "ResizeObserver scheduleMeasure must bind win.requestAnimationFrame so Firefox never throws Window interface TypeError",
  );
  assert.equal(
    slotSrc.includes("const caf = win?.cancelAnimationFrame ?? globalThis.cancelAnimationFrame;"),
    false,
    "ResizeObserver cleanup must bind win.cancelAnimationFrame",
  );
});

test("mo-8dwwz6 R9: empty bare thread query never evicts still-open env-scoped projectless approval when global and scoped queries are truncated", async () => {
  const host = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  const openScopedApproval = {
    id: "q-r9-truncated-scoped",
    title: "Still-open scoped approval",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: {
      action: "deploy",
      title: "Still-open scoped approval",
      subject: { thread_key: "hq0:parent-trunc-1" },
    },
    project: null,
    environment_id: "hq0",
    chat_key: "hq0:parent-trunc-1",
    thread_key: "hq0:parent-trunc-1",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };

  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        chatKey: "hq0:parent-trunc-1",
        environmentId: "hq0",
        threadId: "parent-trunc-1",
        rawThreadId: "parent-trunc-1",
        project: null,
        state: "needs_approval",
        count: 1,
        label: "Still-open scoped approval",
      },
    ],
  });
  assert.equal(attentionStore.getSnapshot().length, 1, "sidebar starts with open env-scoped approval");

  const makeTruncatedPage = (prefix) => {
    const page = Array.from({ length: 100 }, (_, idx) => ({
      id: `${prefix}-${idx}`,
      title: `Other ${idx}`,
      status: "open",
      type: "question",
      project: "OtherOrg/other-repo",
      chat_key: `hq9:other-${idx}`,
    }));
    Object.defineProperty(page, "__fetchMeta", {
      value: Object.freeze({ truncated: true, complete: false }),
      enumerable: false,
      configurable: true,
    });
    return page;
  };

  let refreshCb = null;
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestions({ threadKey } = {}) {
      if (threadKey === "parent-trunc-1") {
        // Bare thread-ID query returns complete empty [].
        const empty = [];
        Object.defineProperty(empty, "__fetchMeta", {
          value: Object.freeze({ truncated: false, complete: true }),
          enumerable: false,
          configurable: true,
        });
        return empty;
      }
      // Both global and scoped ("hq0:parent-trunc-1") queries are truncated.
      return makeTruncatedPage(threadKey ? "scoped" : "global");
    },
    async listQuestionsForThread({ chatKey, threadId }) {
      const merged = [];
      Object.defineProperty(merged, "__fetchMeta", {
        value: Object.freeze({
          complete: false,
          globalComplete: false,
          directComplete: false,
          truncated: true,
          completedProjects: new Set(),
          completedThreadKeys: new Set([threadId]),
          failedCount: 0,
        }),
        enumerable: false,
        configurable: true,
      });
      return merged;
    },
    startLiveUpdates({ onRefresh }) {
      refreshCb = onRefresh;
      return () => {};
    },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:parent-trunc-1",
        threadId: "parent-trunc-1",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [openScopedApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  const t0 = render();
  assert.ok(
    findOne(t0, (n) => n.props?.["aria-label"] === "1 needs approval"),
    "pill starts with open env-scoped projectless approval",
  );

  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const t1 = render();
  assert.ok(
    findOne(t1, (n) => n.props?.["aria-label"] === "1 needs approval"),
    "still-open env-scoped approval must be retained in pill when scoped and global queries are truncated",
  );
  assert.equal(
    attentionStore.getSnapshot().length,
    1,
    "sidebar attention entry for still-open env-scoped approval must also be retained",
  );

  host.cleanup();
});

test("mo-8dwwz6 R10 #1: bare-thread projectless approval resolved to env-scoped chatKey clears BOTH pill and sidebar on empty bare query + truncated scoped query", async () => {
  const host = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({
    storage: null,
    resolveThreadId: (id) => (id === "parent-r10-1" ? "hq0:parent-r10-1" : null),
  });
  const bareApproval = {
    id: "q-r10-bare-empty",
    title: "Bare projectless approval",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: {
      action: "deploy",
      title: "Bare projectless approval",
    },
    project: null,
    thread_key: "parent-r10-1",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };

  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        threadId: "parent-r10-1",
        project: null,
        state: "needs_approval",
        count: 1,
        label: "Bare projectless approval",
      },
    ],
  });
  assert.equal(attentionStore.getSnapshot().length, 1, "sidebar starts with bare-originated approval");
  assert.equal(attentionStore.getSnapshot()[0].chatKey, "hq0:parent-r10-1", "sidebar resolved bare threadId to scoped chatKey");
  assert.equal(attentionStore.getSnapshot()[0].sourceThreadKey, "parent-r10-1", "sidebar preserved original bare sourceThreadKey");

  let refreshCb = null;
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestionsForThread({ threadId }) {
      // Bare query ("parent-r10-1") completed empty; scoped ("hq0:parent-r10-1") and global truncated.
      const merged = [];
      Object.defineProperty(merged, "__fetchMeta", {
        value: Object.freeze({
          complete: false,
          globalComplete: false,
          directComplete: false,
          truncated: true,
          completedProjects: new Set(),
          completedThreadKeys: new Set([threadId]),
          failedCount: 0,
        }),
        enumerable: false,
        configurable: true,
      });
      return merged;
    },
    startLiveUpdates({ onRefresh }) {
      refreshCb = onRefresh;
      return () => {};
    },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:parent-r10-1",
        threadId: "parent-r10-1",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [bareApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  const t0 = render();
  assert.ok(
    findOne(t0, (n) => n.props?.["aria-label"] === "1 needs approval"),
    "pill starts with bare-thread projectless approval",
  );

  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const t1 = render();
  assert.equal(
    findOne(t1, (n) => String(n.props?.["aria-label"] ?? "").includes("approval")),
    null,
    "pill must clear bare-thread projectless approval when bare query completed empty",
  );
  assert.equal(
    attentionStore.getSnapshot().length,
    0,
    "sidebar must also clear bare-thread projectless approval when bare query completed empty",
  );

  host.cleanup();
});

test("mo-8dwwz6 R10 #2: bare-thread projectless approval resolved to env-scoped chatKey retains BOTH pill and sidebar on truncated bare query + empty scoped query", async () => {
  const host = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({
    storage: null,
    resolveThreadId: (id) => (id === "parent-r10-2" ? "hq0:parent-r10-2" : null),
  });
  const bareApproval = {
    id: "q-r10-bare-truncated",
    title: "Bare projectless approval still open",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: {
      action: "deploy",
      title: "Bare projectless approval still open",
    },
    project: null,
    thread_key: "parent-r10-2",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };

  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        threadId: "parent-r10-2",
        project: null,
        state: "needs_approval",
        count: 1,
        label: "Bare projectless approval still open",
      },
    ],
  });
  assert.equal(attentionStore.getSnapshot().length, 1, "sidebar starts with bare-originated approval");
  assert.equal(attentionStore.getSnapshot()[0].chatKey, "hq0:parent-r10-2", "sidebar resolved bare threadId to scoped chatKey");
  assert.equal(attentionStore.getSnapshot()[0].sourceThreadKey, "parent-r10-2", "sidebar preserved original bare sourceThreadKey");

  let refreshCb = null;
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestionsForThread({ chatKey }) {
      // Scoped query ("hq0:parent-r10-2") completed empty; bare ("parent-r10-2") and global truncated.
      const merged = [];
      Object.defineProperty(merged, "__fetchMeta", {
        value: Object.freeze({
          complete: false,
          globalComplete: false,
          directComplete: false,
          truncated: true,
          completedProjects: new Set(),
          completedThreadKeys: new Set([chatKey]),
          failedCount: 0,
        }),
        enumerable: false,
        configurable: true,
      });
      return merged;
    },
    startLiveUpdates({ onRefresh }) {
      refreshCb = onRefresh;
      return () => {};
    },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:parent-r10-2",
        threadId: "parent-r10-2",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [bareApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  const t0 = render();
  assert.ok(
    findOne(t0, (n) => n.props?.["aria-label"] === "1 needs approval"),
    "pill starts with bare-thread projectless approval",
  );

  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const t1 = render();
  assert.ok(
    findOne(t1, (n) => n.props?.["aria-label"] === "1 needs approval"),
    "pill must retain bare-thread projectless approval when bare query is truncated even if scoped query is empty",
  );
  assert.equal(
    attentionStore.getSnapshot().length,
    1,
    "sidebar must also retain bare-thread projectless approval when bare query is truncated even if scoped query is empty",
  );

  host.cleanup();
});

test("mo-8dwwz6 R11 #1a: replacement approval (scoped -> bare) updates sourceThreadKey and clears BOTH pill and sidebar on empty bare query + truncated scoped query", async () => {
  const host = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({
    storage: null,
    resolveThreadId: (id) => (id === "parent-r11-s2b" ? "hq0:parent-r11-s2b" : null),
  });
  const scopedApproval = {
    id: "q-r11-scoped-old",
    title: "Old scoped approval",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: { action: "deploy", title: "Old scoped approval" },
    project: null,
    thread_key: "hq0:parent-r11-s2b",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };
  const bareReplacement = {
    id: "q-r11-bare-new",
    title: "New bare approval",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: { action: "deploy", title: "New bare approval" },
    project: null,
    thread_key: "parent-r11-s2b",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };

  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "patch",
    items: [
      {
        chatKey: "hq0:parent-r11-s2b",
        project: null,
        approvalId: "q-r11-scoped-old",
        questionId: "q-r11-scoped-old",
        itemId: "q-r11-scoped-old",
        itemKind: "approval",
        state: "needs_approval",
        count: 1,
        label: "Old scoped approval",
      },
    ],
  });
  assert.equal(attentionStore.getSnapshot()[0].sourceThreadKey, null);

  let phase = 0;
  let refreshCb = null;
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestionsForThread({ threadId }) {
      if (phase === 0) {
        const merged = [scopedApproval];
        Object.defineProperty(merged, "__fetchMeta", {
          value: Object.freeze({
            complete: true,
            globalComplete: true,
            directComplete: true,
            truncated: false,
            completedProjects: new Set(),
            completedThreadKeys: new Set(["hq0:parent-r11-s2b", threadId]),
            failedCount: 0,
          }),
          enumerable: false,
          configurable: true,
        });
        return merged;
      }
      if (phase === 1) {
        // First refresh replaces the old scoped approval with a bare approval.
        const merged = [bareReplacement];
        Object.defineProperty(merged, "__fetchMeta", {
          value: Object.freeze({
            complete: true,
            globalComplete: true,
            directComplete: true,
            truncated: false,
            completedProjects: new Set(),
            completedThreadKeys: new Set(["hq0:parent-r11-s2b", threadId]),
            failedCount: 0,
          }),
          enumerable: false,
          configurable: true,
        });
        return merged;
      }
      // Second refresh: bare query completed empty, scoped & global truncated.
      const merged = [];
      Object.defineProperty(merged, "__fetchMeta", {
        value: Object.freeze({
          complete: false,
          globalComplete: false,
          directComplete: false,
          truncated: true,
          completedProjects: new Set(),
          completedThreadKeys: new Set([threadId]),
          failedCount: 0,
        }),
        enumerable: false,
        configurable: true,
      });
      return merged;
    },
    startLiveUpdates({ onRefresh }) {
      refreshCb = onRefresh;
      return () => {};
    },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:parent-r11-s2b",
        threadId: "parent-r11-s2b",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [scopedApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  render();
  // Step 1: replace scoped -> bare
  phase = 1;
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const t1 = render();
  assert.ok(findOne(t1, (n) => n.props?.["aria-label"] === "1 needs approval"), "pill has replacement bare approval");
  assert.equal(attentionStore.getSnapshot()[0].sourceThreadKey, "parent-r11-s2b", "sidebar replaced sourceThreadKey with bare key");
  assert.deepEqual(attentionStore.getSnapshot()[0].itemSourceThreadKeys, { "q-r11-bare-new": "parent-r11-s2b" });

  // Step 2: empty bare + truncated scoped must clear BOTH pill and sidebar
  phase = 2;
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const t2 = render();
  assert.equal(findOne(t2, (n) => String(n.props?.["aria-label"] ?? "").includes("approval")), null, "pill cleared replacement bare approval");
  assert.equal(attentionStore.getSnapshot().length, 0, "sidebar cleared replacement bare approval");

  host.cleanup();
});

test("mo-8dwwz6 R11 #1b: replacement approval (bare -> scoped) drops bare sourceThreadKey and retains BOTH pill and sidebar on empty bare query + truncated scoped query", async () => {
  const host = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({
    storage: null,
    resolveThreadId: (id) => (id === "parent-r11-b2s" ? "hq0:parent-r11-b2s" : null),
  });
  const bareApproval = {
    id: "q-r11-bare-old",
    title: "Old bare approval",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: { action: "deploy", title: "Old bare approval" },
    project: null,
    thread_key: "parent-r11-b2s",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };
  const scopedReplacement = {
    id: "q-r11-scoped-new",
    title: "New scoped approval",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: { action: "deploy", title: "New scoped approval" },
    project: null,
    thread_key: "hq0:parent-r11-b2s",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };

  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "patch",
    items: [
      {
        threadId: "parent-r11-b2s",
        project: null,
        approvalId: "q-r11-bare-old",
        questionId: "q-r11-bare-old",
        itemId: "q-r11-bare-old",
        itemKind: "approval",
        state: "needs_approval",
        count: 1,
        label: "Old bare approval",
      },
    ],
  });
  assert.equal(attentionStore.getSnapshot()[0].sourceThreadKey, "parent-r11-b2s");

  let phase = 0;
  let refreshCb = null;
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestionsForThread({ threadId }) {
      if (phase === 0) {
        const merged = [bareApproval];
        Object.defineProperty(merged, "__fetchMeta", {
          value: Object.freeze({
            complete: true,
            globalComplete: true,
            directComplete: true,
            truncated: false,
            completedProjects: new Set(),
            completedThreadKeys: new Set(["hq0:parent-r11-b2s", threadId]),
            failedCount: 0,
          }),
          enumerable: false,
          configurable: true,
        });
        return merged;
      }
      if (phase === 1) {
        // First refresh replaces the old bare approval with an env-scoped approval.
        const merged = [scopedReplacement];
        Object.defineProperty(merged, "__fetchMeta", {
          value: Object.freeze({
            complete: true,
            globalComplete: true,
            directComplete: true,
            truncated: false,
            completedProjects: new Set(),
            completedThreadKeys: new Set(["hq0:parent-r11-b2s", threadId]),
            failedCount: 0,
          }),
          enumerable: false,
          configurable: true,
        });
        return merged;
      }
      // Second refresh: bare query completed empty, scoped & global truncated.
      const merged = [];
      Object.defineProperty(merged, "__fetchMeta", {
        value: Object.freeze({
          complete: false,
          globalComplete: false,
          directComplete: false,
          truncated: true,
          completedProjects: new Set(),
          completedThreadKeys: new Set([threadId]),
          failedCount: 0,
        }),
        enumerable: false,
        configurable: true,
      });
      return merged;
    },
    startLiveUpdates({ onRefresh }) {
      refreshCb = onRefresh;
      return () => {};
    },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:parent-r11-b2s",
        threadId: "parent-r11-b2s",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [bareApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  render();
  // Step 1: replace bare -> scoped
  phase = 1;
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const t1 = render();
  assert.ok(findOne(t1, (n) => n.props?.["aria-label"] === "1 needs approval"), "pill has replacement scoped approval");
  assert.equal(attentionStore.getSnapshot()[0].sourceThreadKey, null, "sidebar dropped bare sourceThreadKey on scoped replacement");
  assert.deepEqual(attentionStore.getSnapshot()[0].itemSourceThreadKeys, { "q-r11-scoped-new": null });

  // Step 2: empty bare + truncated scoped must retain BOTH pill and sidebar
  phase = 2;
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const t2 = render();
  assert.ok(findOne(t2, (n) => n.props?.["aria-label"] === "1 needs approval"), "pill retained replacement scoped approval");
  assert.equal(attentionStore.getSnapshot().length, 1, "sidebar retained replacement scoped approval");
  assert.equal(attentionStore.getSnapshot()[0].count, 1);

  host.cleanup();
});

test("mo-8dwwz6 R11 #2a: mixed bare + scoped approvals on same thread retain BOTH pill=1 and sidebar=1 on empty bare + truncated scoped", async () => {
  const host = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({
    storage: null,
    resolveThreadId: (id) => (id === "parent-r11-mix-a" ? "hq0:parent-r11-mix-a" : null),
  });
  const bareApproval = {
    id: "q-r11-mix-a-bare",
    title: "Bare approval",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: { action: "deploy", title: "Bare approval" },
    project: null,
    thread_key: "parent-r11-mix-a",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };
  const scopedApproval = {
    id: "q-r11-mix-a-scoped",
    title: "Scoped approval",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: { action: "deploy", title: "Scoped approval" },
    project: null,
    thread_key: "hq0:parent-r11-mix-a",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };

  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        threadId: "parent-r11-mix-a",
        project: null,
        approvalId: "q-r11-mix-a-bare",
        questionId: "q-r11-mix-a-bare",
        itemId: "q-r11-mix-a-bare",
        itemKind: "approval",
        state: "needs_approval",
        count: 1,
        label: "Bare approval",
      },
      {
        chatKey: "hq0:parent-r11-mix-a",
        project: null,
        approvalId: "q-r11-mix-a-scoped",
        questionId: "q-r11-mix-a-scoped",
        itemId: "q-r11-mix-a-scoped",
        itemKind: "approval",
        state: "needs_approval",
        count: 1,
        label: "Scoped approval",
      },
    ],
  });
  assert.equal(attentionStore.getSnapshot()[0].count, 2);
  assert.equal(attentionStore.getSnapshot()[0].sourceThreadKey, null);
  assert.deepEqual(attentionStore.getSnapshot()[0].itemSourceThreadKeys, {
    "q-r11-mix-a-bare": "parent-r11-mix-a",
    "q-r11-mix-a-scoped": null,
  });

  let refreshCb = null;
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestionsForThread({ threadId }) {
      // Bare completed empty; scoped and global truncated.
      const merged = [];
      Object.defineProperty(merged, "__fetchMeta", {
        value: Object.freeze({
          complete: false,
          globalComplete: false,
          directComplete: false,
          truncated: true,
          completedProjects: new Set(),
          completedThreadKeys: new Set([threadId]),
          failedCount: 0,
        }),
        enumerable: false,
        configurable: true,
      });
      return merged;
    },
    startLiveUpdates({ onRefresh }) {
      refreshCb = onRefresh;
      return () => {};
    },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:parent-r11-mix-a",
        threadId: "parent-r11-mix-a",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [bareApproval, scopedApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  const t0 = render();
  assert.ok(findOne(t0, (n) => n.props?.["aria-label"] === "2 needs approval"));

  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const t1 = render();
  assert.ok(findOne(t1, (n) => n.props?.["aria-label"] === "1 needs approval"), "pill must evict bare and retain scoped (count 1)");
  assert.equal(attentionStore.getSnapshot().length, 1, "sidebar must remain present with scoped approval");
  assert.equal(attentionStore.getSnapshot()[0].count, 1, "sidebar must evict bare and retain scoped (count 1)");
  assert.deepEqual(attentionStore.getSnapshot()[0].itemSourceThreadKeys, {
    "q-r11-mix-a-scoped": null,
  });

  host.cleanup();
});

test("mo-8dwwz6 R11 #2b: mixed bare + scoped approvals on same thread retain BOTH pill=1 and sidebar=1 on truncated bare + empty scoped", async () => {
  const host = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({
    storage: null,
    resolveThreadId: (id) => (id === "parent-r11-mix-b" ? "hq0:parent-r11-mix-b" : null),
  });
  const bareApproval = {
    id: "q-r11-mix-b-bare",
    title: "Bare approval",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: { action: "deploy", title: "Bare approval" },
    project: null,
    thread_key: "parent-r11-mix-b",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };
  const scopedApproval = {
    id: "q-r11-mix-b-scoped",
    title: "Scoped approval",
    status: "open",
    type: "approval",
    kind: "approval",
    approval: { action: "deploy", title: "Scoped approval" },
    project: null,
    thread_key: "hq0:parent-r11-mix-b",
    prompts: [{ id: "decision", label: "Decision", options: [{ value: "approve", label: "Approve" }] }],
  };

  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        chatKey: "hq0:parent-r11-mix-b",
        project: null,
        approvalId: "q-r11-mix-b-scoped",
        questionId: "q-r11-mix-b-scoped",
        itemId: "q-r11-mix-b-scoped",
        itemKind: "approval",
        state: "needs_approval",
        count: 1,
        label: "Scoped approval",
      },
      {
        threadId: "parent-r11-mix-b",
        project: null,
        approvalId: "q-r11-mix-b-bare",
        questionId: "q-r11-mix-b-bare",
        itemId: "q-r11-mix-b-bare",
        itemKind: "approval",
        state: "needs_approval",
        count: 1,
        label: "Bare approval",
      },
    ],
  });
  assert.equal(attentionStore.getSnapshot()[0].count, 2);
  assert.equal(attentionStore.getSnapshot()[0].sourceThreadKey, null);
  assert.deepEqual(attentionStore.getSnapshot()[0].itemSourceThreadKeys, {
    "q-r11-mix-b-bare": "parent-r11-mix-b",
    "q-r11-mix-b-scoped": null,
  });

  let refreshCb = null;
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestionsForThread({ chatKey }) {
      // Scoped completed empty; bare and global truncated.
      const merged = [];
      Object.defineProperty(merged, "__fetchMeta", {
        value: Object.freeze({
          complete: false,
          globalComplete: false,
          directComplete: false,
          truncated: true,
          completedProjects: new Set(),
          completedThreadKeys: new Set([chatKey]),
          failedCount: 0,
        }),
        enumerable: false,
        configurable: true,
      });
      return merged;
    },
    startLiveUpdates({ onRefresh }) {
      refreshCb = onRefresh;
      return () => {};
    },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:parent-r11-mix-b",
        threadId: "parent-r11-mix-b",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [bareApproval, scopedApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  const t0 = render();
  assert.ok(findOne(t0, (n) => n.props?.["aria-label"] === "2 needs approval"));

  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const t1 = render();
  assert.ok(findOne(t1, (n) => n.props?.["aria-label"] === "1 needs approval"), "pill must evict scoped and retain bare (count 1)");
  assert.equal(attentionStore.getSnapshot().length, 1, "sidebar must remain present with bare approval");
  assert.equal(attentionStore.getSnapshot()[0].count, 1, "sidebar must evict scoped and retain bare (count 1)");
  assert.equal(attentionStore.getSnapshot()[0].sourceThreadKey, "parent-r11-mix-b");
  assert.deepEqual(attentionStore.getSnapshot()[0].itemSourceThreadKeys, {
    "q-r11-mix-b-bare": "parent-r11-mix-b",
  });

  host.cleanup();
});

test("mo-8dwwz6 R11 #3: widget-attention persists and hydrates itemSourceThreadKeys without leaking replaced sourceThreadKey", () => {
  const backing = new Map();
  const storage = {
    getItem(k) { return backing.has(k) ? backing.get(k) : null; },
    setItem(k, v) { backing.set(k, String(v)); },
    removeItem(k) { backing.delete(k); },
  };
  const resolver = (id) => (id === "parent-r11-persist" ? "hq0:parent-r11-persist" : null);

  const store1 = createWidgetAttentionStore({ storage, resolveThreadId: resolver });
  store1.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        threadId: "parent-r11-persist",
        project: null,
        approvalId: "a-bare",
        itemId: "a-bare",
        itemKind: "approval",
        state: "needs_approval",
        count: 1,
      },
      {
        chatKey: "hq0:parent-r11-persist",
        project: null,
        approvalId: "a-scoped",
        itemId: "a-scoped",
        itemKind: "approval",
        state: "needs_approval",
        count: 1,
      },
    ],
  });

  const store2 = createWidgetAttentionStore({ storage, resolveThreadId: resolver });
  const hydrated = store2.getSnapshot();
  assert.equal(hydrated.length, 1);
  assert.equal(hydrated[0].sourceThreadKey, null);
  assert.deepEqual(hydrated[0].itemSourceThreadKeys, {
    "a-bare": "parent-r11-persist",
    "a-scoped": null,
  });

  // Replace with single scoped approval via patch: must not leak a-bare's key.
  store2.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    chatKey: "hq0:parent-r11-persist",
    project: null,
    approvalId: "a-scoped-2",
    itemId: "a-scoped-2",
    itemKind: "approval",
    state: "needs_approval",
    count: 1,
  });
  const afterReplace = store2.getSnapshot();
  assert.equal(afterReplace.length, 1);
  assert.equal(afterReplace[0].sourceThreadKey, null);
  assert.deepEqual(afterReplace[0].itemSourceThreadKeys, {
    "a-scoped-2": null,
  });
});

test("mo-8dwwz6 R12: partial refresh returning 1 live approval while sibling query is truncated keeps pill and sidebar in parity (2/2), then 1/1 on complete refresh", async () => {
  clearSharedMomentoApiClients();
  const host = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({
    resolveThreadId: (id) => (id === "parent-r12-live" ? "hq0:parent-r12-live" : null),
  });

  const bareApproval = {
    id: "q-r12-bare",
    title: "Bare approval",
    project: null,
    status: "open",
    thread_key: "parent-r12-live",
    approval: {
      action: "host_ssh",
      title: "Bare approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };
  const scopedApproval = {
    id: "q-r12-scoped",
    title: "Scoped approval",
    project: null,
    status: "open",
    thread_key: "hq0:parent-r12-live",
    approval: {
      action: "host_ssh",
      title: "Scoped approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };

  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: buildQuestionAttentionItems([bareApproval, scopedApproval]),
  });
  assert.equal(attentionStore.getSnapshot()[0].count, 2);

  let refreshCb = null;
  let completeRefresh = false;
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestionsForThread({ chatKey }) {
      const merged = [scopedApproval];
      Object.defineProperty(merged, "__fetchMeta", {
        value: Object.freeze(
          completeRefresh
            ? {
                complete: true,
                globalComplete: true,
                directComplete: true,
                truncated: false,
                completedProjects: new Set(),
                completedThreadKeys: new Set([chatKey, "parent-r12-live"]),
                failedCount: 0,
              }
            : {
                complete: false,
                globalComplete: false,
                directComplete: false,
                truncated: true,
                completedProjects: new Set(),
                completedThreadKeys: new Set([chatKey]),
                failedCount: 0,
              },
        ),
        enumerable: false,
        configurable: true,
      });
      return merged;
    },
    startLiveUpdates({ onRefresh }) {
      refreshCb = onRefresh;
      return () => {};
    },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:parent-r12-live",
        threadId: "parent-r12-live",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [bareApproval, scopedApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  const t0 = render();
  assert.ok(findOne(t0, (n) => n.props?.["aria-label"] === "2 needs approval"));

  // Repeated partial refreshes: scoped returns 1 live approval while bare is truncated.
  // Both pill and sidebar MUST stay at 2 (never pill=2 / sidebar=1).
  for (let i = 0; i < 2; i += 1) {
    refreshCb?.();
    await new Promise((r) => setTimeout(r, 40));
    const tPartial = render();
    assert.ok(findOne(tPartial, (n) => n.props?.["aria-label"] === "2 needs approval"), `partial refresh #${i + 1}: pill stays at 2`);
    assert.equal(attentionStore.getSnapshot().length, 1, `partial refresh #${i + 1}: sidebar entry stays present`);
    assert.equal(attentionStore.getSnapshot()[0].count, 2, `partial refresh #${i + 1}: sidebar count stays at 2`);
  }

  // Complete refresh returning only scopedApproval drops both pill and sidebar to 1.
  completeRefresh = true;
  refreshCb?.();
  await new Promise((r) => setTimeout(r, 40));
  const tComplete = render();
  assert.ok(findOne(tComplete, (n) => n.props?.["aria-label"] === "1 needs approval"), "complete refresh: pill drops to 1");
  assert.equal(attentionStore.getSnapshot()[0].count, 1, "complete refresh: sidebar drops to 1");

  host.cleanup();
});

test("mo-8dwwz6 R13 #1: cancelling bare or scoped approval via SSE retains sibling survivor on both pill and sidebar", async () => {
  clearSharedMomentoApiClients();
  const host = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({
    resolveThreadId: (id) => (id === "parent-r13-cancel" ? "hq0:parent-r13-cancel" : null),
  });

  const bareApproval = {
    id: "q-r13-bare",
    title: "Bare approval",
    project: null,
    status: "open",
    thread_key: "parent-r13-cancel",
    approval: {
      action: "host_ssh",
      title: "Bare approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };
  const scopedApproval = {
    id: "q-r13-scoped",
    title: "Scoped approval",
    project: null,
    status: "open",
    thread_key: "hq0:parent-r13-cancel",
    approval: {
      action: "host_ssh",
      title: "Scoped approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };

  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: buildQuestionAttentionItems([bareApproval, scopedApproval]),
  });
  assert.equal(attentionStore.getSnapshot()[0].count, 2);

  let eventCb = null;
  const fakeClient = {
    async listIssues() { return []; },
    async listQuestionsForThread() {
      // Simulate truncated/incomplete follow-up refresh so SSE removal is what drives sidebar state.
      const res = [scopedApproval];
      Object.defineProperty(res, "__fetchMeta", {
        value: Object.freeze({ complete: false, globalComplete: false, directComplete: false, truncated: true, completedProjects: new Set(), completedThreadKeys: new Set(), failedCount: 0 }),
        enumerable: false,
        configurable: true,
      });
      return res;
    },
    startLiveUpdates({ onEvent }) {
      eventCb = onEvent;
      return () => {};
    },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:parent-r13-cancel",
        threadId: "parent-r13-cancel",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [bareApproval, scopedApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  render();
  // Cancel bare approval via SSE: scoped survivor must remain on BOTH pill and sidebar (1/1).
  eventCb?.({ type: "question.cancelled", question_id: "q-r13-bare" });
  const tAfterCancel = render();
  assert.ok(findOne(tAfterCancel, (n) => n.props?.["aria-label"] === "1 needs approval"), "pill retains scoped survivor");
  assert.equal(attentionStore.getSnapshot().length, 1, "sidebar must NOT wipe target entry on bare cancel");
  assert.equal(attentionStore.getSnapshot()[0].count, 1, "sidebar retains scoped survivor count 1");
  assert.equal(attentionStore.getSnapshot()[0].approvalId, "q-r13-scoped");

  // Re-open bare approval via SSE: both pill and sidebar must return to 2/2.
  eventCb?.({ type: "question.opened", question: bareApproval });
  const tAfterReopen = render();
  assert.ok(findOne(tAfterReopen, (n) => n.props?.["aria-label"] === "2 needs approval"), "pill returns to 2");
  assert.equal(attentionStore.getSnapshot().length, 1);
  assert.equal(attentionStore.getSnapshot()[0].count, 2, "sidebar returns to 2 with both members");

  host.cleanup();
});

test("mo-8dwwz6 R13 #2: expiring bare approval while scoped approval survives keeps pill and sidebar at 1/1", async () => {
  clearSharedMomentoApiClients();
  const host = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({
    resolveThreadId: (id) => (id === "parent-r13-exp" ? "hq0:parent-r13-exp" : null),
  });

  const expiredBareApproval = {
    id: "q-r13-exp-bare",
    title: "Expired bare approval",
    project: null,
    status: "open",
    thread_key: "parent-r13-exp",
    approval: {
      action: "host_ssh",
      title: "Expired bare approval",
      expires_at: new Date(Date.now() - 5_000).toISOString(),
    },
  };
  const liveScopedApproval = {
    id: "q-r13-exp-scoped",
    title: "Live scoped approval",
    project: null,
    status: "open",
    thread_key: "hq0:parent-r13-exp",
    approval: {
      action: "host_ssh",
      title: "Live scoped approval",
      expires_at: new Date(Date.now() + 600_000).toISOString(),
    },
  };

  attentionStore.applyMessage("momento-dock", {
    protocol: "t3.widget.v1",
    type: "t3:widget_attention",
    mode: "replace",
    items: [
      {
        threadId: "parent-r13-exp",
        project: null,
        approvalId: "q-r13-exp-bare",
        itemId: "q-r13-exp-bare",
        itemKind: "approval",
        state: "needs_approval",
        count: 1,
      },
      {
        chatKey: "hq0:parent-r13-exp",
        project: null,
        approvalId: "q-r13-exp-scoped",
        itemId: "q-r13-exp-scoped",
        itemKind: "approval",
        state: "needs_approval",
        count: 1,
      },
    ],
  });
  assert.equal(attentionStore.getSnapshot()[0].count, 2);

  const fakeClient = {
    async listIssues() { return []; },
    async listQuestionsForThread() { return [expiredBareApproval, liveScopedApproval]; },
    startLiveUpdates() { return () => {}; },
    async answerQuestion() { return { ok: true }; },
    async dismissQuestion() { return { ok: true }; },
  };

  const render = () => {
    host.reset();
    const tree = NativeBottomPill({
      React: host.React,
      jsx,
      momentoOrigin: "https://momento.dynacom.dev",
      apiClient: fakeClient,
      attentionStore,
      context: {
        chatKey: "hq0:parent-r13-exp",
        threadId: "parent-r13-exp",
        environmentId: "hq0",
        projectKey: "ThomasMcFarlane/t3-infinity",
        scope: "thread",
      },
      initialQuestions: [expiredBareApproval, liveScopedApproval],
      initialIssues: [],
      disableLiveUpdates: false,
      initialExpanded: false,
    });
    host.flush();
    return tree;
  };

  const tree = render();
  assert.ok(findOne(tree, (n) => n.props?.["aria-label"] === "1 needs approval"), "pill shows 1 surviving scoped approval");
  assert.equal(attentionStore.getSnapshot().length, 1, "sidebar must NOT wipe target entry on bare expiry");
  assert.equal(attentionStore.getSnapshot()[0].count, 1, "sidebar retains surviving scoped approval count 1");
  assert.equal(attentionStore.getSnapshot()[0].approvalId, "q-r13-exp-scoped");

  host.cleanup();
});

test("mo-8dwwz6 R14 #1: project-scoped pill cancelling either bare or scoped approval for another thread keeps survivor at 1/1 in pill and sidebar", async () => {
  clearSharedMomentoApiClients();
  const prevResolver = setHostThreadIdResolver((id) => (id === "worker-other-r14" ? "hq0:worker-other-r14" : null));
  try {
    for (const cancelKind of ["scoped", "bare"]) {
      const host = makeStatefulReact();
      const attentionStore = createWidgetAttentionStore({ storage: null });
      const bareApproval = {
        id: "q-r14-bare",
        title: "Check the bare report",
        project: "ThomasMcFarlane/t3-infinity",
        status: "open",
        thread_key: "worker-other-r14",
        approval: {
          action: "host_ssh",
          title: "Check the bare report",
          expires_at: new Date(Date.now() + 600_000).toISOString(),
        },
      };
      const scopedApproval = {
        id: "q-r14-scoped",
        title: "Check the scoped report",
        project: "ThomasMcFarlane/t3-infinity",
        status: "open",
        thread_key: "hq0:worker-other-r14",
        approval: {
          action: "host_ssh",
          title: "Check the scoped report",
          expires_at: new Date(Date.now() + 600_000).toISOString(),
        },
      };

      attentionStore.applyMessage("momento-dock", {
        protocol: WIDGET_PROTOCOL,
        type: "t3:widget_attention",
        mode: "replace",
        items: [
          {
            threadId: "worker-other-r14",
            project: "ThomasMcFarlane/t3-infinity",
            approvalId: "q-r14-bare",
            itemId: "q-r14-bare",
            itemKind: "approval",
            state: "needs_approval",
            count: 1,
          },
          {
            chatKey: "hq0:worker-other-r14",
            project: "ThomasMcFarlane/t3-infinity",
            approvalId: "q-r14-scoped",
            itemId: "q-r14-scoped",
            itemKind: "approval",
            state: "needs_approval",
            count: 1,
          },
        ],
      });
      assert.equal(attentionStore.getSnapshot().length, 1);
      assert.equal(attentionStore.getSnapshot()[0].count, 2);

      let eventCb = null;
      const survivor = cancelKind === "scoped" ? bareApproval : scopedApproval;
      const fakeClient = {
        async listIssues() { return []; },
        async listQuestions() {
          const arr = [survivor];
          Object.defineProperty(arr, "__fetchMeta", {
            value: Object.freeze({ complete: true, truncated: false, failedCount: 0 }),
          });
          return arr;
        },
        startLiveUpdates({ onEvent }) {
          eventCb = onEvent;
          return () => {};
        },
        async answerQuestion() { return { ok: true }; },
        async dismissQuestion() { return { ok: true }; },
      };

      const render = () => {
        host.reset();
        const tree = NativeBottomPill({
          React: host.React,
          jsx,
          momentoOrigin: "https://momento.dynacom.dev",
          apiClient: fakeClient,
          attentionStore,
          context: {
            chatKey: "hq0:orch-r14",
            threadId: "orch-r14",
            environmentId: "hq0",
            projectKey: "ThomasMcFarlane/t3-infinity",
            scope: "project",
          },
          initialQuestions: [bareApproval, scopedApproval],
          initialIssues: [],
          disableLiveUpdates: false,
          initialExpanded: false,
        });
        host.flush();
        return tree;
      };

      render();
      eventCb?.({
        type: "question.cancelled",
        question_id: cancelKind === "scoped" ? "q-r14-scoped" : "q-r14-bare",
      });
      const afterCancel = render();
      assert.ok(
        findOne(afterCancel, (n) => n.props?.["aria-label"] === "1 needs approval"),
        `pill retains survivor after cancelling ${cancelKind}`,
      );
      assert.equal(
        attentionStore.getSnapshot().length,
        1,
        `sidebar retains target entry after cancelling ${cancelKind} on another thread`,
      );
      assert.equal(attentionStore.getSnapshot()[0].count, 1);
      assert.equal(attentionStore.getSnapshot()[0].approvalId, survivor.id);
      host.cleanup();
    }
  } finally {
    setHostThreadIdResolver(prevResolver);
  }
});

test("mo-8dwwz6 R14 #2: bare approval on shared threadId never duplicates onto foreign environment during refresh reconciliation", async () => {
  clearSharedMomentoApiClients();
  const prevResolver = setHostThreadIdResolver((id) => (id === "shared-worker-r14" ? "hq0:shared-worker-r14" : null));
  try {
    const host = makeStatefulReact();
    const attentionStore = createWidgetAttentionStore({ storage: null });
    const hq0Bare = {
      id: "q-r14-hq0-bare",
      title: "Bare approval for hq0",
      project: "ThomasMcFarlane/t3-infinity",
      status: "open",
      thread_key: "shared-worker-r14",
      approval: {
        action: "host_ssh",
        title: "Bare approval for hq0",
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      },
    };
    const hq1Scoped = {
      id: "q-r14-hq1-scoped",
      title: "Scoped approval for hq1",
      project: "ThomasMcFarlane/t3-infinity",
      status: "open",
      thread_key: "hq1:shared-worker-r14",
      approval: {
        action: "host_ssh",
        title: "Scoped approval for hq1",
        expires_at: new Date(Date.now() + 600_000).toISOString(),
      },
    };

    attentionStore.applyMessage("momento-dock", {
      protocol: WIDGET_PROTOCOL,
      type: "t3:widget_attention",
      mode: "replace",
      items: [
        {
          threadId: "shared-worker-r14",
          project: "ThomasMcFarlane/t3-infinity",
          approvalId: "q-r14-hq0-bare",
          itemId: "q-r14-hq0-bare",
          itemKind: "approval",
          state: "needs_approval",
          count: 1,
        },
        {
          chatKey: "hq1:shared-worker-r14",
          project: "ThomasMcFarlane/t3-infinity",
          approvalId: "q-r14-hq1-scoped",
          itemId: "q-r14-hq1-scoped",
          itemKind: "approval",
          state: "needs_approval",
          count: 1,
        },
      ],
    });

    const fakeClient = {
      async listIssues() { return []; },
      async listQuestions() {
        const arr = [hq0Bare, hq1Scoped];
        Object.defineProperty(arr, "__fetchMeta", {
          value: Object.freeze({ complete: true, truncated: false, failedCount: 0 }),
        });
        return arr;
      },
      startLiveUpdates() { return () => {}; },
      async answerQuestion() { return { ok: true }; },
      async dismissQuestion() { return { ok: true }; },
    };

    const render = () => {
      host.reset();
      const tree = NativeBottomPill({
        React: host.React,
        jsx,
        momentoOrigin: "https://momento.dynacom.dev",
        apiClient: fakeClient,
        attentionStore,
        context: {
          chatKey: "hq0:orch-shared-r14",
          threadId: "orch-shared-r14",
          environmentId: "hq0",
          projectKey: "ThomasMcFarlane/t3-infinity",
          scope: "project",
        },
        initialQuestions: [hq0Bare, hq1Scoped],
        initialIssues: [],
        disableLiveUpdates: true,
        initialExpanded: false,
      });
      host.flush();
      return tree;
    };

    render();
    await new Promise((r) => setTimeout(r, 25));
    render();

    const snap = attentionStore.getSnapshot();
    const hq0Entry = snap.find((e) => e.chatKey === "hq0:shared-worker-r14");
    const hq1Entry = snap.find((e) => e.chatKey === "hq1:shared-worker-r14");
    assert.ok(hq0Entry, "hq0 entry present");
    assert.ok(hq1Entry, "hq1 entry present");
    assert.equal(hq0Entry.count, 1, "hq0 entry count stays 1");
    assert.equal(hq1Entry.count, 1, "hq1 entry count must NOT duplicate bare hq0 approval onto hq1");
    host.cleanup();
  } finally {
    setHostThreadIdResolver(prevResolver);
  }
});
