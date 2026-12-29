import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_CHANNELS,
  channelIdForCategory,
  createBackgroundSyncCoordinator,
  createNotificationEngine,
  createSeenIdCache,
  getCanonicalNotificationId,
  momentoPausedToCandidate,
  momentoQuestionToCandidate,
  normalizeNotificationPreferences,
  shouldAutoPromptNotificationPermission,
  shouldDeliverNotification,
  threadShellsToCandidates,
} from "../overlay/apps/mobile/src/features/infinity/notifications.ts";
import { createInbox } from "../overlay/apps/mobile/src/features/infinity/inbox.ts";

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

test("mo-952msw: fresh Android 13+ auto-prompt runs once only when enabled and undetermined", () => {
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: true,
      permissionState: "undetermined",
      canAskAgain: true,
      alreadyAttempted: false,
    }),
    true,
  );
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: false,
      permissionState: "undetermined",
      canAskAgain: true,
      alreadyAttempted: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: true,
      permissionState: "undetermined",
      canAskAgain: true,
      alreadyAttempted: true,
    }),
    false,
  );
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: true,
      permissionState: "denied",
      canAskAgain: false,
      alreadyAttempted: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: true,
      permissionState: "granted",
      canAskAgain: true,
      alreadyAttempted: false,
    }),
    false,
  );
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "ios",
      preferencesEnabled: true,
      permissionState: "undetermined",
      canAskAgain: true,
      alreadyAttempted: false,
    }),
    false,
  );
});

test("mo-952msw: startup 401/403 or exhausted retries keep hydrated=false until first successful read", async () => {
  const engine = createNotificationEngine();
  const existingOpen = {
    category: "questions",
    questionId: "q-open-before-auth",
    status: "open",
    title: "Existing open question",
    body: "Must not spam after auth recovery.",
  };

  // Failed/unsynced empty snapshots MUST NOT hydrate the engine.
  assert.deepEqual(
    engine.ingestSnapshot([], DEFAULT_NOTIFICATION_PREFERENCES, { synced: false }),
    [],
  );
  assert.equal(engine.isHydrated, false);

  // First real successful read seeds dedup cache silently.
  assert.deepEqual(
    engine.ingestSnapshot([existingOpen], DEFAULT_NOTIFICATION_PREFERENCES, { synced: true }),
    [],
  );
  assert.equal(engine.isHydrated, true);

  // Subsequent arrival notifies only the new question.
  const newArrival = {
    category: "questions",
    questionId: "q-new-after-auth",
    status: "open",
    title: "New question",
    body: "Notify me.",
  };
  const dispatches = engine.ingestSnapshot(
    [existingOpen, newArrival],
    DEFAULT_NOTIFICATION_PREFERENCES,
    { synced: true },
  );
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].id, "question:q-new-after-auth");

  // Verify createInbox().hasSynced() stays false on 401/403 and flips true only on complete success.
  let shouldFail = true;
  const inbox = createInbox(
    {
      listQuestions: async () => {
        if (shouldFail) {
          const err = new Error("Unauthorized");
          err.status = 401;
          throw err;
        }
        return [{ id: "q-open-1", status: "open", title: "Open" }];
      },
      startLiveUpdates: () => () => {},
      resetAuthBackoff: () => {},
    },
    (items) => items,
    () => null,
  );
  assert.equal(inbox.hasSynced(), false);
  const stop = inbox.start();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(inbox.hasSynced(), false);
  assert.ok(inbox.getSnapshot().paused);

  shouldFail = false;
  inbox.retry();
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(inbox.hasSynced(), true);
  assert.equal(inbox.getSnapshot().questions.length, 1);
  stop();
});

