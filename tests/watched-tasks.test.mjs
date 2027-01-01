import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  MAX_WATCHED_ISSUES_CACHE_ENTRIES,
  WATCHED_ISSUES_DEFAULT_LIMIT,
  createMomentoApiClient,
  isWatchedIssueCompleted,
  isWatchedIssueIgnoredEvent,
  isWatchedIssueRefreshEvent,
  partitionWatchedIssues,
  sanitizeWatchedIssueUrl,
} from "../src/momento-api-client.mjs";
import {
  buildWatchedIssuesTree,
  createWatchedTasksComponent,
  formatWatchedLeaseState,
  formatWatchedTaskBadge,
  formatWatchedTaskEta,
  formatWatchedTaskEtaDetail,
  formatWatchedTaskIconTooltip,
  formatWatchedTaskPriority,
  formatWatchedTaskStatus,
  getWatchedIssueLeaseSummary,
  getWatchedTaskBadgeTone,
  getWatchedTaskPriorityTone,
  getWatchedTaskProgressRing,
  getWatchedTasksCopy,
  isWatchedIssueLeaseExpired,
  resolveWatchedTasksLocale,
} from "../src/watched-tasks.mjs";

const ORIGIN = "https://momento.example";

function makeJsonResponse(body, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (name) => (String(name).toLowerCase() === "content-type" ? "application/json" : null) },
    text: async () => JSON.stringify(body),
    json: async () => body,
  };
}

function makeMiniReact() {
  let states = [];
  let refs = [];
  let effects = [];
  let memos = [];
  let stateIdx = 0;
  let refIdx = 0;
  let effectIdx = 0;
  let memoIdx = 0;
  let pendingRender = null;

  const jsx = (type, props, key) => ({ type, props: props ?? {}, key: key ?? null });
  const jsxs = jsx;

  const React = {
    useState(initial) {
      const idx = stateIdx++;
      if (!(idx in states)) {
        states[idx] = typeof initial === "function" ? initial() : initial;
      }
      const setState = (next) => {
        states[idx] = typeof next === "function" ? next(states[idx]) : next;
        if (pendingRender) pendingRender();
      };
      return [states[idx], setState];
    },
    useRef(initial) {
      const idx = refIdx++;
      if (!(idx in refs)) refs[idx] = { current: initial };
      return refs[idx];
    },
    useMemo(factory, deps) {
      const idx = memoIdx++;
      const prev = memos[idx];
      const changed = !prev || !deps || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) memos[idx] = { value: factory(), deps };
      return memos[idx].value;
    },
    useEffect(fn, deps) {
      const idx = effectIdx++;
      const prev = effects[idx];
      const changed = !prev || !deps || deps.some((d, i) => !Object.is(d, prev.deps[i]));
      if (changed) {
        effects[idx] = { fn, deps, cleanup: prev?.cleanup, dirty: true };
      }
    },
  };

  function reset() {
    for (const e of effects) e?.cleanup?.();
    states = [];
    refs = [];
    effects = [];
    memos = [];
  }

  function render(Component, props) {
    let lastTree = null;
    const run = () => {
      stateIdx = 0;
      refIdx = 0;
      effectIdx = 0;
      memoIdx = 0;
      lastTree = Component(props);
      for (const e of effects) {
        if (e?.dirty) {
          e.dirty = false;
          e.cleanup?.();
          e.cleanup = e.fn();
        }
      }
      return lastTree;
    };
    pendingRender = run;
    return run();
  }

  return { React, jsx, jsxs, render, reset };
}

function findNodes(node, predicate, out = []) {
  if (!node || typeof node !== "object") return out;
  if (predicate(node)) out.push(node);
  const children = node.props?.children;
  if (Array.isArray(children)) {
    for (const c of children) findNodes(c, predicate, out);
  } else if (children && typeof children === "object") {
    findNodes(children, predicate, out);
  }
  return out;
}

function textOf(node) {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  return textOf(node.props?.children);
}

