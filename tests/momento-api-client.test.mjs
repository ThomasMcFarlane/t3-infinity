import test from "node:test";
import assert from "node:assert/strict";

import {
  ORCHESTRATOR_STATUS_BATCH_LIMIT,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  SSE_MIN_HEALTHY_MS,
  SSE_RETRY_BASE_MS,
  SSE_RETRY_JITTER_MS,
  SSE_RETRY_MAX_MS,
  buildFeedItems,
  createMomentoApiClient,
  extractThreadIdFromLink,
  parseScopedThreadId,
  retryDelayMs,
  scopeItemsToThreadTree,
  sseRetryDelayMs,
} from "../src/momento-api-client.mjs";

test("mo-eij00q R4 #1: buildFeedItems preserves conflicting environments across lease, worker, and issue", () => {
  const items = buildFeedItems(
    [
      {
        issue_id: "mo-cross-env",
        title: "HQ0 private task title",
        status: "in_progress",
        priority: "p1",
        lease: {
          principal: "codex-hq1",
          environment_id: "hq1",
          t3_thread_link: "t3-thread://v2/hq1/t-shared",
          agent_session_id: "t-shared",
        },
      },
      {
        issue_id: "mo-clean-hq1",
        title: "Clean HQ1 task",
        status: "in_progress",
        priority: "p1",
        lease: {
          principal: "codex-hq1",
          environment_id: "hq1",
          t3_thread_link: "t3-thread://v2/hq1/t-shared",
          agent_session_id: "t-shared",
        },
      },
    ],
    [
      {
        id: "mo-cross-env",
        title: "HQ0 private task title",
        status: "in_progress",
        environment_id: "hq0",
        started_at: "2026-12-27T10:00:00.000Z",
        tool_name: "exec_command",
      },
      {
        id: "mo-clean-hq1",
        title: "Clean HQ1 task",
        status: "in_progress",
        environment_id: "hq1",
      },
    ],
    [
      {
        issue_id: "mo-cross-env",
        principal: "codex-hq0",
        environment_id: "hq0",
        t3_thread_link: "t3-thread://v2/hq0/t-shared",
      },
    ],
    "ThomasMcFarlane/t3-infinity",
  );

  const conflicted = items.find((i) => i.id === "mo-cross-env");
  const clean = items.find((i) => i.id === "mo-clean-hq1");

  assert.ok(conflicted, "conflicted item should exist in feed");
  assert.equal(conflicted.hasConflictingEnvs, true);
  assert.equal(conflicted.environmentId, null);
  assert.deepEqual(new Set(conflicted.declaredEnvs), new Set(["hq1", "hq0"]));

  assert.ok(clean, "clean item should exist in feed");
  assert.equal(clean.hasConflictingEnvs, false);
  assert.equal(clean.environmentId, "hq1");
  assert.deepEqual(clean.declaredEnvs, ["hq1"]);

  // Conflicting item must NEVER be attributed to hq1 or hq0.
  const scopedHq1 = scopeItemsToThreadTree(items, {
    environmentId: "hq1",
    threadId: "t-shared",
    chatKey: "hq1:t-shared",
  });
  assert.deepEqual(scopedHq1.items.map((i) => i.id), ["mo-clean-hq1"]);

  const scopedHq0 = scopeItemsToThreadTree(items, {
    environmentId: "hq0",
    threadId: "t-shared",
    chatKey: "hq0:t-shared",
  });
  assert.deepEqual(scopedHq0.items.map((i) => i.id), []);
});

