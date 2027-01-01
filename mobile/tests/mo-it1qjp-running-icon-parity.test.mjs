import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isThreadShellActive,
  resolvePillRunningState,
  resolveThreadBackgroundStatus,
} from "../../src/thread-running-state.mjs";
import { buildSidebarBackgroundStatusMap } from "../overlay/apps/mobile/src/features/infinity/sidebar.ts";

function makeThread(overrides = {}) {
  return {
    environmentId: "hq0",
    id: "t-1",
    projectId: "proj-1",
    title: "Thread",
    createdAt: "2027-01-01T00:00:00Z",
    updatedAt: "2027-01-01T00:00:00Z",
    archivedAt: null,
    settledOverride: null,
    runtime: null,
    pendingBackgroundTasks: [],
    runningSubagentCount: 0,
    ...overrides,
  };
}

test("mo-it1qjp: mobile sidebar derives identical running status to desktop", () => {
  const fg = makeThread({
    id: "fg",
    runtime: { status: "running", activeRunId: "run-1" },
  });
  const bgPaused = makeThread({
    id: "bg-paused",
    runtime: { status: "waiting" },
    blockedOnThreadWait: true,
    pendingBackgroundTasks: [{ taskId: "bg-1", kind: "command", description: "Build APK" }],
  });
  const parentCount = makeThread({
    id: "parent-count",
    runtime: { status: "completed" },
    runningSubagentCount: 1,
  });
  const parentRollup = makeThread({
    id: "parent-rollup",
    runtime: { status: "completed" },
  });
  const activeChild = makeThread({
    id: "child-active",
    runtime: { status: "running" },
    lineage: { parentThreadId: "parent-rollup", relationshipToParent: "subagent" },
  });
  const idle = makeThread({
    id: "idle",
    runtime: { status: "completed" },
  });
  const settledParent = makeThread({
    id: "parent-settled",
    settledOverride: "settled",
    runtime: { status: "completed" },
  });
  const childOfSettled = makeThread({
    id: "child-of-settled",
    runtime: { status: "running" },
    lineage: { parentThreadId: "parent-settled", relationshipToParent: "subagent" },
  });

  const allThreads = new Map([
    ["hq0:fg", fg],
    ["hq0:bg-paused", bgPaused],
    ["hq0:parent-count", parentCount],
    ["hq0:parent-rollup", parentRollup],
    ["hq0:child-active", activeChild],
    ["hq0:idle", idle],
    ["hq0:parent-settled", settledParent],
    ["hq0:child-of-settled", childOfSettled],
  ]);

  const map = buildSidebarBackgroundStatusMap(allThreads, { resolveThreadBackgroundStatus });

  assert.equal(map.get("hq0:fg"), "working");
  assert.equal(resolveThreadBackgroundStatus(fg), "working");
  assert.equal(isThreadShellActive(fg), true);

  assert.equal(map.get("hq0:bg-paused"), "working");
  assert.equal(resolveThreadBackgroundStatus(bgPaused), "working");
  assert.equal(isThreadShellActive(bgPaused), true);

  assert.equal(map.get("hq0:parent-count"), "working");
  assert.equal(resolveThreadBackgroundStatus(parentCount), "working");
  assert.equal(isThreadShellActive(parentCount), true);

  assert.equal(map.get("hq0:parent-rollup"), "working");
  assert.equal(map.get("hq0:child-active"), "working");

  assert.equal(map.get("hq0:idle"), undefined);
  assert.equal(resolveThreadBackgroundStatus(idle), null);
  assert.equal(isThreadShellActive(idle), false);

  assert.equal(map.get("hq0:parent-settled"), undefined);
  assert.equal(map.get("hq0:child-of-settled"), "working");
});

test("mo-it1qjp: InfinityPill and patch 21 wire shared running/background state identically to desktop", () => {
  const pill = readFileSync(
    "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx",
    "utf8",
  );
  const patch = readFileSync(
    "mobile/patches/21-running-icon-parity.patch",
    "utf8",
  );

  assert.match(pill, /resolvePillRunningState\(/);
  assert.match(pill, /pendingBackgroundTasks\?:/);
  assert.match(pill, /runningSubagentCount\?:/);
  assert.match(pill, /childSubagentShells/);
  assert.match(pill, /running=\{isCurrentThreadActive\}/);

  assert.match(patch, /backgroundStatus=\{sidebar\.backgroundStatusMap\.get\(keyOf\(thread\)\) \?\? null\}/);
  assert.match(patch, /pendingBackgroundTasks=\{props\.selectedThread\.pendingBackgroundTasks\}/);
  assert.match(patch, /runningSubagentCount=\{props\.selectedThread\.runningSubagentCount\}/);
  assert.match(patch, /blockedOnThreadWait=\{props\.selectedThread\.blockedOnThreadWait \?\? null\}/);
  assert.match(patch, /remoteWorking=\{props\.selectedThread\.remoteWorking \?\? null\}/);

  // Confirm resolvePillRunningState treats paused/background and child-delegate threads as active
  assert.equal(
    resolvePillRunningState({
      isThreadRunning: false,
      context: {
        environmentId: "hq0",
        threadId: "parent",
        pendingBackgroundTasks: [{ taskId: "bg-1", kind: "command", description: "Test suite" }],
      },
    }).isCurrentThreadActive,
    true,
  );
  assert.equal(
    resolvePillRunningState({
      isThreadRunning: false,
      context: {
        environmentId: "hq0",
        threadId: "parent",
        runningSubagentCount: 1,
      },
    }).isCurrentThreadActive,
    true,
  );
  assert.equal(
    resolvePillRunningState({
      isThreadRunning: false,
      context: {
        environmentId: "hq0",
        threadId: "idle",
      },
    }).isCurrentThreadActive,
    false,
  );
});
