import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as flushed } from "node:timers/promises";
import {
  RUNNING_TASK_STATUSES,
  filterQuestionsByScope,
  isTransientMomentoSyncError,
  scopeItemsToThreadTree,
  selectFeedTasks,
} from "../../src/momento-api-client.mjs";
import { syncDelay } from "../overlay/apps/mobile/src/features/infinity/attention.ts";
import {
  createInbox,
  deriveThreadFeedFromSource,
  makeFeedScopeKey,
  selectScopedQuestions,
} from "../overlay/apps/mobile/src/features/infinity/inbox.ts";
import { questionParts } from "../overlay/apps/mobile/src/features/infinity/questionLinks.ts";
import { parseT3ThreadHref } from "../../src/t3-composer-bridge.mjs";

const questions = [
  { id: "one", project: "acme/a", thread_key: "east:one", title: "Ready" },
  { id: "two", project: "acme/b", thread_key: "west:two", title: "Status" },
];

function fixture(read, delay = () => null) {
  let events;
  let connections = 0;
  let resets = 0;
  const store = createInbox(
    {
      listQuestions(options, signal) {
        assert.deepEqual(options, { status: "open" });
        return read(signal);
      },
      startLiveUpdates(callbacks) {
        connections++;
        events = callbacks;
        return () => connections--;
      },
      resetAuthBackoff() {
        resets++;
      },
    },
    filterQuestionsByScope,
    delay,
  );
  return {
    store,
    live: () => events.onRefresh(),
    poll: () => events.onRefresh("poll"),
    stream: () => events,
    connections: () => connections,
    resets: () => resets,
  };
}

test("Chats and other projects share one live inbox even while the scoped feed is slow", async () => {
  let rows = questions.slice(0, 1);
  const f = fixture(() => rows);
  const updates = [];
  const watch = () => f.store.subscribe(() => updates.push(f.store.getSnapshot()));
  const home = watch();
  const stop = f.store.start();
  const thread = watch();
  const feed = f.store.watchFeed(() => new Promise(() => {}));
  await flushed();
  assert.equal(updates.at(-1), updates.at(-2));
  assert.deepEqual(updates.at(-1).questions, rows);
  home();
  rows = [...questions, { id: "closed", status: "answered" },
    { id: "conflict", thread_key: "east:one", host_context: { chat_key: "west:one" } }];
  f.live();
  await flushed();
  assert.equal(f.connections(), 1);
  assert.deepEqual(f.store.getSnapshot().questions, questions);
  thread();
  feed();
  stop();
  assert.equal(f.connections(), 0);
});

test("Chats and thread feeds keep polling through a 62 second question read", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setInterval"], now: 0 });
  const slow = Promise.withResolvers();
  let reads = 0;
  const f = fixture(() => ++reads === 1 ? slow.promise : questions);
  const chats = [];
  const thread = [];
  f.store.watchFeed(async () => { chats.push(Date.now()); });
  f.store.watchFeed(async () => { thread.push(Date.now()); });
  const stop = f.store.start();
  const poll = setInterval(f.poll, 15000);
  try {
    await flushed();
    for (let i = 0; i < 4; i++) {
      t.mock.timers.tick(1000);
      f.live();
      await flushed();
      t.mock.timers.tick(14000);
      await flushed();
    }
    t.mock.timers.tick(2000);
    const expected = [0, 1000, 15000, 16000, 30000, 31000, 45000, 46000, 60000];
    assert.deepEqual(chats, expected);
    assert.deepEqual(thread, expected);
    assert.equal(reads, 1);
    slow.resolve([]);
    await flushed();
    assert.equal(reads, 2, "coalesce queued question reads into a single follow-up");
    assert.deepEqual(f.store.getSnapshot(), { questions });
    assert.deepEqual(chats, expected, "question completion must not dispatch a task refresh");
    assert.deepEqual(thread, expected);
  } finally {
    clearInterval(poll);
    stop();
  }
});

