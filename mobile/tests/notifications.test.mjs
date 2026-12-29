import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_CHANNELS,
  channelIdForCategory,
  createNotificationEngine,
  createSeenIdCache,
  getCanonicalNotificationId,
  momentoQuestionToCandidate,
  normalizeNotificationPreferences,
  shouldDeliverNotification,
} from "../overlay/apps/mobile/src/features/infinity/notifications.ts";

const adapterDeps = {
  isApprovalQuestion: (q) => Boolean(q?.approval || q?.kind === "secret_request" || q?.kind === "pod_raise"),
  isQuestionExpired: (q) => Boolean(q?.expired),
  parseT3ThreadHref: (href) => {
    const match = /^t3-thread:\/\/([^/]+)\/([^/?#]+)/.exec(href);
    return match ? { ok: true, environmentId: decodeURIComponent(match[1]), threadId: decodeURIComponent(match[2]) } : null;
  },
};

test("mo-952msw: Android channels and default preferences cover all categories", () => {
  assert.deepEqual(DEFAULT_NOTIFICATION_PREFERENCES, {
    enabled: true,
    questions: true,
    approvals: true,
    alerts: true,
    prompts: true,
  });
  assert.equal(channelIdForCategory("approvals"), "infinity-approvals");
  assert.equal(channelIdForCategory("questions"), "infinity-questions");
  assert.equal(channelIdForCategory("alerts"), "infinity-alerts");
  assert.equal(channelIdForCategory("prompts"), "infinity-prompts");
  assert.equal(NOTIFICATION_CHANNELS.approvals.importance, "high");
  assert.equal(NOTIFICATION_CHANNELS.questions.importance, "high");
});

test("mo-952msw: canonical ID ignores threadId/environmentId across Inbox, orchestrator, and child thread", () => {
  const fromInbox = getCanonicalNotificationId({
    category: "questions",
    questionId: "q-123",
    data: { threadId: "inbox-thread", environmentId: "env-a" },
    title: "Inbox copy",
    body: "Body",
  });
  const fromOrchestrator = getCanonicalNotificationId({
    category: "questions",
    questionId: "q-123",
    data: { threadId: "orch-thread", environmentId: "env-a" },
    title: "Orchestrator copy",
    body: "Body",
  });
  const fromChild = getCanonicalNotificationId({
    category: "questions",
    questionId: "q-123",
    data: { threadId: "child-thread", environmentId: "env-b" },
    title: "Child copy",
    body: "Body",
  });

  assert.equal(fromInbox, "question:q-123");
  assert.equal(fromOrchestrator, "question:q-123");
  assert.equal(fromChild, "question:q-123");

  const approvalA = getCanonicalNotificationId({
    category: "approvals",
    approvalId: "apr-99",
    questionId: "q-99",
    data: { threadId: "child-1" },
    title: "Approval",
    body: "Body",
  });
  const approvalB = getCanonicalNotificationId({
    category: "approvals",
    approvalId: "apr-99",
    questionId: "q-99-other-view",
    data: { threadId: "orch-1" },
    title: "Approval",
    body: "Body",
  });
  assert.equal(approvalA, "approval:apr-99");
  assert.equal(approvalB, "approval:apr-99");

  const issuePromptFallback = getCanonicalNotificationId({
    category: "questions",
    issueId: "mo-952msw",
    promptId: "p-1",
    title: "Prompt",
    body: "Body",
  });
  assert.equal(issuePromptFallback, "question:mo-952msw:p-1");
});

test("mo-952msw: strict single-notification deduplication across Inbox, orchestrator, child, and poll ticks", () => {
  const engine = createNotificationEngine();
  // Initial empty hydration completes bootstrap.
  assert.deepEqual(engine.ingestSnapshot([], DEFAULT_NOTIFICATION_PREFERENCES, { initialSync: true }), []);

  const sharedQuestion = {
    category: "questions",
    questionId: "q-shared-1",
    status: "open",
    title: "Pick deployment window",
    body: "Choose morning or evening.",
  };

  // Same logical question surfaced across 3 views in one snapshot -> strictly 1 notification.
  const firstTick = engine.ingestSnapshot(
    [
      { ...sharedQuestion, data: { view: "inbox", threadId: "t-inbox" } },
      { ...sharedQuestion, data: { view: "orchestrator", threadId: "t-orch" } },
      { ...sharedQuestion, data: { view: "child", threadId: "t-child" } },
    ],
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(firstTick.length, 1);
  assert.equal(firstTick[0].id, "question:q-shared-1");
  assert.equal(firstTick[0].channelId, "infinity-questions");

  // Repeated poll tick -> 0 notifications.
  assert.deepEqual(engine.ingestSnapshot([sharedQuestion], DEFAULT_NOTIFICATION_PREFERENCES), []);

  // Same alert arriving via both snapshot and live event -> 1 notification total.
  const alertEvent = {
    category: "alerts",
    alertId: "alert-sync-1",
    title: "Sync paused",
    body: "Retrying connection.",
  };
  const emittedAlert = engine.ingestEvent(alertEvent, DEFAULT_NOTIFICATION_PREFERENCES);
  assert.equal(emittedAlert?.id, "alert:alert-sync-1");
  assert.equal(engine.ingestEvent(alertEvent, DEFAULT_NOTIFICATION_PREFERENCES), null);
  assert.deepEqual(engine.ingestSnapshot([alertEvent], DEFAULT_NOTIFICATION_PREFERENCES), []);
});

test("mo-952msw: bootstrap hydration suppresses existing open items and only notifies new arrivals", () => {
  const engine = createNotificationEngine();
  const existingQuestion = {
    category: "questions",
    questionId: "q-existing",
    status: "open",
    title: "Already open at launch",
    body: "Should not notify.",
  };
  const existingApproval = {
    category: "approvals",
    approvalId: "apr-existing",
    status: "open",
    title: "Existing approval",
    body: "Should not notify.",
  };

  // First snapshot hydrates silently.
  assert.deepEqual(
    engine.ingestSnapshot([existingQuestion, existingApproval], DEFAULT_NOTIFICATION_PREFERENCES),
    [],
  );
  assert.equal(engine.isHydrated, true);

  // Subsequent snapshot containing existing items + 1 new arrival notifies only the new arrival.
  const newApproval = {
    category: "approvals",
    approvalId: "apr-new",
    status: "open",
    title: "Secret request",
    body: "Grant access?",
  };
  const dispatches = engine.ingestSnapshot(
    [existingQuestion, existingApproval, newApproval],
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].id, "approval:apr-new");
  assert.equal(dispatches[0].channelId, "infinity-approvals");
});

test("mo-952msw: master toggle and per-category preferences suppress notifications without replaying later", () => {
  assert.equal(
    shouldDeliverNotification("questions", { ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: false }),
    false,
  );
  assert.equal(
    shouldDeliverNotification("approvals", { ...DEFAULT_NOTIFICATION_PREFERENCES, approvals: false }),
    false,
  );
  assert.equal(
    shouldDeliverNotification("prompts", normalizeNotificationPreferences({ prompts: false })),
    false,
  );
  assert.equal(
    shouldDeliverNotification("alerts", normalizeNotificationPreferences(null)),
    true,
  );

  const engine = createNotificationEngine();
  engine.hydrate([]);

  const mutedPrefs = {
    ...DEFAULT_NOTIFICATION_PREFERENCES,
    questions: false,
  };
  const q1 = {
    category: "questions",
    questionId: "q-muted",
    status: "open",
    title: "Muted question",
    body: "Muted body",
  };
  const a1 = {
    category: "approvals",
    approvalId: "apr-allowed",
    status: "open",
    title: "Allowed approval",
    body: "Allowed body",
  };

  const first = engine.ingestSnapshot([q1, a1], mutedPrefs);
  assert.equal(first.length, 1);
  assert.equal(first[0].id, "approval:apr-allowed");

  // Turning questions back on must NOT replay q-muted.
  const afterUnmute = engine.ingestSnapshot([q1], DEFAULT_NOTIFICATION_PREFERENCES);
  assert.deepEqual(afterUnmute, []);

  // Turning master off suppresses everything.
  const newPrompt = {
    category: "prompts",
    requestId: "req-1",
    title: "Turn finished",
    body: "Done.",
  };
  assert.equal(
    engine.ingestEvent(newPrompt, { ...DEFAULT_NOTIFICATION_PREFERENCES, enabled: false }),
    null,
  );
});

test("mo-952msw: bounded LRU seen-ID cache caps memory and evicts oldest entries", () => {
  const cache = createSeenIdCache(3);
  cache.add("id-1");
  cache.add("id-2");
  cache.add("id-3");
  assert.equal(cache.size, 3);
  assert.equal(cache.has("id-1"), true);

  // Refresh id-1 so id-2 becomes oldest.
  cache.add("id-1");
  cache.add("id-4");
  assert.equal(cache.size, 3);
  assert.equal(cache.has("id-2"), false);
  assert.equal(cache.has("id-1"), true);
  assert.equal(cache.has("id-3"), true);
  assert.equal(cache.has("id-4"), true);

  // Round-trip export/import preserves bounded order.
  const exported = cache.exportIds();
  const restored = createSeenIdCache(2);
  restored.importIds(exported);
  assert.equal(restored.size, 2);
  assert.equal(restored.has("id-3"), false);
  assert.equal(restored.has("id-1"), true);
  assert.equal(restored.has("id-4"), true);
});

test("mo-952msw: momentoQuestionToCandidate extracts deep links and classifies approvals", () => {
  const approval = momentoQuestionToCandidate(
    {
      id: "q-sec-1",
      project: "t3-infinity",
      status: "open",
      thread_link: "t3-thread://env-hq0/thread-abc",
      approval: {
        approval_id: "apr-sec-1",
        kind: "secret_request",
        title: "API Key Request",
        summary: "Approve key access",
      },
    },
    adapterDeps,
  );
  assert.equal(approval.category, "approvals");
  assert.equal(approval.approvalId, "apr-sec-1");
  assert.equal(approval.title, "API Key Request · t3-infinity");
  assert.equal(approval.body, "Approve key access");
  assert.equal(approval.data?.deepLink, "/threads/env-hq0/thread-abc");
  assert.equal(approval.data?.environmentId, "env-hq0");
  assert.equal(approval.data?.threadId, "thread-abc");
});

test("mo-952msw: patch 07 declares POST_NOTIFICATIONS, wires root hook, and unlocks Settings", () => {
  const patch = readFileSync("mobile/patches/07-android-notifications.patch", "utf8");
  assert.match(patch, /android\.permission\.POST_NOTIFICATIONS/);
  assert.match(patch, /startInfinityNotifications/);
  assert.match(patch, /InfinityNotificationsSettings/);
  assert.match(patch, /function LocalSettingsRouteScreen/);
  assert.match(patch, /SettingsNotifications/);
});
