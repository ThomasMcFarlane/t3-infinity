import test from "node:test";
import assert from "node:assert/strict";

import {
  DEFAULT_SSE_DEBOUNCE_MS,
  GET_RETRY_BASE_MS,
  ORCHESTRATOR_STATUS_BATCH_LIMIT,
  REFRESH_SILENT_RETRY_HARD_CEILING_MS,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  SSE_MIN_HEALTHY_MS,
  SSE_RETRY_BASE_MS,
  SSE_RETRY_JITTER_MS,
  SSE_RETRY_MAX_MS,
  buildFeedItems,
  createMomentoApiClient,
  normalizeMomentoQuestion,
  extractThreadIdFromLink,
  parseScopedThreadId,
  resolveProjectKey,
  retryDelayMs,
  scopeItemsToThreadTree,
  sseRetryDelayMs,
} from "../src/momento-api-client.mjs";

test("mo-o882kq: question API normalisation preserves structured created_at", async () => {
  const createdAt = "2026-12-28T03:00:00.000Z";
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-time", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async () => new Response(JSON.stringify({ items: [{ id: "q-time", created_at: createdAt }] }), { status: 200 }),
  });
  const [question] = await client.listQuestions();
  assert.equal(question.created_at, createdAt);
  assert.equal(normalizeMomentoQuestion(question).created_at, createdAt);
});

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
        if (String(url).endsWith("/api/v1/orchestrator-status/batch")) return new Response(null, { status: 404 });
        const u = String(url);
        if (u.includes("/api/v1/projects") && !u.includes("/orchestrator")) {
          return new Response(JSON.stringify([{ key: "org/proj-a", name: "Proj A" }]), { status: 200 });
        }
        if (u.includes("/api/v1/projects/org/proj-a/orchestrator-status") || u.includes("/orchestrator/status")) {
          statusCalls += 1;
          if (statusMode === "ok") {
            return new Response(JSON.stringify({
              project: "org/proj-a",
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
      if (String(url).endsWith("/api/v1/orchestrator-status/batch")) return new Response(null, { status: 404 });
      const u = String(url);
      if (u.includes("/api/v1/projects") && !u.includes("/orchestrator")) {
        if (projectsMode === "forbidden") {
          return new Response("Forbidden", { status: 403 });
        }
        return new Response(JSON.stringify([
          { key: "org/proj-a", name: "Proj A" },
          { key: "org/proj-b", name: "Proj B" },
        ]), { status: 200 });
      }
      if (u.includes("/api/v1/projects/org/proj-a/orchestrator-status") || u.includes("/proj-a/orchestrator/status")) {
        if (statusMode === "partial_transient") {
          return new Response("Unavailable", { status: 503 });
        }
        return new Response(JSON.stringify({
          project: "org/proj-a",
          issues: [{ issue_id: "mo-stale-1", title: "Stale task before 403", status: "in_progress" }],
          workers: [],
        }), { status: 200 });
      }
      if (u.includes("/api/v1/projects/org/proj-b/orchestrator-status") || u.includes("/proj-b/orchestrator/status")) {
        return new Response(JSON.stringify({
          project: "org/proj-b",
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

test("mo-0zt8p0 #1: authedFetch retries idempotent GET/HEAD on dead DNS network error and 502/503/504, excludes SSE and POST", async () => {
  const { isMomentoAuthError, isTransientMomentoSyncError } = await import("../src/momento-api-client.mjs");
  // Simulate 1-of-3 dead DNS A records: first call throws connection refused, second succeeds.
  let getAttempts = 0;
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-dns", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u.includes("/api/v1/questions") && (init?.method || "GET") === "GET") {
        getAttempts += 1;
        if (getAttempts === 1) {
          throw new TypeError("fetch failed (ECONNREFUSED)");
        }
        return new Response(JSON.stringify({ items: [{ id: "q-ok" }] }), { status: 200 });
      }
      if (u.includes("/api/v1/projects")) {
        getAttempts += 1;
        if (getAttempts <= 4) {
          return new Response("Bad Gateway", { status: 502 });
        }
        return new Response(JSON.stringify([{ key: "org/proj-a", name: "Proj A" }]), { status: 200 });
      }
      if (u.includes("/api/v1/events/stream")) {
        getAttempts += 1;
        return new Response("Service Unavailable", { status: 503 });
      }
      return new Response("Bad Gateway", { status: 502 });
    },
  });

  // Network error on 1st GET attempt retries and succeeds on 2nd.
  const qs = await client.listQuestions();
  assert.equal(getAttempts, 2);
  assert.deepEqual(qs.map((q) => q.id), ["q-ok"]);

  // 502 on first 2 GET attempts retries and succeeds on 3rd.
  const projs = await client.listProjects();
  assert.equal(getAttempts, 5);
  assert.deepEqual(projs.map((p) => p.key), ["org/proj-a"]);

  // SSE stream (Accept: text/event-stream) must NOT use authedFetch GET retry loop.
  const sseErrors = [];
  const stop = client.startLiveUpdates({
    intervalMs: 0,
    onError: (err) => sseErrors.push(err),
  });
  await new Promise((r) => setTimeout(r, 30));
  stop();
  assert.equal(getAttempts, 6, "SSE 503 must fail immediately to connectLiveUpdates without authedFetch retries");
  assert.equal(sseErrors[0]?.status, 503);

  // POST must NOT be retried on 502.
  let postAttempts = 0;
  const postClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-post", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async () => {
      postAttempts += 1;
      return new Response("Bad Gateway", { status: 502 });
    },
  });
  await assert.rejects(() => postClient.answerQuestion("q-1", { answers: {} }), (err) => err?.status === 502);
  assert.equal(postAttempts, 1, "non-idempotent POST must not retry on 502");

  // Respect signal.aborted during retry backoff.
  let abortAttempts = 0;
  const ac = new AbortController();
  const abortClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-abort", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async () => {
      abortAttempts += 1;
      setTimeout(() => ac.abort(), 10);
      throw new TypeError("fetch failed");
    },
  });
  await assert.rejects(() => abortClient.listQuestions({}, ac.signal), { name: "AbortError" });
  assert.equal(abortAttempts, 1, "aborted GET must stop retrying immediately");

  // HTTP 500 is transient.
  const err500 = new Error("Internal Server Error");
  err500.status = 500;
  assert.equal(isMomentoAuthError(err500), false);
  assert.equal(isTransientMomentoSyncError(err500), true);
});