test("a paused or truncated sync preserves the global count and retry uses a fresh read", async () => {
  let result = questions;
  const f = fixture(() => result);
  const stop = f.store.start();
  await flushed();
  result = Object.assign([{ id: "one", title: "Partial" }], { __fetchMeta: { truncated: true } });
  f.live();
  await flushed();
  assert.ok(f.store.getSnapshot().paused);
  assert.deepEqual(f.store.getSnapshot().questions, questions);
  result = Promise.reject({ status: 403 });
  f.poll();
  await flushed();
  assert.match(f.store.getSnapshot().paused, /authorise/);
  result = [];
  f.store.retry();
  assert.equal(f.store.getSnapshot().retrying, true);
  await flushed();
  assert.equal(f.resets(), 1);
  assert.deepEqual(f.store.getSnapshot(), { questions: [] });
  stop();
});

test("Retry during a recovery poll survives a late failure from that poll", async () => {
  let result = null;
  const f = fixture(() => result);
  const stop = f.store.start();
  try {
    await flushed();
    assert.ok(f.store.getSnapshot().paused);
    const poll = Promise.withResolvers();
    result = poll.promise;
    f.poll();
    result = questions;
    f.store.retry();
    poll.reject({ status: 503 });
    await flushed();
    assert.deepEqual(f.store.getSnapshot(), { questions });
  } finally {
    stop();
  }
});

test("a resolved question stays gone through stale responses, navigation and backgrounding", async () => {
  let result = questions;
  const f = fixture(() => result);
  const stop = f.store.start();
  await flushed();
  const stale = Promise.withResolvers();
  result = stale.promise;
  f.live();
  f.store.resolve("one");
  assert.deepEqual(f.store.getSnapshot().questions, [questions[1]]);
  result = questions;
  stale.resolve(questions);
  await flushed();
  assert.deepEqual(f.store.getSnapshot().questions, [questions[1]]);
  const abandoned = Promise.withResolvers();
  result = abandoned.promise;
  f.live();
  stop();
  result = [];
  const again = f.store.start();
  abandoned.resolve(questions);
  await flushed();
  assert.deepEqual(f.store.getSnapshot().questions, []);
  again();
});

test("Markdown and bare HTTP, HTTPS and scoped T3 links preserve punctuation and environment", () => {
  const t3 = "t3-thread://v2/east/thread:delegated-task:command%3Amcp";
  const parts = questionParts(
    "[Guide](https://example.org/a(b)) (http://example.org), " +
      "[Go](" +
      t3 +
      ") " +
      t3 +
      ". https://example.org/notes!",
  );
  assert.deepEqual(
    parts.filter((part) => part.href),
    [
      { text: "Guide", href: "https://example.org/a(b)" },
      { text: "http://example.org", href: "http://example.org" },
      { text: "Go", href: t3 },
      { text: t3, href: t3 },
      { text: "https://example.org/notes", href: "https://example.org/notes" },
    ],
  );
  assert.deepEqual(parseT3ThreadHref(t3), {
    ok: true,
    environmentId: "east",
    threadId: "thread:delegated-task:command%3Amcp",
  });
  assert.equal(
    questionParts("[x](javascript:void(0)) https://user@example.org file:///tmp").some(
      (p) => p.href,
    ),
    false,
  );
});

