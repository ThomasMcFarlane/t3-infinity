import test from "node:test";
import assert from "node:assert/strict";

import {
  GET_RETRY_BASE_MS,
  RETRY_BASE_MS,
  RETRY_MAX_MS,
  SSE_MIN_HEALTHY_MS,
  SSE_RETRY_BASE_MS,
  SSE_RETRY_JITTER_MS,
  SSE_RETRY_MAX_MS,
  buildApprovalAnswerBody,
  buildFeedItems,
  collectAuthorizedMediaEntries,
  createAudioPlaybackCoordinator,
  createMomentoApiClient,
  extractOptionAudioPreview,
  extractPromptAudioMedia,
  formatAudioTimestamp,
  isAllowedAttachmentMimeType,
  isApprovalQuestion,
  isQuestionDetail,
  sanitizeAudioUrl,
  resolveCpuControlSpec,
  resolveDurationControlSpec,
  resolveEffectiveApprovalControls,
  resolveGrantScopeControlSpec,
  resolveGrantScopeLocale,
  resolveMemoryControlSpec,
  getGrantScopeHeading,
  getGrantScopeHelper,
  getGrantScopeOptionLabel,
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
      if (path.endsWith("/orchestrator-status")) return Response.json({ issues: [{ issue_id: "mo-live", status: "in_progress" }] });
      return Response.json([]);
    },
  });
  const inbox = await client.loadPinnedFeedData({ scope: "inbox" });
  assert.deepEqual(inbox.allItems.map((item) => item.id), ["mo-live"]);
  assert.deepEqual(paths, ["/api/v1/projects", `/api/v1/projects/${project}/orchestrator-status`]);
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

test("mo-b2j0lj: only well-formed question pages can complete an inbox read", async () => {
  let page;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async (url) => {
      if (new URL(url).searchParams.has("cursor")) return new Response("{");
      return Response.json(page);
    },
  });
  for (page of [
    null, {}, { questions: [] }, { items: {} }, { error: "unavailable", items: [] }, { items: [null] },
    [{ id: " " }], { items: [{ id: "one" }], next_cursor: "next" },
    { items: [], next_cursor: 42 }, { items: [], nextCursor: {} }, { items: [], next_cursor: " " },
    { items: [], has_more: "true" }, { items: [], hasMore: 0 }, { items: [], has_more: null },
    { items: [], total: "2" }, { items: [], total: -1 }, { items: [], total: 0.5 },
    ...[{}, null, 1, false, " ", "not-a-status"].map((status) => [{ id: "one", status }]),
    ...[{}, null, 1, false, " "].map((title) => [{ id: "one", title }]),
    ...[{ project: {} }, { thread_key: [] }, { created_at: 123 }, { prompts: {} },
      { prompts: [{ id: "p", prompt: {} }] }, { prompts: [{ id: "p", options: [null] }] },
      { approval: { controls: [null] } }].map((fields) => [{ id: "one", ...fields }]),
  ]) {
    await assert.rejects(client.listQuestions(), /Invalid Momento questions page/);
  }
  for (page of [[], { items: [] }, { items: [], nextCursor: null, hasMore: false, total: 0 }]) {
    const questions = await client.listQuestions();
    assert.deepEqual(questions, []);
    assert.equal(questions.__fetchMeta.complete, true);
  }
});

test("mo-b2j0lj: question pages accept epoch milliseconds and ISO approval deadlines", async () => {
  const deadline = Date.now() + 60000;
  let items;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async () => Response.json({ items }),
  });
  for (const value of [deadline, new Date(deadline).toISOString(), 0]) {
    items = [
      { id: "one", expiresAt: value },
      { id: "two", approval: { action: "access_grant", expires_at: value } },
    ];
    assert.deepEqual(await client.listQuestions(), items);
  }
});

test("mo-b2j0lj: malformed controls prevent both publication and approval decisions", async () => {
  let items;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async () => Response.json({ items }),
  });
  const valid = {
    id: "one",
    status: "open",
    approval: {
      controls: [
        { type: "memory_slider", requested_bytes: 4 * 1024 ** 3, min_bytes: 0, max_bytes: 4 * 1024 ** 3 },
        { type: "cpu_slider", requested_milli: 4000, min_milli: 4000, max_milli: 4000 },
        { type: "duration_select", requested_minutes: 20, presets: [{ minutes: 20 }, 1800],
          min_minutes: 20, max_secs: 1800 },
      ],
    },
  };
  const second = { id: "two", status: "open", prompts: [{ id: "p", prompt: "Continue?" }] };
  items = [valid, second];
  assert.deepEqual((await client.listQuestions()).map(({ id }) => id), ["one", "two"]);
  assert.ok(isQuestionDetail(valid, valid.id));
  assert.deepEqual(buildApprovalAnswerBody(valid).approval_decision.granted, {
    memory_bytes: 4 * 1024 ** 3, cpu_millis: 4000, duration_seconds: 1200,
  });
  const legacy = { ...valid, approval: { controls: [
    { type: "cpu_slider", requested_milli: 1000, min_millis: 0, max_millis: 2000 },
    { type: "duration_select", default_minutes: 1, min_secs: 60, max_minutes: 1 },
  ] } };
  assert.ok(isQuestionDetail(legacy, legacy.id));
  assert.deepEqual(buildApprovalAnswerBody(legacy).approval_decision.granted, {
    cpu_millis: 1000, duration_seconds: 60,
  });

  for (const control of [
    { type: "invalid_control" },
    { type: "memory_slider ", requested_bytes: {} },
    { type: " cpu_slider", requested_milli: 1000 },
    { type: "duration_select\t", requested_secs: 60 },
    { type: "memory_slider", requested_bytes: 90, min_bytes: 120, max_bytes: 60 },
    { type: "cpu_slider", requested_milli: 90, min_milli: 120, max_milli: 60 },
    { type: "cpu_slider", requested_milli: 90, min_millis: 120, max_milli: 60 },
    { type: "cpu_slider", requested_milli: 90, min_milli: 60, min_millis: 120 },
    { type: "cpu_slider", requested_milli: 90, requested_millis: 91 },
    { type: "memory_slider", requested_bytes: 90, min_bytes: 100, max_bytes: 120 },
    { type: "cpu_slider", requested_milli: 90, min_milli: 10, max_milli: 80 },
    { type: "duration_select", requested_secs: 90, min_secs: 120, max_secs: 60 },
    { type: "duration_select", requested_secs: 90, min_minutes: 2, max_secs: 60 },
    { type: "duration_select", requested_secs: 90, min_secs: 120, max_minutes: 1 },
    { type: "duration_select", requested_minutes: 2, min_minutes: 3, max_minutes: 1 },
    { type: "duration_select", requested_secs: 90, options_secs: [90], min_secs: 120 },
    { type: "memory_slider", requested_bytes: {} },
    { type: "memory_slider", requested_bytes: null },
    { type: "memory_slider", requested_bytes: -1 },
    { type: "cpu_slider", requested_milli: 1.5 },
    { type: "cpu_slider" },
    { type: "cpu_slider", requested_milli: [] },
    { type: "duration_select", requested_minutes: {} },
    { type: "duration_select", requested_minutes: null },
    { type: "duration_select", requested_minutes: Number.MAX_SAFE_INTEGER },
    { type: "duration_select", default_minutes: [] },
    { type: "duration_select", duration_minutes: "15" },
    { type: "duration_select", min_minutes: {} },
    { type: "duration_select", max_minutes: [] },
    { type: "duration_select", presets: [{}] },
    { type: "duration_select", options: [{ minutes: "15" }] },
  ]) {
    const invalid = { ...valid, approval: { controls: [control] } };
    items = [invalid];
    await assert.rejects(client.listQuestions(), /Invalid Momento questions page/);
    assert.equal(isQuestionDetail(invalid, invalid.id), false);
    assert.equal(resolveDurationControlSpec(control), null);
    assert.equal(resolveMemoryControlSpec(control), null);
    assert.equal(resolveCpuControlSpec(control), null);
    for (const decision of ["approved", "denied"]) {
      assert.throws(() => buildApprovalAnswerBody(invalid, { decision }), /Invalid Momento approval controls/);
    }
  }
});

