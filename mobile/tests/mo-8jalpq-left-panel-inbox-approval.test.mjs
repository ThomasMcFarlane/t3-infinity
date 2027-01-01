import assert from "node:assert/strict";
import test from "node:test";
import { buildThreadAttentionMap } from "../overlay/apps/mobile/src/features/infinity/rowAttention.ts";
import {
  attentionStatus,
  buildSidebarAttentionMap,
  buildSidebarRowAttentionMap,
} from "../overlay/apps/mobile/src/features/infinity/sidebar.ts";
import {
  bridgeApprovalUserInput,
  summarizeHostPendingRequests,
} from "../overlay/apps/mobile/src/features/infinity/hostApprovals.ts";
import { serialiseApprovalUserInput } from "../../src/host-approvals.mjs";
import {
  extractThreadIdFromLink,
  hasConflictingQuestionEnvs,
  isApprovalQuestion,
  isQuestionExpired,
  isReadyForTestQuestion,
  parseThreadRef,
} from "../../src/momento-api-client.mjs";
import { parseT3ThreadHref } from "../../src/t3-composer-bridge.mjs";

const deps = {
  extractThreadIdFromLink,
  hasConflictingQuestionEnvs,
  isApprovalQuestion,
  isReadyForTestQuestion,
  isQuestionExpired,
  parseThreadRef,
  parseT3ThreadHref,
};

function makeThread(environmentId, id, overrides = {}) {
  return {
    environmentId,
    id,
    title: id,
    projectId: "proj-default",
    archivedAt: null,
    deletedAt: null,
    settledAt: null,
    settledOverride: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    lineage: { parentThreadId: null, relationshipToParent: null },
    delegatedFrom: null,
    createdAt: "2027-01-01T00:00:00.000Z",
    updatedAt: "2027-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function makeMap(threads) {
  return new Map(threads.map((t) => [`${t.environmentId}:${t.id}`, t]));
}

test("mo-8jalpq: live host approvals roll up onto Inbox row in both buildSidebarAttentionMap and buildSidebarRowAttentionMap", () => {
  const now = Date.parse("2027-01-01T12:00:00.000Z");
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const orchestrator = makeThread("env-a", "orch-1", {
    title: "Project Orchestrator",
    hasPendingApprovals: true,
  });
  const scratch = makeThread("env-b", "scratch-1", {
    title: "Scratch Task",
    projectId: "proj-scratch",
  });
  const threads = [inbox, orchestrator, scratch];
  const allThreads = makeMap(threads);

  // Momento has 1 input question + 1 ready_for_test sign-off (Green + Blue on Inbox).
  const momentoMap = buildThreadAttentionMap(
    [
      {
        id: "q-input",
        status: "open",
        thread_key: "env-a:orch-1",
        prompts: [{ id: "p1", prompt: "Choose option", options: [{ id: "a", label: "A" }] }],
      },
      {
        id: "q-rft",
        status: "open",
        kind: "sign_off",
        thread_key: "env-b:scratch-1",
        prompts: [{ id: "s1", prompt: "Verify fix" }],
      },
    ],
    threads,
    deps,
    now,
  );

  const connected = new Set(["env-a", "env-b"]);
  const rowAttentionMap = buildSidebarRowAttentionMap(allThreads, momentoMap, {
    connectedEnvironmentIds: connected,
  });
  const sidebarAttention = buildSidebarAttentionMap(allThreads, momentoMap, {
    connectedEnvironmentIds: connected,
  });

  // Inbox row gets yellow Approval stacked cleanly alongside Momento Green + Blue.
  const inboxRow = rowAttentionMap.get("env-a:inbox-1");
  assert.ok(inboxRow, "Inbox row must have an attention summary");
  assert.equal(inboxRow.totalApproval, 1, "Inbox row must include rolled-up host approval");
  assert.equal(inboxRow.totalInput, 1, "Inbox row must preserve Momento input count");
  assert.equal(inboxRow.totalReadyForTest, 1, "Inbox row must preserve Momento ready-for-test count");
  assert.equal(inboxRow.kind, "multi", "Inbox row kind must be multi when stacked");
  assert.equal(inboxRow.rank, 1, "Approval must elevate Inbox row rank to 1");

  const inboxAttn = sidebarAttention.get("env-a:inbox-1");
  assert.equal(inboxAttn?.approval, true, "Inbox sidebar attention must set approval=true");
  assert.equal(inboxAttn?.input, true, "Inbox sidebar attention must preserve input=true");
  assert.equal(inboxAttn?.readyForTest, true, "Inbox sidebar attention must preserve readyForTest=true");
  assert.equal(attentionStatus(inboxAttn), "approval", "Inbox attentionStatus must be approval");

  // Orchestrator row also keeps its own yellow Approval stacked with Momento input.
  const orchRow = rowAttentionMap.get("env-a:orch-1");
  assert.equal(orchRow?.totalApproval, 1);
  assert.equal(orchRow?.totalInput, 1);
  assert.equal(orchRow?.kind, "both");
});

test("mo-8jalpq: pendingSubagentRequest approval and delegated child approvals roll up to parent and Inbox", () => {
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const parent = makeThread("env-a", "parent-1", { title: "Main Parent" });
  const subagent = makeThread("env-a", "sub-1", {
    title: "Subagent Worker",
    pendingSubagentRequest: "approval",
    lineage: { parentThreadId: "parent-1", relationshipToParent: "subagent" },
  });
  const remoteParent = makeThread("env-a", "remote-parent", { title: "Remote Parent" });
  const delegated = makeThread("env-b", "del-1", {
    title: "Delegated Worker",
    hasPendingApprovals: true,
    delegatedFrom: { environmentId: "env-a", threadId: "remote-parent" },
  });
  const allThreads = makeMap([inbox, parent, subagent, remoteParent, delegated]);
  const emptyMomento = new Map();
  const connected = new Set(["env-a", "env-b"]);

  const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
  });
  const attnMap = buildSidebarAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
  });

  assert.equal(rowMap.get("env-a:inbox-1")?.totalApproval, 2);
  assert.equal(rowMap.get("env-a:inbox-1")?.fromChild, true);
  assert.equal(attentionStatus(attnMap.get("env-a:inbox-1")), "approval");

  assert.equal(rowMap.get("env-a:parent-1")?.totalApproval, 1);
  assert.equal(rowMap.get("env-a:parent-1")?.fromChild, true);
  assert.equal(attentionStatus(attnMap.get("env-a:parent-1")), "approval");

  assert.equal(rowMap.get("env-a:remote-parent")?.totalApproval, 1);
  assert.equal(rowMap.get("env-a:remote-parent")?.fromChild, true);
  assert.equal(attentionStatus(attnMap.get("env-a:remote-parent")), "approval");
});

