import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  MAX_WATCHED_ISSUES_CACHE_ENTRIES,
  createMomentoApiClient,
  isWatchedIssueCompleted,
  isWatchedIssueRefreshEvent,
  partitionWatchedIssues,
  sanitizeWatchedIssueUrl,
} from "../src/momento-api-client.mjs";
import {
  createWatchedTasksComponent,
  formatWatchedTaskBadge,
  formatWatchedTaskStatus,
  getWatchedTaskBadgeTone,
  getWatchedTasksCopy,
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
  it("fetches, normalises, and caches watched issues by thread_key", async () => {
    const requests = [];
    const client = createMomentoApiClient({
      origin: ORIGIN,
      tokenExchangeImpl: async () => ({ token: "tok", expiresIn: 600 }),
      fetchImpl: async (url, init) => {
        requests.push({ url: String(url), method: init?.method ?? "GET", body: init?.body ?? null });
        return makeJsonResponse({
          items: [
            {
              id: "iss-1",
              ref: "mo-abc123",
              project: "ThomasMcFarlane/t3-infinity",
              title: "Ship watched tasks panel",
              kind: "task",
              status: "in_progress",
              priority: "P1",
              parent_ref: "mo-epic01",
              updated_at: "2026-12-29T10:00:00Z",
              finished_at: null,
              watched_at: "2026-12-29T09:00:00Z",
              note: "owner tracking",
              open_question_count: 2,
              url: `${ORIGIN}/issues/mo-abc123`,
            },
            {
              id: "iss-2",
              ref: "mo-badurl",
              title: "Unsafe URL filtered",
              status: "done",
              priority: "P2",
              url: "javascript:alert(1)",
            },
          ],
        });
      },
    });

    const items = await client.fetchWatchedIssues({ threadKey: "thread-1", includeCompleted: true, limit: 25 });
    assert.equal(items.length, 2);
    assert.equal(items[0].ref, "mo-abc123");
    assert.equal(items[0].open_question_count, 2);
    assert.equal(items[0].url, `${ORIGIN}/issues/mo-abc123`);
    assert.equal(items[1].url, null);
    assert.match(requests[0].url, /\/api\/v1\/watched-issues\?thread_key=thread-1&include_completed=true&limit=25$/);
    assert.deepEqual(client.getCachedWatchedIssues("thread-1"), items);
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

  it("validates URLs, completion status, partitioning, and SSE refresh events", () => {
    assert.equal(sanitizeWatchedIssueUrl("https://momento.example/issues/1", ORIGIN), "https://momento.example/issues/1");
    assert.equal(sanitizeWatchedIssueUrl("http://momento.example/issues/1", ORIGIN), null);
    assert.equal(sanitizeWatchedIssueUrl("https://evil.example/issues/1", ORIGIN), null);
    assert.equal(sanitizeWatchedIssueUrl("javascript:alert(1)", ORIGIN), null);

    assert.equal(isWatchedIssueCompleted({ status: "done" }), true);
    assert.equal(isWatchedIssueCompleted({ status: "closed" }), true);
    assert.equal(isWatchedIssueCompleted({ status: "cancelled" }), true);
    assert.equal(isWatchedIssueCompleted({ status: "in_progress" }), false);

    const { active, completed } = partitionWatchedIssues([
      { id: "1", status: "in_progress" },
      { id: "2", status: "done" },
      { id: "3", status: "ready_for_test" },
      { id: "4", status: "closed" },
    ]);
    assert.deepEqual(active.map((i) => i.id), ["1", "3"]);
    assert.deepEqual(completed.map((i) => i.id), ["2", "4"]);

    assert.equal(isWatchedIssueRefreshEvent({ type: "issue_watch_added" }), true);
    assert.equal(isWatchedIssueRefreshEvent({ type: "issue_watch_removed" }), true);
    assert.equal(isWatchedIssueRefreshEvent({ kind: "issue_status_changed" }), true);
    assert.equal(isWatchedIssueRefreshEvent(null, "issue_watch_added"), true);
    assert.equal(isWatchedIssueRefreshEvent({ type: "lease.heartbeat" }), false);
    assert.equal(isWatchedIssueRefreshEvent({ type: "unrelated.event" }), false);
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
    assert.equal(formatWatchedTaskBadge("done", "P1", "en-GB"), "Done · P1");
    assert.equal(formatWatchedTaskBadge("in_progress", "P1", "th"), "กำลังดำเนินการ · P1");
    assert.equal(formatWatchedTaskStatus("custom_state", "en-GB"), "Custom State");
    assert.equal(getWatchedTaskBadgeTone("ready_for_test"), "ready");
    assert.equal(getWatchedTaskBadgeTone("blocked_on_owner"), "blocked");
  });

  it("renders active items, explicit badges, safe links, and auto-collapsed Completed (N)", async () => {
    const sample = [
      {
        id: "a1",
        ref: "mo-aenf56",
        title: "Watched Tasks panel",
        status: "in_progress",
        priority: "P1",
        open_question_count: 1,
        url: `${ORIGIN}/issues/mo-aenf56`,
      },
      {
        id: "a2",
        ref: "mo-unsafe",
        title: "Unsafe link item",
        status: "ready_for_test",
        priority: "P0",
        open_question_count: 0,
        url: "https://evil.example/steal",
      },
      {
        id: "c1",
        ref: "mo-done01",
        title: "Old finished task",
        status: "done",
        priority: "P1",
        open_question_count: 0,
        url: `${ORIGIN}/issues/mo-done01`,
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

    const badges = findNodes(tree, (n) => n.props?.["data-t3-wt-status-badge"]).map(textOf);
    assert.deepEqual(badges, ["In Progress · P1", "Ready for Test · P0"]);

    const links = findNodes(tree, (n) => n.type === "a");
    assert.equal(links.length, 1);
    assert.equal(links[0].props.href, `${ORIGIN}/issues/mo-aenf56`);

    // Completed section starts collapsed.
    assert.equal(findNodes(tree, (n) => n.props?.["data-t3-wt-completed-list"]).length, 0);
    const toggle = findNodes(tree, (n) => n.props?.["data-t3-wt-completed-toggle"])[0];
    assert.equal(textOf(toggle).includes("Completed (1)"), true);

    // Expanding Completed reveals Done · P1.
    toggle.props.onClick();
    const expandedTree = h.render(Comp, { threadId: "inbox-thread-1", locale: "en-GB" });
    const completedBadges = findNodes(expandedTree, (n) => n.props?.["data-t3-wt-status-badge"]).map(textOf);
    assert.equal(completedBadges.includes("Done · P1"), true);

    // SSE watch event triggers refresh.
    assert.equal(typeof liveOpts?.onEvent, "function");
    assert.equal(liveOpts.onEvent({ type: "issue_watch_added" }), true);
    h.reset();
  });

  it("retains last-known-good items on transient fetch errors and shows Sync paused", async () => {
    const cached = [
      { id: "k1", ref: "mo-keep1", title: "Keep visible", status: "in_progress", priority: "P0", url: null },
    ];
    const mockClient = {
      origin: ORIGIN,
      getCachedWatchedIssues: () => cached,
      fetchWatchedIssues: async () => {
        throw new Error("Network down");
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
    const afterErr = h.render(Comp, { threadId: "t-err", locale: "th" });

    assert.equal(findNodes(afterErr, (n) => n.props?.["data-t3-wt-item"] === "k1").length, 1);
    assert.equal(findNodes(afterErr, (n) => n.props?.["data-t3-wt-sync-paused"]).length, 1);
    assert.equal(textOf(findNodes(afterErr, (n) => n.props?.["data-t3-wt-sync-paused"])[0]), "หยุดซิงก์ชั่วคราว");
    h.reset();
  });
});