test("mo-b2j0lj R6: reject incomplete HTTP 200 pages, envelopes and individual questions", async () => {
  const question = { id: "one", approval: { title: "Lease" } };
  let payload;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async () => Response.json(payload),
  });
  for (const failure of [
    { partial: true }, { truncated: true }, { errors: [{ message: "incomplete" }] },
    { error: "" }, { error: null }, { error: false },
  ]) {
    const row = { ...question, ...failure };
    for (payload of [{ ...failure, items: [] }, { items: [row] }, [row]]) {
      await assert.rejects(client.listQuestions(), /Invalid Momento questions page/);
    }
    for (payload of [{ ...failure, question }, { question: row }, row]) {
      await assert.rejects(client.getQuestion(question.id), /Invalid Momento question detail/);
    }
    assert.equal(isQuestionDetail(row, question.id), false);
    assert.throws(() => buildApprovalAnswerBody(row), /Invalid Momento question detail/);
  }
  const complete = { partial: false, truncated: false, errors: [] };
  payload = { ...complete, items: [] };
  assert.deepEqual(await client.listQuestions(), []);
  payload = { ...complete, question };
  assert.deepEqual(await client.getQuestion(question.id), payload);
});

test("mo-b2j0lj R5: question detail rejects partial responses and error envelopes", async () => {
  const question = { id: "one", approval: { title: "Lease" } };
  let response;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async () => response,
  });
  for (const data of [{ question }, question]) {
    for (const status of [201, 206]) {
      response = Response.json(data, { status });
      await assert.rejects(client.getQuestion("one"), { status });
    }
    response = Response.json({ ...data, error: { message: "partial read" } });
    await assert.rejects(client.getQuestion("one"), /Invalid Momento question detail/);
    response = Response.json(data);
    assert.deepEqual(await client.getQuestion("one"), data);
  }
});

test("mo-b2j0lj: question reads require HTTP 200 and a consistent total across distinct ids", async () => {
  const one = { id: "one", title: "First", project: null, status: "open" };
  const two = { id: "two", title: "Second", status: "answered" };
  const first = { items: [one], next_cursor: "next", total: 2 };
  let pages;
  let status = 200;
  const client = createMomentoApiClient({
    origin: "https://momento.example",
    tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
    fetchImpl: async () => Response.json(pages.shift(), { status: pages.length ? 200 : status }),
  });
  for (pages of [
    [first, { items: [] }],
    [first, { items: [one] }],
    [first, { items: [two], total: 3 }],
    [first, { items: [two], total: 1 }],
    [{ items: [one], total: 0 }],
    [{ items: [one], total: 2, has_more: false }],
    [{ ...first, total: 1 }, { items: [] }],
    [{ ...first, has_more: false }, { items: [two] }],
  ]) {
    await assert.rejects(client.listQuestions(), /Invalid Momento questions/);
  }
  for (status of [201, 206]) {
    for (pages of [[{ items: [] }], [first, { items: [two] }]]) {
      await assert.rejects(client.listQuestions(), { status });
    }
  }
  status = 200;
  pages = [first, { items: [one, two] }];
  assert.deepEqual(await client.listQuestions(), [one, two]);
  const terminal = ["answered", "cancelled_by_agent", "dismissed_by_user", "expired"]
    .map((status) => ({ id: status, status }));
  pages = [{ items: terminal }];
  assert.deepEqual(await client.listQuestions(), terminal);
});

test("mo-b2j0lj: a busy stream cannot amplify question GET retries or erase mobile snapshots", async (t) => {
  const { setImmediate: flush } = await import("node:timers/promises");
  const { filterQuestionsByScope, isTransientMomentoSyncError } = await import("../src/momento-api-client.mjs");
  const { createInbox } = await import("../mobile/overlay/apps/mobile/src/features/infinity/inbox.ts");
  const { syncDelay } = await import("../mobile/overlay/apps/mobile/src/features/infinity/attention.ts");
  t.mock.method(Math, "random", () => 0);
  t.mock.timers.enable({ apis: ["Date", "setTimeout", "setInterval"], now: 100000 });
  const rows = [{ id: "one", project: "org/a" }, { id: "two", project: "org/b" }];
  for (const status of [429, 503]) {
    const calls = [];
    let stream;
    let fail = false;
    const client = createMomentoApiClient({
      origin: "https://momento.example",
      tokenExchangeImpl: async () => ({ token: "test", ttl_seconds: 3600 }),
      fetchImpl: async (url, { signal }) => {
        if (url.includes("/events/stream")) {
          return new Response(new ReadableStream({
            start(controller) {
              stream = controller;
              signal.addEventListener("abort", () => controller.close(), { once: true });
            },
          }));
        }
        if (!fail) return Response.json({ items: rows });
        calls.push(Date.now() - start);
        return Response.json({ error: "outage" }, { status });
      },
    });
    const inbox = createInbox(client, filterQuestionsByScope, (error, attempt) =>
      syncDelay(error, isTransientMomentoSyncError(error), attempt));
    const stop = inbox.start();
    const start = Date.now();
    try {
      await flush();
      assert.deepEqual(inbox.getSnapshot().questions, rows);
      fail = true;
      async function advance(duration) {
        for (let ms = 0; ms < duration; ms += 50) {
          if (ms % 200 === 0) {
            stream.enqueue(new TextEncoder().encode('event: task.updated\ndata: {"id":"task"}\n\n'));
            await flush();
          }
          t.mock.timers.tick(50);
          await flush();
        }
      }
      await advance(3000);
      // A 503 also takes the shared client's two transport retries.
      assert.deepEqual(calls, status === 503
        ? [150, 300, 600, 850, 1000, 1300, 1800, 1950, 2250]
        : [150, 400, 900, 1900]);
      assert.deepEqual(inbox.getSnapshot(), { questions: rows });
      // After the last silent retry, only the fallback poll may start a read.
      await advance(9000);
      assert.match(inbox.getSnapshot().paused, new RegExp(String(status)));
      await advance(20000);
      assert.deepEqual(calls.filter((ms) => ms >= 12000), status === 503
        ? [15000, 15150, 15450, 30000, 30150, 30450]
        : [15000, 30000]);
      assert.deepEqual(inbox.getSnapshot().questions, rows);
      fail = false;
      await advance(13000);
      assert.deepEqual(inbox.getSnapshot(), { questions: rows });
    } finally {
      stop();
    }
  }
});

