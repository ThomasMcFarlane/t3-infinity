import type { SerialisedApprovalUserInput } from "./host-approvals.mjs";
import type { ProjectIconCandidate } from "./projectIconMatch";

export type HostApprovalThreadRef = {
  readonly environmentId: string;
  readonly threadId: string;
};

export type HostPendingRuntimeRequestSummary = {
  readonly id?: string | null;
  readonly status?: string | null;
  readonly expiresAt?: string | number | null;
  readonly expires_at?: string | number | null;
  readonly expiry?: string | number | null;
};

export type HostApprovalThreadCandidate = {
  readonly environmentId: string;
  readonly id: string;
  readonly title?: string | null;
  readonly projectId?: string | null;
  readonly hasPendingApprovals?: boolean | null;
  readonly hasPendingUserInput?: boolean | null;
  readonly archivedAt?: unknown;
  readonly deletedAt?: unknown;
  readonly settledOverride?: string | null;
  readonly settled?: boolean | null;
  readonly settledAt?: unknown;
  readonly lineage?: { readonly parentThreadId?: string | null } | null;
  readonly delegatedFrom?: { readonly environmentId: string; readonly threadId: string } | null;
  readonly workflowRun?: unknown;
  readonly source?: {
    readonly archivedAt?: unknown;
    readonly deletedAt?: unknown;
    readonly settledOverride?: string | null;
    readonly settled?: boolean | null;
    readonly settledAt?: unknown;
    readonly pendingRuntimeRequest?: HostPendingRuntimeRequestSummary | null;
  } | null;
};

export type HostApprovalProjectCandidate = ProjectIconCandidate & {
  readonly environmentId: string;
  readonly id: string;
};

export type HostApprovalSummary = {
  readonly requestId: string;
  readonly requestKind: string;
  readonly createdAt?: string | null;
  readonly appName?: string | null;
  readonly detail?: string | null;
  readonly reason?: string | null;
  readonly status?: string | null;
  readonly expiresAt?: string | number | null;
  readonly expires_at?: string | number | null;
  readonly expiry?: string | number | null;
};

export type BridgedApprovalUserInputResponse = {
  readonly questionId: string;
  readonly decisionToAnswerValue: Readonly<Record<string, string>>;
};

export type InboxHostApprovalEntry<TApproval extends HostApprovalSummary = HostApprovalSummary> = {
  readonly thread: HostApprovalThreadRef;
  readonly title: string;
  readonly projectLabel: string;
  readonly approval: TApproval;
  readonly userInputResponse?: BridgedApprovalUserInputResponse | null;
  readonly expiresAtMs?: number | null;
};

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function threadKey(environmentId: string, threadId: string): string {
  return `${clean(environmentId)}:${clean(threadId)}`;
}

function normaliseExpiryMs(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const ms = typeof raw === "number" ? raw : Date.parse(String(raw));
  if (!Number.isFinite(ms) || ms <= 0) return null;
  return Math.round(ms);
}

/**
 * Mirrors Desktop's `isShellSettled` (`src/pending-requests.js:77`):
 * `settledOverride` takes precedence over `settled` / `settledAt`.
 */
export function isHostApprovalThreadSettled(
  thread: HostApprovalThreadCandidate | null | undefined,
): boolean {
  if (!thread) return false;
  const override = thread.settledOverride ?? thread.source?.settledOverride ?? null;
  if (override !== null) return override === "settled";
  return (
    thread.settled === true ||
    thread.source?.settled === true ||
    Boolean(thread.settledAt ?? thread.source?.settledAt)
  );
}

/**
 * Mirrors Desktop's archived/deleted thread exclusion (`src/pending-requests.js:970`).
 */
export function isHostApprovalThreadArchived(
  thread: HostApprovalThreadCandidate | null | undefined,
): boolean {
  if (!thread) return false;
  return (
    (thread.archivedAt ?? thread.source?.archivedAt ?? null) !== null ||
    (thread.deletedAt ?? thread.source?.deletedAt ?? null) !== null
  );
}

/**
 * Extracts the request expiry deadline in epoch milliseconds from a host approval
 * or bridged user_input request, with optional fallback to the thread shell's
 * matching `pendingRuntimeRequest` summary (matching Desktop `readThreadRequests`).
 */
export function resolveHostApprovalExpiryMs(
  request:
    | {
        readonly requestId?: string | null;
        readonly expiresAt?: unknown;
        readonly expires_at?: unknown;
        readonly expiry?: unknown;
      }
    | null
    | undefined,
  summary?: HostPendingRuntimeRequestSummary | null,
): number | null {
  if (!request || typeof request !== "object") return null;
  const direct = normaliseExpiryMs(request.expiresAt ?? request.expires_at ?? request.expiry);
  if (direct !== null) return direct;
  if (summary && clean(summary.id) && clean(summary.id) === clean(request.requestId)) {
    return normaliseExpiryMs(summary.expiresAt ?? summary.expires_at ?? summary.expiry);
  }
  return null;
}