test("one desktop SSE stream refreshes all pages without a thread or project filter", async () => {
  const { createMomentoApiClient } = await import("../../src/momento-api-client.mjs");
  let stream;
  let opened = 0;
  let changed = false;
  const requests = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    pollIntervalMs: 0,
    sseDebounceMs: 1,
    fetchImpl: async (url, { signal }) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === "/api/v1/events/stream") {
        opened++;
        return new Response(
          new ReadableStream({
            start(controller) {
              stream = controller;
              signal.addEventListener("abort", () => controller.close(), { once: true });
            },
          }),
        );
      }
      requests.push(Object.fromEntries(searchParams));
      return Response.json(
        searchParams.has("cursor")
          ? { items: questions }
          : { items: [questions[0]], next_cursor: changed ? "more" : null },
      );
    },
  });
  const store = createInbox(client, filterQuestionsByScope, () => null);
  const next = Promise.withResolvers();
  const first = store.subscribe(() => {
    if (store.getSnapshot().questions.length === 2) next.resolve();
  });
  const second = store.subscribe(() => {});
  const stop = store.start();
  try {
    await flushed();
    assert.deepEqual(store.getSnapshot().questions, [questions[0]]);
    changed = true;
    stream.enqueue(new TextEncoder().encode('event: question.opened\ndata: {"id":"two"}\n\n'));
    await next.promise;
    assert.equal(opened, 1);
    assert.deepEqual(store.getSnapshot().questions, questions);
    assert.ok(requests.every((q) => q.status === "open" && !q.thread_key && !q.project));
    assert.equal(requests.at(-1).cursor, "more");
  } finally {
    first();
    second();
    stop();
  }
});

test("an unauthorised event stream stays paused through successful polls until it reopens", async () => {
  const f = fixture(() => questions);
  const stop = f.store.start();
  const events = f.stream();
  events.onError({ status: 403 });
  await flushed();
  f.live();
  await flushed();
  assert.deepEqual(f.store.getSnapshot().questions, questions);
  assert.match(f.store.getSnapshot().paused, /authorise/);
  events.onOpen();
  await flushed();
  assert.equal(f.store.getSnapshot().paused, undefined);
  stop();
  events.onError({ status: 401 });
  assert.equal(f.store.getSnapshot().paused, undefined);
});

test("invalid reads across screens preserve the previous snapshot until a complete empty read", async () => {
  let result = questions;
  const f = fixture(() => result);
  const stop = f.store.start();
  try {
    await flushed();
    for (result of [null, {}, { error: "unavailable" }, [null], [{ id: "" }], [{ id: "one", status: {} }],
      Object.assign([], { __fetchMeta: { complete: false } }),
      Object.assign([], { __fetchMeta: { failedCount: 1 } }),
      Object.assign([], { __fetchMeta: { partial: true } }),
      Object.assign([], { partial: true }), Object.assign([], { error: "" }),
      [{ id: "one", status: "not-a-status" }], [{ id: "one", title: {} }]]) {
      f.poll();
      await flushed();
      assert.deepEqual(f.store.getSnapshot().questions, questions);
      assert.ok(f.store.getSnapshot().paused);
    }
    result = [];
    f.store.retry();
    await flushed();
    assert.deepEqual(f.store.getSnapshot(), { questions: [] });
  } finally {
    stop();
  }
});