test("mo-f3t2jh: resolveMemoryControlSpec and resolveCpuControlSpec handle ranges, discrete options, and legacy CPU aliases", () => {
  const gib = 1024 ** 3;
  const memRange = resolveMemoryControlSpec({
    type: "memory_slider",
    label: "RAM limit",
    requested_bytes: 4 * gib,
    min_bytes: 1 * gib,
    max_bytes: 16 * gib,
    step_bytes: 1 * gib,
  });
  assert.ok(memRange);
  assert.equal(memRange.label, "RAM limit");
  assert.equal(memRange.requestedBytes, 4 * gib);
  assert.equal(memRange.minBytes, 1 * gib);
  assert.equal(memRange.maxBytes, 16 * gib);
  assert.equal(memRange.stepBytes, 1 * gib);
  assert.equal(memRange.hasOptions, false);
  assert.ok(memRange.stops.includes(1 * gib));
  assert.ok(memRange.stops.includes(4 * gib));
  assert.ok(memRange.stops.includes(16 * gib));
  assert.ok(memRange.stops.some((v) => v < 4 * gib), "allows sliding below requested_bytes");
  assert.ok(memRange.stops.some((v) => v > 4 * gib), "allows sliding above requested_bytes");

  const memNoBounds = resolveMemoryControlSpec({
    type: "memory_slider",
    requested_bytes: 4 * gib,
  });
  assert.ok(memNoBounds);
  assert.ok(memNoBounds.sliderMinBytes < 4 * gib);
  assert.ok(memNoBounds.sliderMaxBytes > 4 * gib);

  const memDiscrete = resolveMemoryControlSpec({
    type: "memory_slider",
    requested_bytes: 4 * gib,
    options_bytes: [2 * gib, 4 * gib, 8 * gib, 16 * gib],
  });
  assert.ok(memDiscrete);
  assert.equal(memDiscrete.hasOptions, true);
  assert.deepEqual(memDiscrete.stops, [2 * gib, 4 * gib, 8 * gib, 16 * gib]);

  const cpuRange = resolveCpuControlSpec({
    type: "cpu_slider",
    label: "CPU cores",
    requested_milli: 2000,
    min_milli: 500,
    max_milli: 8000,
    step_milli: 500,
  });
  assert.ok(cpuRange);
  assert.equal(cpuRange.label, "CPU cores");
  assert.equal(cpuRange.requestedMilli, 2000);
  assert.equal(cpuRange.minMilli, 500);
  assert.equal(cpuRange.maxMilli, 8000);
  assert.ok(cpuRange.stops.some((v) => v < 2000), "allows sliding below requested_milli");
  assert.ok(cpuRange.stops.some((v) => v > 2000), "allows sliding above requested_milli");

  const cpuLegacy = resolveCpuControlSpec({
    type: "cpu_slider",
    requested_milli: 2000,
    min_millis: 500,
    max_millis: 4000,
    options_millis: [500, 1000, 2000, 4000],
  });
  assert.ok(cpuLegacy);
  assert.deepEqual(cpuLegacy.stops, [500, 1000, 2000, 4000]);

  assert.equal(resolveMemoryControlSpec({ type: "memory_slider", requested_bytes: 4 * gib, step_bytes: 0 }), null);
  assert.equal(resolveMemoryControlSpec({ type: "memory_slider", requested_bytes: 4 * gib, options_bytes: [-1] }), null);
  assert.equal(resolveCpuControlSpec({ type: "cpu_slider", requested_milli: 1000, step_milli: 100, step_millis: 200 }), null);
});

test("mo-w3xi0z: buildLinearRangeStops aligns stops to min + n * step, plus requested and max", () => {
  const cpuAligned = resolveCpuControlSpec({
    type: "cpu_slider",
    requested_milli: 2250,
    min_milli: 1000,
    max_milli: 4300,
    step_milli: 1000,
  });
  assert.ok(cpuAligned);
  assert.deepEqual(cpuAligned.stops, [1000, 2000, 2250, 3000, 4000, 4300]);

  const memDecimal = resolveMemoryControlSpec({
    type: "memory_slider",
    requested_bytes: 3_000_000_000,
    min_bytes: 1_500_000_000,
    max_bytes: 5_200_000_000,
    step_bytes: 1_000_000_000,
  });
  assert.ok(memDecimal);
  assert.deepEqual(memDecimal.stops, [
    1_500_000_000,
    2_500_000_000,
    3_000_000_000,
    3_500_000_000,
    4_500_000_000,
    5_200_000_000,
  ]);
});

test("mo-f3t2jh: buildApprovalAnswerBody honours validated grantedOverrides for memory_bytes and cpu_millis", () => {
  const gib = 1024 ** 3;
  const question = {
    id: "q-res-1",
    status: "open",
    approval: {
      title: "Resize sandbox",
      controls: [
        { type: "memory_slider", requested_bytes: 4 * gib, min_bytes: 1 * gib, max_bytes: 16 * gib, step_bytes: gib },
        { type: "cpu_slider", requested_milli: 2000, min_milli: 500, max_milli: 8000, step_milli: 500 },
      ],
    },
  };

  assert.deepEqual(buildApprovalAnswerBody(question, { decision: "approved" }).approval_decision.granted, {
    memory_bytes: 4 * gib,
    cpu_millis: 2000,
  });

  // Valid overrides both below and above requested
  assert.deepEqual(
    buildApprovalAnswerBody(question, {
      decision: "approved",
      grantedOverrides: { memory_bytes: 8 * gib, cpu_millis: 1000 },
    }).approval_decision.granted,
    { memory_bytes: 8 * gib, cpu_millis: 1000 },
  );

  assert.deepEqual(
    buildApprovalAnswerBody(question, {
      decision: "approved",
      grantedOverrides: { memory_bytes: 2 * gib, cpu_millis: 6000 },
    }).approval_decision.granted,
    { memory_bytes: 2 * gib, cpu_millis: 6000 },
  );

  // Invalid / out-of-bounds overrides fall back to requested values
  for (const badOverride of [
    { memory_bytes: 0, cpu_millis: -500 },
    { memory_bytes: 512 * 1024 ** 2, cpu_millis: 100 },
    { memory_bytes: 32 * gib, cpu_millis: 16000 },
    { memory_bytes: NaN, cpu_millis: Infinity },
    { memory_bytes: "8589934592", cpu_millis: "4000" },
  ]) {
    assert.deepEqual(
      buildApprovalAnswerBody(question, {
        decision: "approved",
        grantedOverrides: badOverride,
      }).approval_decision.granted,
      { memory_bytes: 4 * gib, cpu_millis: 2000 },
    );
  }

  // Declining never grants resources even if overrides are passed
  assert.deepEqual(
    buildApprovalAnswerBody(question, {
      decision: "declined",
      grantedOverrides: { memory_bytes: 8 * gib, cpu_millis: 4000 },
    }).approval_decision.granted,
    {},
  );
});