test("mo-eij00q R4 #2: parseScopedThreadId and extractThreadIdFromLink preserve environmentId for all supported HTTPS thread URLs", () => {
  const cases = [
    ["https://t3.dynacom.dev/t3/hq0/t-123", { envId: "hq0", threadId: "t-123" }, "hq0:t-123"],
    ["https://t3.dynacom.dev/v2/hq1/t-456", { envId: "hq1", threadId: "t-456" }, "hq1:t-456"],
    ["https://t3.dynacom.dev/hq0/t-789", { envId: "hq0", threadId: "t-789" }, "hq0:t-789"],
    ["https://t3.dynacom.dev/hq1/threads/t-abc", { envId: "hq1", threadId: "t-abc" }, "hq1:t-abc"],
    ["https://t3.hq0.dynacom.dev/threads/t-sub", { envId: "hq0", threadId: "t-sub" }, "hq0:t-sub"],
    ["https://t3.hq0.dynacom.dev/t-sub2", { envId: "hq0", threadId: "t-sub2" }, "hq0:t-sub2"],
    ["https://t3.hq0.dynacom.dev/v2/t-sub3", { envId: "hq0", threadId: "t-sub3" }, "hq0:t-sub3"],
    ["https://t3.hq0.dynacom.dev/hq1/t-linked", { envId: "hq1", threadId: "t-linked" }, "hq1:t-linked"],
  ];

  for (const [url, expectedScoped, expectedExtracted] of cases) {
    assert.deepEqual(parseScopedThreadId(url), expectedScoped, `parseScopedThreadId(${url})`);
    assert.equal(extractThreadIdFromLink(url), expectedExtracted, `extractThreadIdFromLink(${url})`);
  }

  // Non-thread HTTPS URLs must not invent fake environment IDs.
  assert.equal(parseScopedThreadId("https://t3.dynacom.dev/settings/general"), null);
  assert.equal(parseScopedThreadId("https://momento.dynacom.dev/p/ThomasMcFarlane%2Ft3-infinity/issues/mo-1"), null);

  // HTTPS links enforce cross-environment isolation in scopeItemsToThreadTree.
  const scoped = scopeItemsToThreadTree(
    [
      {
        id: "mo-https-hq0",
        status: "in_progress",
        leaseThreadLink: "https://t3.dynacom.dev/t3/hq0/t-shared",
        agentSessionId: "t-shared",
      },
      {
        id: "mo-https-hq1",
        status: "in_progress",
        leaseThreadLink: "https://t3.dynacom.dev/t3/hq1/t-shared",
        agentSessionId: "t-shared",
      },
    ],
    { environmentId: "hq1", threadId: "t-shared", chatKey: "hq1:t-shared" },
  );
  assert.deepEqual(scoped.items.map((i) => i.id), ["mo-https-hq1"]);
});

test("mo-eij00q R4 #3: scopeItemsToThreadTree never re-admits foreign-environment or conflicting descendants via parentId or dotted ref", () => {
  const items = [
    {
      id: "mo-parent",
      ref: "mo-parent",
      project: "ThomasMcFarlane/t3-infinity",
      status: "in_progress",
      environmentId: "hq1",
      leaseThreadLink: "t3-thread://v2/hq1/t-root",
    },
    {
      id: "mo-local-child",
      ref: "mo-parent.1",
      parentId: "mo-parent",
      project: "ThomasMcFarlane/t3-infinity",
      status: "in_progress",
      environmentId: "hq1",
    },
    {
      id: "mo-foreign-by-parent-id",
      ref: "mo-other-1",
      parentId: "mo-parent",
      project: "ThomasMcFarlane/t3-infinity",
      status: "in_progress",
      environmentId: "hq0",
    },
    {
      id: "mo-foreign-by-dotted-ref",
      ref: "mo-parent.2",
      parentId: null,
      project: "ThomasMcFarlane/t3-infinity",
      status: "in_progress",
      leaseThreadLink: "https://t3.dynacom.dev/t3/hq0/t-foreign",
    },
    {
      id: "mo-conflicting-child",
      ref: "mo-parent.3",
      parentId: "mo-parent",
      project: "ThomasMcFarlane/t3-infinity",
      status: "in_progress",
      declaredEnvs: ["hq1", "hq0"],
      hasConflictingEnvs: true,
    },
    {
      id: "mo-untagged-child",
      ref: "mo-parent.4",
      parentId: "mo-parent",
      project: "ThomasMcFarlane/t3-infinity",
      status: "in_progress",
    },
  ];

  const scoped = scopeItemsToThreadTree(items, {
    environmentId: "hq1",
    threadId: "t-root",
    chatKey: "hq1:t-root",
  });

  assert.deepEqual(
    scoped.items.map((i) => i.id),
    ["mo-parent", "mo-local-child", "mo-untagged-child"],
    "only same-env or untagged descendants may be admitted; foreign and conflicting descendants must stay excluded",
  );
});

test("mo-eij00q R4 #4: opaque delegated thread IDs with embedded %3A are never corrupted by decodeURIComponent", () => {
  const delegatedTid = "thread:delegated-task:command%3Amcp%3A123%3Adelegate-task%3Aabc";

  // Unencoded in canonical t3-thread:// link
  assert.deepEqual(
    parseScopedThreadId(`t3-thread://v2/hq0/${delegatedTid}`),
    { envId: "hq0", threadId: delegatedTid },
  );

  // Fully encodeURIComponent-encoded in canonical t3-thread:// link
  assert.deepEqual(
    parseScopedThreadId(`t3-thread://v2/hq0/${encodeURIComponent(delegatedTid)}`),
    { envId: "hq0", threadId: delegatedTid },
  );

  // Unencoded in HTTPS thread link
  assert.deepEqual(
    parseScopedThreadId(`https://t3.dynacom.dev/t3/hq0/${delegatedTid}`),
    { envId: "hq0", threadId: delegatedTid },
  );

  // Fully encoded in HTTPS thread link
  assert.deepEqual(
    parseScopedThreadId(`https://t3.dynacom.dev/t3/hq0/${encodeURIComponent(delegatedTid)}`),
    { envId: "hq0", threadId: delegatedTid },
  );

  // scopeItemsToThreadTree matches unencoded delegated thread link without losing live activity
  const scoped = scopeItemsToThreadTree(
    [
      {
        id: "mo-delegated-live",
        title: "Investigate delegator",
        status: "in_progress",
        leaseThreadLink: `t3-thread://v2/hq0/${delegatedTid}`,
      },
      {
        id: "mo-delegated-foreign",
        title: "Foreign delegator",
        status: "in_progress",
        leaseThreadLink: `t3-thread://v2/hq1/${delegatedTid}`,
      },
    ],
    {
      environmentId: "hq0",
      threadId: delegatedTid,
      chatKey: `hq0:${delegatedTid}`,
    },
  );
  assert.deepEqual(scoped.items.map((i) => i.id), ["mo-delegated-live"]);
});

