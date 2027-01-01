import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { serialiseApprovalUserInput } from "../../src/host-approvals.mjs";
import {
  bridgeApprovalUserInput,
  earliestHostApprovalExpiryMs,
  filterExternalInboxHostApprovals,
  formatHostApprovalTitle,
  hostApprovalRowId,
  isHostApprovalExpired,
  isHostApprovalThreadArchived,
  isHostApprovalThreadSettled,
  resolveHostApprovalExpiryMs,
  resolveHostApprovalProjectLabel,
  selectInboxApprovalThreads,
} from "../overlay/apps/mobile/src/features/infinity/hostApprovals.ts";
import { resolveProjectNameForAttention } from "../overlay/apps/mobile/src/features/infinity/projectIconMatch.ts";

const INFINITY_DIR = "mobile/overlay/apps/mobile/src/features/infinity/";

/**
 * Reference model of Desktop's `createTrialPendingAtom` (`src/pending-requests.js:969-1047`)
 * shell filtering rules so we can assert exact Android <-> Desktop parity across
 * subagents, delegated tasks, side chats, workflow steps, scratch threads, archived,
 * settled, and disconnected-environment threads.
 */
function desktopPendingCandidateKeys(threads, connectedEnvironmentIds) {
  const keys = [];
  for (const thread of threads) {
    if (!thread) continue;
    const archived =
      (thread.archivedAt ?? thread.source?.archivedAt ?? null) !== null ||
      (thread.deletedAt ?? thread.source?.deletedAt ?? null) !== null;
    if (archived) continue;
    const override = thread.settledOverride ?? thread.source?.settledOverride ?? null;
    const settled =
      override !== null
        ? override === "settled"
        : thread.settled === true ||
          thread.source?.settled === true ||
          Boolean(thread.settledAt ?? thread.source?.settledAt);
    if (settled) continue;
    if (connectedEnvironmentIds && !connectedEnvironmentIds.has(thread.environmentId)) continue;
    const hasPending =
      thread.hasPendingApprovals === true ||
      thread.hasPendingUserInput === true ||
      Boolean(thread.source?.pendingRuntimeRequest);
    if (!hasPending) continue;
    keys.push(`${thread.environmentId}:${thread.id}`);
  }
  return keys;
}