test("mo-tp7pn0, mo-2hpb78: grant_scope_select spec parsing, defaults, overrides, and i18n", () => {
  const control = {
    type: "grant_scope_select",
    id: "grant_scope",
    label: "Grant scope",
    options: ["one_shot", "same_thread", "thread_tree"],
    default_scope: "same_thread",
  };

  const spec = resolveGrantScopeControlSpec(control);
  assert.deepEqual(spec, {
    id: "grant_scope",
    label: "Grant scope",
    options: ["one_shot", "same_thread", "thread_tree"],
    defaultScope: "same_thread",
  });

  // Deduplicates repeated options and validates defaults/types
  assert.deepEqual(
    resolveGrantScopeControlSpec({
      ...control,
      options: ["one_shot", "one_shot", "thread_tree"],
      default_scope: "thread_tree",
    }).options,
    ["one_shot", "thread_tree"],
  );
  assert.equal(resolveGrantScopeControlSpec({ ...control, options: [] }), null);
  assert.equal(resolveGrantScopeControlSpec({ ...control, options: ["invalid"] }), null);
  assert.equal(resolveGrantScopeControlSpec({ ...control, default_scope: "one_shot", options: ["same_thread"] }), null);
  assert.equal(resolveGrantScopeControlSpec({ ...control, default_scope: 123 }), null);

  const question = {
    id: "q-gws-1",
    status: "open",
    approval: {
      title: "Allow Google Workspace Gmail read access?",
      controls: [control],
    },
  };
  assert.equal(isQuestionDetail(question, "q-gws-1"), true);

  // Default scope submitted on approve when no override is passed
  assert.deepEqual(
    buildApprovalAnswerBody(question, { decision: "approved" }).approval_decision.granted,
    { grant_scope: "same_thread" },
  );

  // Valid overrides
  assert.deepEqual(
    buildApprovalAnswerBody(question, {
      decision: "approved",
      grantedOverrides: { grant_scope: "one_shot" },
    }).approval_decision.granted,
    { grant_scope: "one_shot" },
  );
  assert.deepEqual(
    buildApprovalAnswerBody(question, {
      decision: "approved",
      grantedOverrides: { grant_scope: "thread_tree" },
    }).approval_decision.granted,
    { grant_scope: "thread_tree" },
  );

  // Invalid / disallowed overrides fall back to default_scope
  assert.deepEqual(
    buildApprovalAnswerBody(question, {
      decision: "approved",
      grantedOverrides: { grant_scope: "global" },
    }).approval_decision.granted,
    { grant_scope: "same_thread" },
  );

  // Declining never grants a scope
  assert.deepEqual(
    buildApprovalAnswerBody(question, {
      decision: "declined",
      grantedOverrides: { grant_scope: "thread_tree" },
    }).approval_decision.granted,
    {},
  );

  // Malformed grant_scope_select rejects the question detail
  assert.equal(
    isQuestionDetail({
      id: "q-gws-bad",
      status: "open",
      approval: {
        controls: [{ type: "grant_scope_select", id: "grant_scope", options: ["bogus"] }],
      },
    }, "q-gws-bad"),
    false,
  );

  // en-GB and th i18n labels & helpers
  assert.equal(resolveGrantScopeLocale("en-GB"), "en-GB");
  assert.equal(resolveGrantScopeLocale("th-TH"), "th");
  assert.equal(resolveGrantScopeLocale("th"), "th");
  assert.equal(getGrantScopeHeading("en-GB"), "Grant scope");
  assert.equal(getGrantScopeHeading("th"), "ขอบเขตสิทธิ์");
  assert.equal(getGrantScopeOptionLabel("one_shot", "en-GB"), "One-shot");
  assert.equal(getGrantScopeOptionLabel("same_thread", "en-GB"), "This thread");
  assert.equal(getGrantScopeOptionLabel("thread_tree", "en-GB"), "This thread & children");
  assert.equal(getGrantScopeOptionLabel("one_shot", "th"), "ครั้งเดียว");
  assert.equal(getGrantScopeOptionLabel("same_thread", "th"), "เธรดนี้");
  assert.equal(getGrantScopeOptionLabel("thread_tree", "th"), "เธรดนี้และเธรดลูก");
  assert.match(getGrantScopeHelper("same_thread", "en-GB").title, /This thread/);
  assert.match(getGrantScopeHelper("thread_tree", "th").title, /เธรดนี้และเธรดลูก/);
});

