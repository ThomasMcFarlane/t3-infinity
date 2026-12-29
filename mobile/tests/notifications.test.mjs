import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_CHANNELS,
  NOTIFICATION_SETTINGS_STRINGS,
  channelIdForCategory,
  createNotificationEngine,
  createPendingDeepLinkStore,
  createSeenIdCache,
  getCanonicalNotificationId,
  ingestLiveEnvironmentThreadShells,
  momentoPausedToCandidate,
  momentoQuestionToCandidate,
  normalizeNotificationPreferences,
  normalizeNotificationTapDestination,
  parseNotificationTapPayload,
  readAutoPromptAttempted,
  resolveNotificationLocale,
  resolveNotificationTapDestination,
  shouldAutoPromptNotificationPermission,
  shouldDeliverNotification,
  stableHash,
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
    tapDestination: "inbox",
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

test("mo-952msw: unified canonical dedup across Momento and thread sources prevents duplicate delivery", () => {
  const engine = createNotificationEngine();
  engine.hydrate([], "momento");
  engine.hydrate([], "thread-env:env-hq0");

  const sharedApproval = {
    category: "approvals",
    approvalId: "apr-shared-1",
    status: "open",
    title: "Secret request",
    body: "Approve secret?",
  };

  const fromMomento = engine.ingestSnapshot(
    [sharedApproval],
    DEFAULT_NOTIFICATION_PREFERENCES,
    { sourceId: "momento", synced: true, preferencesReady: true },
  );
  assert.equal(fromMomento.length, 1);
  assert.equal(fromMomento[0].id, "approval:apr-shared-1");

  // Same canonical approval arriving from thread source produces 0 duplicate notifications.
  const fromThread = engine.ingestSnapshot(
    [{ ...sharedApproval, data: { source: "t3-thread" } }],
    DEFAULT_NOTIFICATION_PREFERENCES,
    { sourceId: "thread-env:env-hq0", synced: true, preferencesReady: true },
  );
  assert.deepEqual(fromThread, []);
});