test("mo-io70lm: split panes share paginated reads and can leave independently", async () => {
  const { createMomentoApiClient } = await import("../src/momento-api-client.mjs");
  const urls = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url, { signal }) => {
      assert.equal(signal.aborted, false);
      const cursor = new URL(url).searchParams.get("cursor");
      urls.push(cursor);
      const page = cursor ? { items: [{ id: "second" }] }
        : { items: [{ id: "first" }], next_cursor: "next page" };
      return new Response(JSON.stringify(page));
    },
  });
  const pane = new AbortController();
  const first = client.listQuestions({}, pane.signal);
  const second = client.listQuestions();
  pane.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.deepEqual(await second, [{ id: "first" }, { id: "second" }]);
  assert.deepEqual(urls, [null, "next page"]);
  await client.listQuestions();
  assert.equal(urls.length, 4, "subsequent refresh must request fresh questions");
});

test("mo-io70lm: the final subscriber closes the shared stream", async () => {
  const { createMomentoApiClient } = await import("../src/momento-api-client.mjs");
  const signals = [];
  const ready = Promise.withResolvers();
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    pollIntervalMs: 0,
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url, { signal }) => {
      signals.push(signal);
      return new Response(new ReadableStream({
        start(controller) {
          signal.addEventListener("abort", () => controller.close());
          controller.enqueue(new TextEncoder().encode('data: {"kind":"question.opened"}\n\n'));
        },
      }));
    },
  });
  const events = [];
  const closeA = client.startLiveUpdates({ onEvent: (e) => events.push(e.kind) });
  const closeB = client.startLiveUpdates({ onEvent: (e) => {
    events.push(e.kind);
    ready.resolve();
  } });
  await ready.promise;
  assert.deepEqual(events, ["question.opened", "question.opened"]);
  assert.equal(signals.length, 1);
  closeA();
  closeA();
  assert.equal(signals[0].aborted, false);
  closeB();
  assert.equal(signals[0].aborted, true);
});

test("mo-ajjo9e: sseRetryDelayMs uses fast jittered exponential backoff without shrinking auth retryDelayMs", () => {
  assert.equal(RETRY_BASE_MS, 2_000);
  assert.equal(RETRY_MAX_MS, 60_000);
  assert.equal(retryDelayMs(0), 2_000);

  assert.equal(SSE_RETRY_BASE_MS, 250);
  assert.equal(SSE_RETRY_JITTER_MS, 250);
  assert.equal(SSE_RETRY_MAX_MS, 30_000);

  assert.equal(sseRetryDelayMs(0, { random: () => 0 }), 250);
  assert.equal(sseRetryDelayMs(0, { random: () => 1 }), 500);
  assert.equal(sseRetryDelayMs(1, { random: () => 0 }), 500);
  assert.equal(sseRetryDelayMs(1, { random: () => 0.5 }), 625);
  assert.equal(sseRetryDelayMs(2, { random: () => 0 }), 1000);
  assert.equal(sseRetryDelayMs(3, { random: () => 0 }), 2000);
  assert.equal(sseRetryDelayMs(12, { random: () => 1 }), 30_000);
});