test("mo-8jalpq: archived, settled, deleted, and disconnected threads do NOT light up Inbox", () => {
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const archived = makeThread("env-a", "archived-1", {
    archivedAt: "2027-01-01T01:00:00.000Z",
    hasPendingApprovals: true,
  });
  const deleted = makeThread("env-a", "deleted-1", {
    deletedAt: "2027-01-01T01:00:00.000Z",
    hasPendingApprovals: true,
  });
  const settled = makeThread("env-a", "settled-1", {
    settledAt: "2027-01-01T01:00:00.000Z",
    settledOverride: "settled",
    hasPendingApprovals: true,
  });
  const disconnected = makeThread("env-offline", "offline-1", {
    hasPendingApprovals: true,
  });
  const allThreads = makeMap([inbox, archived, deleted, settled, disconnected]);
  const emptyMomento = new Map();
  const connected = new Set(["env-a"]);

  const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
  });
  const attnMap = buildSidebarAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
  });

  assert.equal(rowMap.has("env-a:inbox-1"), false, "Inbox row must stay clear for non-live threads");
  assert.equal(attnMap.has("env-a:inbox-1"), false, "Inbox attention must stay clear for non-live threads");
});

test("mo-8jalpq: clearing a host approval immediately clears Inbox yellow approval badge and status", () => {
  const now = Date.parse("2027-01-01T12:00:00.000Z");
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const workerPending = makeThread("env-a", "worker-1", {
    title: "Worker",
    hasPendingApprovals: true,
  });
  const workerCleared = makeThread("env-a", "worker-1", {
    title: "Worker",
    hasPendingApprovals: false,
  });
  const momentoMap = buildThreadAttentionMap(
    [
      {
        id: "q-input",
        status: "open",
        thread_key: "env-a:worker-1",
        prompts: [{ id: "p1", prompt: "Choose", options: [{ id: "a", label: "A" }] }],
      },
    ],
    [inbox, workerPending],
    deps,
    now,
  );
  const connected = new Set(["env-a"]);

  // Before clearing: Approval + Input.
  const beforeMap = makeMap([inbox, workerPending]);
  const beforeRow = buildSidebarRowAttentionMap(beforeMap, momentoMap, {
    connectedEnvironmentIds: connected,
  });
  const beforeAttn = buildSidebarAttentionMap(beforeMap, momentoMap, {
    connectedEnvironmentIds: connected,
  });
  assert.equal(beforeRow.get("env-a:inbox-1")?.totalApproval, 1);
  assert.equal(attentionStatus(beforeAttn.get("env-a:inbox-1")), "approval");

  // After clearing: only Momento Input remains.
  const afterMap = makeMap([inbox, workerCleared]);
  const afterRow = buildSidebarRowAttentionMap(afterMap, momentoMap, {
    connectedEnvironmentIds: connected,
  });
  const afterAttn = buildSidebarAttentionMap(afterMap, momentoMap, {
    connectedEnvironmentIds: connected,
  });
  assert.equal(afterRow.get("env-a:inbox-1")?.totalApproval, 0, "Approval badge must clear immediately");
  assert.equal(afterRow.get("env-a:inbox-1")?.totalInput, 1, "Momento input badge must remain");
  assert.equal(afterRow.get("env-a:inbox-1")?.kind, "input");
  assert.equal(attentionStatus(afterAttn.get("env-a:inbox-1")), "input");
});

