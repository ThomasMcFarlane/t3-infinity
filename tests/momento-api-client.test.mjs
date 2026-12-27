import test from "node:test";
import assert from "node:assert/strict";

import {
  buildFeedItems,
  extractThreadIdFromLink,
  parseScopedThreadId,
  scopeItemsToThreadTree,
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