test("mo-ajjo9e: startLiveUpdates reconnects quickly with jittered backoff after transient SSE 503", async () => {
  let streamCalls = 0;
  let openCount = 0;
  let refreshCount = 0;
  const origSetTimeout = globalThis.setTimeout;
  const reconnectDelays = [];

  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    sseDebounceMs: 10,
    sseReconnectRandom: () => 0.2,
    tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      if (String(url).includes("/api/v1/events/stream")) {
        streamCalls += 1;
        if (streamCalls === 1) {
          return new Response("Service Unavailable", { status: 503 });
        }
        return new Response("", {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("[]", { status: 200 });
    },
  });

  try {
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (ms >= 250 && ms <= 500) {
        reconnectDelays.push(ms);
        return origSetTimeout(fn, 15, ...args);
      }
      return origSetTimeout(fn, ms, ...args);
    };

    let resolveOpened;
    const openedPromise = new Promise((resolve) => { resolveOpened = resolve; });
    const safetyTimer = origSetTimeout(() => resolveOpened(false), 2_000);

    const stop = client.startLiveUpdates({
      intervalMs: 0,
      onOpen: () => {
        openCount += 1;
        resolveOpened(true);
      },
      onRefresh: () => { refreshCount += 1; },
    });

    const opened = await openedPromise;
    clearTimeout(safetyTimer);
    stop();

    assert.equal(opened, true, "expected SSE stream to reopen after transient 503 before timeout");

    assert.ok(streamCalls >= 2, `expected reconnect attempt after 503, got ${streamCalls}`);
    assert.ok(openCount >= 1, "expected stream to reopen after transient 503");
    assert.equal(reconnectDelays[0], 300, "expected 250ms base + 0.2 * 250ms jitter = 300ms");
    assert.ok(refreshCount <= 1, "at most one refresh on stream reopen");
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test("mo-ajjo9e R1-1: immediate SSE 200 close backs off exponentially and only resets after min healthy duration", async () => {
  assert.equal(SSE_MIN_HEALTHY_MS, 5_000);
  let streamCalls = 0;
  let fakeNow = 1_000;
  const origSetTimeout = globalThis.setTimeout;
  const reconnectDelays = [];

  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    now: () => fakeNow,
    sseDebounceMs: 10,
    sseReconnectRandom: () => 0,
    sseMinHealthyMs: 5_000,
    tokenExchangeImpl: async () => ({ token: "tok-test", expiresAt: new Date(fakeNow + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      if (String(url).includes("/api/v1/events/stream")) {
        streamCalls += 1;
        return new Response("", {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("[]", { status: 200 });
    },
  });

  try {
    globalThis.setTimeout = (fn, ms, ...args) => {
      if (ms === 5_000 || ms === 15_000) {
        // Ignore healthy timer and token exchange timeout in this test.
        return { unref() {} };
      }
      if (ms >= 250 && ms <= 30_000) {
        reconnectDelays.push(ms);
        if (reconnectDelays.length <= 5) {
          return origSetTimeout(fn, 5, ...args);
        }
        return { unref() {} };
      }
      return origSetTimeout(fn, ms, ...args);
    };

    const stop = client.startLiveUpdates({
      intervalMs: 0,
      onOpen: () => {
        if (streamCalls === 4) {
          // Simulate a stream that stayed open for the full healthy window before closing.
          fakeNow += 5_000;
        }
      },
      onRefresh: () => {},
    });

    await new Promise((r) => origSetTimeout(r, 120));
    stop();

    assert.deepEqual(
      reconnectDelays.slice(0, 4),
      [250, 500, 1000, 250],
      `expected exponential backoff [250, 500, 1000] on rapid 200 closes and reset to 250 after healthy >=5s stream, got ${JSON.stringify(reconnectDelays)}`,
    );
  } finally {
    globalThis.setTimeout = origSetTimeout;
  }
});

test("mo-ajjo9e R1-4: SSE non-200 errors attach err.status for 401/403/404/422", async () => {
  for (const status of [401, 403, 404, 422]) {
    const errors = [];
    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      tokenExchangeImpl: async () => ({ token: `tok-${status}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }),
      fetchImpl: async (url) => {
        if (String(url).includes("/api/v1/events/stream")) {
          return new Response("Denied", { status });
        }
        return new Response("[]", { status: 200 });
      },
    });

    const stop = client.startLiveUpdates({
      intervalMs: 0,
      onError: (err) => { errors.push(err); },
    });
    await new Promise((r) => setTimeout(r, 25));
    stop();

    assert.ok(errors.length >= 1, `expected onError for SSE HTTP ${status}`);
    assert.equal(errors[0].status, status, `expected err.status=${status}, got ${errors[0].status}`);
  }
});

test("mo-io70lm R3-1: HTTP 401/403 invalidates cached project tasks and inbox snapshot", async () => {
  for (const authStatus of [401, 403]) {
    let statusMode = "ok";
    let statusCalls = 0;
    let fakeNow = 1_000;
    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      now: () => fakeNow,
      pollIntervalMs: 60_000,
      tokenExchangeImpl: async () => ({ token: `tok-r3-${authStatus}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }),
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.includes("/api/v1/projects") && !u.includes("/orchestrator")) {
          return new Response(JSON.stringify([{ key: "proj-a", name: "Proj A" }]), { status: 200 });
        }
        if (u.includes("/api/v1/orchestrator-status/batch")) {
          return new Response("Not Found", { status: 404 });
        }
        if (u.includes("/api/v1/projects/proj-a/orchestrator-status") || u.includes("/orchestrator/status")) {
          statusCalls += 1;
          if (statusMode === "ok") {
            return new Response(JSON.stringify({
              project: "proj-a",
              issues: [{ issue_id: "mo-cached-1", title: "Cached task", status: "in_progress" }],
              workers: [],
            }), { status: 200 });
          }
          if (statusMode === "auth") {
            return new Response("Denied", { status: authStatus });
          }
          return new Response("Unavailable", { status: 503 });
        }
        return new Response("[]", { status: 200 });
      },
    });

    // 1. Prime both lastTasks and inboxSnapshot.
    const initial = await client.loadPinnedFeedData({ scope: "inbox" });
    assert.equal(initial.allItems.length, 1);
    assert.equal(initial.allItems[0].id, "mo-cached-1");
    assert.equal(statusCalls, 1);

    // Confirm reuseInbox returns cached snapshot before auth failure.
    const cached = await client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true });
    assert.equal(cached.allItems.length, 1);
    assert.equal(statusCalls, 1);

    // 2. Simulate HTTP 401/403 (client may retry once on 401 after refreshing token).
    const callsBeforeAuth = statusCalls;
    statusMode = "auth";
    await assert.rejects(
      () => client.loadPinnedFeedData({ scope: "inbox", reuseInbox: false }),
      (err) => err?.status === authStatus,
    );
    assert.ok(statusCalls > callsBeforeAuth, "auth error request must hit orchestrator-status");

    // 3. Subsequent reuseInbox: true must NOT return the stale cached snapshot.
    const callsBeforeTransient = statusCalls;
    statusMode = "transient";
    await assert.rejects(
      () => client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true }),
      (err) => err?.status === 503,
      "cleared inboxSnapshot must force a fresh request instead of returning stale tasks",
    );
    assert.ok(statusCalls > callsBeforeTransient, "must re-fetch after auth error invalidated inboxSnapshot");
  }
});

