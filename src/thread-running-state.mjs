/**
 * Shared thread running / active-in-background / paused-waiting derivation.
 *
 * Single source of truth imported by BOTH Desktop/Web (`src/native-bottom-pill.mjs`,
 * `src/composer-widget-slot.mjs`, `src/sidebar-sections.js`) and Mobile (Android/iOS
 * via `mobile/shared.json`: `InfinityPill.tsx`, `PillBar.tsx`, `sidebar.ts`,
 * `ThreadDetailScreen.tsx`, `thread-list-items.tsx`).
 *
 * Pure ES module with zero Node/DOM/React Native dependencies.
 */

export const HOST_WORK_STATUSES = new Map([
  ["pending", "Pending"],
  ["preparing", "Preparing"],
  ["starting", "Starting"],
  ["queued", "Queued"],
  ["running", "Running"],
  ["in_progress", "Running"],
  ["waiting", "Waiting"],
  ["blocked", "Waiting"],
]);

const ACTIVE_THREAD_RUN_STATUSES = new Set([
  "running",
  "working",
  "in_progress",
]);

/**
 * Collects active host work rows (projected subagents, workflow agents,
 * child subagent shells, pending background tasks, and unresolved running
 * subagent count fallback) with deduplication by child thread / task ID.
 *
 * @param {Record<string, any> | null | undefined} context
 * @returns {Array<{
 *   id: string;
 *   title: string;
 *   status: string;
 *   kind: string;
 *   needsUserAction?: boolean;
 *   hostWork: {
 *     meta: string;
 *     target: { environmentId: string; threadId: string } | null;
 *   };
 * }>}
 */
export function collectHostWork(context) {
  if (!context || typeof context !== "object") return [];
  const rows = new Map();
  const taskKeys = new Map();
  const kinds = {
    subagent: "Subagent",
    command: "Command",
    monitor: "Monitor",
    background_task: "Background task",
  };
  const add = (task, kind, taskId, childId, environmentId, title, status, needsUserAction = false) => {
    const targetId = childId ?? task?.sourceThreadId ?? context.threadId;
    const target = targetId && environmentId ? { environmentId, threadId: targetId } : null;
    const id = childId ? `host:child:${environmentId}:${childId}` : `host:task:${taskId}`;
    const previous = rows.get(id);
    if (taskId) taskKeys.set(taskId, id);
    const label = previous?.title || (typeof title === "string" ? title.trim() : "") || kinds[kind] || "Background task";
    const meta = [status, kinds[kind] ?? "Background task", environmentId].filter(Boolean).join(" · ");
    rows.set(id, {
      id,
      title: label,
      status,
      kind,
      ...(needsUserAction ? { needsUserAction: true } : {}),
      hostWork: { meta, target },
    });
  };

  for (const agent of context.projectedSubagents ?? []) {
    if (!agent || typeof agent !== "object") continue;
    const reopened = context.reopenedRemoteTaskIds?.has?.(agent.id) === true;
    const status = reopened ? "Running" : HOST_WORK_STATUSES.get(agent.status);
    if (!status) continue;
    add(
      agent,
      "subagent",
      agent.id,
      agent.remoteChild?.threadId ?? agent.childThreadId,
      agent.remoteChild?.environmentId ?? context.environmentId,
      agent.title || agent.remoteChild?.label,
      status,
    );
    for (const member of agent.workflow?.agents ?? []) {
      if (member.state !== "running" && member.state !== "queued") continue;
      add(
        member,
        "subagent",
        `${agent.id}:${member.index}`,
        member.childThreadId,
        context.environmentId,
        member.label,
        member.state === "queued" ? "Queued" : "Running",
      );
    }
  }
  for (const child of context.childSubagentShells ?? []) {
    if (!child || typeof child !== "object") continue;
    const status = HOST_WORK_STATUSES.get(child.activityRunStatus ?? child.status ?? child.runtime?.status);
    if (status) {
      add(child, "subagent", null, child.id, child.environmentId ?? context.environmentId, child.title, status);
    }
  }
  for (const task of context.pendingBackgroundTasks ?? []) {
    if (!task || typeof task !== "object") continue;
    const taskId = task.taskId ?? task.id;
    const previous = rows.get(taskKeys.get(taskId));
    if (previous && (!task.childThreadId || previous.id.startsWith("host:child:"))) continue;
    if (previous) rows.delete(previous.id);
    add(
      task,
      task.kind,
      taskId,
      task.childThreadId,
      context.environmentId,
      previous?.title || task.description || task.command,
      task.needsUserAction ? "Waiting" : "Running",
      task.needsUserAction === true,
    );
  }
  const missing = (context.runningSubagentCount ?? 0) - [...rows.values()].filter((row) => row.kind === "subagent").length;
  if (missing > 0) {
    add(
      {},
      "subagent",
      "unresolved",
      null,
      context.environmentId,
      missing === 1 ? "1 active subagent" : `${missing} active subagents`,
      "Running",
    );
  }
  return [...rows.values()];
}

/**
 * Returns true if the thread has active foreground execution.
 *
 * @param {Record<string, any> | null | undefined} thread
 * @returns {boolean}
 */
export function isThreadForegroundActive(thread) {
  if (!thread || typeof thread !== "object") return false;
  if ((thread.activeRunId ?? thread.runtime?.activeRunId) != null) return true;
  if (thread.isWorking === true || thread.runtime?.isWorking === true) return true;
  if (thread.remoteWorking === true) return true;
  const statuses = [
    thread.latestRun?.status,
    thread.runtime?.latestRun?.status,
    thread.status,
    thread.runtime?.status,
    thread.session?.status,
  ];
  for (const raw of statuses) {
    if (typeof raw === "string" && ACTIVE_THREAD_RUN_STATUSES.has(raw.trim().toLowerCase())) {
      return true;
    }
  }
  return false;
}