test("mo-0zt8p0 #2: transient token-exchange backoff is NOT misclassified as fatal auth error", async () => {
  const { isMomentoAuthError, isTransientMomentoSyncError } = await import("../src/momento-api-client.mjs");
  let fakeNow = 10_000;
  let attempts = 0;
  const transientClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    now: () => fakeNow,
    tokenExchangeImpl: async () => {
      attempts += 1;
      if (attempts === 1) {
        const err = new Error("Upstream 503");
        err.status = 503;
        throw err;
      }
      return { token: "tok-recovered", expiresAt: new Date(fakeNow + 600_000).toISOString() };
    },
    fetchImpl: async () => new Response("[]", { status: 200 }),
  });

  await assert.rejects(() => transientClient.ensureToken(), (err) => err?.status === 503);
  fakeNow += 250;
  await assert.rejects(
    () => transientClient.ensureToken(),
    (err) => {
      assert.equal(err?.code, "token_backoff");
      assert.equal(err?.transient, true);
      assert.equal(isMomentoAuthError(err), false, "transient token backoff must NOT be treated as fatal auth error");
      assert.equal(isTransientMomentoSyncError(err), true, "transient token backoff must be treated as transient");
      return true;
    },
  );
  fakeNow += 5_000;
  assert.equal(await transientClient.ensureToken(), "tok-recovered");

  // Real 401/403 token-exchange failure STILL produces auth_backoff with isMomentoAuthError === true.
  let authAttempts = 0;
  const authClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    now: () => fakeNow,
    tokenExchangeImpl: async () => {
      authAttempts += 1;
      const err = new Error("Forbidden");
      err.status = 403;
      throw err;
    },
    fetchImpl: async () => new Response("[]", { status: 200 }),
  });
  await assert.rejects(() => authClient.ensureToken(), (err) => err?.status === 403);
  fakeNow += 250;
  await assert.rejects(
    () => authClient.ensureToken(),
    (err) => {
      assert.equal(err?.code, "auth_backoff");
      assert.equal(isMomentoAuthError(err), true);
      assert.equal(isTransientMomentoSyncError(err), false);
      return true;
    },
  );
});

test("mo-0zt8p0 #4: loadInbox evicts per-project 404 without onEarlyError while reporting 500/auth sub-request errors", async () => {
  const earlyErrors = [];
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    pollIntervalMs: 60_000,
    tokenExchangeImpl: async () => ({ token: "tok-inbox", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      if (String(url).endsWith("/api/v1/orchestrator-status/batch")) return new Response(null, { status: 404 });
      const u = String(url);
      if (u.includes("/api/v1/projects") && !u.includes("/orchestrator")) {
        return new Response(JSON.stringify([
          { key: "org/proj-ok", name: "OK" },
          { key: "org/proj-gone", name: "Gone" },
          { key: "org/proj-500", name: "Flaky" },
        ]), { status: 200 });
      }
      if (u.includes("proj-ok")) {
        return new Response(JSON.stringify({
          project: "org/proj-ok",
          issues: [{ issue_id: "mo-live", title: "Live task", status: "in_progress" }],
          workers: [],
        }), { status: 200 });
      }
      if (u.includes("proj-gone")) {
        return new Response("Not Found", { status: 404 });
      }
      if (u.includes("proj-500")) {
        return new Response("Internal Server Error", { status: 500 });
      }
      return new Response("[]", { status: 200 });
    },
  });

  const data = await client.loadPinnedFeedData({
    scope: "inbox",
    onEarlyError: (err) => earlyErrors.push(err),
  });
  assert.deepEqual(data.allItems.map((i) => i.id), ["mo-live"]);
  assert.equal(earlyErrors.length, 1, "per-project 404 must not call onEarlyError, while 500 must notify it so outage deadline starts");
  assert.equal(earlyErrors[0]?.status, 500);

  // listQuestionsForThread also notifies onEarlyError for sustained transient sub-request 500s.
  const qEarlyErrors = [];
  const qClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-q", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("thread_key=")) {
        return new Response("Internal Server Error", { status: 500 });
      }
      return new Response(JSON.stringify({ items: [{ id: "q-global" }] }), { status: 200 });
    },
  });
  const qs = await qClient.listQuestionsForThread({
    chatKey: "hq0:t-1",
    threadId: "t-1",
    environmentId: "hq0",
    onEarlyError: (err) => qEarlyErrors.push(err),
  });
  assert.deepEqual(qs.map((q) => q.id), ["q-global"]);
  assert.ok(qEarlyErrors.length >= 1, "sub-request 500 in listQuestionsForThread must notify onEarlyError");
  assert.equal(qEarlyErrors[0]?.status, 500);

  // Fatal auth 403 in loadInbox STILL calls onEarlyError immediately.
  const authEarlyErrors = [];
  const authInboxClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-auth", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      if (String(url).endsWith("/api/v1/orchestrator-status/batch")) return new Response(null, { status: 404 });
      const u = String(url);
      if (u.includes("/api/v1/projects") && !u.includes("/orchestrator")) {
        return new Response(JSON.stringify([{ key: "org/proj-a", name: "A" }]), { status: 200 });
      }
      return new Response("Forbidden", { status: 403 });
    },
  });
  await assert.rejects(
    () => authInboxClient.loadPinnedFeedData({
      scope: "inbox",
      onEarlyError: (err) => authEarlyErrors.push(err),
    }),
    (err) => err?.status === 403,
  );
  assert.equal(authEarlyErrors.length, 1, "fatal auth error must still notify onEarlyError immediately");
});