test("mo-io70lm R5-2: project-list 403 clears lastTasks so stale cached tasks never reappear on partial refresh", async () => {
  let projectsMode = "ok";
  let statusMode = "ok";
  let fakeNow = 1_000;
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    now: () => fakeNow,
    pollIntervalMs: 60_000,
    tokenExchangeImpl: async () => ({ token: "tok-r5-proj-403", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("/api/v1/projects") && !u.includes("/orchestrator")) {
        if (projectsMode === "forbidden") {
          return new Response("Forbidden", { status: 403 });
        }
        return new Response(JSON.stringify([
          { key: "proj-a", name: "Proj A" },
          { key: "proj-b", name: "Proj B" },
        ]), { status: 200 });
      }
      if (u.includes("/api/v1/orchestrator-status/batch")) {
        return new Response("Not Found", { status: 404 });
      }
      if (u.includes("/api/v1/projects/proj-a/orchestrator-status") || u.includes("/proj-a/orchestrator/status")) {
        if (statusMode === "partial_transient") {
          return new Response("Unavailable", { status: 503 });
        }
        return new Response(JSON.stringify({
          project: "proj-a",
          issues: [{ issue_id: "mo-stale-1", title: "Stale task before 403", status: "in_progress" }],
          workers: [],
        }), { status: 200 });
      }
      if (u.includes("/api/v1/projects/proj-b/orchestrator-status") || u.includes("/proj-b/orchestrator/status")) {
        return new Response(JSON.stringify({
          project: "proj-b",
          issues: [{ issue_id: "mo-fresh-b", title: "Fresh proj-b task", status: "in_progress" }],
          workers: [],
        }), { status: 200 });
      }
      return new Response("[]", { status: 200 });
    },
  });

  // 1. Prime lastTasks and inboxSnapshot.
  const initial = await client.loadPinnedFeedData({ scope: "inbox" });
  assert.deepEqual(initial.allItems.map((i) => i.id).sort(), ["mo-fresh-b", "mo-stale-1"]);

  // 2. Project-list fetch fails with HTTP 403.
  projectsMode = "forbidden";
  await assert.rejects(
    () => client.loadPinnedFeedData({ scope: "inbox", reuseInbox: false }),
    (err) => err?.status === 403,
  );

  // 3. Subsequent partial refresh (proj-a 503 transient, proj-b 200) must NOT resurrect mo-stale-1.
  projectsMode = "ok";
  statusMode = "partial_transient";
  const recovered = await client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true });
  assert.equal(
    recovered.allItems.some((i) => i.id === "mo-stale-1"),
    false,
    "stale cached tasks from before project-list 403 must never reappear on partial refresh",
  );
  assert.deepEqual(recovered.allItems.map((i) => i.id), ["mo-fresh-b"]);
});