test("mo-8jalpq: native host approval rolled up onto Inbox clears completely when no Momento items exist", () => {
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const workerCleared = makeThread("env-a", "worker-1", {
    title: "Worker",
    hasPendingApprovals: false,
  });
  const allThreads = makeMap([inbox, workerCleared]);
  const emptyMomento = new Map();

  const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento);
  const attnMap = buildSidebarAttentionMap(allThreads, emptyMomento);
  assert.equal(rowMap.has("env-a:inbox-1"), false);
  assert.equal(attnMap.has("env-a:inbox-1"), false);
});

test("mo-8jalpq R2: bridged approval-style user_input (SSH / secret_request / resource raise) lights up yellow Approval on source and Inbox without false blue Input", () => {
  const now = Date.parse("2027-01-01T12:00:00.000Z");
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const worker = makeThread("env-a", "worker-ssh", {
    title: "Infra Worker",
    hasPendingApprovals: false,
    hasPendingUserInput: true,
  });
  const allThreads = makeMap([inbox, worker]);
  const emptyMomento = new Map();
  const connected = new Set(["env-a"]);

  const sshUserInput = {
    requestId: "req-ssh-1",
    createdAt: "2027-01-01T11:59:00.000Z",
    responseCapability: "live",
    questions: [
      {
        id: "ssh_approval",
        header: "Keywarden SSH Approval",
        question: "Allow SSH access to node-1.example.test as alice?",
        options: [
          { label: "Approve once", description: "Allow this SSH session" },
          { label: "Deny", description: "Reject this SSH request" },
        ],
      },
    ],
  };

  const bridged = bridgeApprovalUserInput(sshUserInput, serialiseApprovalUserInput, {
    environmentId: "env-a",
    threadId: "worker-ssh",
    threadTitle: "Infra Worker",
  });
  assert.ok(bridged, "SSH approval user_input must bridge into an approval");

  const hostPendingRequests = summarizeHostPendingRequests(
    {
      loadedThreadKeys: new Set(["env-a:worker-ssh"]),
      approvals: [
        {
          thread: { environmentId: "env-a", threadId: "worker-ssh" },
          approval: bridged.approval,
          expiresAtMs: bridged.expiresAtMs,
        },
      ],
      userInputs: [],
    },
    now,
  );

  const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });
  const attnMap = buildSidebarAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });

  // Inbox gets yellow Approval badge + approval status, NOT blue Input.
  assert.equal(rowMap.get("env-a:inbox-1")?.totalApproval, 1);
  assert.equal(rowMap.get("env-a:inbox-1")?.totalInput, 0);
  assert.equal(rowMap.get("env-a:inbox-1")?.kind, "approval");
  assert.equal(rowMap.get("env-a:inbox-1")?.fromChild, true);
  assert.equal(attnMap.get("env-a:inbox-1")?.approval, true);
  assert.equal(attnMap.get("env-a:inbox-1")?.input, false);
  assert.equal(attentionStatus(attnMap.get("env-a:inbox-1")), "approval");

  // Source worker also gets yellow Approval badge + approval status.
  assert.equal(rowMap.get("env-a:worker-ssh")?.totalApproval, 1);
  assert.equal(rowMap.get("env-a:worker-ssh")?.totalInput, 0);
  assert.equal(rowMap.get("env-a:worker-ssh")?.fromChild, false);
  assert.equal(attentionStatus(attnMap.get("env-a:worker-ssh")), "approval");
});