test("mo-952msw: strict single-notification deduplication across Inbox, orchestrator, child, and poll ticks", () => {
  const engine = createNotificationEngine();
  assert.deepEqual(engine.ingestSnapshot([], DEFAULT_NOTIFICATION_PREFERENCES, { initialSync: true }), []);

  const sharedQuestion = {
    category: "questions",
    questionId: "q-shared-1",
    status: "open",
    title: "Pick deployment window",
    body: "Choose morning or evening.",
  };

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

  assert.deepEqual(engine.ingestSnapshot([sharedQuestion], DEFAULT_NOTIFICATION_PREFERENCES), []);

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

test("mo-952msw: bootstrap hydration suppresses existing open items and waits for preferencesReady", () => {
  const engine = createNotificationEngine();
  const existingQuestion = {
    category: "questions",
    questionId: "q-existing",
    status: "open",
    title: "Already open at launch",
    body: "Should not notify.",
  };

  // While preferences are loading, do not hydrate or emit.
  assert.deepEqual(
    engine.ingestSnapshot([existingQuestion], DEFAULT_NOTIFICATION_PREFERENCES, {
      synced: true,
      preferencesReady: false,
    }),
    [],
  );
  assert.equal(engine.isHydrated, false);

  // First synced snapshot after preferences load hydrates silently.
  assert.deepEqual(
    engine.ingestSnapshot([existingQuestion], DEFAULT_NOTIFICATION_PREFERENCES, {
      synced: true,
      preferencesReady: true,
    }),
    [],
  );
  assert.equal(engine.isHydrated, true);

  // Event while preferencesReady=false is ignored.
  const newApproval = {
    category: "approvals",
    approvalId: "apr-new",
    status: "open",
    title: "Secret request",
    body: "Grant access?",
  };
  assert.equal(
    engine.ingestEvent(newApproval, DEFAULT_NOTIFICATION_PREFERENCES, { preferencesReady: false }),
    null,
  );
  assert.equal(engine.hasSeen("approval:apr-new"), false);

  const dispatches = engine.ingestSnapshot(
    [existingQuestion, newApproval],
    DEFAULT_NOTIFICATION_PREFERENCES,
    { synced: true, preferencesReady: true },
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

  const afterUnmute = engine.ingestSnapshot([q1], DEFAULT_NOTIFICATION_PREFERENCES);
  assert.deepEqual(afterUnmute, []);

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

test("mo-952msw: bounded LRU seen-ID cache caps memory, supports delete, and evicts oldest entries", () => {
  const cache = createSeenIdCache(3);
  cache.add("id-1");
  cache.add("id-2");
  cache.add("id-3");
  assert.equal(cache.size, 3);
  assert.equal(cache.has("id-1"), true);

  cache.add("id-1");
  cache.add("id-4");
  assert.equal(cache.size, 3);
  assert.equal(cache.has("id-2"), false);
  assert.equal(cache.has("id-1"), true);
  assert.equal(cache.has("id-3"), true);
  assert.equal(cache.has("id-4"), true);

  assert.equal(cache.delete("id-3"), true);
  assert.equal(cache.has("id-3"), false);

  const exported = cache.exportIds();
  const restored = createSeenIdCache(2);
  restored.importIds(exported);
  assert.equal(restored.size, 2);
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

test("mo-952msw: patch 07 declares POST_NOTIFICATIONS, persists autoPromptAttempted, wires root hook, and unlocks Settings", () => {
  const patch = readFileSync("mobile/patches/07-android-notifications.patch", "utf8");
  assert.match(patch, /android\.permission\.POST_NOTIFICATIONS/);
  assert.match(patch, /autoPromptAttempted/);
  assert.match(patch, /startInfinityNotifications/);
  assert.match(patch, /InfinityNotificationsSettings/);
  assert.match(patch, /function LocalSettingsRouteScreen/);
  assert.match(patch, /SettingsNotifications/);
});

test("mo-952msw (B1): Android 13+ fresh install (status=denied, granted=false, canAskAgain=true) auto-prompts once and respects persisted autoPromptAttempted", () => {
  // Fresh Android 13+ install: expo-notifications returns status="denied", granted=false, canAskAgain=true.
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: true,
      permissionState: "denied",
      granted: false,
      canAskAgain: true,
      alreadyAttempted: false,
    }),
    true,
  );
  // Also works for undetermined + canAskAgain=true.
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: true,
      permissionState: "undetermined",
      granted: false,
      canAskAgain: true,
      alreadyAttempted: false,
    }),
    true,
  );
  // Permanently denied: status="denied", granted=false, canAskAgain=false -> must NOT prompt.
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: true,
      permissionState: "denied",
      granted: false,
      canAskAgain: false,
      alreadyAttempted: false,
    }),
    false,
  );
  // Persisted autoPromptAttempted=true across app restarts -> must NOT re-prompt.
  assert.equal(readAutoPromptAttempted({ autoPromptAttempted: true }), true);
  assert.equal(readAutoPromptAttempted({ autoPromptAttempted: false }), false);
  assert.equal(readAutoPromptAttempted(undefined), false);
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: true,
      permissionState: "denied",
      granted: false,
      canAskAgain: true,
      alreadyAttempted: readAutoPromptAttempted({ autoPromptAttempted: true }),
    }),
    false,
  );
  // Disabled preferences -> must NOT prompt.
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: false,
      permissionState: "denied",
      granted: false,
      canAskAgain: true,
      alreadyAttempted: false,
    }),
    false,
  );
  // Already granted -> must NOT prompt.
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "android",
      preferencesEnabled: true,
      permissionState: "granted",
      granted: true,
      canAskAgain: true,
      alreadyAttempted: false,
    }),
    false,
  );
  // Non-Android platform -> must NOT auto-prompt.
  assert.equal(
    shouldAutoPromptNotificationPermission({
      platform: "ios",
      preferencesEnabled: true,
      permissionState: "undetermined",
      granted: false,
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

  assert.deepEqual(
    engine.ingestSnapshot([], DEFAULT_NOTIFICATION_PREFERENCES, { sourceId: "momento", synced: false }),
    [],
  );
  assert.equal(engine.isSourceHydrated("momento"), false);

  assert.deepEqual(
    engine.ingestSnapshot([existingOpen], DEFAULT_NOTIFICATION_PREFERENCES, {
      sourceId: "momento",
      synced: true,
    }),
    [],
  );
  assert.equal(engine.isSourceHydrated("momento"), true);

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
    { sourceId: "momento", synced: true },
  );
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].id, "question:q-new-after-auth");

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