test("a malformed final page cannot replace the cached Chats and thread snapshot", async () => {
  const { createMomentoApiClient } = await import("../../src/momento-api-client.mjs");
  let page = { items: questions };
  let total;
  let status = 200;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url) => new URL(url).searchParams.has("cursor")
      ? Response.json(page, { status })
      : Response.json({ items: [{ id: "new" }], next_cursor: "next", total }),
  });
  const f = fixture((signal) => client.listQuestions({}, signal));
  let chats, thread;
  f.store.subscribe(() => { chats = f.store.getSnapshot(); });
  f.store.subscribe(() => { thread = f.store.getSnapshot(); });
  const stop = f.store.start();
  try {
    await flushed();
    assert.deepEqual(chats.questions, [{ id: "new" }, ...questions]);
    const cached = chats.questions;
    for ([page, total, status = 200] of [
      [{ items: [], partial: true }],
      [{ items: [], truncated: true }],
      [{ items: [], errors: [{ message: "incomplete" }] }],
      [{ items: [], error: "" }],
      [{ items: [], next_cursor: 42 }],
      [{ items: [], has_more: "true", total: "2" }],
      [{ items: [{ id: "one", status: {} }] }],
      [{ items: [questions[0]], nextCursor: false }],
      [{ items: [{ id: "one", status: "not-a-status" }] }],
      [{ items: [{ id: "one", title: {} }] }],
      ...[
        { partial: true },
        { truncated: true },
        { errors: ["incomplete"] },
        { error: "" },
        { expiresAt: {} },
        { approval: { expires_at: {} } },
        { host_context: { kind: [] } },
        { approval: { requested: "invalid" } },
        { prompts: [{ id: "p", markdown_review: { content: "Doc", allow_edit: "no" } }] },
        { prompts: [{ id: "p", markdown_review: { content: "Doc", allow_comments: [] } }] },
        { approval: { controls: [{ type: "duration_select", options_secs: [null] }] } },
        { approval: { controls: [{ type: "memory_slider", requested_bytes: {} }] } },
        { approval: { controls: [{ type: "cpu_slider", requested_milli: [] }] } },
        { approval: { controls: [{ type: "duration_select", requested_minutes: {} }] } },
        { approval: { controls: [{ type: "memory_slider ", requested_bytes: {} }] } },
        { approval: { controls: [{ type: "invalid_control" }] } },
        { approval: { controls: [{ type: "duration_select", requested_secs: 90, min_secs: 120, max_secs: 60 }] } },
        { approval: { controls: [{ type: "memory_slider", requested_bytes: 90, min_bytes: 120, max_bytes: 60 }] } },
        { approval: { controls: [{ type: "cpu_slider", requested_milli: 90, min_milli: 120, max_milli: 60 }] } },
      ].map((fields) => [{ items: [{ id: "one", ...fields }] }]),
      [{ items: [] }, 2],
      [{ items: [questions[0]], total: 2 }, 3],
      [{ items: [] }, undefined, 206],
    ]) {
      f.poll();
      await flushed();
      assert.equal(chats, thread);
      assert.equal(chats.questions, cached);
      assert.ok(chats.paused);
    }
    status = 200;
    page = { items: [], next_cursor: null, has_more: false };
    f.poll();
    await flushed();
    assert.deepEqual(chats, { questions: [{ id: "new" }] });
    assert.equal(chats, thread);
  } finally {
    stop();
  }
});

test("stream events during a read and between retries respect the deadline until manual retry", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  t.mock.method(Math, "random", () => 0);
  for (const status of [503, 429]) {
    const calls = [];
    const start = Date.now();
    let events;
    let failing = true;
    const store = createInbox({
      async listQuestions() {
        calls.push(Date.now() - start);
        if (failing) throw { status };
        return questions;
      },
      startLiveUpdates(callbacks) {
        events = callbacks;
        return () => {};
      },
      resetAuthBackoff() {},
    }, filterQuestionsByScope, (error, attempt) => syncDelay(error, true, attempt));
    const feedCalls = [];
    store.watchFeed(() => feedCalls.push(Date.now() - start));
    const stop = store.start();
    try {
      events.onRefresh();
      await flushed();
      for (let i = 0; i < 20; i++) {
        t.mock.timers.tick(50);
        events.onOpen();
        events.onRefresh();
        await flushed();
      }
      assert.deepEqual(calls, [0, 250, 750]);
      assert.equal(feedCalls.at(-1), 1000, "tasks refresh during question backoff");
      for (let i = 0; i < 180; i++) {
        t.mock.timers.tick(50);
        events.onOpen();
        events.onRefresh();
        await flushed();
      }
      assert.ok(store.getSnapshot().paused);
      const attempts = [0, 250, 750, 1750, 3250, 5250, 7750];
      assert.deepEqual(calls, attempts);
      assert.equal(feedCalls.at(-1), 10000, "tasks refresh after question retries pause");
      failing = false;
      store.retry();
      await flushed();
      t.mock.timers.tick(1000);
      assert.deepEqual(calls, [...attempts, 10000]);
      assert.deepEqual(store.getSnapshot().questions, questions);
    } finally {
      stop();
    }
  }
});