test("mo-8jalpq R2: ordinary native user_input question adds blue Input badge and input status on source and Inbox", () => {
  const now = Date.parse("2027-01-01T12:00:00.000Z");
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const worker = makeThread("env-a", "worker-q", {
    title: "Feature Worker",
    hasPendingApprovals: false,
    hasPendingUserInput: true,
  });
  const allThreads = makeMap([inbox, worker]);
  const emptyMomento = new Map();
  const connected = new Set(["env-a"]);

  const hostPendingRequests = summarizeHostPendingRequests(
    {
      loadedThreadKeys: new Set(["env-a:worker-q"]),
      approvals: [],
      userInputs: [
        {
          thread: { environmentId: "env-a", threadId: "worker-q" },
          requestId: "req-q-1",
          expiresAtMs: now + 60_000,
        },
      ],
    },
    now,
  );

  const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });
  const attnMap = buildSidebarAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });

  assert.equal(rowMap.get("env-a:inbox-1")?.totalInput, 1);
  assert.equal(rowMap.get("env-a:inbox-1")?.totalApproval, 0);
  assert.equal(rowMap.get("env-a:inbox-1")?.kind, "input");
  assert.equal(attentionStatus(attnMap.get("env-a:inbox-1")), "input");

  assert.equal(rowMap.get("env-a:worker-q")?.totalInput, 1);
  assert.equal(rowMap.get("env-a:worker-q")?.kind, "input");
  assert.equal(attentionStatus(attnMap.get("env-a:worker-q")), "input");
});

test("mo-8jalpq R2: expired host approvals and user inputs clear from both badge and status", () => {
  const now = Date.parse("2027-01-01T12:00:00.000Z");
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const worker = makeThread("env-a", "worker-exp", {
    title: "Expired Worker",
    hasPendingApprovals: true,
    hasPendingUserInput: true,
  });
  const allThreads = makeMap([inbox, worker]);
  const emptyMomento = new Map();
  const connected = new Set(["env-a"]);

  const hostPendingRequests = summarizeHostPendingRequests(
    {
      loadedThreadKeys: new Set(["env-a:worker-exp"]),
      approvals: [
        {
          thread: { environmentId: "env-a", threadId: "worker-exp" },
          approval: { requestId: "req-exp-1", requestKind: "permission" },
          expiresAtMs: now - 1000,
        },
      ],
      userInputs: [
        {
          thread: { environmentId: "env-a", threadId: "worker-exp" },
          requestId: "req-exp-2",
          expiresAtMs: now - 500,
        },
      ],
    },
    now,
  );

  const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });
  const attnMap = buildSidebarAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });

  assert.equal(rowMap.has("env-a:inbox-1"), false);
  assert.equal(rowMap.has("env-a:worker-exp"), false);
  assert.equal(attnMap.has("env-a:inbox-1"), false);
  assert.equal(attnMap.has("env-a:worker-exp"), false);
});

test("mo-8jalpq R2: settled, deleted, and disconnected threads delegatedFrom or subagent of Inbox do NOT set Inbox status or badge", () => {
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const settledDelegated = makeThread("env-a", "settled-del", {
    settledAt: "2027-01-01T01:00:00.000Z",
    settledOverride: "settled",
    hasPendingApprovals: true,
    delegatedFrom: { environmentId: "env-a", threadId: "inbox-1" },
  });
  const deletedSubagent = makeThread("env-a", "deleted-sub", {
    deletedAt: "2027-01-01T01:00:00.000Z",
    hasPendingApprovals: true,
    lineage: { parentThreadId: "inbox-1", relationshipToParent: "subagent" },
  });
  const disconnectedDelegated = makeThread("env-offline", "offline-del", {
    hasPendingApprovals: true,
    delegatedFrom: { environmentId: "env-a", threadId: "inbox-1" },
  });
  const allThreads = makeMap([inbox, settledDelegated, deletedSubagent, disconnectedDelegated]);
  const emptyMomento = new Map();
  const connected = new Set(["env-a"]);

  const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
  });
  const attnMap = buildSidebarAttentionMap(allThreads, emptyMomento, {
    connectedEnvironmentIds: connected,
  });

  assert.equal(rowMap.has("env-a:inbox-1"), false, "Inbox row badge must stay clear");
  assert.equal(attnMap.has("env-a:inbox-1"), false, "Inbox attentionStatus must stay clear");
  assert.equal(attentionStatus(attnMap.get("env-a:inbox-1")), undefined);
});