test("mo-8jalpq: selectInboxApprovalThreads matches Desktop rules across subagents, delegated children, scratch threads, settled, archived, and disconnected envs", () => {
  const connected = new Set(["hq0", "hq1", "20632764-300b-4a56-aa6d-b14be1c374cb"]);
  const threads = [
    // Current Inbox thread (excluded only when ownRef is passed)
    {
      environmentId: "hq0",
      id: "inbox-thread-1",
      title: "Inbox",
      projectId: "proj-inbox",
      hasPendingApprovals: true,
    },
    // Reported Scratch thread on HQ
    {
      environmentId: "20632764-300b-4a56-aa6d-b14be1c374cb",
      id: "4a6e56e1-4993-43db-ba47-9bf5982e1d72",
      title: "Fix exit 64, unblock HQ brokers",
      projectId: "proj-scratch",
      hasPendingApprovals: true,
    },
    // Duplicate of reported thread (deduplicated)
    {
      environmentId: "20632764-300b-4a56-aa6d-b14be1c374cb",
      id: "4a6e56e1-4993-43db-ba47-9bf5982e1d72",
      title: "Fix exit 64, unblock HQ brokers (dup)",
      projectId: "proj-scratch",
      hasPendingApprovals: true,
    },
    // Subagent child (excluded from liveNavigationThreadShellsAtom, MUST be included via threadShellsAtom)
    {
      environmentId: "hq1",
      id: "subagent-child-1",
      title: "Subagent worker",
      projectId: "proj-cluster",
      lineage: { parentThreadId: "parent-thread-1" },
      hasPendingApprovals: true,
    },
    // Delegated task child with approval-style user_input only
    {
      environmentId: "hq1",
      id: "delegated-child-2",
      title: "Delegated SSH worker",
      projectId: "proj-cluster",
      delegatedFrom: { environmentId: "hq0", threadId: "inbox-thread-1" },
      hasPendingApprovals: false,
      hasPendingUserInput: true,
    },
    // Workflow step with pendingRuntimeRequest on source
    {
      environmentId: "hq0",
      id: "workflow-step-3",
      title: "Workflow deploy step",
      projectId: "proj-cluster",
      workflowRun: { id: "wf-1" },
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      source: {
        pendingRuntimeRequest: {
          id: "req-wf-1",
          status: "pending",
        },
      },
    },
    // Explicitly re-activated settled thread (`settledOverride: "active"` overrides `settledAt`)
    {
      environmentId: "hq0",
      id: "reopened-thread-4",
      title: "Reopened thread",
      projectId: "proj-cluster",
      settledAt: "2027-01-01T00:00:00Z",
      settledOverride: "active",
      hasPendingApprovals: true,
    },
    // Archived thread -> MUST be skipped
    {
      environmentId: "hq0",
      id: "archived-thread-5",
      title: "Archived",
      projectId: "proj-cluster",
      archivedAt: "2027-01-01T00:00:00Z",
      hasPendingApprovals: true,
    },
    // Deleted thread -> MUST be skipped
    {
      environmentId: "hq0",
      id: "deleted-thread-6",
      title: "Deleted",
      projectId: "proj-cluster",
      deletedAt: "2027-01-01T00:00:00Z",
      hasPendingApprovals: true,
    },
    // Settled thread -> MUST be skipped
    {
      environmentId: "hq0",
      id: "settled-thread-7",
      title: "Settled",
      projectId: "proj-cluster",
      settledAt: "2027-01-01T00:00:00Z",
      hasPendingApprovals: true,
    },
    // Force-settled via settledOverride -> MUST be skipped
    {
      environmentId: "hq0",
      id: "override-settled-8",
      title: "Override settled",
      projectId: "proj-cluster",
      settledOverride: "settled",
      hasPendingApprovals: true,
    },
    // Disconnected environment -> MUST be skipped
    {
      environmentId: "offline-env-9",
      id: "disconnected-thread-9",
      title: "Offline machine",
      projectId: "proj-cluster",
      hasPendingApprovals: true,
    },
    // Idle thread with no pending requests -> MUST be skipped
    {
      environmentId: "hq0",
      id: "idle-thread-10",
      title: "No approvals",
      projectId: "proj-other",
      hasPendingApprovals: false,
      hasPendingUserInput: false,
    },
  ];

  // 1. Parity with Desktop when no ownRef exclusion is applied (allThreadsPendingApprovalsAtom)
  const androidAll = selectInboxApprovalThreads(threads, null, {
    connectedEnvironmentIds: connected,
  }).map((t) => `${t.environmentId}:${t.id}`);
  const desktopAll = [...new Set(desktopPendingCandidateKeys(threads, connected))];
  assert.deepEqual(androidAll, desktopAll);
  assert.deepEqual(androidAll, [
    "hq0:inbox-thread-1",
    "20632764-300b-4a56-aa6d-b14be1c374cb:4a6e56e1-4993-43db-ba47-9bf5982e1d72",
    "hq1:subagent-child-1",
    "hq1:delegated-child-2",
    "hq0:workflow-step-3",
    "hq0:reopened-thread-4",
  ]);

  // 2. When ownRef is provided, own thread is excluded while all children/cross-env remain
  const androidExternal = selectInboxApprovalThreads(
    threads,
    { environmentId: "hq0", threadId: "inbox-thread-1" },
    { connectedEnvironmentIds: connected },
  ).map((t) => `${t.environmentId}:${t.id}`);
  assert.deepEqual(androidExternal, [
    "20632764-300b-4a56-aa6d-b14be1c374cb:4a6e56e1-4993-43db-ba47-9bf5982e1d72",
    "hq1:subagent-child-1",
    "hq1:delegated-child-2",
    "hq0:workflow-step-3",
    "hq0:reopened-thread-4",
  ]);

  assert.equal(isHostApprovalThreadSettled({ environmentId: "hq0", id: "a", settledAt: "2027-01-01" }), true);
  assert.equal(
    isHostApprovalThreadSettled({ environmentId: "hq0", id: "a", settledAt: "2027-01-01", settledOverride: "active" }),
    false,
  );
  assert.equal(isHostApprovalThreadArchived({ environmentId: "hq0", id: "a", source: { archivedAt: "2027-01-01" } }), true);
});