test("task failures coalesce queued events until each feed's retry deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
  t.mock.method(Math, "random", () => 0);
  for (const error of [{ status: 503 }, { status: 429 }, new TypeError("offline")]) {
    const f = fixture(() => questions, (e, i) => syncDelay(e, isTransientMomentoSyncError(e), i));
    const start = Date.now();
    const calls = [];
    let healthy = 0;
    let failing = true;
    f.store.watchFeed(async () => { healthy++; });
    const leave = f.store.watchFeed(async () => {
      calls.push(Date.now() - start);
      if (failing) throw error;
    });
    const stop = f.store.start();
    try {
      f.live(); // queue an event before the initial rejection settles
      await flushed();
      for (let ms = 50; ms <= 30000; ms += 50) {
        t.mock.timers.tick(50);
        if (ms % 15000 === 0) f.poll();
        if (ms % 200 === 0) f.live();
        await flushed();
      }
      assert.deepEqual(calls, [0, 250, 750, 1750, 3250, 5250, 7750, 15000, 30000]);
      assert.ok(healthy >= 150);
      assert.deepEqual(f.store.getSnapshot(), { questions });
      failing = false;
      f.store.retry();
      await flushed();
      failing = true;
      f.live();
      await flushed();
      t.mock.timers.tick(250);
      await flushed();
      assert.deepEqual(calls.slice(-3), [30000, 30000, 30250], "success resets the delay");
      leave();
      const count = calls.length;
      t.mock.timers.tick(15000);
      await flushed();
      assert.equal(calls.length, count);
    } finally {
      stop();
    }
  }
});

test("a slow task feed publishes during a busy stream and coalesces updates into one follow-up", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture(() => questions);
  const reads = [];
  const published = [];
  const unsubscribe = f.store.watchFeed(async (signal) => {
    const id = reads.push(signal);
    await new Promise((resolve) => setTimeout(resolve, 500));
    if (!signal.aborted) published.push(id);
  });
  const stop = f.store.start();
  try {
    await flushed();
    for (let ms = 0; ms < 2000; ms += 100) {
      if (ms % 200 === 0) f.live();
      t.mock.timers.tick(100);
      await flushed();
    }
    assert.deepEqual(published, [1, 2, 3, 4]);
    assert.equal(reads.length, published.length + 1);
    assert.ok(reads.every((signal) => !signal.aborted));
    t.mock.timers.tick(500);
    await flushed();
    assert.deepEqual(published, [1, 2, 3, 4, 5]);
    assert.equal(reads.length, 5);
  } finally {
    unsubscribe();
    stop();
  }
});

test("leaving a feed or backgrounding aborts its read and discards queued work", async () => {
  const f = fixture(() => questions);
  const reads = [];
  const watch = () => f.store.watchFeed((signal) => {
    const read = Promise.withResolvers();
    reads.push({ signal, ...read });
    return read.promise;
  });
  const stop = f.store.start();
  const leaveChats = watch();
  await flushed();
  f.live();
  leaveChats();
  assert.ok(reads[0].signal.aborted);
  const leaveThread = watch();
  await flushed();
  f.live();
  stop();
  assert.ok(reads[1].signal.aborted);
  const stopAgain = f.store.start();
  try {
    reads[0].resolve();
    reads[1].resolve();
    await flushed();
    assert.equal(reads.length, 3);
    assert.equal(reads[2].signal.aborted, false);
    f.live();
    reads[2].reject(new Error("offline"));
    await flushed();
    assert.equal(reads.length, 3, "a queued event cannot bypass the wait for a poll");
    f.poll();
    assert.equal(reads.length, 4);
    leaveThread();
    assert.ok(reads[3].signal.aborted);
    reads[3].resolve();
  } finally {
    stopAgain();
  }
});

test("a network failure hidden by fallback task data still signals a cooldown", async () => {
  const { createMomentoApiClient } = await import("../../src/momento-api-client.mjs");
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      const { pathname } = new URL(url);
      if (pathname.endsWith("/orchestrator-status")) throw new TypeError("offline");
      return Response.json({ items: pathname.endsWith("/projects") ? [{ key: "acme/ok" }] : [] });
    },
  });
  for (const scope of ["inbox", "thread"]) {
    const feed = await client.loadPinnedFeedData({ scope, projectKey: "acme/ok" });
    assert.equal(feed.unavailable, 1);
  }
});