test("mo-0zt8p0 R1 #1: stalled sibling or retry after 503 fires onEarlyError immediately without waiting", async () => {
  // listQuestionsForThread: first 503 triggers onEarlyError even when the retry and sibling stall.
  const qController = new AbortController();
  let q503Attempts = 0;
  let qEarlyResolve;
  const qEarlyPromise = new Promise((resolve) => { qEarlyResolve = resolve; });
  const qClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    tokenExchangeImpl: async () => ({ token: "tok-r1-q", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url, { signal }) => {
      const u = String(url);
      if (u.includes("thread_key=")) {
        q503Attempts += 1;
        if (q503Attempts === 1) {
          return new Response("Service Unavailable", { status: 503 });
        }
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
        });
      }
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      });
    },
  });
  const qTask = qClient.listQuestionsForThread({
    chatKey: "hq0:t-stall",
    threadId: "t-stall",
    environmentId: "hq0",
    onEarlyError: (err) => qEarlyResolve(err),
  }, qController.signal);
  qTask.catch(() => {});
  const qEarlyErr = await Promise.race([
    qEarlyPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out waiting for early 503 error")), 500)),
  ]);
  assert.equal(qEarlyErr?.status, 503);
  qController.abort();
  await assert.rejects(() => qTask);

  // loadInbox: first 503 on project A triggers onEarlyError even when project B stalls.
  const iController = new AbortController();
  let i503Attempts = 0;
  let iEarlyResolve;
  const iEarlyPromise = new Promise((resolve) => { iEarlyResolve = resolve; });
  const iClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    pollIntervalMs: 60_000,
    tokenExchangeImpl: async () => ({ token: "tok-r1-i", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url, { signal }) => {
      if (String(url).endsWith("/api/v1/orchestrator-status/batch")) return new Response(null, { status: 404 });
      const u = String(url);
      if (u.includes("/api/v1/projects") && !u.includes("/orchestrator")) {
        return new Response(JSON.stringify([
          { key: "org/proj-503", name: "503" },
          { key: "org/proj-stall", name: "Stall" },
        ]), { status: 200 });
      }
      if (u.includes("proj-503")) {
        i503Attempts += 1;
        if (i503Attempts === 1) {
          return new Response("Service Unavailable", { status: 503 });
        }
        return new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
        });
      }
      return new Promise((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })), { once: true });
      });
    },
  });
  const iTask = iClient.loadPinnedFeedData({
    scope: "inbox",
    onEarlyError: (err) => iEarlyResolve(err),
  }, iController.signal);
  iTask.catch(() => {});
  const iEarlyErr = await Promise.race([
    iEarlyPromise,
    new Promise((_, reject) => setTimeout(() => reject(new Error("timed out waiting for early inbox 503 error")), 500)),
  ]);
  assert.equal(iEarlyErr?.status, 503);
  iController.abort();
  await assert.rejects(() => iTask);
});

test("mo-0zt8p0 R2: late readers inherit the original grace deadline only while a shared read is failing", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  for (const inbox of [false, true]) {
    const first = new AbortController();
    const second = new AbortController();
    const start = Date.now();
    const notices = [];
    let calls = 0;
    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
      fetchImpl: async () => ++calls === 1 ? new Response(null, { status: 503 }) : Response.json([]),
    });
    const read = (signal, onEarlyError) => inbox
      ? client.loadPinnedFeedData({ scope: "inbox", onEarlyError }, signal)
      : client.listQuestions({}, signal, onEarlyError);
    const notify = (err, at) => notices.push([err.status, at]);
    const pending = read(first.signal, notify);
    await new Promise(setImmediate);
    assert.deepEqual(notices, [[503, start]]);
    t.mock.timers.tick(GET_RETRY_BASE_MS - 1);
    const joined = read(second.signal, (err, at) => notify(err, at));
    assert.deepEqual(notices, [[503, start], [503, start]]);
    first.abort();
    await assert.rejects(pending, { name: "AbortError" });
    t.mock.timers.tick(1);
    await joined;
    assert.equal(calls, 2);
    await read(undefined, notify);
    assert.equal(notices.length, 2, "a healthy read must not replay a past outage");
  }
});

test("mo-0zt8p0 R2: an invalid project list after all 404s never confirms removal or poisons reuseInbox", async () => {
  for (const body of ["{", "", null, "null", '{"items":false}', '{"projects":[]}', '[{}]', '{"items":[{"key":" "}]}', '[{"key":"A"},null]']) {
    let phase = "warm";
    let lists = 0;
    const client = createMomentoApiClient({
      origin: "https://momento.dynacom.dev",
      tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
      fetchImpl: async (url) => {
        if (String(url).endsWith("/api/v1/orchestrator-status/batch")) return new Response(null, { status: 404 });
        if (url.endsWith("/projects")) {
          if (++lists === 3) return new Response(body, { status: body === null ? 204 : 200 });
          return Response.json([{ key: "org/A" }]);
        }
        if (phase === "missing") return new Response(null, { status: 404 });
        return Response.json({ issues: [{ issue_id: phase, title: phase, status: "in_progress" }] });
      },
    });
    const read = (reuseInbox = false) => client.loadPinnedFeedData({ scope: "inbox", reuseInbox });
    assert.equal((await read()).allItems[0].id, "warm");
    phase = "missing";
    await assert.rejects(read(), { code: "invalid_projects_response" }, String(body));
    phase = "recovered";
    assert.equal((await read(true)).allItems[0].id, "recovered");
    assert.equal(lists, 4);
  }
});