test("mo-8jalpq: filterExternalInboxHostApprovals deduplicates by requestId and drops expired approvals", () => {
  const nowMs = Date.parse("2027-01-01T12:00:00Z");
  const ownApprovals = [{ id: "req-own-1" }];
  const external = [
    {
      thread: { environmentId: "hq0", threadId: "inbox-thread-1" },
      title: "Inbox",
      projectLabel: "Inbox",
      approval: { requestId: "req-own-1", requestKind: "command_execution", appName: "Shell" },
    },
    {
      thread: { environmentId: "hq", threadId: "4a6e56e1-4993-43db-ba47-9bf5982e1d72" },
      title: "Fix exit 64, unblock HQ brokers",
      projectLabel: "Scratch",
      approval: {
        requestId: "req-hq-64",
        requestKind: "command_execution",
        appName: "Unlock brokers",
        expiresAt: "2027-01-01T12:05:00Z",
      },
      expiresAtMs: Date.parse("2027-01-01T12:05:00Z"),
    },
    {
      thread: { environmentId: "hq", threadId: "4a6e56e1-4993-43db-ba47-9bf5982e1d72" },
      title: "Fix exit 64, unblock HQ brokers",
      projectLabel: "Scratch",
      approval: { requestId: "req-hq-64", requestKind: "command_execution", appName: "Duplicate" },
    },
    // Expired via expiresAt timestamp
    {
      thread: { environmentId: "hq1", threadId: "child-expired-1" },
      title: "Expired child",
      projectLabel: "DynacomSolutions/.cluster",
      approval: {
        requestId: "req-expired-ts",
        requestKind: "command_execution",
        appName: "Old command",
        expiresAt: "2027-01-01T11:59:59Z",
      },
      expiresAtMs: Date.parse("2027-01-01T11:59:59Z"),
    },
    // Expired via status: "expired"
    {
      thread: { environmentId: "hq1", threadId: "child-expired-2" },
      title: "Expired status child",
      projectLabel: "DynacomSolutions/.cluster",
      approval: {
        requestId: "req-expired-status",
        requestKind: "command_execution",
        status: "expired",
      },
    },
    // Expired via entry.expiresAtMs fallback from shell summary
    {
      thread: { environmentId: "hq1", threadId: "child-expired-3" },
      title: "Expired summary child",
      projectLabel: "DynacomSolutions/.cluster",
      approval: { requestId: "req-expired-summary", requestKind: "file_change" },
      expiresAtMs: nowMs,
    },
    // Blank requestId -> skipped
    {
      thread: { environmentId: "hq1", threadId: "child-thread-9" },
      title: "Child worker",
      projectLabel: "DynacomSolutions/.cluster",
      approval: { requestId: "   ", requestKind: "file_change" },
    },
    // Live child request with future expiry
    {
      thread: { environmentId: "hq1", threadId: "child-thread-9" },
      title: "Child worker",
      projectLabel: "DynacomSolutions/.cluster",
      approval: { requestId: "req-child-1", requestKind: "file_change" },
      expiresAtMs: Date.parse("2027-01-01T12:02:00Z"),
    },
  ];

  const merged = filterExternalInboxHostApprovals(ownApprovals, external, nowMs);
  assert.deepEqual(
    merged.map((m) => m.approval.requestId),
    ["req-hq-64", "req-child-1"],
  );
  assert.equal(hostApprovalRowId("req-hq-64"), "host:req-hq-64");
  assert.equal(formatHostApprovalTitle(merged[0].approval), "Unlock brokers");
  assert.equal(formatHostApprovalTitle(merged[1].approval), "file_change");

  assert.equal(
    earliestHostApprovalExpiryMs(merged, nowMs),
    Date.parse("2027-01-01T12:02:00Z"),
  );
  assert.equal(
    resolveHostApprovalExpiryMs(
      { requestId: "req-sum-1" },
      { id: "req-sum-1", expiresAt: "2027-01-01T12:10:00Z" },
    ),
    Date.parse("2027-01-01T12:10:00Z"),
  );
  assert.equal(
    isHostApprovalExpired(
      { requestId: "req-sum-1" },
      nowMs,
      { id: "req-sum-1", status: "expired" },
    ),
    true,
  );
});