test("mobile thread and inbox feeds request status only for valid owner/repo keys", async () => {
  const { createMomentoApiClient, resolveProjectKey } = await import("../../src/momento-api-client.mjs");
  const paths = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      const { pathname } = new URL(url);
      paths.push(pathname);
      return Response.json(pathname.endsWith("/projects")
        ? { items: [{ key: "Inbox" }, { key: "team/Bad Name" }, { key: "acme/ok" }] }
        : { issues: [], workers: [] });
    },
  });
  for (const workspacePath of ["Inbox", "/workspace/repositories/team/Bad Name"]) {
    const context = { scope: "thread", workspacePath, threadId: "one", chatKey: "east:one" };
    context.projectKey = resolveProjectKey(context);
    assert.equal(context.projectKey, null);
    await client.loadPinnedFeedData(context);
  }
  assert.deepEqual(paths, []);
  await client.loadPinnedFeedData({ scope: "inbox" });
  assert.deepEqual(paths, ["/api/v1/projects", "/api/v1/projects/acme/ok/orchestrator-status"]);
});

test("createInbox global feed cache serves per-thread and inbox entries synchronously without bleed", () => {
  const f = fixture(() => questions, () => null);
  const keyA = makeFeedScopeKey({ scope: "thread", environmentId: "hq0", threadId: "t-a" });
  const keyB = makeFeedScopeKey({ scope: "thread", environmentId: "hq1", threadId: "t-b" });
  const inboxKey = makeFeedScopeKey({ scope: "inbox" });

  assert.equal(keyA, "thread:hq0:t-a");
  assert.equal(keyB, "thread:hq1:t-b");
  assert.equal(inboxKey, "inbox");
  assert.equal(f.store.getFeed(keyA), undefined);
  assert.equal(f.store.isFeedStale(keyA, 1_000), true);

  let feedNotifications = 0;
  let questionNotifications = 0;
  const unsubFeed = f.store.subscribeFeed(() => feedNotifications++);
  const unsubQuestions = f.store.subscribe(() => questionNotifications++);

  const feedA = {
    activeTasks: [{ id: "run-a", title: "Running A", status: "in_progress" }],
    waitingTasks: [{ id: "rft-a", title: "Verify A", status: "ready_for_test" }],
  };
  const feedB = {
    activeTasks: [],
    waitingTasks: [{ id: "wait-b", title: "Blocked B", status: "blocked" }],
  };
  const inboxFeed = {
    activeTasks: [{ id: "run-a", title: "Running A", status: "in_progress" }],
    waitingTasks: [],
  };

  f.store.setFeed(keyA, feedA, 1_000);
  f.store.setFeed(keyB, feedB, 1_000);
  f.store.setFeed(inboxKey, inboxFeed, 1_000);

  // Feed updates must not wake question-only subscribers (Chats list badge optimization)
  assert.equal(feedNotifications, 3);
  assert.equal(questionNotifications, 0);

  // Synchronous lookup with zero network wait and no cross-thread bleed
  assert.equal(f.store.getFeed(keyA), feedA);
  assert.equal(f.store.getFeed(keyB), feedB);
  assert.equal(f.store.getFeed(inboxKey), inboxFeed);
  assert.deepEqual(f.store.getFeedEntry(keyA)?.counts, {
    running: 1,
    waiting: 1,
    readyForTest: 1,
  });
  assert.deepEqual(f.store.getFeedEntry(keyB)?.counts, {
    running: 0,
    waiting: 1,
    readyForTest: 0,
  });

  // Staleness check and in-place reconciliation
  assert.equal(f.store.isFeedStale(keyA, 10_000), false);
  assert.equal(f.store.isFeedStale(keyA, 20_000), true);
  const refreshedA = {
    activeTasks: [
      { id: "run-a", title: "Running A", status: "in_progress" },
      { id: "run-a2", title: "Running A2", status: "in_progress" },
    ],
    waitingTasks: [],
  };
  f.store.setFeed(keyA, refreshedA, 20_000);
  assert.equal(f.store.getFeed(keyA), refreshedA);
  assert.equal(f.store.getFeedEntry(keyA)?.counts.running, 2);
  assert.equal(f.store.isFeedStale(keyA, 25_000), false);

  unsubFeed();
  unsubQuestions();
});

