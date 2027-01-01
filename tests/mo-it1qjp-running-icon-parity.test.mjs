import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  HOST_WORK_STATUSES,
  collectHostWork,
  hasThreadBackgroundWork,
  isThreadForegroundActive,
  isThreadShellActive,
  resolvePillRunningState,
  resolveThreadBackgroundStatus,
} from "../src/thread-running-state.mjs";
import { getThreadStatusBucket } from "../src/sidebar-sections.js";
import { isThreadShellActive as composerIsThreadShellActive } from "../src/composer-widget-slot.mjs";
import { collectHostWork as pillCollectHostWork } from "../src/native-bottom-pill.mjs";

test("mo-it1qjp: desktop modules reuse the single shared thread-running-state helper", () => {
  assert.equal(composerIsThreadShellActive, isThreadShellActive);
  assert.equal(pillCollectHostWork, collectHostWork);
  assert.ok(HOST_WORK_STATUSES.get("running") === "Running");
  assert.ok(HOST_WORK_STATUSES.get("waiting") === "Waiting");
});

test("mo-it1qjp: active foreground turn is detected consistently", () => {
  const runningThread = {
    environmentId: "hq0",
    id: "t-fg",
    runtime: { status: "running", activeRunId: "run-1" },
  };
  assert.equal(isThreadForegroundActive(runningThread), true);
  assert.equal(isThreadShellActive(runningThread), true);
  assert.equal(resolveThreadBackgroundStatus(runningThread), "working");
  assert.equal(getThreadStatusBucket(runningThread, "hq0:t-fg"), 2);

  const pillState = resolvePillRunningState({
    isThreadRunning: true,
    context: { environmentId: "hq0", threadId: "t-fg" },
    activeTasksCount: 0,
  });
  assert.equal(pillState.isCurrentThreadActive, true);
  assert.equal(pillState.hasRunning, true);
  assert.equal(pillState.isFleetStatic, false);
  assert.equal(pillState.mode, "thread-running");
});

test("mo-it1qjp: paused/waiting thread with active background tasks stays running/working", () => {
  const pausedWithBg = {
    environmentId: "hq0",
    id: "t-bg",
    runtime: { status: "waiting" },
    blockedOnThreadWait: true,
    pendingBackgroundTasks: [
      { taskId: "bg-cmd-1", kind: "command", description: "Running build" },
    ],
  };
  assert.equal(isThreadForegroundActive(pausedWithBg), false);
  assert.equal(hasThreadBackgroundWork(pausedWithBg), true);
  assert.equal(isThreadShellActive(pausedWithBg), true);
  assert.equal(resolveThreadBackgroundStatus(pausedWithBg), "working");
  assert.equal(getThreadStatusBucket(pausedWithBg, "hq0:t-bg"), 2);

  const pillState = resolvePillRunningState({
    isThreadRunning: false,
    context: pausedWithBg,
    activeTasksCount: 0,
  });
  assert.equal(pillState.isCurrentThreadActive, true);
  assert.equal(pillState.hasRunning, true);
  assert.equal(pillState.isFleetStatic, false);
  assert.equal(pillState.mode, "thread-running");
  assert.equal(pillState.hostWork.length, 1);
  assert.equal(pillState.hostWork[0].title, "Running build");
});

test("mo-it1qjp: parent thread with active child delegates stays running/working", () => {
  const parentWithCount = {
    environmentId: "hq0",
    id: "parent-1",
    runtime: { status: "completed" },
    runningSubagentCount: 2,
  };
  assert.equal(isThreadForegroundActive(parentWithCount), false);
  assert.equal(hasThreadBackgroundWork(parentWithCount), true);
  assert.equal(isThreadShellActive(parentWithCount), true);
  assert.equal(resolveThreadBackgroundStatus(parentWithCount), "working");
  assert.equal(getThreadStatusBucket(parentWithCount, "hq0:parent-1"), 2);

  const pillState = resolvePillRunningState({
    isThreadRunning: false,
    context: parentWithCount,
    activeTasksCount: 0,
  });
  assert.equal(pillState.isCurrentThreadActive, true);
  assert.equal(pillState.hasRunning, true);
  assert.equal(pillState.mode, "thread-running");
  assert.equal(pillState.hostWork[0].title, "2 active subagents");

  const parentWithFlag = {
    environmentId: "hq0",
    id: "parent-2",
    runtime: null,
    hasPendingChildRuns: true,
  };
  assert.equal(isThreadShellActive(parentWithFlag), true);
  assert.equal(resolveThreadBackgroundStatus(parentWithFlag), "working");
  assert.equal(getThreadStatusBucket(parentWithFlag, "hq0:parent-2"), 2);
});

test("mo-it1qjp: idle/completed thread shows no running icon", () => {
  const idleThread = {
    environmentId: "hq0",
    id: "t-idle",
    runtime: { status: "completed" },
    pendingBackgroundTasks: [],
    runningSubagentCount: 0,
  };
  assert.equal(isThreadForegroundActive(idleThread), false);
  assert.equal(hasThreadBackgroundWork(idleThread), false);
  assert.equal(isThreadShellActive(idleThread), false);
  assert.equal(resolveThreadBackgroundStatus(idleThread), null);
  assert.equal(getThreadStatusBucket(idleThread, "hq0:t-idle"), 3);

  const pillState = resolvePillRunningState({
    isThreadRunning: false,
    context: idleThread,
    activeTasksCount: 0,
  });
  assert.equal(pillState.isCurrentThreadActive, false);
  assert.equal(pillState.hasRunning, false);
  assert.equal(pillState.isFleetStatic, true);
  assert.equal(pillState.mode, "idle");
});

test("mo-it1qjp: fleet-active without current thread work stays static", () => {
  const pillState = resolvePillRunningState({
    isThreadRunning: false,
    context: { environmentId: "hq0", threadId: "t-idle" },
    activeTasksCount: 3,
    isMomentoUnavailable: false,
  });
  assert.equal(pillState.isCurrentThreadActive, false);
  assert.equal(pillState.hasRunning, true);
  assert.equal(pillState.isFleetStatic, true);
  assert.equal(pillState.mode, "fleet-active");
});

test("mo-it1qjp: mobile/shared.json exports thread-running-state.mjs", () => {
  const shared = JSON.parse(readFileSync("mobile/shared.json", "utf8"));
  assert.ok(
    shared.shared.some(
      (entry) =>
        entry.from === "src/thread-running-state.mjs" &&
        entry.to === "apps/mobile/src/features/infinity/thread-running-state.mjs",
    ),
  );
});