test("mo-8jalpq: resolveHostApprovalProjectLabel uses canonical project name, keeps scratch title, and blocks cross-env collisions", () => {
  const projects = [
    {
      environmentId: "hq",
      id: "proj-shared-id",
      title: "HoardDB",
      workspaceRoot: "/home/Storage/Projects/repositories/DynacomSolutions/HoardDB",
      repositoryIdentity: { owner: "DynacomSolutions", name: "HoardDB" },
    },
    {
      environmentId: "hq1",
      id: "proj-cluster",
      title: ".cluster",
      workspaceRoot: "/home/Storage/Projects/repositories/.worktrees/DynacomSolutions/task/.cluster",
    },
    {
      environmentId: "20632764-300b-4a56-aa6d-b14be1c374cb",
      id: "proj-scratch",
      title: "Scratch",
      isScratch: true,
      workspaceRoot: "/home/Storage/Projects/repositories/.data/_host/t3/scratch/4a6e56e1",
    },
  ];

  assert.equal(
    resolveHostApprovalProjectLabel(
      { environmentId: "hq", projectId: "proj-shared-id" },
      projects,
      resolveProjectNameForAttention,
    ),
    "dynacomsolutions/hoarddb",
  );
  assert.equal(
    resolveHostApprovalProjectLabel(
      { environmentId: "hq1", projectId: "proj-cluster" },
      projects,
      resolveProjectNameForAttention,
    ),
    "dynacomsolutions/.cluster",
  );
  // Scratch project uses its title, never `.data/_host`
  assert.equal(
    resolveHostApprovalProjectLabel(
      { environmentId: "20632764-300b-4a56-aa6d-b14be1c374cb", projectId: "proj-scratch" },
      projects,
      resolveProjectNameForAttention,
    ),
    "Scratch",
  );
  // Cross-environment projectId collision MUST NOT leak another environment's project
  assert.equal(
    resolveHostApprovalProjectLabel(
      { environmentId: "hq1", projectId: "proj-shared-id" },
      projects,
      resolveProjectNameForAttention,
    ),
    "",
  );
  assert.equal(
    resolveHostApprovalProjectLabel(
      { environmentId: "hq", projectId: "missing" },
      projects,
      resolveProjectNameForAttention,
    ),
    "",
  );
});