test("createInbox feed cache safely handles __proto__, constructor, and inbox threadIds", () => {
  const f = fixture(() => questions, () => null);
  for (const dangerous of ["__proto__", "constructor", "toString", "inbox"]) {
    const key = makeFeedScopeKey({ scope: "thread", environmentId: "hq0", threadId: dangerous });
    assert.notEqual(key, "inbox");
    const data = { activeTasks: [{ id: `t-${dangerous}` }], waitingTasks: [] };
    f.store.setFeed(key, data, 1_000);
    assert.equal(f.store.getFeed(key), data);
  }
  assert.equal(f.store.getFeed("inbox"), undefined);
  assert.equal(({}).polluted, undefined);
});

test("createInbox clears cached feeds on 401/403 from question read, stream, and feed read", async () => {
  let readResult = () => questions;
  let feedResult = () => Promise.resolve();
  const f = fixture(() => readResult(), () => null);
  let feedNotifications = 0;
  const unsubFeed = f.store.subscribeFeed(() => feedNotifications++);
  const inboxKey = makeFeedScopeKey({ scope: "inbox" });
  const threadKey = makeFeedScopeKey({ scope: "thread", environmentId: "hq0", threadId: "t-a" });
  const seedFeeds = () => {
    f.store.setFeed(inboxKey, { activeTasks: [{ id: "a1" }], waitingTasks: [] }, 1_000);
    f.store.setFeed(threadKey, { activeTasks: [{ id: "t1" }], waitingTasks: [] }, 1_000);
    assert.equal(f.store.feedSize(), 2);
  };

  // Non-auth error (500) must NOT clear cached feeds.
  seedFeeds();
  readResult = () => Promise.reject({ status: 500 });
  const stop = f.store.start();
  const leaveFeed = f.store.watchFeed(() => feedResult());
  try {
    await flushed();
    assert.equal(f.store.feedSize(), 2, "500 error must keep cached feeds");

    // 401 on question read clears cached feeds.
    const beforeQ401 = feedNotifications;
    readResult = () => Promise.reject({ status: 401 });
    f.store.retry();
    await flushed();
    assert.equal(f.store.feedSize(), 0, "401 on question read must clear cached feeds");
    assert.equal(f.store.getFeed(threadKey), undefined);
    assert.equal(feedNotifications, beforeQ401 + 1);

    // 403 on event stream clears cached feeds.
    readResult = () => questions;
    seedFeeds();
    const beforeStream403 = feedNotifications;
    f.stream().onError({ status: 403 });
    assert.equal(f.store.feedSize(), 0, "403 on event stream must clear cached feeds");
    assert.equal(feedNotifications, beforeStream403 + 1);

    // 401 on feed read clears cached feeds.
    seedFeeds();
    const beforeFeed401 = feedNotifications;
    feedResult = () => Promise.reject({ status: 401 });
    f.store.retry();
    await flushed();
    assert.equal(f.store.feedSize(), 0, "401 on feed read must clear cached feeds");
    assert.equal(feedNotifications, beforeFeed401 + 1);

    // 403 on feed read clears cached feeds.
    seedFeeds();
    const beforeFeed403 = feedNotifications;
    feedResult = () => Promise.reject({ status: 403 });
    f.store.retry();
    await flushed();
    assert.equal(f.store.feedSize(), 0, "403 on feed read must clear cached feeds");
    assert.equal(feedNotifications, beforeFeed403 + 1);
  } finally {
    leaveFeed();
    stop();
    unsubFeed();
  }
});