test("mo-z8x8s9: SSH, Keywarden, pod_raise, and access_approval cards classify as approvals (never Questions)", () => {
  const binaryOpts = [{
    id: "p1",
    allow_free_text: false,
    options: [
      { id: "allow", label: "Approve this exact SSH request" },
      { id: "deny", label: "Refuse this exact SSH request" },
    ],
  }];

  const approvalPayloads = [
    { id: "q-kind-ssh", kind: "ssh_approval", prompts: binaryOpts },
    { id: "q-kind-host-ssh", kind: "host_ssh_approval", prompts: binaryOpts },
    { id: "q-kind-host-ssh-short", kind: "host_ssh", prompts: binaryOpts },
    { id: "q-kind-access", kind: "access_approval", prompts: binaryOpts },
    { id: "q-kind-pod-raise", kind: "pod_raise", prompts: binaryOpts },
    { id: "q-ctx-action-ssh", host_context: { action: "host_ssh" }, prompts: binaryOpts },
    { id: "q-ctx-action-pod", host_context: { action: "pod_raise" }, prompts: binaryOpts },
    { id: "q-ctx-source-agent-ssh", host_context: { source: "agent_ssh" }, prompts: binaryOpts },
    { id: "q-ctx-source-kw-ssh", host_context: { source: "keywarden_ssh" }, prompts: binaryOpts },
    { id: "q-ctx-flag-ssh", host_context: { ssh_approval: true }, prompts: binaryOpts },
    { id: "q-ctx-flag-host-ssh", host_context: { host_ssh_approval: { host: "hq0" } }, prompts: binaryOpts },
    { id: "q-ctx-flag-access", host_context: { access_approval: true }, prompts: binaryOpts },
    { id: "q-ctx-flag-pod", host_context: { pod_raise: true }, prompts: binaryOpts },
    { id: "q-signal-title", title: "Keywarden T3 SSH approval v1", prompts: binaryOpts },
    { id: "q-signal-legacy-ssh", title: "SSH approval", prompts: binaryOpts },
    { id: "q-signal-host-ssh-approval", title: "Host SSH approval", prompts: binaryOpts },
    { id: "q-signal-keywarden-approval", title: "Keywarden approval", prompts: binaryOpts },
    { id: "q-signal-pod-raise-approval", title: "Pod raise approval", prompts: binaryOpts },
    { id: "q-signal-access-approval", title: "Access approval", prompts: binaryOpts },
    { id: "q-signal-secret-request-colon", title: "Secret request: read APP_SECRET", prompts: binaryOpts },
    { id: "q-signal-permission-request-colon", title: "Permission request: mcp tools", prompts: binaryOpts },
    { id: "q-signal-access-request-colon", title: "Access request: production DB", prompts: binaryOpts },
    { id: "q-signal-ssh-for-hq0", title: "SSH approval for hq0", prompts: binaryOpts },
    { id: "q-signal-ssh-to-hq0", title: "SSH approval to hq0", prompts: binaryOpts },
    { id: "q-signal-ssh-on-hq0", title: "SSH approval on hq0", prompts: binaryOpts },
    { id: "q-signal-ssh-dash-hq0", title: "SSH approval — hq0", prompts: binaryOpts },
    { id: "q-ctx-source-broker", host_context: { source: "agent-resource-broker" }, prompts: binaryOpts },
    {
      id: "q-signal-prompt-id",
      title: "Run uptime on hq0?",
      prompts: [{
        id: "ssh_approval",
        prompt: "Allow command on hq0?",
        allow_free_text: false,
        options: [
          { id: "yes", label: "Approve" },
          { id: "no", label: "Deny" },
        ],
      }],
    },
    { id: "q-structured-ssh", approval: { action: "host_ssh" }, prompts: [] },
    {
      id: "q-broker-product-decision",
      kind: "product_decision",
      asked_by: "agent-resource-broker",
      prompts: [],
      approval: {
        action: "host_ssh",
        subject: { environment_id: "hq0", host: "hq0" },
        controls: [],
      },
    },
  ];

  for (const payload of approvalPayloads) {
    assert.equal(isApprovalQuestion(payload), true, `Expected ${payload.id} to classify as approval`);
  }

  // Non-approval product questions mentioning SSH, Keywarden, or pod raise must stay in Questions (?).
  const nonApprovalPayloads = [
    {
      id: "q-normal-ssh-choice",
      title: "Should we use SSH for git?",
      prompts: [{
        id: "git_proto",
        prompt: "Pick transport",
        allow_free_text: false,
        options: [
          { id: "ssh", label: "Use SSH" },
          { id: "https", label: "Use HTTPS" },
        ],
      }],
    },
    {
      id: "q-normal-ssh-yesno",
      title: "Keep SSH key rotation manual?",
      prompts: [{
        id: "rotation",
        prompt: "Keep SSH key rotation manual?",
        allow_free_text: false,
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
      }],
    },
    {
      id: "q-keywarden-thai-yesno",
      title: "Should Keywarden support Thai?",
      prompts: [{
        id: "i18n",
        prompt: "Should Keywarden support Thai?",
        allow_free_text: false,
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
      }],
    },
    {
      id: "q-pod-raise-redesign-approve-deny",
      title: "Redesign the pod raise card?",
      prompts: [{
        id: "ui_redesign",
        prompt: "Redesign the pod raise card?",
        allow_free_text: false,
        options: [
          { id: "approve", label: "Approve" },
          { id: "deny", label: "Deny" },
        ],
      }],
    },
    {
      id: "q-pod-raise-redesign-yesno",
      title: "Redesign the pod raise card?",
      prompts: [{
        id: "ui_redesign",
        prompt: "Redesign the pod raise card?",
        allow_free_text: false,
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
      }],
    },
    {
      id: "q-which-ssh-library",
      title: "Which SSH library should we use?",
      prompts: [{
        id: "ssh_lib",
        prompt: "Which SSH library should we use?",
        allow_free_text: false,
        options: [
          { id: "russh", label: "russh" },
          { id: "libssh2", label: "libssh2" },
        ],
      }],
    },
    {
      id: "q-title-signal-generic-yesno",
      title: "Keywarden approval",
      prompts: [{
        id: "decision",
        prompt: "Proceed?",
        allow_free_text: false,
        options: [
          { id: "yes", label: "Yes" },
          { id: "no", label: "No" },
        ],
      }],
    },
    {
      id: "q-r2-redesign-access-request",
      title: "Redesign the access request card?",
      prompts: [{
        id: "decision",
        prompt: "Redesign the access request card?",
        allow_free_text: false,
        options: [
          { id: "approve", label: "Approve" },
          { id: "reject", label: "Reject" },
        ],
      }],
    },
    {
      id: "q-r2-approve-new-ssh-card",
      title: "Approve the new SSH approval card design?",
      prompts: [{
        id: "decision",
        prompt: "Approve the new SSH approval card design?",
        allow_free_text: false,
        options: [
          { id: "approve", label: "Approve" },
          { id: "reject", label: "Reject" },
        ],
      }],
    },
    {
      id: "q-r2-ship-secret-request",
      title: "Ship the secret request redesign?",
      prompts: [{
        id: "decision",
        prompt: "Ship the secret request redesign?",
        allow_free_text: false,
        options: [
          { id: "approve", label: "Approve" },
          { id: "reject", label: "Reject" },
        ],
      }],
    },
    {
      id: "q-r2-should-allow-access-beta",
      title: "Should we allow access to the beta for all users?",
      prompts: [{
        id: "decision",
        prompt: "Should we allow access to the beta for all users?",
        allow_free_text: false,
        options: [
          { id: "approve", label: "Approve" },
          { id: "reject", label: "Reject" },
        ],
      }],
    },
    {
      id: "q-r2-should-site-host-request-logs",
      title: "Should the site host request logs?",
      prompts: [{
        id: "decision",
        prompt: "Should the site host request logs?",
        allow_free_text: false,
        options: [
          { id: "approve", label: "Approve" },
          { id: "reject", label: "Reject" },
        ],
      }],
    },
  ];

  for (const payload of nonApprovalPayloads) {
    assert.equal(isApprovalQuestion(payload), false, `Expected ${payload.id} to stay in Questions`);
  }
});