test("mo-8jalpq R2: multiple host approvals sum cleanly with Momento approvals without double-counting Inbox ancestors", () => {
  const now = Date.parse("2027-01-01T12:00:00.000Z");
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const workerA = makeThread("env-a", "worker-a", {
    title: "Worker A",
    hasPendingApprovals: true,
    delegatedFrom: { environmentId: "env-a", threadId: "inbox-1" },
  });
  const workerB = makeThread("env-b", "worker-b", {
    title: "Worker B",
    hasPendingApprovals: true,
  });
  const threads = [inbox, workerA, workerB];
  const allThreads = makeMap(threads);
  const connected = new Set(["env-a", "env-b"]);

  const momentoMap = buildThreadAttentionMap(
    [
      {
        id: "moq-ap-1",
        status: "open",
        kind: "approval",
        thread_key: "env-a:worker-a",
        approval: { action: "ssh_lease" },
      },
    ],
    threads,
    deps,
    now,
  );

  const hostPendingRequests = summarizeHostPendingRequests(
    {
      loadedThreadKeys: new Set(["env-a:worker-a", "env-b:worker-b"]),
      approvals: [
        {
          thread: { environmentId: "env-a", threadId: "worker-a" },
          approval: { requestId: "req-a-1", requestKind: "permission" },
        },
        {
          thread: { environmentId: "env-a", threadId: "worker-a" },
          approval: { requestId: "req-a-2", requestKind: "permission" },
        },
        {
          thread: { environmentId: "env-b", threadId: "worker-b" },
          approval: { requestId: "req-b-1", requestKind: "permission" },
        },
      ],
      userInputs: [],
    },
    now,
  );

  const rowMap = buildSidebarRowAttentionMap(allThreads, momentoMap, {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });

  // 1 Momento approval + 2 host approvals on worker-a + 1 host approval on worker-b = 4 total on Inbox (no double-count!).
  assert.equal(rowMap.get("env-a:inbox-1")?.totalApproval, 4);
  // worker-a has 1 Momento approval + 2 host approvals = 3.
  assert.equal(rowMap.get("env-a:worker-a")?.totalApproval, 3);
  assert.equal(rowMap.get("env-a:worker-a")?.approvalCount, 3);
  // worker-b has 1 host approval.
  assert.equal(rowMap.get("env-b:worker-b")?.totalApproval, 1);
});