test("mo-952msw (B3): subsequent approvals in the same thread notify again (both with runtime request IDs and fallback boolean re-arm)", () => {
  const engine = createNotificationEngine();
  const envStatuses = new Map([["env-hq0", "live"]]);

  // Hydrate empty live env.
  assert.deepEqual(
    ingestLiveEnvironmentThreadShells(engine, [], envStatuses, DEFAULT_NOTIFICATION_PREFERENCES),
    [],
  );

  // Case 1: pendingRuntimeRequest.id present -> distinct request IDs notify independently.
  const req1 = ingestLiveEnvironmentThreadShells(
    engine,
    [
      {
        environmentId: "env-hq0",
        id: "thr-1",
        title: "Deploy",
        hasPendingApprovals: true,
        source: { pendingRuntimeRequest: { id: "req-1", kind: "command_approval" } },
      },
    ],
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(req1.length, 1);
  assert.equal(req1[0].id, "approval:runtime-req:req-1");

  // Second approval with new request ID notifies even without an intervening empty snapshot.
  const req2 = ingestLiveEnvironmentThreadShells(
    engine,
    [
      {
        environmentId: "env-hq0",
        id: "thr-1",
        title: "Deploy",
        hasPendingApprovals: true,
        source: { pendingRuntimeRequest: { id: "req-2", kind: "command_approval" } },
      },
    ],
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(req2.length, 1);
  assert.equal(req2[0].id, "approval:runtime-req:req-2");

  // Case 2: shell summary without source.pendingRuntimeRequest -> re-arms once approval clears.
  const fallback1 = ingestLiveEnvironmentThreadShells(
    engine,
    [
      {
        environmentId: "env-hq0",
        id: "thr-fallback",
        title: "Fallback thread",
        hasPendingApprovals: true,
      },
    ],
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(fallback1.length, 1);

  // Still pending on next snapshot -> no duplicate.
  assert.deepEqual(
    ingestLiveEnvironmentThreadShells(
      engine,
      [
        {
          environmentId: "env-hq0",
          id: "thr-fallback",
          title: "Fallback thread",
          hasPendingApprovals: true,
        },
      ],
      envStatuses,
      DEFAULT_NOTIFICATION_PREFERENCES,
    ),
    [],
  );

  // Approval clears.
  assert.deepEqual(
    ingestLiveEnvironmentThreadShells(
      engine,
      [
        {
          environmentId: "env-hq0",
          id: "thr-fallback",
          title: "Fallback thread",
          hasPendingApprovals: false,
        },
      ],
      envStatuses,
      DEFAULT_NOTIFICATION_PREFERENCES,
    ),
    [],
  );

  // A second approval arrives in the same thread -> notifies again!
  const fallback2 = ingestLiveEnvironmentThreadShells(
    engine,
    [
      {
        environmentId: "env-hq0",
        id: "thr-fallback",
        title: "Fallback thread",
        hasPendingApprovals: true,
      },
    ],
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(fallback2.length, 1);
});

test("mo-952msw (B4): same error or plan does not re-notify when updatedAt changes, and lastError text is lock-screen-safe", () => {
  const engine = createNotificationEngine();
  const envStatuses = new Map([["env-hq0", "live"]]);
  ingestLiveEnvironmentThreadShells(engine, [], envStatuses, DEFAULT_NOTIFICATION_PREFERENCES);

  const threadAtT1 = {
    environmentId: "env-hq0",
    id: "thr-err",
    title: "Build",
    updatedAt: "2026-12-29T06:00:00Z",
    hasActionableProposedPlan: true,
    runtime: {
      status: "failed",
      lastError: "Secret token sk_live_12345 failed auth",
      updatedAt: "2026-12-29T06:00:00Z",
    },
  };

  const first = ingestLiveEnvironmentThreadShells(
    engine,
    [threadAtT1],
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(first.length, 2);
  const errDispatch = first.find((d) => d.category === "alerts");
  assert.ok(errDispatch);
  assert.ok(!errDispatch.body.includes("sk_live_12345"), "raw lastError must not leak to lock screen");
  assert.equal(errDispatch.id, `alert:thread-error:env-hq0:thr-err:${stableHash(threadAtT1.runtime.lastError)}`);

  // updatedAt advances (e.g. thread metadata updates) with same error and same plan -> 0 notifications.
  const threadAtT2 = {
    ...threadAtT1,
    updatedAt: "2026-12-29T06:05:00Z",
    runtime: {
      ...threadAtT1.runtime,
      updatedAt: "2026-12-29T06:05:00Z",
    },
  };
  assert.deepEqual(
    ingestLiveEnvironmentThreadShells(engine, [threadAtT2], envStatuses, DEFAULT_NOTIFICATION_PREFERENCES),
    [],
  );

  // Error and plan clear, then a new plan and error arrive -> notifies again.
  assert.deepEqual(
    ingestLiveEnvironmentThreadShells(
      engine,
      [{ environmentId: "env-hq0", id: "thr-err", title: "Build", hasActionableProposedPlan: false }],
      envStatuses,
      DEFAULT_NOTIFICATION_PREFERENCES,
    ),
    [],
  );
  const retriggered = ingestLiveEnvironmentThreadShells(
    engine,
    [threadAtT2],
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(retriggered.length, 2);
});

test("mo-952msw (B5): per-environment live hydration produces 0 startup notifications when a second env loads 25 old completed runs", () => {
  const engine = createNotificationEngine();

  // Env 1 reaches live first with 1 existing thread.
  const env1Threads = [
    {
      environmentId: "env-1",
      id: "thr-e1-1",
      title: "Env 1 existing",
      latestRun: { runId: "run-e1-1", status: "completed", completedAt: "2026-12-29T05:00:00Z" },
    },
  ];
  // Env 2 is still synchronizing/cached with 25 old completed runs.
  const env2OldThreads = Array.from({ length: 25 }, (_, i) => ({
    environmentId: "env-2",
    id: `thr-e2-${i + 1}`,
    title: `Old run ${i + 1}`,
    latestRun: {
      runId: `run-e2-${i + 1}`,
      status: "completed",
      completedAt: "2026-12-28T12:00:00Z",
    },
  }));

  const step1 = ingestLiveEnvironmentThreadShells(
    engine,
    [...env1Threads, ...env2OldThreads],
    new Map([
      ["env-1", "live"],
      ["env-2", "synchronizing"],
    ]),
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.deepEqual(step1, []);
  assert.equal(engine.isSourceHydrated("thread-env:env-1"), true);
  assert.equal(engine.isSourceHydrated("thread-env:env-2"), false);

  // Now env 2 reaches live with all 25 old completed runs -> MUST produce 0 notifications.
  const step2 = ingestLiveEnvironmentThreadShells(
    engine,
    [...env1Threads, ...env2OldThreads],
    new Map([
      ["env-1", "live"],
      ["env-2", "live"],
    ]),
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.deepEqual(step2, []);
  assert.equal(engine.isSourceHydrated("thread-env:env-2"), true);

  // A genuinely new completed run in env 2 after hydration produces exactly 1 notification.
  const newRunInEnv2 = {
    environmentId: "env-2",
    id: "thr-e2-new",
    title: "Fresh run",
    latestRun: {
      runId: "run-e2-fresh",
      status: "completed",
      completedAt: "2026-12-29T07:00:00Z",
    },
  };
  const step3 = ingestLiveEnvironmentThreadShells(
    engine,
    [...env1Threads, ...env2OldThreads, newRunInEnv2],
    new Map([
      ["env-1", "live"],
      ["env-2", "live"],
    ]),
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(step3.length, 1);
  assert.equal(step3[0].id, "prompt:run:run-e2-fresh");
});

test("mo-952msw: pendingSubagentRequest on parent threads notifies and re-arms after clearing", () => {
  const engine = createNotificationEngine();
  const envStatuses = new Map([["env-hq0", "live"]]);
  ingestLiveEnvironmentThreadShells(engine, [], envStatuses, DEFAULT_NOTIFICATION_PREFERENCES);

  const subApproval = ingestLiveEnvironmentThreadShells(
    engine,
    [
      {
        environmentId: "env-hq0",
        id: "thr-parent",
        title: "Orchestrator",
        pendingSubagentRequest: "approval",
      },
    ],
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(subApproval.length, 1);
  assert.equal(subApproval[0].category, "approvals");
  assert.equal(subApproval[0].channelId, "infinity-approvals");

  const subInput = ingestLiveEnvironmentThreadShells(
    engine,
    [
      {
        environmentId: "env-hq0",
        id: "thr-parent",
        title: "Orchestrator",
        pendingSubagentRequest: "user_input",
      },
    ],
    envStatuses,
    DEFAULT_NOTIFICATION_PREFERENCES,
  );
  assert.equal(subInput.length, 1);
  assert.equal(subInput[0].category, "prompts");
  assert.equal(subInput[0].channelId, "infinity-prompts");
});

test("mo-952msw: repeat Momento sync pause alert notifies again after recovery", () => {
  const engine = createNotificationEngine();
  engine.hydrate([], "momento");

  const pauseMsg = "Momento could not authorise this device.";
  const pauseCandidate = momentoPausedToCandidate(pauseMsg);
  assert.ok(pauseCandidate);
  assert.equal(pauseCandidate.rearmOnClear, true);

  // First outage notifies once.
  const first = engine.ingestSnapshot([pauseCandidate], DEFAULT_NOTIFICATION_PREFERENCES, {
    sourceId: "momento",
    synced: true,
  });
  assert.equal(first.length, 1);
  assert.equal(first[0].category, "alerts");

  // Still paused on next tick -> 0 notifications.
  assert.deepEqual(
    engine.ingestSnapshot([pauseCandidate], DEFAULT_NOTIFICATION_PREFERENCES, {
      sourceId: "momento",
      synced: true,
    }),
    [],
  );

  // Recovers (no pause alert in snapshot).
  assert.deepEqual(
    engine.ingestSnapshot([], DEFAULT_NOTIFICATION_PREFERENCES, {
      sourceId: "momento",
      synced: true,
    }),
    [],
  );

  // Second outage with the exact same message -> notifies again!
  const second = engine.ingestSnapshot([pauseCandidate], DEFAULT_NOTIFICATION_PREFERENCES, {
    sourceId: "momento",
    synced: true,
  });
  assert.equal(second.length, 1);
  assert.equal(second[0].category, "alerts");
});

test("mo-952msw: i18n strings cover en-GB and th with locale resolution", () => {
  assert.equal(resolveNotificationLocale("en-GB"), "en-GB");
  assert.equal(resolveNotificationLocale("en-US"), "en-GB");
  assert.equal(resolveNotificationLocale("th"), "th");
  assert.equal(resolveNotificationLocale("th-TH"), "th");
  assert.equal(resolveNotificationLocale(undefined), "en-GB");

  const enKeys = Object.keys(NOTIFICATION_SETTINGS_STRINGS["en-GB"]).sort();
  const thKeys = Object.keys(NOTIFICATION_SETTINGS_STRINGS.th).sort();
  assert.deepEqual(thKeys, enKeys);
  for (const key of enKeys) {
    assert.ok(NOTIFICATION_SETTINGS_STRINGS["en-GB"][key].length > 0, `en-GB.${key}`);
    assert.ok(NOTIFICATION_SETTINGS_STRINGS.th[key].length > 0, `th.${key}`);
  }
});

test("mo-952msw: threadShellsToCandidates skips archived threads", () => {
  const candidates = threadShellsToCandidates([
    {
      environmentId: "env-hq0",
      id: "thr-archived",
      title: "Archived thread",
      archivedAt: "2026-12-28T00:00:00Z",
      hasPendingApprovals: true,
      hasPendingUserInput: true,
      hasActionableProposedPlan: true,
      pendingSubagentRequest: "approval",
    },
  ]);
  assert.deepEqual(candidates, []);
});

test("mo-0alc22: bottom notification category is renamed to Turns in en-GB, th, and Android channel spec", () => {
  assert.equal(NOTIFICATION_CHANNELS.prompts.id, "infinity-prompts");
  assert.equal(NOTIFICATION_CHANNELS.prompts.name, "Turns");
  assert.equal(NOTIFICATION_CHANNELS.prompts.description, "Finished agent turns and thread updates.");
  assert.doesNotMatch(NOTIFICATION_CHANNELS.prompts.name, /prompt/i);
  assert.doesNotMatch(NOTIFICATION_CHANNELS.prompts.description, /prompt/i);

  assert.equal(NOTIFICATION_SETTINGS_STRINGS["en-GB"].promptsLabel, "Turns");
  assert.equal(
    NOTIFICATION_SETTINGS_STRINGS["en-GB"].promptsSubtitle,
    "Finished agent turns and thread updates.",
  );
  assert.doesNotMatch(NOTIFICATION_SETTINGS_STRINGS["en-GB"].promptsLabel, /prompt|question/i);
  assert.doesNotMatch(NOTIFICATION_SETTINGS_STRINGS["en-GB"].dedupFootnote, /\bprompt\b/i);
  assert.match(NOTIFICATION_SETTINGS_STRINGS["en-GB"].dedupFootnote, /\bturn\b/i);

  assert.equal(NOTIFICATION_SETTINGS_STRINGS.th.promptsLabel, "เทิร์น");
  assert.equal(
    NOTIFICATION_SETTINGS_STRINGS.th.promptsSubtitle,
    "รอบการทำงานของเอเจนต์ที่เสร็จสิ้นและการอัปเดตเธรด",
  );
  assert.doesNotMatch(NOTIFICATION_SETTINGS_STRINGS.th.promptsLabel, /พรอมต์/);
  assert.doesNotMatch(NOTIFICATION_SETTINGS_STRINGS.th.dedupFootnote, /พรอมต์/);
  assert.match(NOTIFICATION_SETTINGS_STRINGS.th.dedupFootnote, /เทิร์น/);
});

test("mo-0alc22: useNotifications executes saveMobilePreferences via runAtomCommand with atomic transform", () => {
  const source = readFileSync(
    "mobile/overlay/apps/mobile/src/features/infinity/useNotifications.ts",
    "utf8",
  );
  assert.doesNotMatch(
    source,
    /saveMobilePreferences\.run\(/,
    "saveMobilePreferences.run() returns a lazy Effect and never persists unless executed via runAtomCommand",
  );
  const runCalls = source.match(/runAtomCommand\(\s*appAtomRegistry,\s*saveMobilePreferences,/g) ?? [];
  assert.equal(runCalls.length, 2, "both preference writes must execute via runAtomCommand");
  assert.match(source, /transform:\s*\(current\)\s*=>\s*\(\{/);
  assert.match(source, /if\s*\(result\._tag === "Failure"\)/);
});

test("mo-0alc22: disabling Turns persists across re-hydration and strictly suppresses turn notifications while other categories deliver", () => {
  // Simulate persist -> JSON round-trip -> sanitize/re-hydrate cycle.
  const persisted = JSON.parse(
    JSON.stringify({
      ...DEFAULT_NOTIFICATION_PREFERENCES,
      prompts: false,
      autoPromptAttempted: true,
    }),
  );
  const rehydrated = normalizeNotificationPreferences(persisted);
  assert.equal(rehydrated.enabled, true);
  assert.equal(rehydrated.questions, true);
  assert.equal(rehydrated.approvals, true);
  assert.equal(rehydrated.alerts, true);
  assert.equal(rehydrated.prompts, false);
  assert.equal(readAutoPromptAttempted(persisted), true);

  // Also ensure merging autoPromptAttempted on top of stored preferences preserves prompts: false.
  const afterAutoPrompt = normalizeNotificationPreferences({
    ...rehydrated,
    autoPromptAttempted: true,
  });
  assert.equal(afterAutoPrompt.prompts, false);

  const engine = createNotificationEngine();
  const envStatuses = new Map([["env-hq0", "live"]]);
  engine.hydrate([], "momento");
  ingestLiveEnvironmentThreadShells(engine, [], envStatuses, rehydrated);

  // With Turns (prompts) disabled, all turn/prompt-category events MUST be suppressed.
  const suppressedThreadDispatches = ingestLiveEnvironmentThreadShells(
    engine,
    [
      {
        environmentId: "env-hq0",
        id: "thr-turn-1",
        title: "Turn thread",
        hasPendingUserInput: true,
        pendingUserInputAt: "2026-12-29T15:00:00Z",
        hasActionableProposedPlan: true,
        latestRun: {
          runId: "run-muted-1",
          status: "completed",
          completedAt: "2026-12-29T15:00:00Z",
        },
      },
      {
        environmentId: "env-hq0",
        id: "thr-sub-1",
        title: "Subagent thread",
        pendingSubagentRequest: "user_input",
      },
    ],
    envStatuses,
    rehydrated,
  );
  assert.deepEqual(suppressedThreadDispatches, []);

  // Re-enabling Turns later must not replay previously seen suppressed turns.
  const reenabled = normalizeNotificationPreferences({ ...persisted, prompts: true });
  const replayCheck = ingestLiveEnvironmentThreadShells(
    engine,
    [
      {
        environmentId: "env-hq0",
        id: "thr-turn-1",
        title: "Turn thread",
        hasPendingUserInput: true,
        pendingUserInputAt: "2026-12-29T15:00:00Z",
        hasActionableProposedPlan: true,
        latestRun: {
          runId: "run-muted-1",
          status: "completed",
          completedAt: "2026-12-29T15:00:00Z",
        },
      },
    ],
    envStatuses,
    reenabled,
  );
  assert.deepEqual(replayCheck, []);

  // Other categories (questions, approvals, alerts) continue to deliver normally when Turns is OFF.
  const otherCategoryDispatches = engine.ingestSnapshot(
    [
      {
        category: "questions",
        questionId: "q-allowed-1",
        status: "open",
        title: "Question",
        body: "Needs reply",
      },
      {
        category: "approvals",
        approvalId: "apr-allowed-1",
        status: "open",
        title: "Approval",
        body: "Approve action",
      },
      {
        category: "alerts",
        alertId: "alert-allowed-1",
        status: "open",
        title: "Alert",
        body: "Sync warning",
      },
    ],
    rehydrated,
    { sourceId: "momento", synced: true, preferencesReady: true },
  );
  assert.deepEqual(
    otherCategoryDispatches.map((d) => d.category).sort(),
    ["alerts", "approvals", "questions"],
  );
});

test("mo-064j5y: notification payload carries questionId, tab, itemKind, sourceThreadId, and environmentId", () => {
  const deps = {
    ...adapterDeps,
    isReadyForTestQuestion: (q) => q?.kind === "sign_off",
  };

  const questionCand = momentoQuestionToCandidate(
    {
      id: "moq-101",
      status: "open",
      title: "Pick an option",
      thread_link: "t3-thread://env-hq0/thread-abc",
      prompts: [{ id: "p1", prompt: "Which colour?" }],
    },
    deps,
  );
  assert.equal(questionCand.data.questionId, "moq-101");
  assert.equal(questionCand.data.tab, "questions");
  assert.equal(questionCand.data.itemKind, "question");
  assert.equal(questionCand.data.sourceThreadId, "thread-abc");
  assert.equal(questionCand.data.threadId, "thread-abc");
  assert.equal(questionCand.data.environmentId, "env-hq0");
  assert.equal(questionCand.data.deepLink, "/threads/env-hq0/thread-abc");

  const approvalCand = momentoQuestionToCandidate(
    {
      id: "moq-202",
      status: "open",
      kind: "pod_raise",
      thread_link: "t3-thread://env-hq1/thread-xyz",
      approval: { approval_id: "apr-202", title: "Raise RAM" },
    },
    deps,
  );
  assert.equal(approvalCand.data.questionId, "moq-202");
  assert.equal(approvalCand.data.approvalId, "apr-202");
  assert.equal(approvalCand.data.tab, "approvals");
  assert.equal(approvalCand.data.itemKind, "approval");
  assert.equal(approvalCand.data.sourceThreadId, "thread-xyz");
  assert.equal(approvalCand.data.environmentId, "env-hq1");

  const signOffCand = momentoQuestionToCandidate(
    {
      id: "moq-303",
      status: "open",
      kind: "sign_off",
      environment_id: "env-hq0",
      thread_id: "thread-rft",
    },
    deps,
  );
  assert.equal(signOffCand.data.questionId, "moq-303");
  assert.equal(signOffCand.data.tab, "questions");
  assert.equal(signOffCand.data.itemKind, "sign_off");
  assert.equal(signOffCand.data.sourceThreadId, "thread-rft");
  assert.equal(signOffCand.data.environmentId, "env-hq0");
});

test("mo-064j5y: parseNotificationTapPayload supports expo responses and raw mo-kzsau5 extras", () => {
  const fromExpo = parseNotificationTapPayload({
    notification: {
      request: {
        identifier: "notif-1",
        content: {
          data: {
            questionId: "moq-1",
            tab: "approvals",
            itemKind: "approval",
            sourceThreadId: "th-1",
            environmentId: "env-1",
          },
        },
      },
    },
  });
  assert.deepEqual(fromExpo, {
    questionId: "moq-1",
    approvalId: null,
    tab: "approvals",
    itemKind: "approval",
    sourceThreadId: "th-1",
    environmentId: "env-1",
    deepLink: "/threads/env-1/th-1",
    category: null,
    responseId: "notif-1",
  });

  const fromRaw = parseNotificationTapPayload({
    questionId: "moq-2",
    tab: "questions",
    itemKind: "sign_off",
    threadId: "th-2",
    environmentId: "env-2",
    category: "questions",
  });
  assert.deepEqual(fromRaw, {
    questionId: "moq-2",
    approvalId: null,
    tab: "questions",
    itemKind: "sign_off",
    sourceThreadId: "th-2",
    environmentId: "env-2",
    deepLink: "/threads/env-2/th-2",
    category: "questions",
    responseId: null,
  });

  assert.equal(parseNotificationTapPayload({}), null);
});

test("mo-064j5y: resolveNotificationTapDestination respects inbox vs thread mode with safe fallbacks", () => {
  const payload = parseNotificationTapPayload({
    questionId: "moq-99",
    tab: "approvals",
    itemKind: "approval",
    sourceThreadId: "src-thread",
    environmentId: "env-hq0",
  });
  const inboxThread = { environmentId: "env-hq0", threadId: "inbox-thread" };

  const inboxResult = resolveNotificationTapDestination({
    payload,
    destination: "inbox",
    inboxThread,
    now: 1000,
    ttlMs: 5000,
  });
  assert.equal(inboxResult.resolvedMode, "inbox");
  assert.equal(inboxResult.deepLink, "/threads/env-hq0/inbox-thread");
  assert.equal(inboxResult.pendingTarget.questionId, "moq-99");
  assert.equal(inboxResult.pendingTarget.tab, "approvals");
  assert.equal(inboxResult.pendingTarget.itemKind, "approval");
  assert.equal(inboxResult.pendingTarget.expiresAt, 6000);

  const threadResult = resolveNotificationTapDestination({
    payload,
    destination: "thread",
    inboxThread,
    now: 1000,
    ttlMs: 5000,
  });
  assert.equal(threadResult.resolvedMode, "thread");
  assert.equal(threadResult.deepLink, "/threads/env-hq0/src-thread");
  assert.equal(threadResult.pendingTarget.targetDeepLink, "/threads/env-hq0/src-thread");

  // Missing source thread in "thread" mode falls back to Inbox.
  const noSourcePayload = parseNotificationTapPayload({
    questionId: "moq-100",
    tab: "questions",
    itemKind: "question",
  });
  const fallbackInbox = resolveNotificationTapDestination({
    payload: noSourcePayload,
    destination: "thread",
    inboxThread,
    now: 1000,
  });
  assert.equal(fallbackInbox.resolvedMode, "inbox");
  assert.equal(fallbackInbox.deepLink, "/threads/env-hq0/inbox-thread");

  // Missing Inbox thread in "inbox" mode falls back to source thread.
  const fallbackThread = resolveNotificationTapDestination({
    payload,
    destination: "inbox",
    inboxThread: null,
    now: 1000,
  });
  assert.equal(fallbackThread.resolvedMode, "thread");
  assert.equal(fallbackThread.deepLink, "/threads/env-hq0/src-thread");
});

test("mo-064j5y: pending deep-link store survives resets, expires on TTL, and consumes one-shot", () => {
  let now = 10_000;
  const store = createPendingDeepLinkStore({ now: () => now });
  let notifications = 0;
  const unsubscribe = store.subscribe(() => {
    notifications += 1;
  });

  store.set({
    questionId: "moq-cold",
    tab: "questions",
    itemKind: "question",
    targetDeepLink: "/threads/env-hq0/inbox-1",
    createdAt: now,
    expiresAt: now + 30_000,
  });
  assert.equal(notifications, 1);
  assert.equal(store.peek()?.questionId, "moq-cold");
  // Non-matching consume leaves target intact.
  assert.equal(store.consume("other-id"), null);
  assert.equal(store.peek()?.questionId, "moq-cold");
  // Matching consume is one-shot.
  assert.equal(store.consume("moq-cold")?.questionId, "moq-cold");
  assert.equal(store.peek(), null);
  assert.equal(store.consume("moq-cold"), null);

  // Expired target is cleared on peek/consume.
  store.set({
    questionId: "moq-expired",
    tab: "approvals",
    itemKind: "approval",
    createdAt: now,
    expiresAt: now + 1000,
  });
  now += 1001;
  assert.equal(store.peek(), null);
  assert.equal(store.getSnapshot(), null);
  unsubscribe();
});

test("mo-064j5y: tapDestination preference normalizes safely and has en-GB & th copy", () => {
  assert.equal(normalizeNotificationTapDestination("inbox"), "inbox");
  assert.equal(normalizeNotificationTapDestination("thread"), "thread");
  assert.equal(normalizeNotificationTapDestination("invalid"), "inbox");
  assert.equal(normalizeNotificationTapDestination(undefined), "inbox");
  assert.equal(normalizeNotificationPreferences({ tapDestination: "thread" }).tapDestination, "thread");
  assert.equal(normalizeNotificationPreferences({ tapDestination: "bad" }).tapDestination, "inbox");

  assert.equal(NOTIFICATION_SETTINGS_STRINGS["en-GB"].sectionTapDestination, "Notification tap destination");
  assert.equal(NOTIFICATION_SETTINGS_STRINGS["en-GB"].tapDestinationInbox, "Inbox");
  assert.equal(NOTIFICATION_SETTINGS_STRINGS["en-GB"].tapDestinationThread, "Source thread");
  assert.ok(NOTIFICATION_SETTINGS_STRINGS.th.sectionTapDestination.length > 0);
  assert.ok(NOTIFICATION_SETTINGS_STRINGS.th.tapDestinationInbox.length > 0);
  assert.ok(NOTIFICATION_SETTINGS_STRINGS.th.tapDestinationThread.length > 0);

  const settingsSrc = readFileSync(
    new URL("../overlay/apps/mobile/src/features/infinity/InfinityNotificationsSettings.tsx", import.meta.url),
    "utf8",
  );
  assert.match(settingsSrc, /updatePreferences\(\{\s*tapDestination:\s*option\.value\s*\}\)/);
  assert.doesNotMatch(settingsSrc, /bg-surface\b|bg-surface-raised\b/);
  assert.match(settingsSrc, /bg-card/);
  assert.match(settingsSrc, /min-w-0/);

  const patchSrc = readFileSync(
    new URL("../patches/07-android-notifications.patch", import.meta.url),
    "utf8",
  );
  assert.match(patchSrc, /tapDestination\?: "inbox" \| "thread"/);
  assert.match(patchSrc, /handleInfinityNotificationResponse/);
  assert.match(patchSrc, /setInfinityNotificationNavigator/);
});

test("mo-064j5y: dot-segment deep links are rejected and approval-only payloads create pending target", () => {
  for (const bad of [
    "/threads/../secret",
    "/threads/hq0/..",
    "/threads/./t1",
    "/threads/hq0/.",
    "/threads/%2e%2e/t1",
    "/threads/hq0/%2e",
    "/threads/hq0/a%2fb",
  ]) {
    const parsed = parseNotificationTapPayload({ questionId: "q-dot", deepLink: bad });
    assert.equal(parsed.deepLink, null, `expected null deepLink for ${bad}`);
  }

  const approvalOnly = parseNotificationTapPayload({
    approvalId: "appr-99",
    category: "approvals",
    environmentId: "hq0",
    sourceThreadId: "thread-appr",
  });
  assert.equal(approvalOnly.questionId, null);
  assert.equal(approvalOnly.approvalId, "appr-99");
  assert.equal(approvalOnly.tab, "approvals");
  assert.equal(approvalOnly.itemKind, "approval");

  const resolved = resolveNotificationTapDestination({
    payload: approvalOnly,
    destination: "inbox",
    inboxThread: { environmentId: "hq0", threadId: "inbox-1" },
    now: 1000,
  });
  assert.equal(resolved.deepLink, "/threads/hq0/inbox-1");
  assert.equal(resolved.resolvedMode, "inbox");
  assert.ok(resolved.pendingTarget);
  assert.equal(resolved.pendingTarget.questionId, "appr-99");
  assert.equal(resolved.pendingTarget.approvalId, "appr-99");
  assert.equal(resolved.pendingTarget.tab, "approvals");
});

test("mo-064j5y: native background notification helper and module route taps via JS handler", () => {
  const helperSrc = readFileSync(
    new URL(
      "../overlay/apps/mobile/modules/t3-bg-notifications/android/src/main/java/expo/modules/t3bgnotifications/T3BgNotificationHelper.kt",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(helperSrc, /ACTION_INFINITY_NOTIFICATION_TAP/);
  assert.match(helperSrc, /EXTRA_FROM_BG_NOTIFICATION/);
  assert.match(helperSrc, /putExtra\("tab", tab\)/);
  assert.match(helperSrc, /putExtra\("itemKind", itemKind\)/);
  assert.match(helperSrc, /putExtra\("sourceThreadId", sourceThreadId\)/);
  assert.match(helperSrc, /intent\.data = null/);
  assert.match(helperSrc, /isSafeThreadDeepLink/);

  const moduleSrc = readFileSync(
    new URL(
      "../overlay/apps/mobile/modules/t3-bg-notifications/android/src/main/java/expo/modules/t3bgnotifications/T3BgNotificationsModule.kt",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(moduleSrc, /OnCreate/);
  assert.match(moduleSrc, /OnActivityEntersForeground/);
  assert.match(moduleSrc, /OnNewIntent/);
  assert.doesNotMatch(moduleSrc, /OnActivityCreate/);
  assert.match(moduleSrc, /consumeInitialNotificationTap/);
  assert.match(moduleSrc, /onNotificationTap/);
});

test("mo-064j5y: useNotifications waits for prefs and threads on cold launch and upserts hydrated questions", () => {
  const useNotifSrc = readFileSync(
    new URL("../overlay/apps/mobile/src/features/infinity/useNotifications.ts", import.meta.url),
    "utf8",
  );
  assert.match(useNotifSrc, /flushQueuedNotificationTap/);
  assert.match(useNotifSrc, /areThreadsReadyForTapResolution/);
  assert.match(useNotifSrc, /areAllEnabledEnvironmentsLive/);
  assert.match(useNotifSrc, /upsertMomentoQuestion/);
  assert.match(useNotifSrc, /refreshMomento/);
  assert.match(useNotifSrc, /consumeInitialBgNotificationTap/);
  assert.match(useNotifSrc, /drainInitialBgNotificationTap/);
  assert.match(useNotifSrc, /shouldSkipDuplicateBgTap/);
  assert.match(useNotifSrc, /subscribeBgNotificationTap/);
  assert.match(useNotifSrc, /setInfinityNotificationNavigator/);

  const moduleSrc = readFileSync(
    new URL(
      "../overlay/apps/mobile/modules/t3-bg-notifications/android/src/main/java/expo/modules/t3bgnotifications/T3BgNotificationsModule.kt",
      import.meta.url,
    ),
    "utf8",
  );
  assert.match(moduleSrc, /OnActivityEntersForeground[\s\S]*emitEvent = true[\s\S]*storeIfUnconsumed = true/);
});
