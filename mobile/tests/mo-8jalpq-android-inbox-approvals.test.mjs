import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  filterExternalInboxHostApprovals,
  formatHostApprovalTitle,
  hostApprovalRowId,
  resolveHostApprovalProjectLabel,
  selectInboxApprovalThreads,
} from "../overlay/apps/mobile/src/features/infinity/hostApprovals.ts";

const INFINITY_DIR = "mobile/overlay/apps/mobile/src/features/infinity/";

test("mo-8jalpq: selectInboxApprovalThreads selects cross-env and child threads with pending approvals", () => {
  const threads = [
    {
      environmentId: "hq0",
      id: "inbox-thread-1",
      title: "Inbox",
      projectId: "proj-inbox",
      hasPendingApprovals: true,
    },
    {
      environmentId: "hq",
      id: "4a6e56e1-4993-43db-ba47-9bf5982e1d72",
      title: "Fix exit 64, unblock HQ brokers",
      projectId: "proj-hoarddb",
      hasPendingApprovals: true,
    },
    {
      environmentId: "hq",
      id: "4a6e56e1-4993-43db-ba47-9bf5982e1d72",
      title: "Fix exit 64, unblock HQ brokers (dup)",
      projectId: "proj-hoarddb",
      hasPendingApprovals: true,
    },
    {
      environmentId: "hq1",
      id: "child-thread-9",
      title: "Child worker",
      projectId: "proj-cluster",
      hasPendingApprovals: true,
    },
    {
      environmentId: "hq0",
      id: "idle-thread-2",
      title: "No approvals",
      projectId: "proj-other",
      hasPendingApprovals: false,
    },
  ];

  const selected = selectInboxApprovalThreads(threads, {
    environmentId: "hq0",
    threadId: "inbox-thread-1",
  });

  assert.deepEqual(
    selected.map((t) => `${t.environmentId}:${t.id}`),
    [
      "hq:4a6e56e1-4993-43db-ba47-9bf5982e1d72",
      "hq1:child-thread-9",
    ],
  );
});

test("mo-8jalpq: filterExternalInboxHostApprovals deduplicates by requestId and keeps own approvals", () => {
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
      projectLabel: "HoardDB",
      approval: { requestId: "req-hq-64", requestKind: "command_execution", appName: "Unlock brokers" },
    },
    {
      thread: { environmentId: "hq", threadId: "4a6e56e1-4993-43db-ba47-9bf5982e1d72" },
      title: "Fix exit 64, unblock HQ brokers",
      projectLabel: "HoardDB",
      approval: { requestId: "req-hq-64", requestKind: "command_execution", appName: "Duplicate" },
    },
    {
      thread: { environmentId: "hq1", threadId: "child-thread-9" },
      title: "Child worker",
      projectLabel: ".cluster",
      approval: { requestId: "   ", requestKind: "file_change" },
    },
    {
      thread: { environmentId: "hq1", threadId: "child-thread-9" },
      title: "Child worker",
      projectLabel: ".cluster",
      approval: { requestId: "req-child-1", requestKind: "file_change" },
    },
  ];

  const merged = filterExternalInboxHostApprovals(ownApprovals, external);
  assert.deepEqual(
    merged.map((m) => m.approval.requestId),
    ["req-hq-64", "req-child-1"],
  );
  assert.equal(hostApprovalRowId("req-hq-64"), "host:req-hq-64");
  assert.equal(formatHostApprovalTitle(merged[0].approval), "Unlock brokers");
  assert.equal(formatHostApprovalTitle(merged[1].approval), "file_change");
});

test("mo-8jalpq: resolveHostApprovalProjectLabel resolves name with workspaceRoot fallback", () => {
  const projects = [
    { environmentId: "hq", id: "proj-hoarddb", name: "DynacomSolutions/HoardDB", workspaceRoot: "/repos/HoardDB" },
    { environmentId: "hq1", id: "proj-cluster", name: "", workspaceRoot: "/repos/DynacomSolutions/.cluster" },
  ];
  assert.equal(
    resolveHostApprovalProjectLabel({ environmentId: "hq", projectId: "proj-hoarddb" }, projects),
    "DynacomSolutions/HoardDB",
  );
  assert.equal(
    resolveHostApprovalProjectLabel({ environmentId: "hq1", projectId: "proj-cluster" }, projects),
    ".cluster",
  );
  assert.equal(
    resolveHostApprovalProjectLabel({ environmentId: "hq", projectId: "missing" }, projects),
    "",
  );
});

test("mo-8jalpq: InfinityPill aggregates cross-thread host approvals only in Inbox scope", () => {
  const pill = readFileSync(INFINITY_DIR + "InfinityPill.tsx", "utf8");
  const hook = readFileSync(INFINITY_DIR + "useInboxHostApprovals.tsx", "utf8");

  assert.match(pill, /useInboxHostApprovals\(\{\s*enabled:\s*isInboxPill,/);
  assert.match(pill, /id:\s*hostApprovalRowId\(entry\.approval\.requestId\)/);
  assert.match(pill, /<InboxHostApprovalCard\s+entry=\{entry\}\s*\/>/);
  assert.match(pill, /selected\?\.threadRef\s*\?\s*\{\s*env:\s*selected\.threadRef\.environmentId,\s*bare:\s*selected\.threadRef\.threadId\s*\}/);

  assert.match(hook, /environmentThreadShells\.liveNavigationThreadShellsAtom/);
  assert.match(hook, /environmentThreadDetails\.pendingRequestsAtom\(ref\)/);
  assert.match(hook, /threadEnvironment\.respondToApproval/);
  assert.match(hook, /useEnvironmentScope\(entry\.thread\.environmentId,\s*AuthOrchestrationOperateScope\)/);
});