test("mo-8jalpq R3: parent pendingSubagentRequest copied from subagent is NOT double-counted, never adds false Input, and respects expiry & settlement", () => {
  const now = Date.parse("2027-01-01T12:00:00.000Z");
  const sub = { parentThreadId: "parent-1", relationshipToParent: "subagent" };
  const connected = new Set(["env-a"]);
  const emptyMomento = new Map();

  // 1. Bridged SSH user_input on subagent; idle parent carries upstream pendingSubagentRequest="user_input".
  {
    const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
    const parent = makeThread("env-a", "parent-1", { pendingSubagentRequest: "user_input" });
    const child = makeThread("env-a", "child-1", { hasPendingUserInput: true, lineage: sub });
    const allThreads = makeMap([inbox, parent, child]);
    const hostPendingRequests = summarizeHostPendingRequests(
      {
        loadedThreadKeys: new Set(["env-a:child-1"]),
        approvals: [
          {
            thread: { environmentId: "env-a", threadId: "child-1" },
            approval: { requestId: "req-ssh", requestKind: "permission" },
            expiresAtMs: now + 60_000,
          },
        ],
        userInputs: [],
      },
      now,
    );
    const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
      connectedEnvironmentIds: connected,
      hostPendingRequests,
    });
    const attnMap = buildSidebarAttentionMap(allThreads, emptyMomento, {
      connectedEnvironmentIds: connected,
      hostPendingRequests,
    });
    for (const k of ["env-a:inbox-1", "env-a:parent-1", "env-a:child-1"]) {
      assert.equal(rowMap.get(k)?.totalApproval, 1, `${k} must have 1 approval`);
      assert.equal(rowMap.get(k)?.totalInput, 0, `${k} must NOT get false blue Input`);
      assert.equal(attentionStatus(attnMap.get(k)), "approval", `${k} status must be approval`);
    }
  }

  // 2. Expired subagent approval; parent still carries pendingSubagentRequest="approval".
  {
    const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
    const parent = makeThread("env-a", "parent-1", { pendingSubagentRequest: "approval" });
    const child = makeThread("env-a", "child-1", { hasPendingApprovals: true, lineage: sub });
    const allThreads = makeMap([inbox, parent, child]);
    const hostPendingRequests = summarizeHostPendingRequests(
      {
        loadedThreadKeys: new Set(["env-a:child-1"]),
        approvals: [
          {
            thread: { environmentId: "env-a", threadId: "child-1" },
            approval: { requestId: "req-exp", requestKind: "permission" },
            expiresAtMs: now - 1,
          },
        ],
        userInputs: [],
      },
      now,
    );
    const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
      connectedEnvironmentIds: connected,
      hostPendingRequests,
    });
    const attnMap = buildSidebarAttentionMap(allThreads, emptyMomento, {
      connectedEnvironmentIds: connected,
      hostPendingRequests,
    });
    for (const k of ["env-a:inbox-1", "env-a:parent-1", "env-a:child-1"]) {
      assert.equal(rowMap.has(k), false, `${k} must clear on expiry`);
      assert.equal(attnMap.has(k), false, `${k} attention must clear on expiry`);
    }
  }

  // 3. Settled subagent; parent still carries pendingSubagentRequest="approval".
  {
    const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
    const parent = makeThread("env-a", "parent-1", { pendingSubagentRequest: "approval" });
    const child = makeThread("env-a", "child-1", {
      hasPendingApprovals: true,
      settledOverride: "settled",
      lineage: sub,
    });
    const allThreads = makeMap([inbox, parent, child]);
    const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
      connectedEnvironmentIds: connected,
    });
    const attnMap = buildSidebarAttentionMap(allThreads, emptyMomento, {
      connectedEnvironmentIds: connected,
    });
    for (const k of ["env-a:inbox-1", "env-a:parent-1", "env-a:child-1"]) {
      assert.equal(rowMap.has(k), false, `${k} must stay clear for settled subagent`);
      assert.equal(attnMap.has(k), false, `${k} attention must stay clear for settled subagent`);
    }
  }

  // 4. Normal approval 1 level deep; parent carries derived pendingSubagentRequest="approval".
  {
    const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
    const parent = makeThread("env-a", "parent-1", { pendingSubagentRequest: "approval" });
    const child = makeThread("env-a", "child-1", { hasPendingApprovals: true, lineage: sub });
    const allThreads = makeMap([inbox, parent, child]);
    const hostPendingRequests = summarizeHostPendingRequests(
      {
        loadedThreadKeys: new Set(["env-a:child-1"]),
        approvals: [
          {
            thread: { environmentId: "env-a", threadId: "child-1" },
            approval: { requestId: "req-1", requestKind: "permission" },
          },
        ],
        userInputs: [],
      },
      now,
    );
    const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
      connectedEnvironmentIds: connected,
      hostPendingRequests,
    });
    assert.equal(rowMap.get("env-a:inbox-1")?.totalApproval, 1);
    assert.equal(rowMap.get("env-a:parent-1")?.totalApproval, 1);
    assert.equal(rowMap.get("env-a:child-1")?.totalApproval, 1);
  }

  // 5. Normal approval 2 levels deep; mid & parent both carry pendingSubagentRequest="approval".
  {
    const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
    const parent = makeThread("env-a", "parent-1", { pendingSubagentRequest: "approval" });
    const mid = makeThread("env-a", "mid-1", {
      pendingSubagentRequest: "approval",
      lineage: sub,
    });
    const child = makeThread("env-a", "child-1", {
      hasPendingApprovals: true,
      lineage: { parentThreadId: "mid-1", relationshipToParent: "subagent" },
    });
    const allThreads = makeMap([inbox, parent, mid, child]);
    const hostPendingRequests = summarizeHostPendingRequests(
      {
        loadedThreadKeys: new Set(["env-a:child-1"]),
        approvals: [
          {
            thread: { environmentId: "env-a", threadId: "child-1" },
            approval: { requestId: "req-2", requestKind: "permission" },
          },
        ],
        userInputs: [],
      },
      now,
    );
    const rowMap = buildSidebarRowAttentionMap(allThreads, emptyMomento, {
      connectedEnvironmentIds: connected,
      hostPendingRequests,
    });
    assert.equal(rowMap.get("env-a:inbox-1")?.totalApproval, 1);
    assert.equal(rowMap.get("env-a:parent-1")?.totalApproval, 1);
    assert.equal(rowMap.get("env-a:mid-1")?.totalApproval, 1);
    assert.equal(rowMap.get("env-a:child-1")?.totalApproval, 1);
  }
});