describe("Momento watched-issues API client helpers (mo-aenf56)", () => {
  it("fetches, normalises real WatchedIssueSummary payloads using issue_id and optional ref", async () => {
    const requests = [];
    const client = createMomentoApiClient({
      origin: ORIGIN,
      tokenExchangeImpl: async () => ({ token: "tok", expiresIn: 600 }),
      fetchImpl: async (url, init) => {
        requests.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ?? null });
        return makeJsonResponse({
          items: [
            {
              issue_id: "mo-projA-0250",
              ref: "0.250",
              project: "ThomasMcFarlane/alpha",
              title: "Alpha shared ref task",
              kind: "task",
              status: "in_progress",
              priority: "P1",
              parent_ref: "mo-epic01",
              updated_at: "2026-12-29T10:00:00Z",
              finished_at: null,
              watched_at: "2026-12-29T09:00:00Z",
              note: "owner tracking",
              open_question_count: 2,
              url: `${ORIGIN}/issues/mo-projA-0250`,
            },
            {
              issue_id: "mo-projB-0250",
              ref: "0.250",
              project: "ThomasMcFarlane/beta",
              title: "Beta shared ref task",
              status: "ready_for_test",
              priority: "P0",
              url: `${ORIGIN}/issues/mo-projB-0250`,
            },
            {
              issue_id: "mo-noref-1",
              project: "ThomasMcFarlane/t3-infinity",
              title: "Task without ref",
              status: "superseded",
              priority: "P2",
              url: "javascript:alert(1)",
            },
          ],
        });
      },
    });

    const items = await client.fetchWatchedIssues({ threadKey: "thread-1", includeCompleted: true, limit: 25 });
    assert.equal(items.length, 3);
    assert.equal(items[0].issue_id, "mo-projA-0250");
    assert.equal(items[0].ref, "0.250");
    assert.equal(items[1].issue_id, "mo-projB-0250");
    assert.equal(items[1].ref, "0.250");
    assert.notEqual(items[0].issue_id, items[1].issue_id);
    assert.equal(items[2].issue_id, "mo-noref-1");
    assert.equal(items[2].ref, null);
    assert.equal(items[2].url, null);
    assert.match(requests[0].url, /\/api\/v1\/watched-issues\?thread_key=thread-1&include_completed=true&limit=25$/);
    assert.deepEqual(client.getCachedWatchedIssues("thread-1"), items);
  });

  it("clears watched-issues cache on invalidateToken and 401/403 responses", async () => {
    let status = 200;
    const client = createMomentoApiClient({
      origin: ORIGIN,
      tokenExchangeImpl: async () => ({ token: "tok-1", expiresIn: 600 }),
      fetchImpl: async () => {
        if (status === 200) {
          return makeJsonResponse({
            items: [{ issue_id: "iss-cache-1", title: "Cached", status: "in_progress" }],
          });
        }
        return makeJsonResponse({ error: "forbidden" }, status);
      },
    });

    await client.fetchWatchedIssues({ threadKey: "t-auth" });
    assert.equal(client.getCachedWatchedIssues("t-auth")?.length, 1);

    client.invalidateToken();
    assert.equal(client.getCachedWatchedIssues("t-auth"), null);

    await client.fetchWatchedIssues({ threadKey: "t-auth" });
    assert.equal(client.getCachedWatchedIssues("t-auth")?.length, 1);

    status = 403;
    await assert.rejects(() => client.fetchWatchedIssues({ threadKey: "t-auth" }));
    assert.equal(client.getCachedWatchedIssues("t-auth"), null);
  });

  it("defaults WATCHED_ISSUES_DEFAULT_LIMIT to 100", () => {
    assert.equal(WATCHED_ISSUES_DEFAULT_LIMIT, 100);
  });

  it("supports watchIssue and unwatchIssue endpoints", async () => {
    const calls = [];
    const client = createMomentoApiClient({
      origin: ORIGIN,
      tokenExchangeImpl: async () => ({ token: "tok", expiresIn: 600 }),
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ? JSON.parse(init.body) : null });
        if (init?.method === "DELETE") return { ok: true, status: 204, headers: { get: () => null }, text: async () => "" };
        return makeJsonResponse({ ok: true });
      },
    });

    await client.watchIssue({ issueId: "iss-1", threadKey: "t-1", threadLink: "t3-thread://t-1", note: "watch me" });
    await client.unwatchIssue({ issueId: "iss-1", threadKey: "t-1" });

    assert.equal(calls[0].method, "POST");
    assert.equal(calls[0].url, `${ORIGIN}/api/v1/watched-issues`);
    assert.deepEqual(calls[0].body, {
      issue_id: "iss-1",
      thread_key: "t-1",
      thread_link: "t3-thread://t-1",
      note: "watch me",
    });
    assert.equal(calls[1].method, "DELETE");
    assert.equal(calls[1].url, `${ORIGIN}/api/v1/watched-issues/iss-1?thread_key=t-1`);
  });

  it("bounds the watched-issues cache to MAX_WATCHED_ISSUES_CACHE_ENTRIES", async () => {
    const client = createMomentoApiClient({
      origin: ORIGIN,
      tokenExchangeImpl: async () => ({ token: "tok", expiresIn: 600 }),
      fetchImpl: async () => makeJsonResponse({ items: [] }),
    });
    for (let i = 0; i < MAX_WATCHED_ISSUES_CACHE_ENTRIES + 5; i += 1) {
      await client.fetchWatchedIssues({ threadKey: `thread-${i}` });
    }
    assert.equal(client.getCachedWatchedIssues("thread-0"), null);
    assert.deepEqual(client.getCachedWatchedIssues(`thread-${MAX_WATCHED_ISSUES_CACHE_ENTRIES + 4}`), []);
  });

  it("validates URLs, completion status (incl. superseded), partitioning, and real SSE refresh events", () => {
    assert.equal(sanitizeWatchedIssueUrl("https://momento.example/issues/1", ORIGIN), "https://momento.example/issues/1");
    assert.equal(sanitizeWatchedIssueUrl("http://momento.example/issues/1", ORIGIN), null);
    assert.equal(sanitizeWatchedIssueUrl("https://evil.example/issues/1", ORIGIN), null);
    assert.equal(sanitizeWatchedIssueUrl("javascript:alert(1)", ORIGIN), null);

    assert.equal(isWatchedIssueCompleted({ status: "done" }), true);
    assert.equal(isWatchedIssueCompleted({ status: "closed" }), true);
    assert.equal(isWatchedIssueCompleted({ status: "cancelled" }), true);
    assert.equal(isWatchedIssueCompleted({ status: "superseded" }), true);
    assert.equal(isWatchedIssueCompleted({ status: "parked" }), false);
    assert.equal(isWatchedIssueCompleted({ status: "in_progress" }), false);

    const { active, completed } = partitionWatchedIssues([
      { issue_id: "1", status: "in_progress" },
      { issue_id: "2", status: "done" },
      { issue_id: "3", status: "parked" },
      { issue_id: "4", status: "superseded" },
    ]);
    assert.deepEqual(active.map((i) => i.issue_id), ["1", "3"]);
    assert.deepEqual(completed.map((i) => i.issue_id), ["2", "4"]);

    assert.equal(isWatchedIssueRefreshEvent({ type: "issue_watch_added" }), true);
    assert.equal(isWatchedIssueRefreshEvent({ type: "transitioned" }), true);
    assert.equal(isWatchedIssueRefreshEvent({ type: "fields_updated" }), true);
    assert.equal(isWatchedIssueRefreshEvent({ type: "question.opened" }), true);
    assert.equal(isWatchedIssueRefreshEvent({ type: "question.answered" }), true);
    assert.equal(isWatchedIssueRefreshEvent({ type: "comment_added" }), true);
    assert.equal(isWatchedIssueRefreshEvent({ kind: "issue_status_changed" }), true);
    assert.equal(isWatchedIssueRefreshEvent(null, "issue_watch_added"), true);
    assert.equal(isWatchedIssueRefreshEvent({ type: "lease.heartbeat" }), false);
    assert.equal(isWatchedIssueRefreshEvent({ type: "unrelated.event" }), false);
    assert.equal(isWatchedIssueIgnoredEvent({ type: "question.draft_updated" }), true);
    assert.equal(isWatchedIssueIgnoredEvent({ type: "approval.expired" }), true);
    assert.equal(isWatchedIssueIgnoredEvent({ type: "approval_expired" }), true);
    assert.equal(isWatchedIssueIgnoredEvent({ type: "transitioned" }), false);
  });
});