test("mo-taxav0: getOrchestratorStatusBatch deduplicates, forwards only allowed thresholds, and merges items", async () => {
  const requests = [];
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-batch-1", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.endsWith("/api/v1/orchestrator-status/batch")) {
        const body = JSON.parse(init.body);
        requests.push({ method: init.method, body });
        return new Response(JSON.stringify({
          items: {
            "org/alpha": {
              project: "org/alpha",
              icon_url: "/api/v1/projects/org%2Falpha/icon",
              issues: [{ issue_id: "mo-a1", title: "Alpha task", status: "in_progress" }],
              workers: [],
            },
            "org/beta": {
              project: "org/beta",
              issues: [{ issue_id: "mo-b1", title: "Beta task", status: "blocked" }],
              workers: [],
            },
          },
        }), { status: 200 });
      }
      return new Response("Unexpected", { status: 500 });
    },
  });

  const result = await client.getOrchestratorStatusBatch(
    [" org/alpha ", "org/beta", "org/alpha", "", null],
    { stale_after_seconds: 300, unknown_field: 999 },
  );

  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, "POST");
  assert.deepEqual(requests[0].body, {
    projects: ["org/alpha", "org/beta"],
    stale_after_seconds: 300,
  });
  assert.deepEqual(Object.keys(result.items).sort(), ["org/alpha", "org/beta"]);
});

test("mo-taxav0: getOrchestratorStatusBatch chunks >200 projects into batches of 200", async () => {
  assert.equal(ORCHESTRATOR_STATUS_BATCH_LIMIT, 200);
  const projectKeys = Array.from({ length: 205 }, (_, i) => `org/repo-${i}`);
  const batchSizes = [];
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-batch-chunk", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url, init) => {
      assert.ok(String(url).endsWith("/api/v1/orchestrator-status/batch"));
      const body = JSON.parse(init.body);
      batchSizes.push(body.projects.length);
      const items = {};
      for (const key of body.projects) {
        items[key] = {
          project: key,
          issues: [{ issue_id: `mo-${key}`, title: `Task ${key}`, status: "in_progress" }],
          workers: [],
        };
      }
      return new Response(JSON.stringify({ items }), { status: 200 });
    },
  });

  const res = await client.getOrchestratorStatusBatch(projectKeys);
  assert.deepEqual(batchSizes, [200, 5]);
  assert.equal(Object.keys(res.items).length, 205);
});

test("mo-taxav0: loadInbox uses batch endpoint, normalises items/icons, and evicts omitted projects without failing", async () => {
  let omitBeta = false;
  let batchCalls = 0;
  let perProjectCalls = 0;
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    pollIntervalMs: 60_000,
    tokenExchangeImpl: async () => ({ token: "tok-batch-inbox", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith("/api/v1/projects")) {
        return new Response(JSON.stringify([
          { key: "org/alpha", name: "Alpha" },
          { key: "org/beta", name: "Beta" },
        ]), { status: 200 });
      }
      if (u.endsWith("/api/v1/orchestrator-status/batch")) {
        batchCalls += 1;
        const items = {
          "org/alpha": {
            project: "org/alpha",
            icon_url: "/api/v1/projects/org%2Falpha/icon",
            issues: [{ issue_id: "mo-a1", title: "Alpha task", status: "in_progress" }],
            workers: [],
          },
        };
        if (!omitBeta) {
          items["org/beta"] = {
            project: "org/beta",
            issues: [{ issue_id: "mo-b1", title: "Beta task", status: "in_progress" }],
            workers: [],
          };
        }
        return new Response(JSON.stringify({ items }), { status: 200 });
      }
      if (u.includes("/orchestrator-status")) {
        perProjectCalls += 1;
        return new Response("Should not be called", { status: 500 });
      }
      return new Response("[]", { status: 200 });
    },
  });

  const first = await client.loadPinnedFeedData({ scope: "inbox" });
  assert.equal(batchCalls, 1);
  assert.equal(perProjectCalls, 0);
  assert.equal(first.unavailable, 0);
  assert.deepEqual(first.allItems.map((i) => i.id).sort(), ["mo-a1", "mo-b1"]);
  assert.equal(first.projectIconUrls["org/alpha"], "/api/v1/projects/org%2Falpha/icon");

  // Beta is omitted by Momento (404 NotFound or 403 Forbidden) -> evict lastTasks, increment unavailable, keep Alpha.
  omitBeta = true;
  const second = await client.loadPinnedFeedData({ scope: "inbox", reuseInbox: false });
  assert.equal(batchCalls, 2);
  assert.equal(perProjectCalls, 0);
  assert.equal(second.unavailable, 1);
  assert.deepEqual(second.allItems.map((i) => i.id), ["mo-a1"]);
});