test("mo-8jalpq R3: side chat approvals roll up to parent and Inbox without double counting", () => {
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const parent = makeThread("env-a", "parent-1", { pendingSubagentRequest: "approval" });
  const sideChat = makeThread("env-a", "side-1", {
    hasPendingApprovals: true,
    lineage: { parentThreadId: "parent-1", relationshipToParent: null, sideChat: true },
  });
  const allThreads = makeMap([inbox, parent, sideChat]);
  const connected = new Set(["env-a"]);

  const rowMap = buildSidebarRowAttentionMap(allThreads, new Map(), {
    connectedEnvironmentIds: connected,
  });
  const attnMap = buildSidebarAttentionMap(allThreads, new Map(), {
    connectedEnvironmentIds: connected,
  });

  assert.equal(rowMap.get("env-a:parent-1")?.totalApproval, 1);
  assert.equal(rowMap.get("env-a:inbox-1")?.totalApproval, 1);
  assert.equal(attentionStatus(attnMap.get("env-a:parent-1")), "approval");
  assert.equal(attentionStatus(attnMap.get("env-a:inbox-1")), "approval");
});

test("mo-8jalpq R3: needsUserAction background wait preserves Input badge and status even after detail loads empty", () => {
  const now = Date.parse("2027-01-01T12:00:00.000Z");
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const worker = makeThread("env-a", "worker-wait", {
    hasPendingUserInput: true,
    source: {
      pendingBackgroundTasks: [{ id: "bg-1", needsUserAction: true }],
    },
  });
  const allThreads = makeMap([inbox, worker]);
  const connected = new Set(["env-a"]);

  const hostPendingRequests = summarizeHostPendingRequests(
    {
      loadedThreadKeys: new Set(["env-a:worker-wait"]),
      approvals: [],
      userInputs: [],
    },
    now,
  );

  const rowMap = buildSidebarRowAttentionMap(allThreads, new Map(), {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });
  const attnMap = buildSidebarAttentionMap(allThreads, new Map(), {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });

  assert.equal(rowMap.get("env-a:worker-wait")?.totalInput, 1);
  assert.equal(rowMap.get("env-a:inbox-1")?.totalInput, 1);
  assert.equal(attentionStatus(attnMap.get("env-a:worker-wait")), "input");
  assert.equal(attentionStatus(attnMap.get("env-a:inbox-1")), "input");
});

test("mo-8jalpq R3: stale cached/synchronizing empty detail does NOT hide a pending shell approval", () => {
  const now = Date.parse("2027-01-01T12:00:00.000Z");
  const inbox = makeThread("env-a", "inbox-1", { title: "Inbox" });
  const worker = makeThread("env-a", "worker-sync", {
    hasPendingApprovals: true,
  });
  const allThreads = makeMap([inbox, worker]);
  const connected = new Set(["env-a"]);

  // Detail is cached/synchronizing and empty -> NOT in loadedThreadKeys.
  const hostPendingRequests = summarizeHostPendingRequests(
    {
      loadedThreadKeys: new Set(),
      approvals: [],
      userInputs: [],
    },
    now,
  );

  const rowMap = buildSidebarRowAttentionMap(allThreads, new Map(), {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });
  const attnMap = buildSidebarAttentionMap(allThreads, new Map(), {
    connectedEnvironmentIds: connected,
    hostPendingRequests,
  });

  assert.equal(rowMap.get("env-a:worker-sync")?.totalApproval, 1);
  assert.equal(rowMap.get("env-a:inbox-1")?.totalApproval, 1);
  assert.equal(attentionStatus(attnMap.get("env-a:worker-sync")), "approval");
  assert.equal(attentionStatus(attnMap.get("env-a:inbox-1")), "approval");
});