test("mo-7idu9g: audio URL validation accepts Momento attachments and safe public https only", () => {
  const origin = "https://momento.dynacom.dev";
  const rel = "/api/v1/projects/DynacomSolutions/momento/attachments/att-audio-1";
  const sameOrigin = `${origin}${rel}`;

  assert.deepEqual(sanitizeAudioUrl(rel, origin), {
    url: rel,
    needsAuth: true,
    kind: "attachment",
  });
  assert.deepEqual(sanitizeAudioUrl(sameOrigin, origin), {
    url: sameOrigin,
    needsAuth: true,
    kind: "attachment",
  });
  assert.deepEqual(sanitizeAudioUrl("https://cdn.example.com/voices/miles.mp3", origin), {
    url: "https://cdn.example.com/voices/miles.mp3",
    needsAuth: false,
    kind: "external",
  });

  const rejected = [
    "javascript:alert(1)",
    "vbscript:msgbox(1)",
    "data:audio/mpeg;base64,AAAA",
    "blob:https://momento.dynacom.dev/123",
    "//cdn.example.com/a.mp3",
    "http://cdn.example.com/a.mp3",
    "https://user:pass@cdn.example.com/a.mp3",
    "https://localhost/a.mp3",
    "https://127.0.0.1/a.mp3",
    "https://[::1]/a.mp3",
    "https://10.0.0.1/a.mp3",
    "https://192.168.1.5/a.mp3",
    "https://172.16.0.9/a.mp3",
    "https://169.254.169.254/latest/meta-data",
    "https://100.64.0.1/a.mp3",
    "https://service.local/a.mp3",
    "https://internal.localhost/a.mp3",
    "/api/v1/projects/DynacomSolutions/momento/attachments/../secret",
    "/api/v1/projects/DynacomSolutions/momento/attachments/%2e%2e/secret",
    "/api/v1/projects/DynacomSolutions/momento/attachments/a\\b",
    "/api/v1/projects/DynacomSolutions/momento/attachments/a\u0000b",
    `${origin}/api/v1/admin/users`,
    `${origin}/api/v1/projects/DynacomSolutions/momento/attachments/att-1?foo=bar`,
    `${origin}/api/v1/projects/DynacomSolutions/momento/attachments/att-1#frag`,
    "https://cdn.example.com/voices/../secret.mp3",
    "https://cdn.example.com/voices/%2e%2e/secret.mp3",
    "https://localhost./a.mp3",
    "https://internal.localhost./a.mp3",
    "https://service.internal./a.mp3",
    "https://service.local./a.mp3",
    "https://127.0.0.1./a.mp3",
  ];
  for (const url of rejected) {
    assert.equal(sanitizeAudioUrl(url, origin), null, `Expected audio URL to be rejected: ${url}`);
  }
});

test("mo-7idu9g: audio preview normalization enforces limits, duration range, and mutual exclusivity", () => {
  const origin = "https://momento.dynacom.dev";
  const rel = "/api/v1/projects/DynacomSolutions/momento/attachments/voice-1";

  const longLabel = "A".repeat(250);
  const longCaption = "C".repeat(600);
  const promptAudio = extractPromptAudioMedia({
    kind: "audio",
    url: rel,
    label: longLabel,
    duration_seconds: 12,
    caption: longCaption,
  }, origin);
  assert.equal(promptAudio.url, rel);
  assert.equal(promptAudio.needsAuth, true);
  assert.equal(promptAudio.label.length, 200);
  assert.equal(promptAudio.caption.length, 500);
  assert.equal(promptAudio.durationSeconds, 12);

  assert.equal(extractPromptAudioMedia({ kind: "audio", url: rel, duration_seconds: 0 }, origin).durationSeconds, null);
  assert.equal(extractPromptAudioMedia({ kind: "audio", url: rel, duration_seconds: 86401 }, origin).durationSeconds, null);
  assert.equal(extractPromptAudioMedia({ kind: "audio", url: rel, duration_seconds: 12.5 }, origin).durationSeconds, null);
  assert.equal(extractPromptAudioMedia({ kind: "image", url: rel }, origin), null);

  const optAudio = extractOptionAudioPreview({
    id: "miles",
    label: "Miles",
    preview: {
      audio_url: "https://cdn.example.com/miles.mp3",
      label: "Miles — Warm British baritone",
      duration_seconds: 42,
      caption: "Sample line",
    },
  }, origin);
  assert.deepEqual(optAudio, {
    url: "https://cdn.example.com/miles.mp3",
    needsAuth: false,
    sourceKind: "external",
    label: "Miles — Warm British baritone",
    durationSeconds: 42,
    caption: "Sample line",
  });

  // Mutual exclusivity with image_url, video_url, html
  assert.equal(extractOptionAudioPreview({ preview: { audio_url: rel, image_url: rel } }, origin), null);
  assert.equal(extractOptionAudioPreview({ preview: { audio_url: rel, video_url: rel } }, origin), null);
  assert.equal(extractOptionAudioPreview({ preview: { audio_url: rel, html: "<div>hi</div>" } }, origin), null);
});

test("mo-7idu9g: collectAuthorizedMediaEntries includes Momento audio attachments only and skips external/exclusive", () => {
  const origin = "https://momento.dynacom.dev";
  const promptAudio = "/api/v1/projects/DynacomSolutions/momento/attachments/prompt-aud";
  const optAudio = "/api/v1/projects/DynacomSolutions/momento/attachments/opt-aud";
  const conflicted = "/api/v1/projects/DynacomSolutions/momento/attachments/conflicted-aud";
  const question = {
    prompts: [{
      id: "p1",
      media: [
        { kind: "audio", url: promptAudio },
        { kind: "audio", url: "https://cdn.example.com/external.mp3" },
        { kind: "audio", url: `https://evil.example${promptAudio}` },
      ],
      options: [
        { id: "o1", label: "One", preview: { audio_url: optAudio } },
        { id: "o2", label: "Two", preview: { audio_url: conflicted, html: "<p>x</p>" } },
        { id: "o3", label: "Three", preview: { audio_url: "https://cdn.example.com/opt.mp3" } },
      ],
    }],
  };

  assert.deepEqual(collectAuthorizedMediaEntries(question, origin, { promptIndex: 0 }), [
    { url: promptAudio, kind: "audio" },
    { url: optAudio, kind: "audio" },
  ]);
  assert.equal(isAllowedAttachmentMimeType("audio/mpeg; charset=binary", "audio"), true);
  assert.equal(isAllowedAttachmentMimeType("audio/mp4", "audio"), true);
  assert.equal(isAllowedAttachmentMimeType("audio/wav", "audio"), true);
  assert.equal(isAllowedAttachmentMimeType("audio/ogg", "audio"), true);
  assert.equal(isAllowedAttachmentMimeType("image/png", "audio"), false);
});