test("mo-taxav0: loadInbox preserves lastTasks for transiently failing batch chunk while updating healthy chunk", async () => {
  const projects = Array.from({ length: 205 }, (_, i) => ({ key: `org/repo-${i}`, name: `Repo ${i}` }));
  let failSecondChunk = false;
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    pollIntervalMs: 60_000,
    tokenExchangeImpl: async () => ({ token: "tok-batch-partial", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.endsWith("/api/v1/projects")) {
        return new Response(JSON.stringify(projects), { status: 200 });
      }
      if (u.endsWith("/api/v1/orchestrator-status/batch")) {
        const body = JSON.parse(init.body);
        if (failSecondChunk && body.projects.length === 5) {
          return new Response("Unavailable", { status: 503 });
        }
        const items = {};
        for (const key of body.projects) {
          items[key] = {
            project: key,
            issues: [{ issue_id: `mo-${key}`, title: `Task ${key}`, status: "in_progress" }],
            workers: [],
          };
        }
        return new Response(JSON.stringify({ items }), { status: 200 });
      }
      return new Response("[]", { status: 200 });
    },
  });

  const first = await client.loadPinnedFeedData({ scope: "inbox" });
  assert.equal(first.unavailable, 0);
  assert.equal(first.allItems.length, 205);

  failSecondChunk = true;
  const second = await client.loadPinnedFeedData({ scope: "inbox", reuseInbox: false });
  assert.equal(second.unavailable, 5);
  assert.equal(second.allItems.length, 205);
});