/**
 * Mirrors Desktop's request expiry check (`src/pending-requests.js` + `src/widget-attention.mjs`).
 */
export function isHostApprovalExpired(
  request:
    | {
        readonly requestId?: string | null;
        readonly status?: string | null;
        readonly expiresAt?: unknown;
        readonly expires_at?: unknown;
        readonly expiry?: unknown;
      }
    | null
    | undefined,
  nowMs: number = Date.now(),
  summary?: HostPendingRuntimeRequestSummary | null,
): boolean {
  if (!request || typeof request !== "object") return false;
  if (clean(request.status).toLowerCase() === "expired") return true;
  if (
    summary &&
    clean(summary.id) &&
    clean(summary.id) === clean(request.requestId) &&
    clean(summary.status).toLowerCase() === "expired"
  ) {
    return true;
  }
  const deadline = resolveHostApprovalExpiryMs(request, summary);
  return deadline !== null && deadline <= nowMs;
}

/**
 * Returns the earliest upcoming finite expiry deadline across entries, or null if none.
 */
export function earliestHostApprovalExpiryMs(
  entries: ReadonlyArray<{ readonly expiresAtMs?: number | null }> | null | undefined,
  nowMs: number = Date.now(),
): number | null {
  if (!Array.isArray(entries) || entries.length === 0) return null;
  let earliest = Infinity;
  for (const entry of entries) {
    const deadline = entry?.expiresAtMs;
    if (typeof deadline === "number" && Number.isFinite(deadline) && deadline > nowMs) {
      if (deadline < earliest) earliest = deadline;
    }
  }
  return Number.isFinite(earliest) ? earliest : null;
}

/**
 * Returns the canonical row ID for a cross-thread host approval inside the Inbox pill.
 * Matches the existing `host:<approvalId>` deep-link matcher in InfinityPill.
 */
export function hostApprovalRowId(requestId: string): string {
  return `host:${clean(requestId)}`;
}

/**
 * Mirrors Desktop's `createTrialPendingAtom` (`src/pending-requests.js:969-1047`):
 * selects every thread from the unfiltered `threadShellsAtom` (including subagents,
 * side chats, workflow steps, delegated tasks, and scratch threads) across connected
 * environments that has pending host approvals or pending user input, while skipping
 * archived, settled, and disconnected-environment threads (plus the currently open
 * thread when `ownRef` is supplied).
 */
export function selectInboxApprovalThreads<T extends HostApprovalThreadCandidate>(
  threads: ReadonlyArray<T> | null | undefined,
  ownRef?: { readonly environmentId?: string | null; readonly threadId?: string | null } | null,
  options?: {
    readonly connectedEnvironmentIds?: ReadonlySet<string> | null;
  },
): T[] {
  if (!Array.isArray(threads) || threads.length === 0) return [];
  const connectedIds = options?.connectedEnvironmentIds ?? null;
  const ownKey =
    clean(ownRef?.environmentId) && clean(ownRef?.threadId)
      ? threadKey(ownRef!.environmentId!, ownRef!.threadId!)
      : null;
  const seen = new Set<string>();
  const out: T[] = [];
  for (const thread of threads) {
    if (!thread) continue;
    if (isHostApprovalThreadArchived(thread)) continue;
    if (isHostApprovalThreadSettled(thread)) continue;
    const envId = clean(thread.environmentId);
    const tid = clean(thread.id);
    if (!envId || !tid) continue;
    if (connectedIds && !connectedIds.has(envId)) continue;
    const hasPendingRequest =
      thread.hasPendingApprovals === true ||
      thread.hasPendingUserInput === true ||
      Boolean(thread.source?.pendingRuntimeRequest);
    if (!hasPendingRequest) continue;
    const key = threadKey(envId, tid);
    if (ownKey && key === ownKey) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(thread);
  }
  return out;
}

/**
 * Resolves the canonical project label for a thread strictly within its own environment
 * (no cross-environment `projectId`-only fallback). Uses `resolveProjectNameForAttention`
 * (`owner/repo` from `repositoryIdentity` or workspace path, then `project.title`) and
 * keeps scratch projects on their title so scratch workspace paths never yield `.data/_host`.
 */