test("mo-8jalpq: bridgeApprovalUserInput bridges Desktop approval-style user_input prompts and skips normal questions", () => {
  const sshPrompt = {
    requestId: "req-ssh-1",
    createdAt: "2027-01-01T11:55:00Z",
    responseCapability: "live",
    questions: [
      {
        id: "ssh_approval",
        header: "Keywarden SSH Approval",
        question: "Allow SSH access to hq.dynacom.internal as thomas?",
        options: [
          { label: "Approve once", description: "Allow this SSH session" },
          { label: "Deny", description: "Reject this SSH request" },
        ],
      },
    ],
  };

  const bridged = bridgeApprovalUserInput(sshPrompt, serialiseApprovalUserInput, {
    environmentId: "20632764-300b-4a56-aa6d-b14be1c374cb",
    threadId: "4a6e56e1-4993-43db-ba47-9bf5982e1d72",
    threadTitle: "Fix exit 64, unblock HQ brokers",
  });
  assert.ok(bridged, "approval-style user_input should bridge into a host approval");
  assert.equal(bridged.approval.requestId, "req-ssh-1");
  assert.equal(bridged.approval.requestKind, "permission");
  assert.equal(bridged.approval.appName, "Keywarden SSH Approval");
  assert.equal(bridged.userInputResponse.questionId, "ssh_approval");
  assert.equal(bridged.userInputResponse.decisionToAnswerValue.accept, "Approve once");
  assert.equal(bridged.userInputResponse.decisionToAnswerValue.decline, "Deny");

  // Non-approval normal user_input question MUST NOT be bridged into approvals
  const normalQuestion = {
    requestId: "req-q-1",
    createdAt: "2027-01-01T11:56:00Z",
    responseCapability: "live",
    questions: [
      {
        id: "colour",
        header: "Theme",
        question: "Which colour scheme do you prefer?",
        options: [
          { label: "Dark", description: "Dark theme" },
          { label: "Light", description: "Light theme" },
        ],
      },
    ],
  };
  assert.equal(
    bridgeApprovalUserInput(normalQuestion, serialiseApprovalUserInput, {
      environmentId: "hq0",
      threadId: "t-1",
      threadTitle: "Theme setup",
    }),
    null,
  );
});

test("mo-8jalpq: InfinityPill and useInboxHostApprovals wire unfiltered threadShellsAtom, user_input bridge, expiry, and double-tap guard", () => {
  const pill = readFileSync(INFINITY_DIR + "InfinityPill.tsx", "utf8");
  const hook = readFileSync(INFINITY_DIR + "useInboxHostApprovals.tsx", "utf8");
  const shared = readFileSync("mobile/shared.json", "utf8");
  const selectApk = readFileSync("mobile/scripts/select-apk.sh", "utf8");

  assert.match(pill, /useInboxHostApprovals\(\{\s*enabled:\s*isInboxPill,/);
  assert.match(pill, /id:\s*hostApprovalRowId\(entry\.approval\.requestId\)/);
  assert.match(pill, /<InboxHostApprovalCard\s+entry=\{entry\}\s*\/>/);
  assert.match(
    pill,
    /selected\?\.threadRef\s*\?\s*\{\s*env:\s*selected\.threadRef\.environmentId,\s*bare:\s*selected\.threadRef\.threadId\s*\}/,
  );

  // Unfiltered threadShellsAtom + connectedEnvironmentIdsAtom (never liveNavigationThreadShellsAtom)
  assert.match(hook, /environmentThreadShells\.threadShellsAtom/);
  assert.doesNotMatch(hook, /liveNavigationThreadShellsAtom/);
  assert.match(hook, /connectedEnvironmentIdsAtom/);
  assert.match(hook, /environmentThreadDetails\.pendingRequestsAtom\(ref\)/);
  assert.match(hook, /serialiseApprovalUserInput/);
  assert.match(hook, /threadEnvironment\.respondToApproval/);
  assert.match(hook, /threadEnvironment\.respondToUserInput/);
  assert.match(hook, /useEnvironmentScope\(entry\.thread\.environmentId,\s*AuthOrchestrationOperateScope\)/);
  assert.match(hook, /resolveProjectNameForAttention/);
  // Double-tap guard: ref + submitted state kept true until request clears or fails
  assert.match(hook, /submittingRef/);
  assert.match(hook, /if \(!canRespond \|\| submittingRef\.current \|\| submitted\) return;/);

  // Shared Desktop host-approvals module is wired into mobile overlay and APK selector
  assert.match(shared, /src\/host-approvals\.mjs/);
  assert.match(selectApk, /src\/host-approvals\.mjs/);
});