/**
 * Returns true if the thread has active background tasks (excluding purely
 * user-action-blocked items if requested, though default counts all pending
 * background tasks) or running child subagents / delegates.
 *
 * @param {Record<string, any> | null | undefined} thread
 * @returns {boolean}
 */
export function hasThreadBackgroundWork(thread) {
  if (!thread || typeof thread !== "object") return false;
  const runningSubagentCount = Number(
    thread.runningSubagentCount ?? thread.source?.runningSubagentCount ?? 0,
  );
  if (Number.isFinite(runningSubagentCount) && runningSubagentCount > 0) return true;
  if (thread.hasPendingChildRuns === true || thread.source?.hasPendingChildRuns === true) return true;
  const tasks = thread.pendingBackgroundTasks ?? thread.source?.pendingBackgroundTasks;
  if (Array.isArray(tasks) && tasks.length > 0) return true;
  return collectHostWork({
    environmentId: thread.environmentId ?? null,
    threadId: thread.id ?? null,
    projectedSubagents: thread.projectedSubagents,
    childSubagentShells: thread.childSubagentShells,
    reopenedRemoteTaskIds: thread.reopenedRemoteTaskIds,
    runningSubagentCount: 0,
    pendingBackgroundTasks: [],
  }).length > 0;
}

/**
 * Returns true if a thread is active in either foreground OR background
 * (paused/waiting on background tasks, active child delegates, or subagents).
 *
 * @param {Record<string, any> | null | undefined} thread
 * @returns {boolean}
 */
export function isThreadShellActive(thread) {
  if (!thread || typeof thread !== "object") return false;
  if (isThreadForegroundActive(thread)) return true;
  if (hasThreadBackgroundWork(thread)) return true;
  return false;
}

/**
 * Resolves the unified running state for the bottom pill (Desktop & Mobile).
 *
 * @param {{
 *   isThreadRunning?: boolean;
 *   hasCurrentThreadActiveTask?: boolean;
 *   context?: Record<string, any> | null;
 *   activeTasksCount?: number;
 *   isMomentoUnavailable?: boolean;
 * }} input
 * @returns {{
 *   hostWork: ReturnType<typeof collectHostWork>;
 *   hasActiveTurn: boolean;
 *   isCurrentThreadActive: boolean;
 *   hasRunning: boolean;
 *   isFleetStatic: boolean;
 *   mode: "thread-running" | "fleet-active" | "idle";
 * }}
 */
export function resolvePillRunningState(input) {
  const safe = input && typeof input === "object" ? input : {};
  const hasActiveTurn = typeof safe.isThreadRunning === "boolean"
    ? safe.isThreadRunning
    : Boolean(safe.hasCurrentThreadActiveTask);
  const hostWork = collectHostWork(safe.context);
  const isCurrentThreadActive = hasActiveTurn || hostWork.length > 0;
  const activeCount = Number.isFinite(safe.activeTasksCount) ? safe.activeTasksCount : 0;
  const hasRunning = isCurrentThreadActive || (!safe.isMomentoUnavailable && activeCount > 0);
  const isFleetStatic = !isCurrentThreadActive;
  const mode = isCurrentThreadActive
    ? "thread-running"
    : hasRunning
      ? "fleet-active"
      : "idle";
  return {
    hostWork,
    hasActiveTurn,
    isCurrentThreadActive,
    hasRunning,
    isFleetStatic,
    mode,
  };
}

/**
 * Derives the sidebar / thread-list display status for a thread when no higher-priority
 * attention badge (approval/input/adr/ready_for_test) overrides it.
 *
 * Returns `"working"` for active foreground runs OR threads paused/waiting with
 * active background tasks / running child delegates (`runningSubagentCount > 0`,
 * `pendingBackgroundTasks`, `hasPendingChildRuns`, `projectedSubagents`,
 * `childSubagentShells`), `"waiting"` when explicitly waiting/blocked without
 * active background work, or `null` to defer to upstream row status.
 *
 * @param {Record<string, any> | null | undefined} thread
 * @returns {"working" | "waiting" | null}
 */
export function resolveThreadBackgroundStatus(thread) {
  if (!thread || typeof thread !== "object") return null;
  if (isThreadForegroundActive(thread)) {
    if (thread.blockedOnThreadWait === true && !hasThreadBackgroundWork(thread)) {
      return "waiting";
    }
    return "working";
  }
  const tasks = thread.pendingBackgroundTasks ?? thread.source?.pendingBackgroundTasks;
  const hasNonUserActionBgTask = Array.isArray(tasks) && tasks.some((t) => t?.needsUserAction !== true);
  const runningSubagentCount = Number(
    thread.runningSubagentCount ?? thread.source?.runningSubagentCount ?? 0,
  );
  const hasActiveDelegates =
    (Number.isFinite(runningSubagentCount) && runningSubagentCount > 0) ||
    thread.hasPendingChildRuns === true ||
    thread.source?.hasPendingChildRuns === true ||
    collectHostWork({
      environmentId: thread.environmentId ?? null,
      threadId: thread.id ?? null,
      projectedSubagents: thread.projectedSubagents,
      childSubagentShells: thread.childSubagentShells,
      reopenedRemoteTaskIds: thread.reopenedRemoteTaskIds,
      runningSubagentCount: 0,
      pendingBackgroundTasks: [],
    }).length > 0;
  if (hasActiveDelegates || hasNonUserActionBgTask) {
    return "working";
  }
  if (Array.isArray(tasks) && tasks.length > 0) {
    return "waiting";
  }
  if (thread.blockedOnThreadWait === true) {
    return "waiting";
  }
  return null;
}