export function resolveHostApprovalProjectLabel(
  thread: Pick<HostApprovalThreadCandidate, "environmentId" | "projectId">,
  projects: ReadonlyArray<HostApprovalProjectCandidate> | null | undefined,
  resolveProjectName?: (project: HostApprovalProjectCandidate) => string | null | undefined,
): string {
  const projectId = clean(thread.projectId);
  const envId = clean(thread.environmentId);
  if (!projectId || !envId || !Array.isArray(projects) || projects.length === 0) return "";
  const match = projects.find(
    (p) => clean(p.environmentId) === envId && clean(p.id) === projectId,
  );
  if (!match) return "";
  if (match.isScratch === true) {
    return clean(match.title);
  }
  if (resolveProjectName) {
    const resolved = clean(resolveProjectName(match));
    if (resolved) return resolved;
  }
  const owner = clean(match.repositoryIdentity?.owner ?? match.repositoryIdentity?.origin?.owner);
  const repo = clean(match.repositoryIdentity?.name ?? match.repositoryIdentity?.origin?.name);
  if (owner && repo) return `${owner}/${repo}`;
  const title = clean(match.title);
  if (title) return title;
  const root = clean(match.workspaceRoot);
  if (!root) return "";
  const segments = root.split(/[\\/]+/).filter(Boolean);
  return segments.at(-1) ?? "";
}

/**
 * Bridges an approval-style `user_input` prompt (e.g. Keywarden SSH, Cloudwarden
 * `secret_request`, agent-resource limit raise) into a `PendingApprovalCard`-compatible
 * object using Desktop's `serialiseApprovalUserInput`, plus the decision->answer map
 * required to submit via `respondToUserInput`.
 */
export function bridgeApprovalUserInput(
  userInput: {
    readonly requestId: string;
    readonly createdAt?: string | null;
    readonly responseCapability?: string | null;
    readonly status?: string | null;
    readonly expiresAt?: unknown;
    readonly expires_at?: unknown;
    readonly expiry?: unknown;
  },
  serialise: (
    input: unknown,
    meta?: {
      chatKey?: string | null;
      environmentId?: string | null;
      threadId?: string | null;
      threadTitle?: string | null;
      source?: string;
      canOperate?: boolean;
      isResponding?: boolean;
    },
  ) => SerialisedApprovalUserInput | null,
  meta: {
    readonly environmentId: string;
    readonly threadId: string;
    readonly threadTitle?: string | null;
  },
  summary?: HostPendingRuntimeRequestSummary | null,
): {
  readonly approval: HostApprovalSummary & {
    readonly requestKind: "permission";
    readonly createdAt: string;
    readonly responseCapability: "live" | "not_resumable";
    readonly options: ReadonlyArray<{ readonly decision: string; readonly label: string }>;
  };
  readonly userInputResponse: BridgedApprovalUserInputResponse;
  readonly expiresAtMs: number | null;
} | null {
  const bridged = serialise(userInput, {
    chatKey: threadKey(meta.environmentId, meta.threadId),
    environmentId: meta.environmentId,
    threadId: meta.threadId,
    threadTitle: meta.threadTitle ?? null,
    source: "global",
    canOperate: true,
    isResponding: false,
  });
  if (!bridged) return null;
  const expiresAtMs = resolveHostApprovalExpiryMs(
    {
      requestId: bridged.item.requestId,
      expiresAt: bridged.item.expiresAt ?? userInput.expiresAt,
      expires_at: userInput.expires_at,
      expiry: userInput.expiry,
    },
    summary,
  );
  return {
    approval: {
      requestId: bridged.item.requestId,
      requestKind: "permission",
      createdAt: clean(userInput.createdAt) || new Date().toISOString(),
      ...(bridged.item.appName || bridged.item.title
        ? { appName: bridged.item.appName || bridged.item.title }
        : {}),
      ...(bridged.item.detail ? { detail: bridged.item.detail } : {}),
      ...(bridged.item.reason ? { reason: bridged.item.reason } : {}),
      ...(bridged.item.status ? { status: bridged.item.status } : {}),
      ...(bridged.item.expiresAt !== undefined ? { expiresAt: bridged.item.expiresAt } : {}),
      options: bridged.item.options,
      responseCapability:
        bridged.item.responseCapability === "live" ? "live" : "not_resumable",
    },
    userInputResponse: {
      questionId: bridged.questionId,
      decisionToAnswerValue: bridged.decisionToAnswerValue,
    },
    expiresAtMs,
  };
}

/**
 * Deduplicates external cross-thread / child-thread host approvals against the
 * current thread's own approvals (and against each other) by requestId, and drops
 * expired requests.
 */
export function filterExternalInboxHostApprovals<
  TEntry extends InboxHostApprovalEntry<HostApprovalSummary>,