test("mo-952msw: background sync coordinator polls when backgrounded, stops and catches up on resume", async () => {
  const calls = [];
  let intervalCallback = null;
  let clearedCount = 0;
  let enabled = true;
  let resolveSlow = null;

  const coordinator = createBackgroundSyncCoordinator({
    isEnabled: () => enabled,
    intervalMs: 1000,
    setIntervalFn: (fn) => {
      intervalCallback = fn;
      return 42;
    },
    clearIntervalFn: (id) => {
      assert.equal(id, 42);
      clearedCount += 1;
      intervalCallback = null;
    },
    sync: (signal, reason) => {
      calls.push({ reason, aborted: signal.aborted });
      if (reason === "background-poll" && calls.length === 1) {
        return new Promise((resolve) => {
          signal.addEventListener("abort", () => {
            calls[0].aborted = true;
            resolve();
          });
          resolveSlow = resolve;
        });
      }
      return Promise.resolve();
    },
  });

  // Transition to background starts bounded polling.
  coordinator.onAppStateChange("background");
  assert.equal(coordinator.isBackgrounded, true);
  assert.ok(intervalCallback);

  // Trigger a background poll and verify duplicate tick is ignored while in flight.
  intervalCallback();
  intervalCallback();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].reason, "background-poll");

  // Returning to active stops timer, aborts in-flight poll, and runs resume catch-up.
  coordinator.onAppStateChange("active");
  assert.equal(coordinator.isBackgrounded, false);
  assert.equal(clearedCount, 1);
  assert.equal(calls[0].aborted, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].reason, "resume");
  if (resolveSlow) resolveSlow();

  // Disabled preferences prevent background polling.
  enabled = false;
  coordinator.onAppStateChange("background");
  assert.equal(intervalCallback, null);

  coordinator.dispose();
});

test("mo-952msw: alerts and prompts event sources respect category toggles with canonical dedup", () => {
  assert.equal(momentoPausedToCandidate(null), null);
  const pauseAlert = momentoPausedToCandidate("Momento could not authorise this device.");
  assert.equal(pauseAlert?.category, "alerts");
  assert.match(pauseAlert?.alertId ?? "", /^momento-paused:/);

  const threadCandidates = threadShellsToCandidates([
    {
      environmentId: "env-hq0",
      id: "thr-1",
      title: "Fix notifications",
      updatedAt: "2026-12-29T06:00:00Z",
      hasPendingApprovals: true,
      hasPendingUserInput: true,
      pendingUserInputAt: "2026-12-29T06:01:00Z",
      hasActionableProposedPlan: true,
      latestRun: {
        runId: "run-99",
        status: "completed",
        completedAt: "2026-12-29T06:02:00Z",
      },
      runtime: {
        status: "idle",
        lastError: "Provider timeout",
        lastErrorSource: "src-1",
        updatedAt: "2026-12-29T06:02:30Z",
      },
    },
    {
      environmentId: "env-hq0",
      id: "thr-archived",
      title: "Archived thread",
      archivedAt: "2026-12-28T00:00:00Z",
      hasPendingApprovals: true,
      hasPendingUserInput: true,
    },
  ]);

  const categories = threadCandidates.map((c) => c.category);
  assert.deepEqual(categories, ["approvals", "alerts", "prompts", "prompts", "prompts"]);

  const engine = createNotificationEngine();
  engine.hydrate([]);

  // Turning off alerts & prompts leaves only approvals.
  const onlyApprovals = engine.ingestSnapshot(
    [pauseAlert, ...threadCandidates],
    {
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      alerts: false,
      prompts: false,
    },
    { synced: true },
  );
  assert.equal(onlyApprovals.length, 1);
  assert.equal(onlyApprovals[0].category, "approvals");
  assert.equal(onlyApprovals[0].channelId, "infinity-approvals");

  // Re-enabling alerts & prompts does NOT replay previously seen items.
  assert.deepEqual(
    engine.ingestSnapshot([pauseAlert, ...threadCandidates], DEFAULT_NOTIFICATION_PREFERENCES, {
      synced: true,
    }),
    [],
  );

  // A new alert and new completed prompt deliver on their dedicated channels.
  const nextAlert = momentoPausedToCandidate("Momento returned HTTP 503.");
  const nextPrompt = threadShellsToCandidates([
    {
      environmentId: "env-hq0",
      id: "thr-2",
      title: "Deploy check",
      latestRun: {
        runId: "run-100",
        status: "completed",
        completedAt: "2026-12-29T06:10:00Z",
      },
    },
  ]);
  const delivered = engine.ingestSnapshot(
    [nextAlert, ...nextPrompt],
    DEFAULT_NOTIFICATION_PREFERENCES,
    { synced: true },
  );
  assert.equal(delivered.length, 2);
  assert.equal(delivered[0].channelId, "infinity-alerts");
  assert.equal(delivered[1].channelId, "infinity-prompts");
});
