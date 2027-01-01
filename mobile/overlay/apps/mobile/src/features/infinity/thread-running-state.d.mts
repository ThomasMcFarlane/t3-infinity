export declare const HOST_WORK_STATUSES: Map<string, string>;

export interface HostWorkRow {
  readonly id: string;
  readonly title: string;
  readonly status: string;
  readonly kind: string;
  readonly needsUserAction?: boolean;
  readonly hostWork: {
    readonly meta: string;
    readonly target: { readonly environmentId: string; readonly threadId: string } | null;
  };
}

export interface HostWorkContext {
  readonly environmentId?: string | null;
  readonly threadId?: string | null;
  readonly projectedSubagents?: ReadonlyArray<any> | null;
  readonly childSubagentShells?: ReadonlyArray<any> | null;
  readonly reopenedRemoteTaskIds?: ReadonlySet<string> | null;
  readonly pendingBackgroundTasks?: ReadonlyArray<any> | null;
  readonly runningSubagentCount?: number | null;
}

export interface PillRunningState {
  readonly hostWork: HostWorkRow[];
  readonly hasActiveTurn: boolean;
  readonly isCurrentThreadActive: boolean;
  readonly hasRunning: boolean;
  readonly isFleetStatic: boolean;
  readonly mode: "thread-running" | "fleet-active" | "idle";
}

export declare function collectHostWork(context: HostWorkContext | null | undefined): HostWorkRow[];
export declare function isThreadForegroundActive(thread: Record<string, any> | null | undefined): boolean;
export declare function hasThreadBackgroundWork(thread: Record<string, any> | null | undefined): boolean;
export declare function isThreadShellActive(thread: Record<string, any> | null | undefined): boolean;
export declare function resolvePillRunningState(input: {
  readonly isThreadRunning?: boolean;
  readonly hasCurrentThreadActiveTask?: boolean;
  readonly context?: HostWorkContext | null;
  readonly activeTasksCount?: number;
  readonly isMomentoUnavailable?: boolean;
}): PillRunningState;
export declare function resolveThreadBackgroundStatus(
  thread: Record<string, any> | null | undefined,
): "working" | "waiting" | null;