>(
  ownApprovals: ReadonlyArray<{ readonly id: string }> | null | undefined,
  externalEntries: ReadonlyArray<TEntry> | null | undefined,
  nowMs: number = Date.now(),
): TEntry[] {
  if (!Array.isArray(externalEntries) || externalEntries.length === 0) return [];
  const seen = new Set<string>();
  if (Array.isArray(ownApprovals)) {
    for (const own of ownApprovals) {
      const id = clean(own?.id);
      if (id) seen.add(id);
    }
  }
  const merged: TEntry[] = [];
  for (const entry of externalEntries) {
    const reqId = clean(entry?.approval?.requestId);
    if (!reqId || seen.has(reqId)) continue;
    if (isHostApprovalExpired(entry.approval, nowMs)) continue;
    if (
      typeof entry.expiresAtMs === "number" &&
      Number.isFinite(entry.expiresAtMs) &&
      entry.expiresAtMs <= nowMs
    ) {
      continue;
    }
    seen.add(reqId);
    merged.push(entry);
  }
  return merged;
}

export function formatHostApprovalTitle(approval: HostApprovalSummary): string {
  return clean(approval.appName) || clean(approval.requestKind) || "Approval required";
}

export type HostPendingRequestItem = {
  readonly thread: HostApprovalThreadRef;
  readonly requestId: string;
  readonly status?: string | null;
  readonly expiresAtMs?: number | null;
};

export type HostPendingSnapshotInput = {
  readonly loadedThreadKeys: ReadonlySet<string>;
  readonly approvals: ReadonlyArray<{
    readonly thread: HostApprovalThreadRef;
    readonly approval: HostApprovalSummary;
    readonly expiresAtMs?: number | null;
  }>;
  readonly userInputs: ReadonlyArray<HostPendingRequestItem>;
};

export type ResolvedHostPendingCounts = {
  readonly loadedThreadKeys: ReadonlySet<string>;
  readonly approvalCountsByThread: ReadonlyMap<string, number>;
  readonly userInputCountsByThread: ReadonlyMap<string, number>;
};

/**
 * Computes active (non-expired, deduplicated) per-thread host approval and ordinary
 * user_input counts from the same resolved snapshot that powers the Inbox bottom pill.
 */
export function summarizeHostPendingRequests(
  snapshot: HostPendingSnapshotInput | null | undefined,
  nowMs: number = Date.now(),
): ResolvedHostPendingCounts {
  const loadedThreadKeys = snapshot?.loadedThreadKeys ?? new Set<string>();
  const approvalCountsByThread = new Map<string, number>();
  const userInputCountsByThread = new Map<string, number>();
  if (!snapshot) {
    return { loadedThreadKeys, approvalCountsByThread, userInputCountsByThread };
  }

  const seenApprovalByThread = new Map<string, Set<string>>();
  for (const entry of snapshot.approvals) {
    const reqId = clean(entry?.approval?.requestId);
    const key = threadKey(entry?.thread?.environmentId ?? "", entry?.thread?.threadId ?? "");
    if (!reqId || key === ":") continue;
    if (isHostApprovalExpired(entry.approval, nowMs)) continue;
    if (
      typeof entry.expiresAtMs === "number" &&
      Number.isFinite(entry.expiresAtMs) &&
      entry.expiresAtMs <= nowMs
    ) {
      continue;
    }
    let seen = seenApprovalByThread.get(key);
    if (!seen) {
      seen = new Set<string>();
      seenApprovalByThread.set(key, seen);
    }
    if (seen.has(reqId)) continue;
    seen.add(reqId);
    approvalCountsByThread.set(key, (approvalCountsByThread.get(key) ?? 0) + 1);
  }

  const seenInputByThread = new Map<string, Set<string>>();
  for (const entry of snapshot.userInputs) {
    const reqId = clean(entry?.requestId);
    const key = threadKey(entry?.thread?.environmentId ?? "", entry?.thread?.threadId ?? "");
    if (!reqId || key === ":") continue;
    if (clean(entry.status).toLowerCase() === "expired") continue;
    if (
      typeof entry.expiresAtMs === "number" &&
      Number.isFinite(entry.expiresAtMs) &&
      entry.expiresAtMs <= nowMs
    ) {
      continue;
    }
    let seen = seenInputByThread.get(key);
    if (!seen) {
      seen = new Set<string>();
      seenInputByThread.set(key, seen);
    }
    if (seen.has(reqId)) continue;
    seen.add(reqId);
    userInputCountsByThread.set(key, (userInputCountsByThread.get(key) ?? 0) + 1);
  }

  return { loadedThreadKeys, approvalCountsByThread, userInputCountsByThread };
}
