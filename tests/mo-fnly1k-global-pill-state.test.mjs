import assert from "node:assert/strict";
import test from "node:test";
import {
  createGlobalPillStateStore,
  getGlobalPillStateStore,
  makeGlobalPillStoreKey,
  resetGlobalPillStateStore,
} from "../src/native-bottom-pill.mjs";

test("makeGlobalPillStoreKey isolates inbox, thread, and project keys and avoids collisions", () => {
  assert.equal(makeGlobalPillStoreKey({ scope: "inbox" }), "inbox");
  assert.equal(makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-1" }), "thread:hq0:t-1");
  assert.equal(
    makeGlobalPillStoreKey({ scope: "thread", environmentId: "hq1", threadId: "t-2" }),
    "thread:hq1:t-2",
  );
  assert.equal(makeGlobalPillStoreKey({ scope: "thread", threadId: "inbox" }), "thread:inbox");
  assert.equal(makeGlobalPillStoreKey({ scope: "project", projectKey: "Acme/Repo" }), "project:acme/repo");
  assert.equal(makeGlobalPillStoreKey({ scope: "thread", threadId: "__proto__" }), "thread:__proto__");
  assert.equal(makeGlobalPillStoreKey({ scope: "thread", threadId: "constructor" }), "thread:constructor");
  assert.equal(makeGlobalPillStoreKey({ scope: "thread", threadId: "toString" }), "thread:toString");
});

test("createGlobalPillStateStore serves cached thread and inbox entries synchronously without bleed", () => {
  const store = createGlobalPillStateStore({ staleMs: 10_000 });
  const keyA = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-a" });
  const keyB = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-b" });

  store.setQuestions(
    keyA,
    [
      { id: "q-a1", status: "open", thread_key: "hq0:t-a", prompts: [{ id: "p1", prompt: "Pick?" }] },
      { id: "q-a2", status: "open", thread_key: "hq0:t-a", approval: { action: "deploy" } },
    ],
    { nowMs: 1000, meta: { scope: "thread", chatKey: "hq0:t-a", threadId: "t-a", environmentId: "hq0" } },
  );
  store.setFeed(
    keyA,
    {
      loaded: true,
      activeTasks: [{ id: "task-run-1", status: "in_progress" }],
      waitingTasks: [{ id: "task-rft-1", status: "ready_for_test" }],
    },
    { nowMs: 1000 },
  );

  store.setQuestions(
    keyB,
    [{ id: "q-b1", status: "open", thread_key: "hq0:t-b", prompts: [{ id: "p1", prompt: "Yes?" }] }],
    { nowMs: 1000, meta: { scope: "thread", chatKey: "hq0:t-b", threadId: "t-b", environmentId: "hq0" } },
  );

  store.setInboxQuestions(
    [
      { id: "q-a1", status: "open", thread_key: "hq0:t-a", prompts: [{ id: "p1", prompt: "Pick?" }] },
      { id: "q-a2", status: "open", thread_key: "hq0:t-a", approval: { action: "deploy" } },
      { id: "q-b1", status: "open", thread_key: "hq0:t-b", prompts: [{ id: "p1", prompt: "Yes?" }] },
    ],
    { nowMs: 1000 },
  );

  const entryA = store.getByThread({ scope: "thread", chatKey: "hq0:t-a" });
  const entryB = store.getByThread({ scope: "thread", chatKey: "hq0:t-b" });
  const inbox = store.getInbox();

  assert.equal(entryA.rawQuestions.length, 2);
  assert.deepEqual(entryA.counts, {
    questions: 1,
    approvals: 1,
    readyForTest: 1,
    running: 1,
    waiting: 1,
  });
  assert.equal(entryA.hasCachedItems, true);

  assert.equal(entryB.rawQuestions.length, 1);
  assert.equal(entryB.rawQuestions[0].id, "q-b1");
  assert.deepEqual(entryB.counts, {
    questions: 1,
    approvals: 0,
    readyForTest: 0,
    running: 0,
    waiting: 0,
  });

  assert.equal(inbox.rawQuestions.length, 3);
  assert.equal(inbox.counts.questions, 2);
  assert.equal(inbox.counts.approvals, 1);
});

test("createGlobalPillStateStore reconciles stale data in-place and preserves feed when questions update", () => {
  const store = createGlobalPillStateStore({ staleMs: 5_000 });
  const key = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-1" });
  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  store.setFeed(
    key,
    {
      loaded: true,
      activeTasks: [{ id: "run-1", status: "in_progress" }],
      waitingTasks: [],
    },
    { nowMs: 1_000 },
  );
  assert.equal(store.isStale(key, 4_000), false);
  assert.equal(store.isStale(key, 6_000), true);

  store.setQuestions(
    key,
    [{ id: "q-1", status: "open", prompts: [{ id: "p1", prompt: "Go?" }] }],
    { nowMs: 6_500 },
  );
  const entry = store.get(key);
  assert.equal(entry.feedState.activeTasks.length, 1);
  assert.equal(entry.rawQuestions.length, 1);
  assert.equal(entry.counts.running, 1);
  assert.equal(entry.counts.questions, 1);
  assert.equal(store.isStale(key, 7_000), false);
  assert.equal(notifications, 2);

  unsub();
  store.setQuestions(key, [], { nowMs: 8_000 });
  assert.equal(notifications, 2);
});

test("createGlobalPillStateStore pruneQuestion removes settled question across inbox and thread entries", () => {
  const store = createGlobalPillStateStore();
  const keyA = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-a" });
  const keyB = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-b" });
  const shared = { id: "q-shared", status: "open", prompts: [{ id: "p1", prompt: "Confirm?" }] };
  const other = { id: "q-other", status: "open", prompts: [{ id: "p1", prompt: "Other?" }] };

  store.setInboxQuestions([shared, other], { nowMs: 100 });
  store.setQuestions(keyA, [shared], { nowMs: 100 });
  store.setQuestions(keyB, [other], { nowMs: 100 });

  assert.equal(store.pruneQuestion("q-shared"), true);
  assert.deepEqual(store.getInbox().rawQuestions.map((q) => q.id), ["q-other"]);
  assert.deepEqual(store.get(keyA).rawQuestions, []);
  assert.equal(store.get(keyA).hasCachedItems, false);
  assert.deepEqual(store.get(keyB).rawQuestions.map((q) => q.id), ["q-other"]);
  assert.equal(store.pruneQuestion("q-shared"), false);
});

test("createGlobalPillStateStore safely handles __proto__, constructor, and toString threadIds", () => {
  const store = createGlobalPillStateStore();
  for (const dangerous of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    const key = makeGlobalPillStoreKey({ scope: "thread", threadId: dangerous });
    store.setQuestions(
      key,
      [{ id: `q-${dangerous}`, status: "open", prompts: [{ id: "p1", prompt: dangerous }] }],
      { nowMs: 500 },
    );
    const entry = store.getByThread({ scope: "thread", threadId: dangerous });
    assert.equal(entry.rawQuestions[0].id, `q-${dangerous}`);
  }
  assert.equal(({}).polluted, undefined);
});

test("getGlobalPillStateStore returns singleton per origin and resetGlobalPillStateStore clears it", () => {
  resetGlobalPillStateStore();
  const s1 = getGlobalPillStateStore("https://momento.example");
  const s2 = getGlobalPillStateStore("https://momento.example");
  const sOther = getGlobalPillStateStore("https://other.example");
  assert.equal(s1, s2);
  assert.notEqual(s1, sOther);
  s1.setInboxQuestions([{ id: "q-1", status: "open" }], { nowMs: 100 });
  assert.equal(s2.getInbox().rawQuestions.length, 1);
  assert.equal(sOther.getInbox(), null);
  resetGlobalPillStateStore("https://momento.example");
  assert.equal(getGlobalPillStateStore("https://momento.example").getInbox(), null);
  resetGlobalPillStateStore();
});

import { NativeBottomPill, GLOBAL_PILL_STORE_MAX_ENTRIES } from "../src/native-bottom-pill.mjs";
import { createWidgetAttentionStore } from "../src/widget-attention.mjs";
import { requestOpenPillItem } from "../src/transcript-cards.mjs";

const jsx = (type, props, key) => ({ type, props: props ?? {}, key });

function makeStatefulReact() {
  const slots = [];
  const effects = [];
  let idx = 0;

  function depsChanged(prev, next) {
    if (!Array.isArray(prev) || !Array.isArray(next)) return true;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  const React = {
    Fragment: Symbol.for("react.fragment"),
    createElement(type, props, ...children) {
      return jsx(type, { ...(props ?? {}), children: children.length <= 1 ? children[0] : children });
    },
    useState(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = { value: typeof init === "function" ? init() : init };
      }
      const slot = slots[i];
      const setState = (next) => {
        slot.value = typeof next === "function" ? next(slot.value) : next;
      };
      return [slot.value, setState];
    },
    useRef(init) {
      const i = idx++;
      if (!(i in slots)) slots[i] = { current: init };
      return slots[i];
    },
    useMemo(factory, deps) {
      const i = idx++;
      const slot = slots[i];
      if (!slot || depsChanged(slot.deps, deps)) {
        slots[i] = { value: factory(), deps };
      }
      return slots[i].value;
    },
    useCallback(fn, deps) {
      return React.useMemo(() => fn, deps);
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const i = idx++;
      const snap = getSnapshot();
      const prev = slots[i];
      if (!prev || prev.subscribe !== subscribe) {
        prev?.unsub?.();
        const unsub = subscribe(() => {});
        slots[i] = { subscribe, unsub, value: snap };
      } else {
        prev.value = snap;
      }
      return snap;
    },
    useEffect(fn, deps) {
      const i = idx++;
      const slot = slots[i];
      if (!slot || depsChanged(slot.deps, deps)) {
        effects.push({ i, fn, deps, prevCleanup: slot?.cleanup ?? null });
      }
    },
    useLayoutEffect(fn, deps) {
      React.useEffect(fn, deps);
    },
    render(component, props) {
      idx = 0;
      effects.length = 0;
      return component(props);
    },
    flushEffects() {
      const pending = effects.splice(0, effects.length);
      for (const eff of pending) {
        if (typeof eff.prevCleanup === "function") {
          try { eff.prevCleanup(); } catch { /* ignore */ }
        }
        const cleanup = eff.fn();
        slots[eff.i] = { deps: eff.deps, cleanup: typeof cleanup === "function" ? cleanup : null };
      }
    },
    unmount() {
      for (const slot of slots) {
        if (slot && typeof slot.cleanup === "function") {
          try { slot.cleanup(); } catch { /* ignore */ }
        }
        if (slot && typeof slot.unsub === "function") {
          try { slot.unsub(); } catch { /* ignore */ }
        }
      }
    },
  };
  return React;
}

function collectText(node, out = []) {
  if (node == null || typeof node === "boolean") return out;
  if (typeof node === "string" || typeof node === "number") {
    out.push(String(node));
    return out;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectText(child, out);
    return out;
  }
  if (typeof node === "object" && node.props) {
    if ("children" in node.props) collectText(node.props.children, out);
  }
  return out;
}

function renderText(node) {
  return collectText(node).join(" ").replace(/\s+/g, " ").trim();
}

const withFetchMeta = (arr, meta = {}) => Object.defineProperty([...arr], "__fetchMeta", {
  value: {
    complete: true,
    globalComplete: true,
    directComplete: true,
    truncated: false,
    completedProjects: new Set(),
    completedThreadKeys: new Set(),
    failedCount: 0,
    ...meta,
  },
});

const mkQuestion = (id, threadId, extra = {}) => ({
  id,
  status: "open",
  title: `T-${id}`,
  project: "Acme/Repo",
  thread_key: threadId ? `hq0:${threadId}` : null,
  prompts: [{ id: "p", prompt: `P-${id}` }],
  ...extra,
});

const mkFeed = (proj, tasks = []) => ({
  project: proj,
  activeTasks: tasks,
  waitingTasks: [],
  treeThreadKeys: [],
  activeTreeIssueIds: tasks.map((t) => t.id),
  projectIconUrls: {},
});

const mkCtx = (threadId, extra = {}) => ({
  scope: "thread",
  chatKey: `hq0:${threadId}`,
  threadId,
  environmentId: "hq0",
  projectKey: "acme/repo",
  ...extra,
});

function makeHarness(state) {
  const React = makeStatefulReact();
  const attentionStore = createWidgetAttentionStore({ storage: null });
  let lastTree = null;
  const renderOnce = (context, extra = {}) => {
    lastTree = React.render(NativeBottomPill, {
      React,
      jsx,
      widgetId: extra.widgetId ?? "w0",
      apiClient: state.client,
      attentionStore,
      pillStateStore: state.store,
      context,
      resolveThreadId: null,
      ...extra,
    });
    return renderText(lastTree);
  };
  const show = async (context, extra = {}) => {
    const firstCommit = renderOnce(context, extra);
    React.flushEffects();
    await new Promise((r) => setTimeout(r, 15));
    const settled = renderOnce(context, extra);
    React.flushEffects();
    await new Promise((r) => setTimeout(r, 15));
    return { firstCommit, settled, text: () => renderText(lastTree) };
  };
  return {
    React,
    attentionStore,
    renderOnce,
    show,
    text: () => renderText(lastTree),
    done: () => React.unmount(),
  };
}

function makeClientState() {
  const state = {
    questions: [],
    qmeta: {},
    feeds: {},
    hang: false,
    subs: new Set(),
    store: createGlobalPillStateStore(),
  };
  state.client = {
    listQuestionsForThread: async () => (state.hang ? new Promise(() => {}) : withFetchMeta(state.questions, state.qmeta)),
    listQuestions: async () => (state.hang ? new Promise(() => {}) : withFetchMeta(state.questions, state.qmeta)),
    loadPinnedFeedData: async (c) => (state.hang ? new Promise(() => {}) : (state.feeds[c.threadId] ?? mkFeed(c.projectKey))),
    startLiveUpdates: (listeners) => {
      state.subs.add(listeners);
      return () => state.subs.delete(listeners);
    },
  };
  return state;
}

test("createGlobalPillStateStore enforces bounded LRU eviction and keeps inbox", () => {
  assert.equal(GLOBAL_PILL_STORE_MAX_ENTRIES, 200);
  const store = createGlobalPillStateStore({ maxEntries: 3 });
  store.setInboxQuestions([{ id: "q-inbox", status: "open" }], { nowMs: 1 });
  store.setQuestions("thread:hq0:1", [{ id: "q1", status: "open" }], { nowMs: 2 });
  store.setQuestions("thread:hq0:2", [{ id: "q2", status: "open" }], { nowMs: 3 });
  assert.equal(store.size(), 3);
  // Touch thread 1 so thread 2 becomes oldest.
  assert.ok(store.get("thread:hq0:1"));
  store.setQuestions("thread:hq0:3", [{ id: "q3", status: "open" }], { nowMs: 4 });
  assert.equal(store.size(), 3);
  assert.ok(store.getInbox(), "inbox must not be evicted by thread churn");
  assert.ok(store.get("thread:hq0:1"), "recently accessed thread must survive");
  assert.equal(store.get("thread:hq0:2"), null, "oldest unused thread must be evicted");
  assert.ok(store.get("thread:hq0:3"));
});

test("createGlobalPillStateStore preserves hydrated prompts and isolates project changes", () => {
  const store = createGlobalPillStateStore();
  const key = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:A" });
  store.setQuestions(
    key,
    [mkQuestion("a1", "A", { prompts: [{ id: "p", prompt: "HYDRATED-BODY" }] })],
    { nowMs: 100, meta: { scope: "thread", chatKey: "hq0:A", projectKey: "acme/repo" } },
  );
  store.setFeed(
    key,
    { loaded: true, project: "acme/repo", activeTasks: [{ id: "t1", title: "OLD-PROJ", status: "in_progress" }], waitingTasks: [] },
    { nowMs: 100, meta: { scope: "thread", chatKey: "hq0:A", projectKey: "acme/repo" } },
  );
  // Shallow summary overwrite must preserve hydrated prompts.
  store.setQuestions(key, [mkQuestion("a1", "A", { prompts: [] })], { nowMs: 200 });
  assert.equal(store.get(key).rawQuestions[0].prompts[0].prompt, "HYDRATED-BODY");

  // Changing projectKey on the same thread clears stale feed/issues from old project.
  store.setQuestions(
    key,
    [mkQuestion("a1", "A", { prompts: [] })],
    { nowMs: 300, meta: { scope: "thread", chatKey: "hq0:A", projectKey: "other/proj" } },
  );
  assert.equal(store.get(key).feedState.activeTasks.length, 0);
  assert.equal(store.get(key).rawQuestions[0].prompts[0].prompt, "HYDRATED-BODY");
});

test("R1 P1/P13: revisit first committed render shows cached question with zero blank flash", async () => {
  const state = makeClientState();
  state.questions = [mkQuestion("a1", "A"), mkQuestion("b1", "B")];
  const h = makeHarness(state);
  await h.show(mkCtx("A"));
  await h.show(mkCtx("B"));
  state.hang = true;
  const firstCommit = h.renderOnce(mkCtx("A"));
  assert.match(firstCommit, /1/, "first committed frame on revisit must already show cached count");
  assert.notEqual(firstCommit, "", "first committed frame must not be blank");
  h.done();
});

test("R1 P2: question.opened for thread A while viewing thread B updates global store immediately", async () => {
  const state = makeClientState();
  state.questions = [mkQuestion("b1", "B")];
  const h = makeHarness(state);
  await h.show(mkCtx("A"));
  await h.show(mkCtx("B"));
  state.questions = [mkQuestion("b1", "B"), mkQuestion("a-new", "A")];
  for (const listener of [...state.subs]) {
    listener.onEvent({ kind: "question.opened", question: mkQuestion("a-new", "A") }, "1", "question.opened");
  }
  await new Promise((r) => setTimeout(r, 25));
  state.hang = true;
  const res = await h.show(mkCtx("A"));
  assert.match(res.firstCommit, /1/, "revisited thread A must immediately show newly opened question");
  h.done();
});

test("R1 P3: sidebar jump to new question on revisited thread waits for in-flight refresh and opens detail", async () => {
  const state = makeClientState();
  state.questions = [mkQuestion("b1", "B")];
  const h = makeHarness(state);
  await h.show(mkCtx("A"));
  await h.show(mkCtx("B"));
  state.questions = [mkQuestion("b1", "B"), mkQuestion("a-new", "A")];
  const orig = state.client.listQuestionsForThread;
  state.client.listQuestionsForThread = async () => {
    await new Promise((r) => setTimeout(r, 50));
    return orig();
  };
  // Switch to A (starts 50ms refresh while cache says questionsLoaded: true with 0 questions).
  h.renderOnce(mkCtx("A"));
  h.React.flushEffects();
  requestOpenPillItem({ kind: "question", id: "a-new", chatKey: "hq0:A" });
  h.renderOnce(mkCtx("A"));
  h.React.flushEffects();
  await new Promise((r) => setTimeout(r, 80));
  h.renderOnce(mkCtx("A"));
  h.React.flushEffects();
  const expanded = h.renderOnce(mkCtx("A"));
  assert.match(expanded, /P-a-new/, "sidebar jump must keep pending intent until background refresh delivers a-new");
  h.done();
});

test("R1 P4: first visit to thread with routed-project question renders immediately from inbox store", async () => {
  const state = makeClientState();
  state.questions = [
    mkQuestion("r1", null, { project: "Acme/Other" }),
    mkQuestion("b1", "B"),
  ];
  const h = makeHarness(state);
  h.attentionStore.setRoutedProjects(new Map([["hq0:A", ["Acme/Other"]]]));
  await h.show(mkCtx("B"));
  state.hang = true;
  const firstCommit = h.renderOnce(mkCtx("A"));
  assert.match(firstCommit, /1/, "first visit to thread A must immediately show routed-project question");
  h.done();
});

test("R1 P5: same thread with changed projectKey never leaks stale tasks from old project", async () => {
  const state = makeClientState();
  state.feeds.A = mkFeed("acme/repo", [{ id: "t1", title: "SECRET-OLD-PROJECT-TASK", status: "in_progress" }]);
  const h = makeHarness(state);
  await h.show(mkCtx("A"));
  state.hang = true;
  const res = await h.show(mkCtx("A", { projectKey: "other/proj" }));
  assert.doesNotMatch(res.firstCommit, /SECRET-OLD-PROJECT-TASK/);
  assert.doesNotMatch(res.settled, /SECRET-OLD-PROJECT-TASK/);
  h.done();
});

test("R1 P10/P14: split-view other-pane write never reverts hydrated question body", async () => {
  const state = makeClientState();
  state.questions = [mkQuestion("a1", "A", { prompts: [] }), mkQuestion("b1", "B")];
  state.client.getQuestion = async () => mkQuestion("a1", "A", { prompts: [{ id: "p", prompt: "HYDRATED-BODY" }] });
  const hA = makeHarness(state);
  const hB = makeHarness(state);
  await hA.show(mkCtx("A"), { widgetId: "wA" });
  await hB.show(mkCtx("B"), { widgetId: "wB" });
  requestOpenPillItem({ kind: "question", id: "a1", chatKey: "hq0:A" });
  await new Promise((r) => setTimeout(r, 30));
  hA.renderOnce(mkCtx("A"), { widgetId: "wA" });
  hA.React.flushEffects();
  await new Promise((r) => setTimeout(r, 30));
  const before = hA.renderOnce(mkCtx("A"), { widgetId: "wA" });
  assert.match(before, /HYDRATED-BODY/);
  // Pane B refreshes / receives shallow summary event.
  for (const listener of [...state.subs]) {
    listener.onEvent({ kind: "question.opened", question: mkQuestion("b2", "B") }, "1", "question.opened");
  }
  await new Promise((r) => setTimeout(r, 40));
  const after = hA.renderOnce(mkCtx("A"), { widgetId: "wA" });
  assert.match(after, /HYDRATED-BODY/, "hydrated body in pane A must survive pane B store write");
  hA.done();
  hB.done();
});

test("R1 P12: 401 auth revocation clears cached pill store entries", async () => {
  const state = makeClientState();
  state.questions = [mkQuestion("a1", "A"), mkQuestion("b1", "B")];
  const h = makeHarness(state);
  await h.show(mkCtx("A"));
  await h.show(mkCtx("B"));
  assert.ok(state.store.size() > 0);
  const fail401 = () => { throw Object.assign(new Error("Unauthorised"), { status: 401 }); };
  state.client.listQuestionsForThread = async () => fail401();
  state.client.loadPinnedFeedData = async () => fail401();
  const res = await h.show(mkCtx("A"));
  assert.equal(state.store.size(), 0, "401 auth failure must clear cached global pill store");
  assert.match(res.settled, /Unauthorised/);
  h.done();
});

test("R2 F1: partial refresh writes merged questions to store before deferred React updater runs", async () => {
  const slots = [];
  const effects = [];
  const queuedUpdaters = [];
  let idx = 0;

  function depsChanged(prev, next) {
    if (!Array.isArray(prev) || !Array.isArray(next)) return true;
    if (prev.length !== next.length) return true;
    for (let i = 0; i < prev.length; i += 1) {
      if (!Object.is(prev[i], next[i])) return true;
    }
    return false;
  }

  const deferredReact = {
    Fragment: Symbol.for("react.fragment"),
    createElement(type, props, ...children) {
      return jsx(type, { ...(props ?? {}), children: children.length <= 1 ? children[0] : children });
    },
    useState(init) {
      const i = idx++;
      if (!(i in slots)) {
        slots[i] = { value: typeof init === "function" ? init() : init };
      }
      const slot = slots[i];
      const setState = (next) => {
        if (typeof next === "function") {
          queuedUpdaters.push({ slot, fn: next });
        } else {
          slot.value = next;
        }
      };
      return [slot.value, setState];
    },
    useRef(init) {
      const i = idx++;
      if (!(i in slots)) slots[i] = { current: init };
      return slots[i];
    },
    useMemo(factory, deps) {
      const i = idx++;
      const slot = slots[i];
      if (!slot || depsChanged(slot.deps, deps)) {
        slots[i] = { value: factory(), deps };
      }
      return slots[i].value;
    },
    useCallback(fn, deps) {
      return deferredReact.useMemo(() => fn, deps);
    },
    useSyncExternalStore(subscribe, getSnapshot) {
      const i = idx++;
      const snap = getSnapshot();
      const prev = slots[i];
      if (!prev || prev.subscribe !== subscribe) {
        prev?.unsub?.();
        const unsub = subscribe(() => {});
        slots[i] = { subscribe, unsub, value: snap };
      } else {
        prev.value = snap;
      }
      return snap;
    },
    useEffect(fn, deps) {
      const i = idx++;
      const slot = slots[i];
      if (!slot || depsChanged(slot.deps, deps)) {
        effects.push({ i, fn, deps, prevCleanup: slot?.cleanup ?? null });
      }
    },
    useLayoutEffect(fn, deps) {
      deferredReact.useEffect(fn, deps);
    },
    render(component, props) {
      const pending = queuedUpdaters.splice(0, queuedUpdaters.length);
      for (const item of pending) {
        item.slot.value = item.fn(item.slot.value);
      }
      idx = 0;
      effects.length = 0;
      return component(props);
    },
    flushEffects() {
      const pending = effects.splice(0, effects.length);
      for (const eff of pending) {
        if (typeof eff.prevCleanup === "function") {
          try { eff.prevCleanup(); } catch { /* ignore */ }
        }
        const cleanup = eff.fn();
        slots[eff.i] = { deps: eff.deps, cleanup: typeof cleanup === "function" ? cleanup : null };
      }
    },
    unmount() {
      for (const slot of slots) {
        if (slot && typeof slot.cleanup === "function") {
          try { slot.cleanup(); } catch { /* ignore */ }
        }
        if (slot && typeof slot.unsub === "function") {
          try { slot.unsub(); } catch { /* ignore */ }
        }
      }
    },
  };

  const state = makeClientState();
  const threadKey = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:A" });
  const qOld = mkQuestion("q-old", "A");
  const qNew = mkQuestion("q-new", "A");
  state.questions = [qOld];
  state.qmeta = { complete: true, globalComplete: true, directComplete: true };

  const attentionStore = createWidgetAttentionStore({ storage: null });
  const renderOnce = (context) => renderText(deferredReact.render(NativeBottomPill, {
    React: deferredReact,
    jsx,
    widgetId: "w-deferred",
    apiClient: state.client,
    attentionStore,
    pillStateStore: state.store,
    context,
    resolveThreadId: null,
  }));

  // Initial load with q-old
  renderOnce(mkCtx("A"));
  deferredReact.flushEffects();
  await new Promise((r) => setTimeout(r, 20));
  renderOnce(mkCtx("A"));
  deferredReact.flushEffects();
  await new Promise((r) => setTimeout(r, 20));

  // Trigger a partial (non-global-complete) refresh returning q-new.
  // The store must already have q-new when subscribers are notified (before deferred updaters flush).
  state.questions = [qNew];
  state.qmeta = { complete: false, globalComplete: false, directComplete: false };
  const observedIdsOnNotify = [];
  const unsub = state.store.subscribe(() => {
    const entry = state.store.get(threadKey);
    observedIdsOnNotify.push((entry?.rawQuestions ?? []).map((q) => q.id));
  });

  // Trigger refresh via SSE event while deferred updaters are NOT yet flushed.
  for (const listener of [...state.subs]) {
    listener.onRefresh?.("poll");
  }
  await new Promise((r) => setTimeout(r, 40));
  unsub();

  assert.ok(
    observedIdsOnNotify.some((ids) => ids.includes("q-new")),
    `store subscribers must observe q-new before deferred React updaters run; saw ${JSON.stringify(observedIdsOnNotify)}`,
  );
  const entryBeforeRender = state.store.get(threadKey);
  assert.ok(
    entryBeforeRender.rawQuestions.some((q) => q.id === "q-new"),
    "store must contain q-new even before React flushes deferred state updaters",
  );
  deferredReact.unmount();
});

test("R2 F3: single-question upsert does not advance inbox snapshot time or questionsLoaded", () => {
  const store = createGlobalPillStateStore();

  // Case A: empty store receives a single SSE upsert for thread B.
  assert.equal(store.upsertQuestion(mkQuestion("q-b1", "B"), { nowMs: 500 }), true);
  assert.equal(store.getInbox().questionsLoaded, false);
  assert.equal(store.getInbox().questionsUpdatedAt, 0);

  // Case B: stale inbox snapshot at t=100 contains answered question for thread A;
  // thread A direct entry at t=200 is clean/empty; single upsert for thread B at t=300
  // must NOT make inbox look newer than thread A or resurrect the answered question.
  const storeB = createGlobalPillStateStore();
  const keyA = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:A" });
  storeB.setInboxQuestions(
    [mkQuestion("q-answered-A", "A"), mkQuestion("q-other-B", "B")],
    { nowMs: 100 },
  );
  storeB.setQuestions(
    keyA,
    [],
    { nowMs: 200, meta: { scope: "thread", chatKey: "hq0:A", threadId: "A", environmentId: "hq0", projectKey: "acme/repo" } },
  );
  assert.equal(storeB.upsertQuestion(mkQuestion("q-new-B", "B"), { nowMs: 300 }), true);
  assert.equal(storeB.getInbox().questionsUpdatedAt, 100);
  const entryA = storeB.get(keyA, { scope: "thread", chatKey: "hq0:A", threadId: "A", environmentId: "hq0", projectKey: "acme/repo" });
  assert.deepEqual(entryA.rawQuestions, []);
});

test("R3 L1: SSE question.opened and question.answered while Inbox pill is open do not advance inbox snapshot time or questionsLoaded", async () => {
  const state = makeClientState();
  // Keep initial fetches hanging so the inbox entry is never marked loaded by a full snapshot.
  state.hang = true;
  const h = makeHarness(state);
  const keyA = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:A" });
  // Seed thread A with a clean empty snapshot at t=200.
  state.store.setQuestions(
    keyA,
    [],
    { nowMs: 200, meta: { scope: "thread", chatKey: "hq0:A", threadId: "A", environmentId: "hq0", projectKey: "acme/repo" } },
  );

  // Mount the Inbox pill.
  h.renderOnce({ scope: "inbox" });
  h.React.flushEffects();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(state.store.getInbox(), null);

  // 1) question.opened arrives while Inbox is mounted.
  const qA = mkQuestion("q-inbox-a", "A");
  const qB = mkQuestion("q-inbox-b", "B");
  for (const listener of [...state.subs]) {
    listener.onEvent({ kind: "question.opened", question: qB }, "1", "question.opened");
  }
  await new Promise((r) => setTimeout(r, 15));
  const inboxAfterOpen = state.store.getInbox();
  assert.ok(inboxAfterOpen, "upsertQuestion should create the inbox entry");
  assert.equal(inboxAfterOpen.questionsLoaded, false, "question.opened must not flip inbox questionsLoaded to true");
  assert.equal(inboxAfterOpen.questionsUpdatedAt, 0, "question.opened must not advance inbox questionsUpdatedAt");

  // 2) Pre-seed a stale inbox snapshot at t=100 (older than thread A's t=200),
  //    then emit question.answered for qB while Inbox is mounted.
  state.store.setInboxQuestions([qA, qB], { nowMs: 100 });
  assert.equal(state.store.getInbox().questionsUpdatedAt, 100);
  for (const listener of [...state.subs]) {
    listener.onEvent({ kind: "question.answered", question: qB, id: qB.id }, "2", "question.answered");
  }
  await new Promise((r) => setTimeout(r, 15));
  const inboxAfterAnswer = state.store.getInbox();
  assert.equal(inboxAfterAnswer.questionsUpdatedAt, 100, "question.answered must not advance inbox questionsUpdatedAt");
  assert.equal(
    inboxAfterAnswer.rawQuestions.some((q) => q.id === qB.id),
    false,
    "pruneQuestion must still remove the answered question from inbox",
  );

  // 3) Switching to thread A must not flash a stale count from the older inbox snapshot.
  const firstCommitA = h.renderOnce(mkCtx("A"));
  assert.doesNotMatch(firstCommitA, /\b1\b/, "switching to thread A must not flash stale inbox count");
  assert.deepEqual(state.store.get(keyA).rawQuestions, []);
  h.done();
});

test("cold thread renders SSE-seeded/partial inbox questions synchronously without advancing inbox snapshot (mo-fnly1k)", async () => {
  const state = makeClientState();
  // Keep per-thread fetch hanging so any visible count must come synchronously from memory.
  state.hang = true;
  const h = makeHarness(state);

  const qCold = mkQuestion("q-cold-b", "COLD-B", {
    project: "acme/repo",
    title: "Cold thread question",
  });
  const qOtherProject = mkQuestion("q-other-proj", "OTHER-X", {
    project: "other/repo",
    title: "Other project question",
  });

  // Seed via seedInboxQuestions (non-authoritative: keeps questionsLoaded=false, questionsUpdatedAt=0).
  assert.equal(state.store.seedInboxQuestions([qCold, qOtherProject], { nowMs: 500 }), true);
  assert.equal(state.store.getInbox().questionsLoaded, false);
  assert.equal(state.store.getInbox().questionsUpdatedAt, 0);

  // Switch straight to a NEVER-VISITED cold thread while its per-thread fetch hangs forever.
  const firstCommitCold = h.renderOnce(mkCtx("COLD-B", { projectKey: "acme/repo" }));
  assert.match(firstCommitCold, /\b1\b/, "cold thread pill must show exact count=1 synchronously on initial frame");
  assert.doesNotMatch(firstCommitCold, /Other project question/, "must never leak another project's question");

  // Switching to another cold thread with NO matching questions must show 0 / empty (no cross-thread bleed).
  const firstCommitEmpty = h.renderOnce(mkCtx("COLD-EMPTY", { projectKey: "acme/repo" }));
  assert.doesNotMatch(firstCommitEmpty, /Cold thread question/, "must not leak previous cold thread's question");
  assert.doesNotMatch(firstCommitEmpty, /\b1\b/, "empty cold thread must not show another thread's count");
  h.done();
});

test("cold thread derives active and waiting tasks synchronously from cached same-project allItems (mo-fnly1k)", () => {
  const state = makeClientState();
  state.hang = true;
  const h = makeHarness(state);

  const keyWarm = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:WARM" });
  const coldTaskRunning = {
    id: "mo-cold-run",
    title: "Cold running task",
    project: "acme/repo",
    status: "in_progress",
    leaseThreadLink: "t3-thread://v2/hq0/COLD-TASKS",
    updatedAt: "2026-12-29T10:00:00Z",
  };
  const coldTaskWaiting = {
    id: "mo-cold-wait",
    title: "Cold waiting task",
    project: "acme/repo",
    status: "ready_for_test",
    leaseThreadLink: "t3-thread://v2/hq0/COLD-TASKS",
    updatedAt: "2026-12-29T10:01:00Z",
  };
  const otherThreadTask = {
    id: "mo-other-run",
    title: "Other thread running task",
    project: "acme/repo",
    status: "in_progress",
    leaseThreadLink: "t3-thread://v2/hq0/WARM",
    updatedAt: "2026-12-29T10:02:00Z",
  };
  const otherProjectTask = {
    id: "mo-diff-proj",
    title: "Different project task",
    project: "other/repo",
    status: "in_progress",
    leaseThreadLink: "t3-thread://v2/hq0/COLD-TASKS",
    updatedAt: "2026-12-29T10:03:00Z",
  };

  state.store.setFeed(
    keyWarm,
    {
      loaded: true,
      project: "acme/repo",
      allItems: [coldTaskRunning, coldTaskWaiting, otherThreadTask],
      scopedItems: [otherThreadTask],
      activeTasks: [otherThreadTask],
      waitingTasks: [],
      treeThreadKeys: ["hq0:WARM"],
      activeTreeIssueIds: [],
    },
    { meta: { scope: "thread", chatKey: "hq0:WARM", threadId: "WARM", environmentId: "hq0", projectKey: "acme/repo" } },
  );
  state.store.setFeed(
    makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:OTHER-PROJ" }),
    {
      loaded: true,
      project: "other/repo",
      allItems: [otherProjectTask],
      scopedItems: [otherProjectTask],
      activeTasks: [otherProjectTask],
      waitingTasks: [],
      treeThreadKeys: ["hq0:OTHER-PROJ"],
      activeTreeIssueIds: [],
    },
    { meta: { scope: "thread", chatKey: "hq0:OTHER-PROJ", threadId: "OTHER-PROJ", environmentId: "hq0", projectKey: "other/repo" } },
  );

  // Switch to COLD-TASKS (never visited, per-thread fetch hangs forever).
  const firstCommit = h.renderOnce(mkCtx("COLD-TASKS", { projectKey: "acme/repo" }));
  assert.match(firstCommit, /Cold running task/, "must show cold thread's active task synchronously on frame 0");
  assert.doesNotMatch(firstCommit, /Other thread running task/, "must not leak warm thread task into cold thread");
  assert.doesNotMatch(firstCommit, /Different project task/, "must not leak another project's task into cold thread");

  // Also verify findFeedWithItems respects project scoping and never returns another project's feed.
  assert.equal(state.store.findFeedWithItems("acme/repo")?.project, "acme/repo");
  assert.equal(state.store.findFeedWithItems("unknown/repo"), null);
  h.done();
});

test("non-global-complete refresh seeds inbox without advancing questionsLoaded or questionsUpdatedAt (mo-fnly1k)", async () => {
  const state = makeClientState();
  const h = makeHarness(state);
  const qA = mkQuestion("q-partial-a", "A");
  const qB = mkQuestion("q-partial-b", "B");
  state.questions = [qA, qB];
  state.qmeta = { complete: false, globalComplete: false, directComplete: true, truncated: true };

  h.renderOnce(mkCtx("A"));
  h.React.flushEffects();
  await new Promise((r) => setTimeout(r, 25));

  const inbox = state.store.getInbox();
  assert.ok(inbox, "partial/truncated fetch must still seed inbox for cold threads");
  assert.equal(inbox.questionsLoaded, false, "must NOT mark inbox questionsLoaded true on partial fetch");
  assert.equal(inbox.questionsUpdatedAt, 0, "must NOT advance inbox questionsUpdatedAt on partial fetch");
  assert.ok(inbox.rawQuestions.some((q) => q.id === "q-partial-b"), "cold thread B's question must be seeded in inbox");

  // Now switch to cold thread B while its fetch hangs — it must render q-partial-b synchronously on frame 0!
  state.hang = true;
  const firstCommitB = h.renderOnce(mkCtx("B"));
  assert.match(firstCommitB, /\b1\b/, "cold thread B must show count=1 synchronously before fetch resolves");
  h.done();
});