describe("Desktop WatchedTasksSection helpers and rendering (mo-aenf56)", () => {
  it("supports en-GB and th i18n with explicit text status badges", () => {
    assert.equal(resolveWatchedTasksLocale("en-GB"), "en-GB");
    assert.equal(resolveWatchedTasksLocale("th-TH"), "th");
    assert.equal(getWatchedTasksCopy("en-GB").title, "Watched tasks");
    assert.equal(getWatchedTasksCopy("th").title, "งานที่ติดตาม");
    assert.equal(getWatchedTasksCopy("en-GB").completedToggle(3), "Completed (3)");
    assert.equal(getWatchedTasksCopy("th").completedToggle(3), "เสร็จสิ้น (3)");

    assert.equal(formatWatchedTaskBadge("in_progress", "P1", "en-GB"), "In Progress · P1");
    assert.equal(formatWatchedTaskBadge("ready_for_test", "P0", "en-GB"), "Ready for Test · P0");
    assert.equal(formatWatchedTaskBadge("blocked_on_owner", "P0", "en-GB"), "Waiting for owner · P0");
    assert.equal(formatWatchedTaskBadge("blocked_on_owner", "P0", "th"), "รอเจ้าของ · P0");
    assert.equal(formatWatchedTaskBadge("superseded", null, "en-GB"), "Superseded");
    assert.equal(formatWatchedTaskBadge("superseded", null, "th"), "ถูกแทนที่");
    assert.equal(formatWatchedTaskBadge("parked", null, "en-GB"), "Parked");
    assert.equal(formatWatchedTaskBadge("parked", null, "th"), "พักไว้");
    assert.equal(formatWatchedTaskBadge("done", "P1", "en-GB"), "Done · P1");
    assert.equal(formatWatchedTaskBadge("in_progress", "P1", "th"), "กำลังดำเนินการ · P1");
    assert.equal(formatWatchedTaskStatus("custom_state", "en-GB"), "Custom State");
    assert.equal(getWatchedTaskBadgeTone("ready_for_test"), "ready");
    assert.equal(getWatchedTaskBadgeTone("blocked_on_owner"), "blocked");
    assert.equal(getWatchedTaskBadgeTone("superseded"), "done");
    assert.equal(getWatchedTaskBadgeTone("parked"), "waiting");
  });

  it("renders real issue_id items including colliding refs, no-ref items, safe links, and auto-collapsed Completed (N)", async () => {
    const sample = [
      {
        issue_id: "iss-alpha-250",
        ref: "0.250",
        title: "Alpha 0.250",
        status: "in_progress",
        priority: "P1",
        open_question_count: 1,
        url: `${ORIGIN}/issues/iss-alpha-250`,
      },
      {
        issue_id: "iss-beta-250",
        ref: "0.250",
        title: "Beta 0.250",
        status: "ready_for_test",
        priority: "P0",
        open_question_count: 0,
        url: "https://evil.example/steal",
      },
      {
        issue_id: "iss-noref",
        ref: null,
        title: "No ref item",
        status: "superseded",
        priority: "P2",
        open_question_count: 0,
        url: `${ORIGIN}/issues/iss-noref`,
      },
    ];

    let liveOpts = null;
    const mockClient = {
      origin: ORIGIN,
      getCachedWatchedIssues: () => sample,
      fetchWatchedIssues: async () => sample,
      startLiveUpdates: (opts) => {
        liveOpts = opts;
        return () => {};
      },
    };

    const h = makeMiniReact();
    const Comp = createWatchedTasksComponent(h.React, h.jsx, h.jsxs, {
      client: mockClient,
      locale: "en-GB",
    });

    const tree = h.render(Comp, { threadId: "inbox-thread-1", locale: "en-GB" });
    await Promise.resolve();

    const activeItems = findNodes(tree, (n) => n.props?.["data-t3-wt-item"]);
    assert.deepEqual(activeItems.map((n) => n.key), ["active:iss-alpha-250", "active:iss-beta-250"]);

    const links = findNodes(tree, (n) => n.type === "a");
    assert.equal(links.length, 1);
    assert.equal(links[0].props.href, `${ORIGIN}/issues/iss-alpha-250`);

    assert.equal(findNodes(tree, (n) => n.props?.["data-t3-wt-completed-list"]).length, 0);
    const toggle = findNodes(tree, (n) => n.props?.["data-t3-wt-completed-toggle"])[0];
    assert.equal(textOf(toggle).includes("Completed (1)"), true);

    toggle.props.onClick();
    const expandedTree = h.render(Comp, { threadId: "inbox-thread-1", locale: "en-GB" });
    // Option B: NO status text pills on rows; status + progress conveyed via left icon tooltip.
    assert.equal(findNodes(expandedTree, (n) => n.props?.["data-t3-wt-status-badge"]).length, 0);
    const completedRings = findNodes(expandedTree, (n) => n.props?.["data-t3-wt-ring"]);
    assert.equal(completedRings.some((r) => String(r.props?.title || "").includes("Superseded")), true);
    const completedPriorities = findNodes(expandedTree, (n) => n.props?.["data-t3-wt-priority-badge"]).map(textOf);
    assert.equal(completedPriorities.includes("P2"), true);

    assert.equal(typeof liveOpts?.onEvent, "function");
    assert.equal(liveOpts.onEvent({ type: "transitioned" }), true);
    h.reset();
  });

  it("coalesces concurrent refreshes instead of aborting in-flight requests", async () => {
    let calls = 0;
    let aborted = 0;
    const resolvers = [];
    let liveOpts = null;
    const mockClient = {
      origin: ORIGIN,
      getCachedWatchedIssues: () => null,
      fetchWatchedIssues: (_opts, signal) => {
        calls += 1;
        signal?.addEventListener("abort", () => {
          aborted += 1;
        });
        return new Promise((resolve) => {
          resolvers.push(resolve);
        });
      },
      startLiveUpdates: (opts) => {
        liveOpts = opts;
        return () => {};
      },
    };

    const h = makeMiniReact();
    const Comp = createWatchedTasksComponent(h.React, h.jsx, h.jsxs, {
      client: mockClient,
      locale: "en-GB",
    });

    h.render(Comp, { threadId: "t-coal", locale: "en-GB" });
    assert.equal(calls, 1);

    // Trigger multiple SSE events while first request is in flight.
    liveOpts.onEvent({ type: "transitioned" });
    liveOpts.onEvent({ type: "fields_updated" });
    liveOpts.onEvent({ type: "question.opened" });
    assert.equal(aborted, 0);
    assert.equal(calls, 1);

    // Finish first request -> exactly one trailing refresh should run.
    resolvers[0]([{ issue_id: "i1", title: "First", status: "in_progress" }]);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls, 2);

    resolvers[1]([{ issue_id: "i2", title: "Second", status: "in_progress" }]);
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(calls, 2);
    h.reset();
  });

  it("never flashes thread A tasks when switching to thread B", async () => {
    const mockClient = {
      origin: ORIGIN,
      getCachedWatchedIssues: (id) => (id === "thread-a"
        ? [{ issue_id: "a-only", ref: "mo-a", title: "Thread A item", status: "in_progress" }]
        : null),
      fetchWatchedIssues: async ({ threadKey }) => (threadKey === "thread-a"
        ? [{ issue_id: "a-only", ref: "mo-a", title: "Thread A item", status: "in_progress" }]
        : []),
      startLiveUpdates: () => () => {},
    };

    const h = makeMiniReact();
    const Comp = createWatchedTasksComponent(h.React, h.jsx, h.jsxs, {
      client: mockClient,
      locale: "en-GB",
    });

    const treeA = h.render(Comp, { threadId: "thread-a", locale: "en-GB" });
    assert.equal(findNodes(treeA, (n) => n.props?.["data-t3-wt-item"] === "a-only").length, 1);

    const treeBFirstRender = h.render(Comp, { threadId: "thread-b", locale: "en-GB" });
    assert.equal(findNodes(treeBFirstRender, (n) => n.props?.["data-t3-wt-item"] === "a-only").length, 0);
    h.reset();
  });

  it("clears items on 401/403 auth errors and retains them on transient errors", async () => {
    const cached = [
      { issue_id: "k1", ref: "mo-keep1", title: "Keep visible", status: "in_progress", priority: "P0", url: null },
    ];
    let errToThrow = new Error("Network down");
    const mockClient = {
      origin: ORIGIN,
      getCachedWatchedIssues: () => cached,
      fetchWatchedIssues: async () => {
        throw errToThrow;
      },
      startLiveUpdates: () => () => {},
    };

    const h = makeMiniReact();
    const Comp = createWatchedTasksComponent(h.React, h.jsx, h.jsxs, {
      client: mockClient,
      locale: "th",
    });

    h.render(Comp, { threadId: "t-err", locale: "th" });
    await new Promise((r) => setTimeout(r, 10));
    const afterTransient = h.render(Comp, { threadId: "t-err", locale: "th" });
    assert.equal(findNodes(afterTransient, (n) => n.props?.["data-t3-wt-item"] === "k1").length, 1);
    assert.equal(textOf(findNodes(afterTransient, (n) => n.props?.["data-t3-wt-sync-paused"])[0]), "หยุดซิงก์ชั่วคราว");

    errToThrow = Object.assign(new Error("Unauthorized"), { status: 401 });
    h.render(Comp, { threadId: "t-auth-err", locale: "en-GB" });
    await new Promise((r) => setTimeout(r, 10));
    const afterAuth = h.render(Comp, { threadId: "t-auth-err", locale: "en-GB" });
    assert.equal(findNodes(afterAuth, (n) => n.props?.["data-t3-wt-item"] === "k1").length, 0);
    assert.equal(findNodes(afterAuth, (n) => n.props?.["data-t3-wt-sync-paused"]).length, 1);
    h.reset();
  });

  it("shares MomentoApiClient live-update stream with pill without extra pill refreshes or double fetches", async () => {
    let watchedFetchCount = 0;
    let pillFullRefreshes = 0;
    let sseController = null;

    const encoder = new TextEncoder();
    const emitSse = (eventType, data = {}) => {
      const frame = `event: ${eventType}\ndata: ${JSON.stringify({ type: eventType, ...data })}\n\n`;
      sseController.enqueue(encoder.encode(frame));
    };

    const mockFetch = async (url) => {
      const urlStr = String(url);
      if (urlStr.includes("/api/v1/events/stream")) {
        const body = new ReadableStream({
          start(controller) {
            sseController = controller;
          },
        });
        return new Response(body, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      if (urlStr.includes("/api/v1/watched-issues")) {
        watchedFetchCount += 1;
        return new Response(JSON.stringify({ items: [{ issue_id: "i-1", ref: "mo-1", title: "One", status: "in_progress" }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
    };

    const client = createMomentoApiClient({
      origin: ORIGIN,
      fetchImpl: mockFetch,
      tokenExchangeImpl: async () => ({ token: "tok-shared-sse", expiresIn: 600 }),
      pollIntervalMs: 0,
      sseDebounceMs: 25,
      sseMinHealthyMs: 0,
    });

    // Attach a stand-in pill listener matching src/native-bottom-pill.mjs return semantics.
    const pillHandledTypes = new Set([
      "question.answered",
      "question.cancelled",
      "question.dismissed",
      "question.expired",
      "approval.expired",
      "question.draft_updated",
      "question.opened",
      "question.created",
    ]);
    const stopPill = client.startLiveUpdates({
      intervalMs: 0,
      onEvent: (evt, _id, eventName) => {
        const kind = String(evt?.kind || evt?.type || eventName || "").toLowerCase();
        return pillHandledTypes.has(kind);
      },
      onRefresh: () => {
        pillFullRefreshes += 1;
      },
    });

    const h = makeMiniReact();
    const Comp = createWatchedTasksComponent(h.React, h.jsx, h.jsxs, {
      client,
      locale: "en-GB",
      pollIntervalMs: 0,
    });

    h.render(Comp, { threadId: "t-shared", locale: "en-GB" });
    await new Promise((r) => setTimeout(r, 30));
    assert.ok(sseController, "SSE stream should be open");

    // Baseline counts after initial mount.
    const baseWatched = watchedFetchCount;
    assert.ok(baseWatched >= 1, "initial mount must fetch watched issues");
    assert.equal(pillFullRefreshes, 0);

    // 5 question.draft_updated events -> 0 pill full refreshes and 0 watched-task fetches.
    for (let i = 0; i < 5; i += 1) {
      emitSse("question.draft_updated", { question: { id: "q-1", draft_answers: {} } });
    }
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(pillFullRefreshes, 0, "draft_updated must not trigger pill full refreshes");
    assert.equal(watchedFetchCount - baseWatched, 0, "draft_updated must not trigger watched-task fetches");

    // 5 approval.expired events -> 0 pill full refreshes and 0 watched-task fetches.
    for (let i = 0; i < 5; i += 1) {
      emitSse("approval.expired", { question: { id: `q-a-${i}` } });
    }
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(pillFullRefreshes, 0, "approval.expired must not trigger pill full refreshes");
    assert.equal(watchedFetchCount - baseWatched, 0, "approval.expired must not trigger watched-task fetches");

    // 5 question.cancelled events -> 0 pill full refreshes.
    for (let i = 0; i < 5; i += 1) {
      emitSse("question.cancelled", { question: { id: `q-c-${i}` } });
    }
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(pillFullRefreshes, 0, "question.cancelled must not trigger pill full refreshes");

    // transitioned event -> 1 watched-task fetch (not 2).
    const beforeTransition = watchedFetchCount;
    emitSse("transitioned", { issue_id: "i-1" });
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(watchedFetchCount - beforeTransition, 1, "transitioned must trigger exactly 1 watched-task fetch");

    stopPill();
    h.reset();
    sseController.close();
  });

  it("keeps Sync paused on onOpen after a failed fetch until a recovery fetch succeeds", async () => {
    let shouldFail = true;
    let resolveRecovery = null;
    let fetchCalls = 0;
    let liveOpts = null;

    const mockClient = {
      origin: ORIGIN,
      getCachedWatchedIssues: () => null,
      fetchWatchedIssues: () => {
        fetchCalls += 1;
        if (shouldFail) {
          return Promise.reject(new Error("Temporary outage"));
        }
        return new Promise((resolve) => {
          resolveRecovery = resolve;
        });
      },
      startLiveUpdates: (opts) => {
        liveOpts = opts;
        return () => {};
      },
    };

    const h = makeMiniReact();
    const Comp = createWatchedTasksComponent(h.React, h.jsx, h.jsxs, {
      client: mockClient,
      locale: "en-GB",
    });

    h.render(Comp, { threadId: "t-recover", locale: "en-GB" });
    await new Promise((r) => setTimeout(r, 10));
    assert.equal(fetchCalls, 1);

    const pausedTree = h.render(Comp, { threadId: "t-recover", locale: "en-GB" });
    assert.equal(findNodes(pausedTree, (n) => n.props?.["data-t3-wt-sync-paused"]).length, 1);
    assert.equal(textOf(pausedTree).includes("No watched tasks"), false);

    // SSE reconnects while fetch is still in flight -> must trigger refresh and stay Sync paused.
    shouldFail = false;
    liveOpts.onOpen();
    assert.equal(fetchCalls, 2);
    const stillPausedTree = h.render(Comp, { threadId: "t-recover", locale: "en-GB" });
    assert.equal(findNodes(stillPausedTree, (n) => n.props?.["data-t3-wt-sync-paused"]).length, 1);

    // Recovery fetch resolves -> Sync paused clears.
    resolveRecovery([]);
    await new Promise((r) => setTimeout(r, 10));
    const recoveredTree = h.render(Comp, { threadId: "t-recover", locale: "en-GB" });
    assert.equal(findNodes(recoveredTree, (n) => n.props?.["data-t3-wt-sync-paused"]).length, 0);
    h.reset();
  });
});

describe("Watched tasks redesign and lease expiry (mo-7gxpyg, mo-ln1rgf)", () => {
  it("normalises progress, eta, and exact Momento lease expiry fields in API client", async () => {
    const client = createMomentoApiClient({
      origin: ORIGIN,
      tokenExchangeImpl: async () => ({ token: "tok", expiresIn: 600 }),
      fetchImpl: async () => makeJsonResponse({
        items: [
          {
            issue_id: "mo-ln1rgf",
            ref: "mo-ln1rgf",
            title: "Expired lease task",
            status: "todo",
            priority: "P1",
            progress: 42.6,
            eta: "2026-12-31T08:00:00Z",
            lease_expired: true,
            lease_expires_at: "2026-12-30T20:00:00Z",
            last_lease_outcome: "expired",
            last_lease_ended_at: "2026-12-30T20:05:00Z",
            url: `${ORIGIN}/issues/mo-ln1rgf`,
          },
          {
            issue_id: "mo-clamp",
            title: "Clamped progress",
            status: "in_progress",
            progress: 140,
            lease_expired: false,
            last_lease_outcome: "completed",
            lease: { outcome: "active", state: "held", expires_at: "2027-01-01T00:00:00Z" },
          },
        ],
      }),
    });

    const items = await client.fetchWatchedIssues({ threadKey: "t-lease" });
    assert.equal(items[0].progress, 43);
    assert.equal(items[0].eta, "2026-12-31T08:00:00Z");
    assert.equal(items[0].lease_expired, true);
    assert.equal(items[0].lease_expires_at, "2026-12-30T20:00:00Z");
    assert.equal(items[0].last_lease_outcome, "expired");
    assert.equal(items[0].last_lease_ended_at, "2026-12-30T20:05:00Z");

    assert.equal(items[1].progress, 100);
    assert.equal(items[1].lease_expired, false);
    assert.equal(items[1].last_lease_outcome, "completed");
    assert.equal(items[1].lease?.state, "held");
    assert.equal(items[1].lease?.expires_at, "2027-01-01T00:00:00Z");
  });

  it("detects lease expiry, computes progress rings, formats ETA, and supports en-GB/th copy", () => {
    const nowMs = Date.parse("2026-12-31T00:00:00Z");

    assert.equal(isWatchedIssueLeaseExpired({ status: "todo", lease_expired: true }, nowMs), true);
    assert.equal(isWatchedIssueLeaseExpired({ status: "todo", last_lease_outcome: "expired" }, nowMs), true);
    assert.equal(isWatchedIssueLeaseExpired({ status: "in_progress", lease_state: "expired" }, nowMs), true);
    assert.equal(isWatchedIssueLeaseExpired({ status: "in_progress", lease: { outcome: "expired" } }, nowMs), true);
    assert.equal(isWatchedIssueLeaseExpired({ status: "in_progress", lease_expires_at: "2026-12-30T23:00:00Z" }, nowMs), true);
    assert.equal(isWatchedIssueLeaseExpired({ status: "in_progress", lease_expires_at: "2026-12-31T02:00:00Z" }, nowMs), false);
    assert.equal(isWatchedIssueLeaseExpired({ status: "done", lease_expired: true }, nowMs), false);
    // Reclaimed tasks with explicit lease_expired: false must override historical last_lease_outcome: "expired".
    assert.equal(isWatchedIssueLeaseExpired({ status: "in_progress", lease_expired: false, last_lease_outcome: "expired" }, nowMs), false);
    assert.equal(isWatchedIssueLeaseExpired({ status: "todo", lease_expired: false, last_lease_outcome: "expired" }, nowMs), false);

    assert.deepEqual(getWatchedTaskProgressRing({ status: "todo", progress: 65 }, nowMs), {
      percent: 65,
      explicit: true,
      tone: "neutral",
      leaseExpired: false,
    });
    assert.deepEqual(getWatchedTaskProgressRing({ status: "todo", lease_expired: true }, nowMs), {
      percent: 0,
      explicit: false,
      tone: "expired",
      leaseExpired: true,
    });
    assert.deepEqual(getWatchedTaskProgressRing({ status: "in_progress" }, nowMs), {
      percent: 0,
      explicit: false,
      tone: "active",
      leaseExpired: false,
    });
    assert.deepEqual(getWatchedTaskProgressRing({ status: "ready_for_test" }, nowMs), {
      percent: 0,
      explicit: false,
      tone: "ready",
      leaseExpired: false,
    });
    assert.equal(getWatchedTaskProgressRing({ status: "done" }, nowMs).percent, 100);
    assert.equal(getWatchedTaskProgressRing({ status: "done" }, nowMs).explicit, false);

    assert.equal(formatWatchedTaskPriority("p0"), "P0");
    assert.equal(getWatchedTaskPriorityTone("P0"), "p0");
    assert.equal(getWatchedTaskPriorityTone("P1"), "p1");
    assert.equal(formatWatchedTaskEta("2026-12-31T00:05:00Z", "en-GB", nowMs), "in 5m");
    assert.equal(formatWatchedTaskEta("2026-12-31T00:05:00Z", "th", nowMs), "อีก 5 นาที");
    assert.equal(formatWatchedTaskEta("2026-12-31T02:00:00Z", "en-GB", nowMs), "in 2h");
    assert.equal(formatWatchedTaskEta("2026-12-31T02:00:00Z", "th", nowMs), "อีก 2 ชม.");
    assert.match(formatWatchedTaskEtaDetail("2026-12-31T02:00:00Z", "en-GB", nowMs), /ICT/);

    const leaseSummary = getWatchedIssueLeaseSummary(
      {
        status: "todo",
        lease_expired: true,
        last_lease_outcome: "expired",
        last_lease_ended_at: "2026-12-30T21:00:00Z",
      },
      "en-GB",
      nowMs,
    );
    assert.equal(leaseSummary.expired, true);
    assert.equal(leaseSummary.stateLabel, "Lease expired");
    assert.match(leaseSummary.detailText, /Expired .*ICT/);

    const thCopy = getWatchedTasksCopy("th");
    assert.equal(thCopy.leaseExpired, "สิทธิ์การจองหมดอายุ");
    assert.equal(thCopy.openInMomento, "เปิดใน Momento");

    // R2-B1: completed/released outcomes without an active lease must NOT show "Active".
    const completedSummary = getWatchedIssueLeaseSummary(
      { status: "ready_for_test", last_lease_outcome: "completed", lease_expired: false },
      "en-GB",
      nowMs,
    );
    assert.equal(completedSummary.expired, false);
    assert.equal(completedSummary.hasInfo, false);
    assert.equal(completedSummary.stateLabel, "No active lease");
    assert.equal(completedSummary.detailText, "No active lease");

    const releasedSummary = getWatchedIssueLeaseSummary(
      { status: "todo", last_lease_outcome: "released", lease_expired: false },
      "en-GB",
      nowMs,
    );
    assert.equal(releasedSummary.expired, false);
    assert.equal(releasedSummary.hasInfo, false);
    assert.equal(releasedSummary.stateLabel, "No active lease");
    assert.equal(releasedSummary.detailText, "No active lease");

    // Terminal statuses without an active lease must also omit the active claim lease line.
    const doneSummary = getWatchedIssueLeaseSummary(
      { status: "done", last_lease_outcome: "completed" },
      "en-GB",
      nowMs,
    );
    assert.equal(doneSummary.hasInfo, false);
    const cancelledSummary = getWatchedIssueLeaseSummary(
      { status: "cancelled", last_lease_outcome: "released" },
      "en-GB",
      nowMs,
    );
    assert.equal(cancelledSummary.hasInfo, false);

    // Reclaimed tasks with lease_expired: false and a future lease_expires_at show Active with countdown.
    const reclaimedFromExpired = getWatchedIssueLeaseSummary(
      {
        status: "in_progress",
        lease_expired: false,
        last_lease_outcome: "expired",
        lease_expires_at: "2026-12-31T02:00:00Z",
      },
      "en-GB",
      nowMs,
    );
    assert.equal(reclaimedFromExpired.expired, false);
    assert.equal(reclaimedFromExpired.hasInfo, true);
    assert.equal(reclaimedFromExpired.stateLabel, "Active");
    assert.match(reclaimedFromExpired.detailText, /^Active · Expires in 2h \(.*ICT/);

    const reclaimedTh = getWatchedIssueLeaseSummary(
      {
        status: "in_progress",
        lease_expired: false,
        last_lease_outcome: "reclaimed",
        lease_expires_at: "2026-12-31T02:00:00Z",
      },
      "th",
      nowMs,
    );
    assert.equal(reclaimedTh.expired, false);
    assert.equal(reclaimedTh.hasInfo, true);
    assert.equal(reclaimedTh.stateLabel, "ใช้งานอยู่");
    assert.match(reclaimedTh.detailText, /อีก 2 ชม\./);

    // Known lease_state values must localise cleanly into Thai without leaking English strings.
    assert.equal(formatWatchedLeaseState("active", "th"), "ใช้งานอยู่");
    assert.equal(formatWatchedLeaseState("expired", "th"), "สิทธิ์การจองหมดอายุ");
    assert.equal(formatWatchedLeaseState("released", "th"), "ปล่อยสิทธิ์แล้ว");
    assert.equal(formatWatchedLeaseState("completed", "th"), "เสร็จสิ้นแล้ว");
    assert.equal(formatWatchedLeaseState("reclaimed", "th"), "ดึงสิทธิ์คืนแล้ว");
    const explicitActiveTh = getWatchedIssueLeaseSummary({ status: "in_progress", lease_state: "active" }, "th", nowMs);
    assert.equal(explicitActiveTh.hasInfo, true);
    assert.equal(explicitActiveTh.stateLabel, "ใช้งานอยู่");
    const releasedStateTh = getWatchedIssueLeaseSummary({ status: "todo", lease_state: "released" }, "th", nowMs);
    assert.equal(releasedStateTh.hasInfo, false);
    assert.equal(releasedStateTh.stateLabel, "ปล่อยสิทธิ์แล้ว");
  });

  it("renders Option B flat row layout (no status text pill, priority top-right, ETA left + ref right), progress ring tooltip, and opens detail popover on click", async () => {
    const sample = [
      {
        issue_id: "mo-ln1rgf",
        ref: "mo-ln1rgf",
        title: "A very long watched task title that must ellipsise in the row and unwrap inside the popover",
        status: "todo",
        priority: "P1",
        progress: 25,
        eta: "2026-12-31T08:00:00Z",
        lease_expired: true,
        last_lease_outcome: "expired",
        last_lease_ended_at: "2026-12-30T20:05:00Z",
        open_question_count: 2,
        url: `${ORIGIN}/issues/mo-ln1rgf`,
      },
    ];

    const mockClient = {
      origin: ORIGIN,
      getCachedWatchedIssues: () => sample,
      fetchWatchedIssues: async () => sample,
      startLiveUpdates: () => () => {},
    };

    const h = makeMiniReact();
    const Comp = createWatchedTasksComponent(h.React, h.jsx, h.jsxs, {
      client: mockClient,
      locale: "en-GB",
    });

    const tree = h.render(Comp, { threadId: "t-redesign", locale: "en-GB" });
    await Promise.resolve();

    // No status text pill on row.
    assert.equal(findNodes(tree, (n) => n.props?.["data-t3-wt-status-badge"]).length, 0);
    const priorityBadge = findNodes(tree, (n) => n.props?.["data-t3-wt-priority-badge"])[0];
    const expiredIndicator = findNodes(tree, (n) => n.props?.["data-t3-wt-lease-expired"])[0];
    const refNode = findNodes(tree, (n) => n.props?.["data-t3-wt-ref"])[0];
    const etaNode = findNodes(tree, (n) => n.props?.["data-t3-wt-eta"])[0];
    const ring = findNodes(tree, (n) => n.props?.["data-t3-wt-ring"])[0];

    assert.equal(textOf(priorityBadge), "P1");
    assert.equal(textOf(expiredIndicator), "Lease expired");
    assert.equal(textOf(refNode), "mo-ln1rgf");
    assert.ok(etaNode, "ETA should appear on row 2 left");
    assert.equal(ring.props["data-t3-wt-ring"], "expired");
    assert.equal(ring.props["data-t3-wt-progress"], "25");
    assert.match(ring.props.title, /^To Do · 25% · Lease expired$/);
    assert.equal(ring.props["aria-label"], ring.props.title);

    const row = findNodes(tree, (n) => n.props?.["data-t3-wt-item"] === "mo-ln1rgf")[0];
    row.props.onClick({ preventDefault() {} });

    const openedTree = h.render(Comp, { threadId: "t-redesign", locale: "en-GB" });
    const popover = findNodes(openedTree, (n) => n.props?.["data-t3-wt-popover"] === "mo-ln1rgf")[0];
    assert.ok(popover, "clicking a row should open the detail popover");
    assert.match(textOf(popover), /To Do/);
    assert.match(textOf(popover), /25%/);
    assert.match(textOf(popover), /Lease expired/);
    assert.match(textOf(popover), /Expired /);
    assert.match(textOf(popover), /Open in Momento/);
    h.reset();
  });

  it("hides progress percentage when progress is omitted from API", async () => {
    const sample = [
      {
        issue_id: "mo-no-pct",
        ref: "mo-no-pct",
        title: "No explicit progress",
        status: "in_progress",
        priority: "P2",
        url: null,
      },
    ];
    const mockClient = {
      origin: ORIGIN,
      getCachedWatchedIssues: () => sample,
      fetchWatchedIssues: async () => sample,
      startLiveUpdates: () => () => {},
    };
    const h = makeMiniReact();
    const Comp = createWatchedTasksComponent(h.React, h.jsx, h.jsxs, {
      client: mockClient,
      locale: "en-GB",
    });
    const tree = h.render(Comp, { threadId: "t-no-pct", locale: "en-GB" });
    await Promise.resolve();
    const ring = findNodes(tree, (n) => n.props?.["data-t3-wt-ring"])[0];
    assert.equal(ring.props["data-t3-wt-progress"], undefined);
    const row = findNodes(tree, (n) => n.props?.["data-t3-wt-item"] === "mo-no-pct")[0];
    row.props.onClick({ preventDefault() {} });
    const openedTree = h.render(Comp, { threadId: "t-no-pct", locale: "en-GB" });
    const popover = findNodes(openedTree, (n) => n.props?.["data-t3-wt-popover"] === "mo-no-pct")[0];
    assert.ok(popover);
    assert.doesNotMatch(textOf(popover), /%/);
    const dtLabels = findNodes(popover, (n) => n.props?.className === "t3-wt-popover-dt").map(textOf);
    assert.equal(dtLabels.includes("Progress"), false);
    h.reset();
  });

  it("keeps popover pinned on hover+click bubble to document, lets Ctrl+click pass through, closes unpinned on blur, and portals to document.body", async () => {
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    const listeners = new Map();
    const fakeBody = { tagName: "BODY" };
    const fakeRowTarget = { id: "row-target" };
    const fakeOutsideTarget = { id: "outside-target" };
    const fakePopoverTarget = { id: "popover-target" };
    const fakeRowWrap = { contains: (t) => t === fakeRowTarget };
    const fakePopoverEl = { contains: (t) => t === fakePopoverTarget };
    const portalCalls = [];

    globalThis.window = { innerWidth: 1280, innerHeight: 800 };
    globalThis.document = {
      body: fakeBody,
      documentElement: { lang: "en-GB" },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type).add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      dispatch(type, evt) {
        for (const fn of [...(listeners.get(type) ?? [])]) fn(evt);
      },
    };

    try {
      const sample = [
        {
          issue_id: "mo-pin",
          ref: "mo-pin",
          title: "Pin regression test",
          status: "in_progress",
          priority: "P1",
          url: `${ORIGIN}/issues/mo-pin`,
        },
      ];
      const mockClient = {
        origin: ORIGIN,
        getCachedWatchedIssues: () => sample,
        fetchWatchedIssues: async () => sample,
        startLiveUpdates: () => () => {},
      };
      const createPortal = (el, target) => {
        portalCalls.push({ el, target });
        return { type: "PORTAL", props: { children: el, target } };
      };
      const h = makeMiniReact();
      const Comp = createWatchedTasksComponent(h.React, h.jsx, h.jsxs, {
        client: mockClient,
        locale: "en-GB",
        createPortal,
      });

      const tree0 = h.render(Comp, { threadId: "t-dom", locale: "en-GB" });
      const rowWrap0 = findNodes(tree0, (n) => n.props?.className === "t3-wt-row-wrap")[0];
      rowWrap0.props.ref(fakeRowWrap);

      // 1. Hover row -> attaches document click listener & renders unpinned tooltip in portal.
      const row0 = findNodes(tree0, (n) => n.props?.["data-t3-wt-item"] === "mo-pin")[0];
      row0.props.onMouseEnter({ currentTarget: { getBoundingClientRect: () => ({ top: 100, left: 900, right: 1180, bottom: 140 }) } });
      const treeHover = h.render(Comp, { threadId: "t-dom", locale: "en-GB" });
      const hoverPopover = findNodes(treeHover, (n) => n.props?.["data-t3-wt-popover"] === "mo-pin")[0];
      assert.ok(hoverPopover);
      assert.equal(hoverPopover.props.role, "tooltip");
      assert.equal(portalCalls.at(-1)?.target, fakeBody);
      hoverPopover.props.ref && (hoverPopover.props.ref.current = fakePopoverEl);

      // 2. Modified click (Ctrl+click) must NOT call preventDefault() or toggle pin.
      const rowHover = findNodes(treeHover, (n) => n.props?.["data-t3-wt-item"] === "mo-pin")[0];
      let ctrlPrevented = false;
      rowHover.props.onClick({
        ctrlKey: true,
        button: 0,
        target: fakeRowTarget,
        preventDefault() { ctrlPrevented = true; },
      });
      assert.equal(ctrlPrevented, false);

      // 3. Normal click pins popover AND bubbles to document -> must STAY pinned.
      let normalPrevented = false;
      rowHover.props.onClick({
        button: 0,
        target: fakeRowTarget,
        currentTarget: { getBoundingClientRect: () => ({ top: 100, left: 900, right: 1180, bottom: 140 }) },
        preventDefault() { normalPrevented = true; },
      });
      globalThis.document.dispatch("click", { target: fakeRowTarget });
      assert.equal(normalPrevented, true);

      const treePinned = h.render(Comp, { threadId: "t-dom", locale: "en-GB" });
      const pinnedPopover = findNodes(treePinned, (n) => n.props?.["data-t3-wt-popover"] === "mo-pin")[0];
      assert.ok(pinnedPopover, "popover must remain pinned after click bubbles to document");
      assert.equal(pinnedPopover.props.role, "dialog");
      pinnedPopover.props.ref && (pinnedPopover.props.ref.current = fakePopoverEl);

      // 4. Clicking inside popover keeps it pinned.
      globalThis.document.dispatch("click", { target: fakePopoverTarget });
      const treeAfterPopoverClick = h.render(Comp, { threadId: "t-dom", locale: "en-GB" });
      assert.ok(findNodes(treeAfterPopoverClick, (n) => n.props?.["data-t3-wt-popover"] === "mo-pin")[0]);

      // 5. Clicking outside closes the pinned popover.
      globalThis.document.dispatch("click", { target: fakeOutsideTarget });
      const treeClosed = h.render(Comp, { threadId: "t-dom", locale: "en-GB" });
      assert.equal(findNodes(treeClosed, (n) => n.props?.["data-t3-wt-popover"] === "mo-pin").length, 0);

      // 6. Focus opens tooltip; blur to outside closes unpinned tooltip.
      const rowClosed = findNodes(treeClosed, (n) => n.props?.["data-t3-wt-item"] === "mo-pin")[0];
      rowClosed.props.onFocus({ currentTarget: { getBoundingClientRect: () => ({ top: 100, left: 900, right: 1180, bottom: 140 }) } });
      const treeFocused = h.render(Comp, { threadId: "t-dom", locale: "en-GB" });
      assert.ok(findNodes(treeFocused, (n) => n.props?.["data-t3-wt-popover"] === "mo-pin")[0]);
      const rowFocused = findNodes(treeFocused, (n) => n.props?.["data-t3-wt-item"] === "mo-pin")[0];
      rowFocused.props.onBlur({ relatedTarget: fakeOutsideTarget });
      const treeBlurred = h.render(Comp, { threadId: "t-dom", locale: "en-GB" });
      assert.equal(findNodes(treeBlurred, (n) => n.props?.["data-t3-wt-popover"] === "mo-pin").length, 0);

      h.reset();
    } finally {
      globalThis.document = prevDoc;
      globalThis.window = prevWin;
    }
  });

  it("enforces outer box matching Runtime/Thread details, overflow protection, max-height, flat transparent rows, and bans thick one-sided left borders (mo-mo5vsw)", () => {
    const css = readFileSync(new URL("../src/watched-tasks.css", import.meta.url), "utf8");
    const mjs = readFileSync(new URL("../src/watched-tasks.mjs", import.meta.url), "utf8");
    const runtimeMjs = readFileSync(new URL("../src/runtime-versions.mjs", import.meta.url), "utf8");
    assert.match(runtimeMjs, /className:\s*"t3-rt-card dropdown-glass isolate contain-paint overflow-hidden rounded-2xl"/);
    assert.match(mjs, /className:\s*"t3-rt-card t3-wt-card dropdown-glass isolate contain-paint overflow-hidden rounded-2xl"/);
    const cardBlock = css.match(/\.t3-wt-card\s*\{([^}]*)\}/)?.[1] ?? "";
    assert.ok(cardBlock.length > 0, ".t3-wt-card rule must exist");
    assert.doesNotMatch(cardBlock, /background\s*:\s*transparent/i);
    assert.doesNotMatch(cardBlock, /\bborder\s*:\s*0\b/);
    assert.doesNotMatch(cardBlock, /\bpadding\s*:/);
    assert.doesNotMatch(css, /border-left\s*:\s*[34]px\s+solid/i);
    assert.match(css, /\.t3-wt-row[\s\S]*background:\s*transparent/);
    assert.match(css, /\.t3-wt-row-wrap \+ \.t3-wt-row-wrap[\s\S]*border-top:\s*1px solid/);
    assert.match(css, /\.t3-wt-row-title[\s\S]*text-overflow:\s*ellipsis/);
    assert.match(css, /\.t3-wt-row-title[\s\S]*white-space:\s*nowrap/);
    assert.match(css, /\.t3-wt-row[\s\S]*min-width:\s*0/);
    assert.match(css, /\.t3-wt-row-ref[\s\S]*text-align:\s*right/);
    assert.match(css, /\.t3-wt-popover[\s\S]*max-height:\s*calc\(100vh - 24px\)/);
    assert.match(css, /\.t3-wt-popover[\s\S]*overflow-y:\s*auto/);
  });
});

describe("Collapsible Epic -> Subtasks tree and Option B layout (mo-qawcbq)", () => {
  it("normalises parent_id, parent_title, and progress_pct in API client", async () => {
    const client = createMomentoApiClient({
      origin: ORIGIN,
      tokenExchangeImpl: async () => ({ token: "tok", expiresIn: 600 }),
      fetchImpl: async () => makeJsonResponse({
        items: [
          {
            issue_id: "mo-epic1",
            ref: "0.290",
            kind: "epic",
            title: "Parent epic",
            status: "in_progress",
            progress_pct: 70,
          },
          {
            issue_id: "mo-sub1",
            ref: "0.293",
            kind: "task",
            title: "Child task",
            parent_id: "mo-epic1",
            parent_ref: "0.290",
            parent_title: "Parent epic",
            status: "todo",
          },
        ],
      }),
    });

    const items = await client.fetchWatchedIssues({ threadKey: "t-tree-api" });
    assert.equal(items[0].progress, 70);
    assert.equal(items[0].parent_id, null);
    assert.equal(items[1].parent_id, "mo-epic1");
    assert.equal(items[1].parent_title, "Parent epic");
    assert.equal(items[1].parent_ref, "0.290");
  });

  it("builds epic -> subtasks tree, keeps orphans top-level, prevents cycles, and computes rollup progress", () => {
    const nowMs = Date.parse("2026-12-31T00:00:00Z");
    const items = [
      { issue_id: "epic-1", ref: "0.200", kind: "epic", title: "Active epic", status: "in_progress" },
      { issue_id: "sub-1", ref: "0.201", parent_id: "epic-1", title: "Done sub 1", status: "done" },
      { issue_id: "sub-2", ref: "0.202", parent_id: "epic-1", title: "Done sub 2", status: "closed" },
      { issue_id: "sub-3", ref: "0.203", parent_id: "epic-1", title: "Active sub", status: "in_progress" },
      { issue_id: "orphan-1", ref: "0.210", parent_id: "missing-epic", title: "Orphan task", status: "todo" },
      { issue_id: "done-epic", ref: "0.100", kind: "epic", title: "Done epic", status: "done" },
      { issue_id: "done-sub", ref: "0.101", parent_id: "done-epic", title: "Done child", status: "done" },
      { issue_id: "cyc-a", ref: "0.300", parent_id: "cyc-b", title: "Cycle A", status: "in_progress" },
      { issue_id: "cyc-b", ref: "0.301", parent_id: "cyc-a", title: "Cycle B", status: "in_progress" },
    ];

    const { active, completed } = buildWatchedIssuesTree(items);
    assert.deepEqual(active.map((n) => n.id), ["epic-1", "orphan-1", "cyc-b"]);
    assert.deepEqual(completed.map((n) => n.id), ["done-epic"]);
    assert.equal(active[0].childCount, 3);
    assert.equal(active[0].doneChildCount, 2);
    assert.equal(active[0].activeChildCount, 1);

    // Cycle is broken safely without losing nodes.
    assert.equal(active[2].children.length, 1);
    assert.equal(active[2].children[0].id, "cyc-a");

    // Derived rollup ring when explicit progress is omitted.
    const rollup = getWatchedTaskProgressRing(active[0].item, nowMs, active[0].children);
    assert.deepEqual(rollup, {
      percent: 67,
      explicit: false,
      tone: "active",
      leaseExpired: false,
      fromChildren: true,
    });
    assert.equal(formatWatchedTaskIconTooltip(active[0].item, rollup, "en-GB"), "In Progress · 67%");
    assert.equal(formatWatchedTaskIconTooltip(active[0].item, rollup, "th"), "กำลังดำเนินการ · 67%");

    // Explicit progress wins over child rollup.
    const explicit = getWatchedTaskProgressRing({ status: "in_progress", progress: 40 }, nowMs, active[0].children);
    assert.deepEqual(explicit, {
      percent: 40,
      explicit: true,
      tone: "active",
      leaseExpired: false,
    });
    assert.equal(formatWatchedTaskIconTooltip({ status: "in_progress", progress: 40 }, explicit, "en-GB"), "In Progress · 40%");

    // 3-level tree: active epic -> done child -> active grandchild => 0/1 and 0% (NOT 100%).
    const threeLevel = [
      { issue_id: "epic-3", ref: "0.400", kind: "epic", title: "3-level epic", status: "in_progress" },
      { issue_id: "child-done", ref: "0.401", parent_id: "epic-3", title: "Done child with active grandchild", status: "done" },
      { issue_id: "grand-active", ref: "0.402", parent_id: "child-done", title: "Active grandchild", status: "in_progress" },
    ];
    const threeTree = buildWatchedIssuesTree(threeLevel);
    assert.equal(threeTree.active.length, 1);
    assert.equal(threeTree.active[0].childCount, 1);
    assert.equal(threeTree.active[0].doneChildCount, 0);
    assert.equal(threeTree.active[0].activeChildCount, 1);
    const threeRingFromNode = getWatchedTaskProgressRing(threeTree.active[0].item, nowMs, threeTree.active[0]);
    assert.deepEqual(threeRingFromNode, {
      percent: 0,
      explicit: false,
      tone: "active",
      leaseExpired: false,
      fromChildren: true,
    });
    const threeRingFromChildren = getWatchedTaskProgressRing(threeTree.active[0].item, nowMs, threeTree.active[0].children);
    assert.deepEqual(threeRingFromChildren, {
      percent: 0,
      explicit: false,
      tone: "active",
      leaseExpired: false,
      fromChildren: true,
    });
    assert.equal(formatWatchedTaskIconTooltip(threeTree.active[0].item, threeRingFromNode, "en-GB"), "In Progress · 0%");
  });

  it("renders epics collapsed by default everywhere and toggles subtasks without pinning popover", async () => {
    const sample = [
      { issue_id: "epic-ui", ref: "0.290", kind: "epic", title: "UI Epic", status: "in_progress", priority: "P0" },
      { issue_id: "sub-ui-1", ref: "0.291", parent_id: "epic-ui", title: "Subtask done", status: "done", priority: "P2" },
      { issue_id: "sub-ui-2", ref: "0.293", parent_id: "epic-ui", title: "Subtask active", status: "in_progress", priority: "P1", eta: "2026-12-31T18:00:00Z" },
      { issue_id: "orphan-ui", ref: "0.294", parent_id: "not-watched", title: "Orphan", status: "todo", priority: "P2" },
    ];
    const mockClient = {
      origin: ORIGIN,
      getCachedWatchedIssues: () => sample,
      fetchWatchedIssues: async () => sample,
      startLiveUpdates: () => () => {},
    };

    const h = makeMiniReact();
    const Comp = createWatchedTasksComponent(h.React, h.jsx, h.jsxs, {
      client: mockClient,
      locale: "en-GB",
    });

    // Inbox thread -> collapsed by default.
    const inboxTree = h.render(Comp, { threadId: "inbox", locale: "en-GB" });
    await Promise.resolve();
    assert.equal(findNodes(inboxTree, (n) => n.props?.["data-t3-wt-item"] === "epic-ui").length, 1);
    assert.equal(findNodes(inboxTree, (n) => n.props?.["data-t3-wt-item"] === "orphan-ui").length, 1);
    assert.equal(findNodes(inboxTree, (n) => n.props?.["data-t3-wt-item"] === "sub-ui-1").length, 0);
    assert.equal(findNodes(inboxTree, (n) => n.props?.["data-t3-wt-item"] === "sub-ui-2").length, 0);

    const toggle = findNodes(inboxTree, (n) => n.props?.["data-t3-wt-tree-toggle"] === "epic-ui")[0];
    assert.ok(toggle);
    assert.equal(toggle.props["aria-expanded"], "false");
    assert.equal(textOf(toggle).includes("1/2"), true);

    // Click chevron -> expands children, stops propagation, does not open popover.
    let stopped = false;
    toggle.props.onClick({ preventDefault() {}, stopPropagation() { stopped = true; } });
    assert.equal(stopped, true);
    const expandedTree = h.render(Comp, { threadId: "inbox", locale: "en-GB" });
    assert.equal(findNodes(expandedTree, (n) => n.props?.["data-t3-wt-item"] === "sub-ui-1").length, 1);
    assert.equal(findNodes(expandedTree, (n) => n.props?.["data-t3-wt-item"] === "sub-ui-2").length, 1);
    assert.equal(findNodes(expandedTree, (n) => n.props?.["data-t3-wt-popover"]).length, 0);

    // Keyboard Space and Enter on chevron: defaultPrevented stays false, propagation stops, popover stays closed.
    const expandedToggle = findNodes(expandedTree, (n) => n.props?.["data-t3-wt-tree-toggle"] === "epic-ui")[0];
    const epicRow = findNodes(expandedTree, (n) => n.props?.["data-t3-wt-item"] === "epic-ui")[0];
    const makeKeyEvent = (key) => {
      const evt = {
        key,
        defaultPrevented: false,
        stopped: false,
        target: {
          getAttribute: (name) => (name === "data-t3-wt-tree-toggle" ? "epic-ui" : null),
          closest: (sel) => (sel === "[data-t3-wt-tree-toggle]" ? {} : null),
        },
        preventDefault() { this.defaultPrevented = true; },
        stopPropagation() { this.stopped = true; },
      };
      return evt;
    };
    const spaceEvt = makeKeyEvent(" ");
    expandedToggle.props.onKeyDown(spaceEvt);
    assert.equal(spaceEvt.defaultPrevented, false);
    assert.equal(spaceEvt.stopped, true);
    epicRow.props.onKeyDown(spaceEvt);
    assert.equal(spaceEvt.defaultPrevented, false);
    const enterEvt = makeKeyEvent("Enter");
    expandedToggle.props.onKeyDown(enterEvt);
    assert.equal(enterEvt.defaultPrevented, false);
    assert.equal(enterEvt.stopped, true);
    epicRow.props.onKeyDown(enterEvt);
    assert.equal(enterEvt.defaultPrevented, false);
    const afterKeysTree = h.render(Comp, { threadId: "inbox", locale: "en-GB" });
    assert.equal(findNodes(afterKeysTree, (n) => n.props?.["data-t3-wt-popover"]).length, 0);

    // Native activation via onClick toggles aria-expanded back to false.
    const toggleAgain = findNodes(afterKeysTree, (n) => n.props?.["data-t3-wt-tree-toggle"] === "epic-ui")[0];
    toggleAgain.props.onClick({ preventDefault() {}, stopPropagation() {} });
    const collapsedAgainTree = h.render(Comp, { threadId: "inbox", locale: "en-GB" });
    assert.equal(
      findNodes(collapsedAgainTree, (n) => n.props?.["data-t3-wt-tree-toggle"] === "epic-ui")[0].props["aria-expanded"],
      "false",
    );

    // Hovering parent row directly shows popover with derived rollup progress percentage (1/2 = 50%).
    const parentRow = findNodes(collapsedAgainTree, (n) => n.props?.["data-t3-wt-item"] === "epic-ui")[0];
    parentRow.props.onMouseEnter({
      currentTarget: { getBoundingClientRect: () => ({ top: 100, left: 900, right: 1180, bottom: 140 }) },
    });
    const hoveredParentTree = h.render(Comp, { threadId: "inbox", locale: "en-GB" });
    const parentPopover = findNodes(hoveredParentTree, (n) => n.props?.["data-t3-wt-popover"] === "epic-ui")[0];
    assert.ok(parentPopover);
    assert.match(textOf(parentPopover), /50%/);

    // Switching thread resets expanded state back to collapsed by default.
    const otherThreadTree = h.render(Comp, { threadId: "thread-other", locale: "en-GB" });
    assert.equal(findNodes(otherThreadTree, (n) => n.props?.["data-t3-wt-item"] === "sub-ui-1").length, 0);
    h.reset();
  });
});