test("mo-0zt8p0 R1 #3: all-project 404 reconciles project list instead of caching healthy empty Inbox", async () => {
  // Sub-case 1: All advertised projects 404 and fresh project list still advertises the same project.
  let projectCalls = 0;
  let statusMode = "ok";
  const client = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    pollIntervalMs: 60_000,
    tokenExchangeImpl: async () => ({ token: "tok-404", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      if (String(url).endsWith("/api/v1/orchestrator-status/batch")) return new Response(null, { status: 404 });
      const u = String(url);
      if (u.includes("/api/v1/projects") && !u.includes("/orchestrator")) {
        projectCalls += 1;
        if (statusMode === "refresh-503" && projectCalls >= 4) {
          return new Response("Service Unavailable", { status: 503 });
        }
        if (statusMode === "renamed" && projectCalls >= 6) {
          return new Response(JSON.stringify([{ key: "org/proj-new", name: "New" }]), { status: 200 });
        }
        if (statusMode === "empty") {
          return new Response(JSON.stringify([]), { status: 200 });
        }
        return new Response(JSON.stringify([{ key: "org/proj-a", name: "A" }]), { status: 200 });
      }
      if (u.includes("proj-new")) {
        return new Response(JSON.stringify({
          project: "org/proj-new",
          issues: [{ issue_id: "mo-new", title: "Renamed task", status: "in_progress" }],
          workers: [],
        }), { status: 200 });
      }
      if (statusMode === "ok") {
        return new Response(JSON.stringify({
          project: "org/proj-a",
          issues: [{ issue_id: "mo-a", title: "Live task", status: "in_progress" }],
          workers: [],
        }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    },
  });

  // Prime cache with live data.
  const initial = await client.loadPinnedFeedData({ scope: "inbox" });
  assert.deepEqual(initial.allItems.map((i) => i.id), ["mo-a"]);

  // All projects return 404 on a fresh project list -> must throw 404, NOT return/cache empty healthy inbox.
  statusMode = "404";
  const callsBefore404 = projectCalls;
  await assert.rejects(
    () => client.loadPinnedFeedData({ scope: "inbox" }),
    (err) => err?.status === 404,
  );
  assert.equal(projectCalls, callsBefore404 + 2, "must refresh project list once when all projects 404");

  // Reusing inbox must NOT return a cached empty healthy inbox.
  await assert.rejects(
    () => client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true }),
    (err) => err?.status === 404,
  );

  // Sub-case 2: Empty fresh project list genuinely confirms zero projects.
  statusMode = "empty";
  const emptyConfirmed = await client.loadPinnedFeedData({ scope: "inbox" });
  assert.deepEqual(emptyConfirmed.allItems, []);
  assert.equal(emptyConfirmed.unavailable ?? 0, 0);

  // Sub-case 3: Project-list refresh failure surfaces the refresh error.
  let refreshErrCalls = 0;
  const refreshFailClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    pollIntervalMs: 60_000,
    tokenExchangeImpl: async () => ({ token: "tok-404-rf", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("/api/v1/projects") && !u.includes("/orchestrator")) {
        refreshErrCalls += 1;
        if (refreshErrCalls === 1) {
          return new Response(JSON.stringify([{ key: "org/proj-a", name: "A" }]), { status: 200 });
        }
        return new Response("Service Unavailable", { status: 503 });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  await assert.rejects(
    () => refreshFailClient.loadPinnedFeedData({ scope: "inbox" }),
    (err) => err?.status === 503,
  );

  // Sub-case 4: Stale project list 404s, fresh project list returns renamed project -> recovers cleanly.
  let renameProjectCalls = 0;
  const renameClient = createMomentoApiClient({
    origin: "https://momento.dynacom.dev",
    pollIntervalMs: 60_000,
    tokenExchangeImpl: async () => ({ token: "tok-404-rn", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.includes("/api/v1/projects") && !u.includes("/orchestrator")) {
        renameProjectCalls += 1;
        if (renameProjectCalls === 1) {
          return new Response(JSON.stringify([{ key: "org/proj-old", name: "Old" }]), { status: 200 });
        }
        return new Response(JSON.stringify([{ key: "org/proj-new", name: "New" }]), { status: 200 });
      }
      if (u.includes("proj-new")) {
        return new Response(JSON.stringify({
          project: "org/proj-new",
          issues: [{ issue_id: "mo-new", title: "Renamed task", status: "in_progress" }],
          workers: [],
        }), { status: 200 });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  const renamed = await renameClient.loadPinnedFeedData({ scope: "inbox" });
  assert.deepEqual(renamed.allItems.map((i) => i.id), ["mo-new"]);
  assert.equal(renameProjectCalls, 2);
});

test("mo-taxav0: getOrchestratorStatusBatch deduplicates, forwards only allowed thresholds, and merges items", async () => {
  const requests = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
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
    [" org/alpha ", "No-project", "org/beta", "phoenix-court-group", "org/alpha", "", null],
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
    origin: "https://momento.example.test",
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
    origin: "https://momento.example.test",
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
    origin: "https://momento.example.test",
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
      origin: "https://momento.example.test",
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

for (const fallback of [false, true]) {
  test(`mo-taxav0: ${fallback ? "fallback" : "batch"} skips non-repository slugs before status requests`, async () => {
    const invalid = ["No-project", "phoenix-court-group", "/repo", "owner/", "a/b/c"];
    const valid = "Studio/Atlas";
    const requests = [];
    let keys = [...invalid, valid];
    const client = createMomentoApiClient({
      origin: "https://momento.example",
      tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
      fetchImpl: async (url, init) => {
        if (url.endsWith("/projects")) return Response.json(keys.map((slug) => ({ slug })));
        if (url.endsWith("/batch")) {
          requests.push(JSON.parse(init.body).projects);
          return fallback ? new Response(null, { status: 404 }) : batchFixture([valid]);
        }
        requests.push(new URL(url).pathname);
        return Response.json((await batchFixture([valid]).json()).items[valid]);
      },
    });
    const read = () => client.loadPinnedFeedData({ scope: "inbox" });
    for (let i = 0; i < 2; i++) {
      const feed = await read();
      assert.equal(feed.unavailable, 0);
      assert.deepEqual(feed.activeTasks.map((item) => item.id), [valid]);
    }
    const path = "/api/v1/projects/Studio/Atlas/orchestrator-status";
    assert.deepEqual(requests.splice(0), fallback ? [[valid], path, path] : [[valid], [valid]]);
    keys = invalid;
    assert.deepEqual(await client.listProjects(), []);
    assert.deepEqual((await read()).allItems, []);
    assert.deepEqual(await client.getOrchestratorStatusBatch(invalid), { items: {} });
    for (const projectKey of invalid.slice(0, 2)) {
      assert.equal(await client.getOrchestratorStatus(projectKey), null);
      const feed = await client.loadPinnedFeedData({ scope: "project", projectKey });
      assert.deepEqual(feed.allItems, []);
    }
    assert.deepEqual(requests, []);
  });
}

test("mo-taxav0: project-list 403 revokes every pane's feed before the error body arrives", async () => {
  const body = Promise.withResolvers();
  const readingBody = Promise.withResolvers();
  let denied = false;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      if (!url.endsWith("/projects")) return batchFixture(["Org/A", "Org/B"]);
      if (!denied) return Response.json([{ key: "Org/A" }, { key: "Org/B" }]);
      return { ok: false, status: 403, text() { readingBody.resolve(); return body.promise; } };
    },
  });
  const load = () => client.loadPinnedFeedData({ scope: "inbox" });
  const feed = await load();
  const notifications = [];
  for (const pane of ["left", "right"]) {
    client.subscribeInboxInvalidation((removed) => {
      notifications.push([pane, [...removed], client.isInboxFeedCurrent(feed)]);
      removed.clear(); // A pane cannot consume the next pane's notification.
    });
  }
  denied = true;
  const rejected = assert.rejects(load(), { status: 403 });
  await readingBody.promise;
  const beforeBody = notifications.slice();
  body.resolve("Forbidden");
  await rejected;
  assert.deepEqual(beforeBody, [["left", ["Org/A", "Org/B"], false], ["right", ["Org/A", "Org/B"], false]]);
  assert.deepEqual(notifications, beforeBody, "each pane receives the revocation exactly once");
});

test("mo-taxav0: 425 ms batches keep 201 projects batched across three refreshes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const keys = Array.from({ length: 201 }, (_, i) => `Org/project-${i}`);
  const requests = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url, init) => {
      if (url.endsWith("/projects")) return Response.json(keys.map((key) => ({ key })));
      const projects = JSON.parse(init.body ?? "{}").projects;
      requests.push([init.method, new URL(url).pathname, projects?.length]);
      if (!projects) return Response.json({ issues: [] });
      await new Promise((resolve) => setTimeout(resolve, 425));
      return batchFixture(projects);
    },
  });
  for (let refresh = 0; refresh < 3; refresh++) {
    const pending = client.loadPinnedFeedData({ scope: "inbox" });
    await new Promise(setImmediate);
    t.mock.timers.tick(425);
    await new Promise(setImmediate);
    t.mock.timers.tick(425);
    assert.deepEqual((await pending).allItems.map((item) => item.id), keys);
    assert.deepEqual(requests.splice(0), [
      ["POST", "/api/v1/orchestrator-status/batch", 200],
      ["POST", "/api/v1/orchestrator-status/batch", 1],
    ]);
  }
});

test("mo-taxav0: slow and malformed batches never switch the client to per-project requests", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const batch = Promise.withResolvers();
  const requests = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      if (url.endsWith("/projects")) return Response.json([{ key: "Org/A" }]);
      requests.push(new URL(url).pathname);
      if (requests.length === 1) return batch.promise;
      if (requests.length === 2) return Response.json({ items: [] });
      return batchFixture(["Org/A"]);
    },
  });
  const load = () => client.loadPinnedFeedData({ scope: "inbox" });
  const pending = load();
  await new Promise(setImmediate);
  t.mock.timers.tick(1000);
  await new Promise(setImmediate);
  batch.resolve(batchFixture(["Org/A"]));
  assert.deepEqual((await pending).allItems.map((item) => item.id), ["Org/A"]);
  await assert.rejects(load(), /Invalid batch orchestrator-status response/);
  assert.deepEqual((await load()).allItems.map((item) => item.id), ["Org/A"]);
  assert.deepEqual(requests, Array(3).fill("/api/v1/orchestrator-status/batch"));
});