test("mo-taxav0: batch 401/403 auth error clears lastTasks and inboxSnapshot and throws", async () => {
  for (const authStatus of [401, 403]) {
    let mode = "ok";
    let batchCalls = 0;
    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      pollIntervalMs: 60_000,
      tokenExchangeImpl: async () => ({ token: `tok-batch-auth-${authStatus}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }),
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith("/api/v1/projects")) {
          return new Response(JSON.stringify([{ key: "org/alpha", name: "Alpha" }]), { status: 200 });
        }
        if (u.endsWith("/api/v1/orchestrator-status/batch")) {
          batchCalls += 1;
          if (mode === "ok") {
            return new Response(JSON.stringify({
              items: {
                "org/alpha": {
                  project: "org/alpha",
                  issues: [{ issue_id: "mo-a1", title: "Alpha task", status: "in_progress" }],
                  workers: [],
                },
              },
            }), { status: 200 });
          }
          if (mode === "auth") {
            return new Response("Denied", { status: authStatus });
          }
          return new Response("Unavailable", { status: 503 });
        }
        return new Response("[]", { status: 200 });
      },
    });

    const initial = await client.loadPinnedFeedData({ scope: "inbox" });
    assert.deepEqual(initial.allItems.map((i) => i.id), ["mo-a1"]);

    mode = "auth";
    await assert.rejects(
      () => client.loadPinnedFeedData({ scope: "inbox", reuseInbox: false }),
      (err) => err?.status === authStatus,
    );

    const callsBeforeTransient = batchCalls;
    mode = "transient";
    await assert.rejects(
      () => client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true }),
      (err) => err?.status === 503,
    );
    assert.ok(batchCalls > callsBeforeTransient, "auth error must clear inboxSnapshot");
  }
});

function batchFixture(keys, label = "task") {
  return Response.json({ items: Object.fromEntries(keys.map((key) => [key, {
    project: key,
    issues: [{ issue_id: key, title: label, status: "in_progress" }],
  }])) });
}

for (const source of ["project list", "first chunk"]) {
  test(`mo-taxav0: ${source} omission survives a later 503 and questions-only refresh`, async () => {
    const keys = Array.from({ length: ORCHESTRATOR_STATUS_BATCH_LIMIT + 1 }, (_, i) => `p${i}`);
    const kept = keys.at(-1);
    let phase = "prime";
    const client = createMomentoApiClient({
      origin: "https://momento.example",
      now: () => 1000,
      tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
      fetchImpl: async (url, init) => {
        if (url.endsWith("/projects")) {
          const visible = phase === "loss" && source === "project list" ? [kept] : keys;
          return Response.json(visible.map((key) => ({ key })));
        }
        const { projects } = JSON.parse(init.body);
        if (phase === "prime") return batchFixture(projects);
        if (phase === "loss" && !projects.includes(kept)) return batchFixture([]);
        if (phase === "partial" && projects.includes(kept)) return batchFixture([kept]);
        return new Response(null, { status: 503 });
      },
    });
    const read = (reuseInbox = false) => client.loadPinnedFeedData({ scope: "inbox", reuseInbox });
    assert.equal((await read()).activeTasks.length, keys.length);
    phase = "loss";
    await assert.rejects(read(), { status: 503 });
    await assert.rejects(read(true), { status: 503 });
    phase = "partial";
    assert.deepEqual((await read(true)).allItems.map((item) => item.id), [kept]);
  });
}

for (const inbox of [false, true]) {
  test(`mo-taxav0: ${inbox ? "Inbox" : "batch helper"} restarts after a second-chunk 401 narrows access`, async () => {
    const keys = Array.from({ length: ORCHESTRATOR_STATUS_BATCH_LIMIT + 1 }, (_, i) => `p${i}`);
    const kept = keys.at(-1);
    const batches = [];
    let exchanges = 0;
    let lists = 0;
    const client = createMomentoApiClient({
      origin: "https://momento.example",
      tokenExchangeImpl: async () => ({ token: ++exchanges === 1 ? "old" : "new", ttl_seconds: 3600 }),
      fetchImpl: async (url, init) => {
        if (url.endsWith("/projects")) {
          lists++;
          return Response.json(keys.map((key) => ({ key })));
        }
        const { projects } = JSON.parse(init.body);
        const old = init.headers.Authorization === "Bearer old";
        batches.push([old, projects[0]]);
        if (old && projects.includes(kept)) return new Response(null, { status: 401 });
        return batchFixture(old ? projects : projects.filter((key) => key === kept));
      },
    });
    const ids = inbox
      ? (await client.loadPinnedFeedData({ scope: "inbox" })).allItems.map((item) => item.id)
      : Object.keys((await client.getOrchestratorStatusBatch(keys)).items);
    assert.deepEqual(ids, [kept]);
    assert.equal(exchanges, 2);
    assert.equal(lists, inbox ? 2 : 0);
    assert.ok(batches.some(([old, first]) => !old && first === keys[0]));
  });
}

test("mo-taxav0: cold batch 503 propagates and the next read recovers without per-project polling", async () => {
  let calls = 0;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      if (url.endsWith("/projects")) return Response.json([{ key: "one" }]);
      assert.ok(url.endsWith("/orchestrator-status/batch"));
      return ++calls === 1 ? new Response(null, { status: 503 }) : batchFixture(["one"]);
    },
  });
  await assert.rejects(client.loadPinnedFeedData({ scope: "inbox" }), { status: 503 });
  const feed = await client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true });
  assert.deepEqual(feed.activeTasks.map((item) => item.id), ["one"]);
  assert.equal(calls, 2);
});

for (const lastStatus of [200, 503]) {
  test(`mo-taxav0: overlapping Inbox refresh rejects a removed project before ${lastStatus} commit`, async () => {
    const gate = Promise.withResolvers();
    let listCalls = 0;
    let batchCalls = 0;
    const client = createMomentoApiClient({
      origin: "https://momento.example",
      tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
      fetchImpl: async (url, init) => {
        if (url.endsWith("/projects")) {
          listCalls += 1;
          return Response.json((listCalls === 1 ? ["Team/Repo0", "Team/Repo200"] : ["Team/Repo200"])
            .map((key) => ({ key })));
        }
        if (url.endsWith("/orchestrator-status/batch")) {
          batchCalls += 1;
          if (batchCalls === 1) {
            await gate.promise;
            if (lastStatus === 503) return new Response(null, { status: 503 });
            return batchFixture(["Team/Repo0", "Team/Repo200"]);
          }
          return batchFixture(["Team/Repo200"]);
        }
        return Response.json({ items: [] });
      },
    });
    const pending = client.loadPinnedFeedData({ scope: "inbox" });
    while (batchCalls < 1) await new Promise((resolve) => setImmediate(resolve));
    await client.listProjects();
    gate.resolve();
    const result = await pending;
    assert.equal(listCalls >= 2, true);
    assert.equal(batchCalls >= 2, true);
    assert.deepEqual(result.allItems.map((item) => item.project), ["Team/Repo200"]);
    assert.equal(result.allItems.some((item) => item.project === "Team/Repo0"), false);
  });
}

test("mo-taxav0: loadInbox falls back to per-project getOrchestratorStatus on 404/405 and remembers fallback", async () => {
  for (const fallbackStatus of [404, 405]) {
    let batchCalls = 0;
    let perProjectCalls = 0;
    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      pollIntervalMs: 60_000,
      tokenExchangeImpl: async () => ({ token: `tok-fallback-${fallbackStatus}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }),
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith("/api/v1/projects")) {
          return new Response(JSON.stringify([{ key: "proj-a", name: "Proj A" }]), { status: 200 });
        }
        if (u.endsWith("/api/v1/orchestrator-status/batch")) {
          batchCalls += 1;
          return new Response("Not supported", { status: fallbackStatus });
        }
        if (u.includes("/api/v1/projects/proj-a/orchestrator-status")) {
          perProjectCalls += 1;
          return new Response(JSON.stringify({
            project: "proj-a",
            issues: [{ issue_id: "mo-fb-1", title: "Fallback task", status: "in_progress" }],
            workers: [],
          }), { status: 200 });
        }
        return new Response("[]", { status: 200 });
      },
    });

    const first = await client.loadPinnedFeedData({ scope: "inbox" });
    assert.equal(batchCalls, 1);
    assert.equal(perProjectCalls, 1);
    assert.equal(first.unavailable, 0);
    assert.deepEqual(first.allItems.map((i) => i.id), ["mo-fb-1"]);

    // Second call skips batch endpoint entirely and uses per-project endpoint.
    const second = await client.loadPinnedFeedData({ scope: "inbox", reuseInbox: false });
    assert.equal(batchCalls, 1, "client must remember 404/405 fallback for session");
    assert.equal(perProjectCalls, 2);
    assert.deepEqual(second.allItems.map((i) => i.id), ["mo-fb-1"]);
  }
});
