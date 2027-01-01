export type HostApprovalThreadRef = {
  readonly environmentId: string;
  readonly threadId: string;
};

export type HostApprovalThreadCandidate = {
  readonly environmentId: string;
  readonly id: string;
  readonly title?: string | null;
  readonly projectId?: string | null;
  readonly hasPendingApprovals?: boolean | null;
};

export type HostApprovalProjectCandidate = {
  readonly environmentId: string;
  readonly id: string;
  readonly name?: string | null;
  readonly workspaceRoot?: string | null;
};

export type HostApprovalSummary = {
  readonly requestId: string;
  readonly requestKind: string;
  readonly createdAt?: string | null;
  readonly appName?: string | null;
  readonly detail?: string | null;
};

export type InboxHostApprovalEntry<TApproval extends HostApprovalSummary = HostApprovalSummary> = {
  readonly thread: HostApprovalThreadRef;
  readonly title: string;
  readonly projectLabel: string;
  readonly approval: TApproval;
};

function clean(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function threadKey(environmentId: string, threadId: string): string {
  return `${clean(environmentId)}:${clean(threadId)}`;
}

/**
 * Returns the canonical row ID for a cross-thread host approval inside the Inbox pill.
 * Matches the existing `host:<approvalId>` deep-link matcher in InfinityPill.
 */
export function hostApprovalRowId(requestId: string): string {
  return `host:${clean(requestId)}`;
}

/**
 * Mirrors Desktop's hostApprovalsStore.getApprovalsForInbox(chatKey):
 * selects every listed thread across all connected environments that has pending
 * host approvals, excluding the currently open thread (whose approvals are already
 * supplied via props.approvals).
 */
export function selectInboxApprovalThreads<T extends HostApprovalThreadCandidate>(
  threads: ReadonlyArray<T> | null | undefined,
  ownRef?: { readonly environmentId?: string | null; readonly threadId?: string | null } | null,
): T[] {
  if (!Array.isArray(threads) || threads.length === 0) return [];
  const ownKey =
    clean(ownRef?.environmentId) && clean(ownRef?.threadId)
      ? threadKey(ownRef!.environmentId!, ownRef!.threadId!)
      : null;
  const seen = new Set<string>();
  const out: T[] = [];
  for (const thread of threads) {
    if (!thread || thread.hasPendingApprovals !== true) continue;
    const envId = clean(thread.environmentId);
    const tid = clean(thread.id);
    if (!envId || !tid) continue;
    const key = threadKey(envId, tid);
    if (ownKey && key === ownKey) continue;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(thread);
  }
  return out;
}

export function resolveHostApprovalProjectLabel(
  thread: Pick<HostApprovalThreadCandidate, "environmentId" | "projectId">,
  projects: ReadonlyArray<HostApprovalProjectCandidate> | null | undefined,
): string {
  const projectId = clean(thread.projectId);
  if (!projectId || !Array.isArray(projects) || projects.length === 0) return "";
  const envId = clean(thread.environmentId);
  const match =
    projects.find((p) => clean(p.environmentId) === envId && clean(p.id) === projectId) ??
    projects.find((p) => clean(p.id) === projectId);
  if (!match) return "";
  const name = clean(match.name);
  if (name) return name;
  const root = clean(match.workspaceRoot);
  if (!root) return "";
  const segments = root.split(/[\\/]+/).filter(Boolean);
  return segments.at(-1) ?? "";
}

/**
 * Deduplicates external cross-thread / child-thread host approvals against the
 * current thread's own approvals (and against each other) by requestId.
 */
export function filterExternalInboxHostApprovals<
  TApproval extends HostApprovalSummary,
>(
  ownApprovals: ReadonlyArray<{ readonly id: string }> | null | undefined,
  externalEntries: ReadonlyArray<InboxHostApprovalEntry<TApproval>> | null | undefined,
): InboxHostApprovalEntry<TApproval>[] {
  if (!Array.isArray(externalEntries) || externalEntries.length === 0) return [];
  const seen = new Set<string>();
  if (Array.isArray(ownApprovals)) {
    for (const own of ownApprovals) {
      const id = clean(own?.id);
      if (id) seen.add(id);
    }
  }
  const merged: InboxHostApprovalEntry<TApproval>[] = [];
  for (const entry of externalEntries) {
    const reqId = clean(entry?.approval?.requestId);
    if (!reqId || seen.has(reqId)) continue;
    seen.add(reqId);
    merged.push(entry);
  }
  return merged;
}

export function formatHostApprovalTitle(approval: HostApprovalSummary): string {
  return clean(approval.appName) || clean(approval.requestKind) || "Approval required";
}