for (const source of ["project list", "first chunk"]) {
  test(`mo-taxav0: ${source} omission survives a later 503 and questions-only refresh`, async () => {
    const keys = Array.from({ length: ORCHESTRATOR_STATUS_BATCH_LIMIT + 1 }, (_, i) => `Org/p${i}`);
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
    const keys = Array.from({ length: ORCHESTRATOR_STATUS_BATCH_LIMIT + 1 }, (_, i) => `Org/p${i}`);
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

for (const failure of ["timeout", 408, 503, 504]) {
  test(`mo-taxav0: batch ${failure} propagates and the next read recovers without per-project polling`, async () => {
    let calls = 0;
    const client = createMomentoApiClient({
      origin: "https://momento.example",
      tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
      fetchImpl: async (url) => {
        if (url.endsWith("/projects")) return Response.json([{ key: "Org/one" }]);
        assert.ok(url.endsWith("/orchestrator-status/batch"));
        if (++calls > 1) return batchFixture(["Org/one"]);
        if (failure === "timeout") throw new DOMException("Request timed out", "TimeoutError");
        return new Response(null, { status: failure });
      },
    });
    await assert.rejects(client.loadPinnedFeedData({ scope: "inbox" }),
      failure === "timeout" ? { name: "TimeoutError" } : { status: failure });
    const feed = await client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true });
    assert.deepEqual(feed.activeTasks.map((item) => item.id), ["Org/one"]);
    assert.equal(calls, 2);
  });
}

test("mo-taxav0: equivalent project reads leave an in-flight Inbox batch and its snapshot intact", async () => {
  const keys = ["Studio/Atlas", "Studio/Ledger"];
  const early = [];
  let batches = 0;
  let projects = keys.map((key) => ({ key }));
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      if (url.endsWith("/projects")) return Response.json({ items: projects });
      batches++;
      await client.listProjects();
      projects = [{ slug: keys[1] }, { key: ` ${keys[0]} `, name: "Renamed" }, { key: keys[1] }, { key: "No-project" }];
      await client.listProjects();
      return batchFixture(keys);
    },
  });
  const feed = await client.loadPinnedFeedData({ scope: "inbox", onEarlyError: (err) => early.push(err) });
  assert.deepEqual(feed.activeTasks.map((task) => task.id), keys);
  assert.equal(await client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true }), feed);
  assert.equal(batches, 1);
  assert.deepEqual(early, []);
});