test("mo-7idu9g: fetchAttachmentBlob accepts Momento audio and never sends auth to external origins", async () => {
  const origin = "https://momento.dynacom.dev";
  const rel = "/api/v1/projects/DynacomSolutions/momento/attachments/aud-ok";
  const calls = [];
  const client = createMomentoApiClient({
    origin,
    tokenExchangeImpl: async () => ({ token: "secret-tok", expiresAt: new Date(Date.now() + 600_000).toISOString() }),
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), auth: init?.headers?.Authorization ?? null });
      return new Response(new Blob(["mp3"], { type: "audio/mpeg" }), {
        status: 200,
        headers: { "content-type": "audio/mpeg" },
      });
    },
  });

  const external = await client.fetchAttachmentBlob("https://cdn.example.com/miles.mp3", { kind: "audio" });
  assert.equal(external, null);
  assert.equal(calls.length, 0);

  const internal = await client.fetchAttachmentBlob(rel, { kind: "audio" });
  assert.ok(internal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${origin}${rel}`);
  assert.equal(calls[0].auth, "Bearer secret-tok");
});

test("mo-7idu9g: playback coordinator enforces exclusive playback and formatAudioTimestamp formats mm:ss", () => {
  const coordinator = createAudioPlaybackCoordinator();
  const pauses = [];
  coordinator.requestPlay("clip-a", () => pauses.push("a"));
  assert.equal(coordinator.getActiveId(), "clip-a");
  coordinator.requestPlay("clip-b", () => pauses.push("b"));
  assert.equal(coordinator.getActiveId(), "clip-b");
  assert.deepEqual(pauses, ["a"]);
  coordinator.notifyStopped("clip-a");
  assert.equal(coordinator.getActiveId(), "clip-b");
  coordinator.pauseAll();
  assert.equal(coordinator.getActiveId(), null);
  assert.deepEqual(pauses, ["a", "b"]);

  assert.equal(formatAudioTimestamp(0), "0:00");
  assert.equal(formatAudioTimestamp(4), "0:04");
  assert.equal(formatAudioTimestamp(72.9), "1:12");
  assert.equal(formatAudioTimestamp(Number.NaN), "0:00");
});

test("mo-2lajwd: sign_off items never leak into Approvals via title or host_context heuristics, while structured approvals stay", () => {
  const signOffWithApprovalTitle = {
    id: "q-signoff-title",
    kind: "sign_off",
    title: "Access approval: new flow",
    prompts: [{
      id: "decision",
      prompt: "Sign off on the new flow?",
      allow_free_text: false,
      options: [
        { id: "approve", label: "Approve" },
        { id: "reject", label: "Reject" },
      ],
    }],
  };
  const signOffWithAgentAccessContext = {
    id: "q-signoff-agent-access",
    kind: "sign_off",
    title: "Approval request: verify UI",
    host_context: { source: "agent-access" },
    prompts: [{
      id: "decision",
      prompt: "Verify the access UI",
      allow_free_text: false,
      options: [
        { id: "approve", label: "Approve" },
        { id: "reject", label: "Reject" },
      ],
    }],
  };
  const structuredApproval = {
    id: "q-structured-approval",
    kind: "sign_off",
    title: "Approve production deploy",
    approval: {
      title: "Production deploy",
      action: "deploy",
      status: "pending",
    },
    prompts: [],
  };

  assert.equal(isApprovalQuestion(signOffWithApprovalTitle), false);
  assert.equal(isApprovalQuestion(signOffWithAgentAccessContext), false);
  assert.equal(isApprovalQuestion(structuredApproval), true);
});

test("mo-htrf4r: ADR 0031 routing keeps answerable approvals in Approvals and non-binary questions in Questions", () => {
  const binaryOpts = [{
    id: "decision",
    allow_free_text: false,
    options: [
      { id: "approve", label: "Approve" },
      { id: "deny", label: "Deny" },
    ],
  }];
  const multiOpts = [{
    id: "p1",
    allow_free_text: false,
    options: [
      { id: "pg", label: "Use Postgres" },
      { id: "sqlite", label: "Use SQLite" },
      { id: "defer", label: "Defer" },
    ],
  }];

  // Structured approvals (question.approval != null) always route to Approvals.
  const structuredPayloads = [
    { id: "q-product-decision-with-approval", kind: "product_decision", approval: { action: "pod_raise", controls: [] }, prompts: [] },
    { id: "q-ssh-structured", kind: "ssh", approval: { action: "ssh_lease", controls: [] }, prompts: [] },
  ];
  for (const payload of structuredPayloads) {
    assert.equal(isApprovalQuestion(payload), true, `Expected ${payload.id} to route to Approvals`);
  }

  // Legacy approval cards with unambiguous binary Approve/Deny options route to Approvals.
  const binaryApprovalPayloads = [
    { id: "q-ssh-bin", kind: "ssh", prompts: binaryOpts },
    { id: "q-db-read-bin", kind: "db-read", prompts: binaryOpts },
    { id: "q-ctx-approval-kind-ssh-bin", host_context: { approval_kind: "ssh" }, prompts: binaryOpts },
    { id: "q-ctx-flag-resource-raise-bin", host_context: { resource_raise: { cpu: 4 } }, prompts: binaryOpts },
  ];
  for (const payload of binaryApprovalPayloads) {
    assert.equal(isApprovalQuestion(payload), true, `Expected ${payload.id} to route to Approvals`);
  }

  // Non-approval questions with tool/category markers and non-binary or missing options
  // stay in Questions (never stranded unanswerable in Approvals).
  const stayInQuestionsPayloads = [
    { id: "q-ssh-bare", kind: "ssh", prompts: [] },
    { id: "q-ssh-tool-multi", host_context: { tool: "ssh" }, prompts: multiOpts },
    { id: "q-db-read-category-multi", host_context: { category: "db_read" }, prompts: multiOpts },
    { id: "q-db-read-multi", kind: "db_read", prompts: multiOpts },
    { id: "q-ctx-approval-kind-pod-raise-multi", host_context: { approval_kind: "pod_raise" }, prompts: multiOpts },
    { id: "q-meta-approval-kind-bare", metadata: { approval_kind: "ssh_extend" }, prompts: [] },
  ];
  for (const payload of stayInQuestionsPayloads) {
    assert.equal(isApprovalQuestion(payload), false, `Expected ${payload.id} to stay in Questions`);
  }

  // sign_off / ready_for_test without structured approval stay out of Approvals even with approval_kind + binary options.
  assert.equal(isApprovalQuestion({ id: "q-signoff-db-read", kind: "sign_off", host_context: { approval_kind: "db_read" }, prompts: binaryOpts }), false);
  assert.equal(isApprovalQuestion({ id: "q-cat-signoff-ssh", category: "sign_off", approval_kind: "ssh", prompts: binaryOpts }), false);
  assert.equal(isApprovalQuestion({ id: "q-rft-flag-ssh", ready_for_test: true, approval_kind: "ssh", prompts: binaryOpts }), false);
  assert.equal(isApprovalQuestion({ id: "q-ctx-rft-flag-ssh", host_context: { ready_for_test: true, approval_kind: "ssh" }, prompts: binaryOpts }), false);
});

test("mo-htrf4r: odd host_context.source object does not reject the entire question list", async () => {
  const oddRow = {
    id: "q-odd-source",
    title: "Odd source question",
    status: "open",
    host_context: { source: { name: "x" } },
    prompts: [{ id: "p1", prompt: "Pick one", allow_free_text: true }],
  };
  const validRow = {
    id: "q-valid",
    title: "Valid question",
    status: "open",
    host_context: { source: "momento" },
    prompts: [{ id: "p2", prompt: "Pick two", allow_free_text: true }],
  };
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async () => Response.json({ items: [oddRow, validRow], total: 2 }),
  });
  const rows = await client.listQuestions({ scope: "all" });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, "q-odd-source");
  assert.equal(rows[1].id, "q-valid");
});

test("mo-htrf4r: ADR 0031 strict granted.* rule, safe default scope, and accurate copy", () => {
  // When approval.controls is empty, resolveEffectiveApprovalControls returns []
  // and buildApprovalAnswerBody NEVER synthesizes duration_seconds or grant_scope.
  const noControlsQ = {
    id: "q-pod-raise-no-controls",
    kind: "product_decision",
    approval: {
      action: "pod_raise",
      title: "Raise pod CPU limit",
      controls: [],
    },
  };
  assert.deepEqual(resolveEffectiveApprovalControls(noControlsQ), []);
  assert.deepEqual(
    buildApprovalAnswerBody(noControlsQ, {
      decision: "approved",
      grantedOverrides: { duration_seconds: 3600, grant_scope: "permanent" },
    }).approval_decision.granted,
    {},
    "must NOT synthesize granted.duration_seconds or granted.grant_scope when controls are absent",
  );

  // When both duration_select and grant_scope_select are declared (including "permanent"),
  // both selected values are bound into approval_decision.granted.
  const fullSshQ = {
    id: "q-ssh-full",
    kind: "product_decision",
    approval: {
      action: "ssh_lease",
      title: "SSH access to hq0",
      controls: [
        {
          id: "duration_seconds",
          type: "duration_select",
          label: "Time limit",
          options_secs: [300, 900, 3600, 14400],
          requested_secs: 900,
          allow_custom: true,
        },
        {
          id: "grant_scope",
          type: "grant_scope_select",
          label: "Scope",
          options: ["one_shot", "same_thread", "thread_tree", "permanent"],
          default_scope: "one_shot",
        },
      ],
    },
  };
  assert.equal(isQuestionDetail(fullSshQ, "q-ssh-full"), true);
  assert.equal(resolveEffectiveApprovalControls(fullSshQ).length, 2);
  assert.deepEqual(
    buildApprovalAnswerBody(fullSshQ, {
      decision: "approved",
      grantedOverrides: { duration_seconds: 3600, grant_scope: "permanent" },
    }).approval_decision.granted,
    { duration_seconds: 3600, grant_scope: "permanent" },
  );
  assert.deepEqual(
    buildApprovalAnswerBody(fullSshQ, {
      decision: "declined",
      grantedOverrides: { duration_seconds: 3600, grant_scope: "permanent" },
    }).approval_decision.granted,
    {},
  );

  // en-GB and th i18n parity for permanent & thread_and_children aliases.
  assert.equal(getGrantScopeOptionLabel("permanent", "en-GB"), "Permanent");
  assert.equal(getGrantScopeOptionLabel("permanent", "th"), "ถาวร");
  assert.equal(getGrantScopeOptionLabel("thread_tree", "en-GB"), "This thread & children");
  assert.equal(getGrantScopeOptionLabel("thread_and_children", "en-GB"), "This thread & children");
  assert.equal(getGrantScopeOptionLabel("thread_and_children", "th"), "เธรดนี้และเธรดลูก");
  assert.equal(getGrantScopeOptionLabel("this_thread_and_children", "en-GB"), "This thread & children");
  assert.equal(getGrantScopeOptionLabel("thread_lineage", "en-GB"), "This thread & children");
  assert.doesNotMatch(getGrantScopeHelper("same_thread", "en-GB").title, /permanent/i);
  assert.doesNotMatch(getGrantScopeHelper("same_thread", "en-GB").description, /until revoked/i);
  assert.doesNotMatch(getGrantScopeHelper("thread_tree", "en-GB").title, /permanent/i);
  assert.doesNotMatch(getGrantScopeHelper("thread_tree", "en-GB").description, /until revoked/i);
  assert.match(getGrantScopeHelper("permanent", "en-GB").title, /Permanent/);
  assert.match(getGrantScopeHelper("permanent", "th").title, /ถาวร/);

  // Missing default_scope never preselects "permanent" when non-permanent options exist.
  assert.equal(
    resolveGrantScopeControlSpec({
      type: "grant_scope_select",
      id: "grant_scope",
      options: ["permanent", "same_thread", "one_shot"],
    })?.defaultScope,
    "one_shot",
  );
  assert.equal(
    resolveGrantScopeControlSpec({
      type: "grant_scope_select",
      id: "grant_scope",
      options: ["permanent", "same_thread"],
    })?.defaultScope,
    "same_thread",
  );
  assert.equal(
    resolveGrantScopeControlSpec({
      type: "grant_scope_select",
      id: "grant_scope",
      options: ["permanent"],
    })?.defaultScope,
    "permanent",
  );

  // Default duration label is "Time limit".
  assert.equal(
    resolveDurationControlSpec({
      type: "duration_select",
      id: "duration_seconds",
      options_secs: [300, 900],
      requested_secs: 900,
    })?.label,
    "Time limit",
  );

  // Unknown scope values are still rejected.
  assert.equal(
    resolveGrantScopeControlSpec({
      type: "grant_scope_select",
      id: "grant_scope",
      options: ["one_shot", "global_admin"],
    }),
    null,
  );
});

test("mo-htrf4r R2: scope-only helper copy omits time-limit wording in en-GB and th", () => {
  const threadScopes = [
    "same_thread",
    "thread_tree",
    "thread_and_children",
    "this_thread_and_children",
    "thread_lineage",
  ];
  for (const scope of threadScopes) {
    const enWith = getGrantScopeHelper(scope, "en-GB", { hasDuration: true });
    const enWithout = getGrantScopeHelper(scope, "en-GB", { hasDuration: false });
    assert.match(enWith.description, /for the selected time limit\./);
    assert.doesNotMatch(enWithout.description, /time limit/i);
    assert.match(enWithout.description, /this thread/i);

    const thWith = getGrantScopeHelper(scope, "th", { hasDuration: true });
    const thWithout = getGrantScopeHelper(scope, "th", { hasDuration: false });
    assert.match(thWith.description, /ตามระยะเวลาที่เลือก/);
    assert.doesNotMatch(thWithout.description, /ระยะเวลาที่เลือก/);
    assert.match(thWithout.description, /เธรดนี้/);
  }
  // Default (omitted options) preserves time-limit wording for backwards compatibility.
  assert.match(getGrantScopeHelper("thread_tree", "en-GB").description, /for the selected time limit\./);
  assert.match(getGrantScopeHelper("thread_tree", "th").description, /ตามระยะเวลาที่เลือก/);
});

test("mo-htrf4r R2: non-string approval_kind on a row does not reject the question list", async () => {
  const rows = [
    { id: "q-num", status: "open", title: "Num kind", approval_kind: 123, prompts: [] },
    { id: "q-obj", status: "open", title: "Obj kind", approval_kind: { nested: true }, prompts: [] },
    { id: "q-valid", status: "open", title: "Valid kind", approval_kind: "gws_token", prompts: [] },
  ];
  const client = createMomentoApiClient({
    origin: "https://momento.example.test",
    tokenExchangeImpl: async () => ({ token: "fixture", ttl_seconds: 3600 }),
    fetchImpl: async () => Response.json({ items: rows, total: rows.length }),
  });
  const loaded = await client.listQuestions({ scope: "all" });
  assert.deepEqual(loaded.map((r) => r.id), ["q-num", "q-obj", "q-valid"]);
});