test("cold thread synchronously derives tasks and scoped questions from cached inbox/project feeds (mo-fnly1k)", () => {
  const f = fixture(() => questions, () => null);
  const warmKey = makeFeedScopeKey({ scope: "thread", environmentId: "hq0", threadId: "warm-a" });
  const coldRunning = {
    id: "mo-cold-run",
    title: "Cold active task",
    project: "acme/a",
    status: "in_progress",
    leaseThreadLink: "t3-thread://v2/hq0/cold-b",
    updatedAt: "2026-12-29T10:00:00Z",
  };
  const coldWaiting = {
    id: "mo-cold-wait",
    title: "Cold waiting task",
    project: "acme/a",
    status: "ready_for_test",
    hasActiveLease: true,
    leaseThreadLink: "t3-thread://v2/hq0/cold-b",
    updatedAt: "2026-12-29T10:01:00Z",
  };
  const warmTask = {
    id: "mo-warm-run",
    title: "Warm active task",
    project: "acme/a",
    status: "in_progress",
    leaseThreadLink: "t3-thread://v2/hq0/warm-a",
    updatedAt: "2026-12-29T10:02:00Z",
  };
  const otherEnvTask = {
    id: "mo-wrong-env",
    title: "Wrong env task",
    project: "acme/a",
    status: "in_progress",
    leaseThreadLink: "t3-thread://v2/hq1/cold-b",
    updatedAt: "2026-12-29T10:03:00Z",
  };
  f.store.setFeed(
    warmKey,
    {
      project: "acme/a",
      allItems: [coldRunning, coldWaiting, warmTask, otherEnvTask],
      scopedItems: [warmTask],
      activeTasks: [warmTask],
      waitingTasks: [],
      treeThreadKeys: ["hq0:warm-a"],
      activeTreeIssueIds: [],
    },
    1_000,
  );

  // Cold thread has no direct feed entry yet.
  const coldKey = makeFeedScopeKey({ scope: "thread", environmentId: "hq0", threadId: "cold-b" });
  assert.equal(f.store.getFeed(coldKey), undefined);

  // Cross-project lookup must NOT return acme/a for acme/other.
  assert.equal(f.store.findProjectFeed("acme/other"), undefined);

  // Same-project lookup finds the cached allItems synchronously.
  const source = f.store.findProjectFeed("acme/a");
  assert.ok(source);

  const derived = deriveThreadFeedFromSource(
    source,
    {
      scopeItemsToThreadTree,
      selectFeedTasks,
      runningStatuses: RUNNING_TASK_STATUSES,
    },
    {
      threadId: "cold-b",
      chatKey: "hq0:cold-b",
      environmentId: "hq0",
      projectKey: "acme/a",
    },
  );
  assert.ok(derived);
  assert.deepEqual(derived.activeTasks.map((t) => t.id), ["mo-cold-run"]);
  assert.deepEqual(derived.waitingTasks.map((t) => t.id), ["mo-cold-wait"]);
  assert.deepEqual(derived.activeTreeIssueIds, ["mo-cold-run", "mo-cold-wait"]);

  // Question linked to the cold thread's derived issue ID resolves synchronously too.
  const scoped = selectScopedQuestions(
    [
      { id: "q-by-issue", project: "acme/a", issue_id: "mo-cold-run", status: "open" },
      { id: "q-other", project: "acme/b", thread_key: "hq1:other", status: "open" },
    ],
    filterQuestionsByScope,
    {
      scope: "thread",
      threadId: "cold-b",
      environmentId: "hq0",
      chatKey: "hq0:cold-b",
      projectKey: "acme/a",
      subtaskThreadKeys: derived.treeThreadKeys,
      issueIds: derived.activeTreeIssueIds,
    },
  );
  assert.deepEqual(scoped.map((q) => q.id), ["q-by-issue"]);
});