for (const fallback of [false, true]) {
  test(`mo-taxav0: repeated membership changes cancel ${fallback ? "fallback" : "batch"} reads silently`, async () => {
    let key = "Org/A";
    const early = [];
    const requests = [];
    const client = createMomentoApiClient({
      origin: "https://momento.example",
      tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
      fetchImpl: async (url) => {
        if (url.endsWith("/projects")) return Response.json([{ key }]);
        if (fallback && url.endsWith("/batch")) return new Response(null, { status: 405 });
        const previous = key;
        requests.push(previous);
        if (key !== "Org/C") {
          key = key === "Org/A" ? "Org/B" : "Org/C";
          await client.listProjects();
        }
        const response = batchFixture([previous]);
        return fallback ? Response.json((await response.json()).items[previous]) : response;
      },
    });
    const read = () => client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true, onEarlyError: (err) => early.push(err) });
    await assert.rejects(read(), { name: "AbortError", code: "project_list_superseded" });
    assert.deepEqual(early, []);
    assert.deepEqual((await read()).activeTasks.map((task) => task.id), ["Org/C"]);
    assert.deepEqual(requests, ["Org/A", "Org/B", "Org/C"]);
  });
}

test("mo-taxav0: task authorisation churn cancels stale successes but preserves a real denial", async () => {
  let denied = false;
  let batches = 0;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      if (url.endsWith("/projects")) return Response.json([{ key: "Org/A" }]);
      batches++;
      client.invalidateToken();
      return denied ? new Response(null, { status: 403 }) : batchFixture(["Org/A"]);
    },
  });
  const read = () => client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true });
  await assert.rejects(read(), { name: "AbortError", code: "task_auth_superseded" });
  assert.equal(batches, 2);
  denied = true;
  await assert.rejects(read(), { status: 403 });
  assert.equal(batches, 3);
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

test("mo-taxav0: loadInbox remembers per-project fallback on HTTP 404, 405 or 501", async () => {
  for (const fallbackStatus of [404, 405, 501]) {
    let batchCalls = 0;
    let perProjectCalls = 0;
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      pollIntervalMs: 60_000,
      tokenExchangeImpl: async () => ({ token: `tok-fallback-${fallbackStatus}`, expiresAt: new Date(Date.now() + 600_000).toISOString() }),
      fetchImpl: async (url) => {
        const u = String(url);
        if (u.endsWith("/api/v1/projects")) {
          return new Response(JSON.stringify([{ key: "Org/proj-a", name: "Proj A" }]), { status: 200 });
        }
        if (u.endsWith("/api/v1/orchestrator-status/batch")) {
          batchCalls += 1;
          return new Response("Not supported", { status: fallbackStatus });
        }
        if (u.includes("/api/v1/projects/Org/proj-a/orchestrator-status")) {
          perProjectCalls += 1;
          return new Response(JSON.stringify({
            project: "Org/proj-a",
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
    assert.equal(batchCalls, 1, `client must remember HTTP ${fallbackStatus} fallback for session`);
    assert.equal(perProjectCalls, 2);
    assert.deepEqual(second.allItems.map((i) => i.id), ["mo-fb-1"]);
  }
});

test("mo-okc1oe: invalid host keys never initiate token exchange or a project request", async () => {
  const requests = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    fetchImpl: async (url) => { requests.push(url); return Response.json([]); },
  });
  for (const key of [
    "No-project", "No project", "phoenix-court-group", "Inbox", " ", "owner/", "/repo",
    "owner//repo", "owner/repo/sub", "owner/..", "./repo", "owner/a b", "owner/a%2Fb",
    "owner/repo?x", "owner/repo#x", "owner/a\\b", "owner/ repo", null, 42,
  ]) {
    assert.equal(resolveProjectKey({ projectKey: key }), null);
    assert.equal(await client.getOrchestratorStatus(key), null);
    assert.deepEqual(await client.listProjectLinks(key), []);
    for (const scope of ["thread", "project"]) {
      const feed = await client.loadPinnedFeedData({ scope, projectKey: key, projectName: key });
      assert.equal(feed.project, null);
      assert.deepEqual(feed.scopedItems, []);
    }
  }
  for (const path of ["No-project/icon", "phoenix-court-group/icon", "owner/repo/extra/icon"]) {
    assert.equal(await client.fetchProjectIconDataUri(`/api/v1/projects/${path}`), null);
  }
  assert.equal(await client.fetchAttachmentBlob("/api/v1/projects/org/a%20b/attachments/x", { kind: "image" }), null);
  assert.deepEqual(requests, []);
});

test("mo-okc1oe: the latest directory, including an empty list, bounds Inbox and scoped status reads", async () => {
  const project = "ThomasMcFarlane/t3-custom-frontend";
  const projects = [{ slug: project }, { key: "No-project" }, { key: "No project" }, { key: "phoenix-court-group" }];
  const paths = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      paths.push(path);
      if (path === "/api/v1/projects") return Response.json({ items: projects });
      if (path.endsWith("/batch")) return new Response(null, { status: 404 });
      if (path.endsWith("/orchestrator-status")) return Response.json({ issues: [{ issue_id: "mo-live", status: "in_progress" }] });
      return Response.json([]);
    },
  });
  const inbox = await client.loadPinnedFeedData({ scope: "inbox" });
  assert.deepEqual(inbox.allItems.map((item) => item.id), ["mo-live"]);
  assert.deepEqual(paths, ["/api/v1/projects", "/api/v1/orchestrator-status/batch", `/api/v1/projects/${project}/orchestrator-status`]);
  const thread = await client.loadPinnedFeedData({ scope: "thread", workspacePath: `/repositories/${project.toLowerCase()}` });
  assert.equal(thread.project, project);
  assert.equal(paths.at(-1), `/api/v1/projects/${encodeURIComponent(project)}/links`);
  paths.length = 0;
  for (const projectKey of ["unknown/repo", "phoenix-court-group", "No-project"]) {
    assert.equal(await client.getOrchestratorStatus(projectKey), null);
    assert.equal((await client.loadPinnedFeedData({ projectKey })).project, null);
  }
  assert.deepEqual(paths, []);
  projects.length = 0;
  await client.listProjects();
  assert.equal(resolveProjectKey({ projectKey: project }, []), null);
  assert.equal(await client.getOrchestratorStatus(project), null);
  assert.equal((await client.loadPinnedFeedData({ projectKey: project })).project, null);
  assert.deepEqual(paths, ["/api/v1/projects"]);
});

test("mo-okc1oe: concurrent panes share status until the last subscriber leaves", async () => {
  const calls = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async (url, { signal }) => new Promise((resolve) => calls.push({ url, signal, resolve })),
  });
  const a = new AbortController();
  const b = new AbortController();
  const first = client.getOrchestratorStatus("owner/repo", undefined, a.signal);
  const second = client.getOrchestratorStatus("owner/repo", undefined, b.signal);
  await new Promise(setImmediate);
  assert.equal(calls.length, 1);
  assert.equal(new URL(calls[0].url).pathname, "/api/v1/projects/owner/repo/orchestrator-status");
  a.abort();
  await assert.rejects(first, { name: "AbortError" });
  assert.equal(calls[0].signal.aborted, false);
  calls[0].resolve(Response.json({ project: "owner/repo" }));
  assert.equal((await second).project, "owner/repo");
  const next = client.getOrchestratorStatus("owner/repo", undefined, b.signal);
  await new Promise(setImmediate);
  b.abort();
  await assert.rejects(next, { name: "AbortError" });
  assert.equal(calls[1].signal.aborted, true);
});

test("mo-okc1oe: status-only CORS failure stays local and a real 403 still propagates", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const errors = [];
  let mode = "cors";
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      if (url.endsWith("/projects")) return Response.json([{ key: "org/a" }, { key: "org/b" }]);
      if (url.endsWith("/batch")) return new Response(null, { status: 404 });
      if (url.endsWith("/org/a/orchestrator-status")) {
        if (mode === "cors") throw new TypeError("Failed to fetch");
        if (mode === "abort") throw new DOMException("Superseded", "AbortError");
        return new Response(null, { status: mode });
      }
      if (url.endsWith("/org/b/orchestrator-status")) return Response.json({ issues: [{ issue_id: "mo-b" }] });
      if (url.includes("/issues?")) return Response.json([{ id: "mo-a", status: "in_progress" }]);
      return Response.json([]);
    },
  });
  const read = (scope) => client.loadPinnedFeedData({ scope, projectKey: "org/a", onEarlyError: (err) => errors.push(err) });
  for (const scope of ["inbox", "project"]) {
    const pending = read(scope);
    await new Promise(setImmediate);
    t.mock.timers.tick(GET_RETRY_BASE_MS);
    await new Promise(setImmediate);
    t.mock.timers.tick(2 * GET_RETRY_BASE_MS);
    const feed = await pending;
    assert.deepEqual(feed.allItems.map((i) => i.id), [scope === "inbox" ? "mo-b" : "mo-a"]);
  }
  mode = "abort";
  assert.equal((await read("inbox")).unavailable, 1);
  mode = 404;
  assert.equal((await read("project")).allItems[0].id, "mo-a");
  assert.deepEqual(errors, []);
  mode = 403;
  await assert.rejects(read("project"), { status: 403 });
  await assert.rejects(read("inbox"), { status: 403 });
  assert.equal(errors.at(-1).status, 403);
});

test("mo-taxav0 R5: stale batch HTTP failures are ignored after a project-list generation change", async () => {
  for (const status of [400, 503]) {
    let key = "Org/A";
    let mode = "healthy";
    const errors = [];
    let batchCalls = 0;
    const client = createMomentoApiClient({
      origin: "https://momento.example.test",
      tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
      fetchImpl: async (url) => {
        const path = new URL(url).pathname;
        if (path.endsWith("/projects")) return Response.json([{ key }]);
        if (!path.endsWith("/batch")) return Response.json({ items: [] });
        batchCalls += 1;
        if (mode === "stale") {
          key = `Org/${batchCalls}`;
          await client.listProjects();
          return new Response(null, { status });
        }
        return Response.json({ items: { [key]: { project: key, issues: [] } } });
      },
    });
    await client.loadPinnedFeedData({ scope: "inbox" });
    mode = "stale";
    await assert.rejects(
      client.loadPinnedFeedData({ scope: "inbox", onEarlyError: (err) => errors.push(err) }),
      (err) => err?.code === "project_list_superseded",
    );
    assert.deepEqual(errors, [], `stale HTTP ${status} must not notify sync failure`);
    mode = "healthy";
    const recovered = await client.loadPinnedFeedData({ scope: "inbox" });
    assert.equal(recovered.unavailable ?? 0, 0);
    assert.ok(batchCalls >= 3);
  }
});

for (const status of [200, 400, 503]) {
  test(`mo-taxav0: superseding a stalled batch after HTTP ${status} releases both readers immediately`, async (t) => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
    const last = Promise.withResolvers();
    let stalled;
    let projects = Array.from({ length: 201 }, (_, i) => ({ key: `Org/p${i}` }));
    const batches = [];
    const notices = [];
    const client = createMomentoApiClient({
      origin: "https://momento.example",
      tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
      fetchImpl: async (url, init) => {
        if (url.endsWith("/projects")) return Response.json(projects);
        const keys = JSON.parse(init.body).projects;
        batches.push([keys[0], keys.length]);
        if (keys.length === 200 && status !== 200) return new Response(null, { status });
        if (keys[0] === "Org/p200") {
          stalled = init.signal;
          return last.promise; // Ignore abort like a transport with a stalled body.
        }
        return batchFixture(keys);
      },
    });
    const read = (pane) => client.loadPinnedFeedData({
      scope: "inbox", onEarlyError: (err) => notices.push([pane, err.status]),
    });
    const first = read("first");
    await new Promise(setImmediate);
    assert.deepEqual(batches, [["Org/p0", 200], ["Org/p200", 1]]);
    projects = [{ key: "Org/latest" }];
    await client.listProjects();
    const late = read("late");
    await new Promise(setImmediate);
    assert.equal(stalled.aborted, true);
    assert.deepEqual(batches.slice(2), [["Org/latest", 1]]);
    const [feed, joined] = await Promise.all([first, late]);
    last.resolve(batchFixture(["Org/p200"]));
    t.mock.timers.tick(REFRESH_SILENT_RETRY_HARD_CEILING_MS + 1);
    await new Promise(setImmediate);
    assert.deepEqual(notices, []);
    assert.equal(feed, joined);
    assert.deepEqual(feed.activeTasks.map((task) => task.id), ["Org/latest"]);
    assert.equal(await client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true }), feed);
  });
}

test("mo-taxav0: a current 400 aborts a stalled sibling and rejects all readers before the next poll", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  const projects = Array.from({ length: ORCHESTRATOR_STATUS_BATCH_LIMIT + 1 }, (_, i) => ({ key: `Org/p${i}` }));
  const notices = [];
  let stalled;
  let healthy = false;
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async (url, init) => {
      if (url.endsWith("/projects")) return Response.json(projects);
      const keys = JSON.parse(init.body).projects;
      if (healthy) return batchFixture(keys);
      if (keys.length > 1) return new Response(null, { status: 400 });
      stalled = init.signal;
      return new Promise(() => {});
    },
  });
  const read = () => client.loadPinnedFeedData({ scope: "inbox", onEarlyError: (err) => notices.push(err.status) });
  const first = assert.rejects(read(), { status: 400 });
  const second = assert.rejects(read(), { status: 400 });
  await new Promise(setImmediate);
  assert.equal(stalled.aborted, true);
  t.mock.timers.tick(DEFAULT_SSE_DEBOUNCE_MS);
  await new Promise(setImmediate);
  assert.deepEqual(notices, [400, 400]);
  await Promise.all([first, second]);
  healthy = true;
  assert.equal((await read()).activeTasks.length, projects.length);
});

test("mo-taxav0: refreshed credentials supersede a stalled sibling without revoking the new feed on late headers", async () => {
  const projects = Array.from({ length: ORCHESTRATOR_STATUS_BATCH_LIMIT + 1 }, (_, i) => ({ key: `Org/p${i}` }));
  const last = Promise.withResolvers();
  let stalled;
  let exchanges = 0;
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: String(++exchanges), ttl_seconds: 3600 }),
    fetchImpl: async (url, init) => {
      if (url.endsWith("/projects")) return Response.json(exchanges === 1 ? projects : [{ key: "Org/latest" }]);
      const keys = JSON.parse(init.body).projects;
      if (keys[0] === projects.at(-1).key) {
        stalled = init.signal;
        return last.promise;
      }
      if (exchanges === 1) return new Response(null, { status: 401 });
      return batchFixture(keys);
    },
  });
  const read = () => client.loadPinnedFeedData({ scope: "inbox", reuseInbox: true });
  const first = read();
  await new Promise(setImmediate);
  assert.equal(stalled.aborted, true);
  const feed = await first;
  assert.deepEqual(feed.activeTasks.map((task) => task.id), ["Org/latest"]);
  last.resolve(new Response(null, { status: 403 }));
  await new Promise(setImmediate);
  assert.equal(await read(), feed);
  assert.equal(exchanges, 2);
});

test("mo-taxav0 R6: a current 503 still reaches both readers when the next chunk stalls", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10_000 });
  const last = Promise.withResolvers();
  const notices = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async (url, init) => {
      if (url.endsWith("/projects")) return Response.json(Array.from({ length: 201 }, (_, i) => ({ key: `Org/p${i}` })));
      return JSON.parse(init.body).projects.length === 200 ? new Response(null, { status: 503 }) : last.promise;
    },
  });
  const read = () => client.loadPinnedFeedData({
    scope: "inbox", onEarlyError: (err, at) => notices.push([err.status, at]),
  });
  const first = read();
  await new Promise(setImmediate);
  t.mock.timers.tick(REFRESH_SILENT_RETRY_HARD_CEILING_MS - 1);
  const late = read();
  assert.deepEqual(notices, []);
  t.mock.timers.tick(1);
  assert.deepEqual(notices, [[503, 10_000], [503, 10_000]]);
  last.resolve(batchFixture(["Org/p200"]));
  await Promise.all([first, late]);
  assert.equal(notices.length, 2);
});

test("mo-taxav0 R5: batch-only opaque failure stays local while sustained HTTP 503 remains global", async () => {
  let mode = "opaque";
  const errors = [];
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/projects")) return Response.json([{ key: "Org/A" }]);
      if (path.endsWith("/batch")) {
        if (mode === "opaque") throw new TypeError("Failed to fetch");
        return new Response(null, { status: 503 });
      }
      return Response.json({ items: [] });
    },
  });
  const local = await client.loadPinnedFeedData({
    scope: "inbox",
    onEarlyError: (err) => errors.push(err),
  });
  assert.equal(local.localFailures, 1);
  assert.equal(local.unavailable, 1);
  assert.deepEqual(errors, []);
  mode = "503";
  await assert.rejects(
    client.loadPinnedFeedData({ scope: "inbox", onEarlyError: (err) => errors.push(err), reuseInbox: false }),
    { status: 503 },
  );
  assert.equal(errors.at(-1)?.status, 503);
});
