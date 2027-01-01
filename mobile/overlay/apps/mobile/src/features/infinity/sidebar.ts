import type { EnvironmentThreadShell as Thread } from "@t3tools/client-runtime/state/shell";
import type { ThreadGroup } from "@t3tools/contracts/orchestrationV2";
import type { ThreadListRowItem } from "../threads/threadList";
import type { MobileSidebarStrings } from "./mobile-sidebar-parity.mjs";
import {
  classifyRowAttention,
  getRowAttentionRank,
  type RowAttentionSummary,
} from "./rowAttention.ts";
import {
  isHostApprovalThreadArchived,
  isHostApprovalThreadSettled,
  type HostApprovalThreadCandidate,
} from "./hostApprovals.ts";

const ORCHESTRATOR_TITLE_RE = /\bOrchestrator$/i;
function formatOrchestratorDisplayTitle(title: string): string {
  if (!ORCHESTRATOR_TITLE_RE.test(title.trim())) return title;
  const stripped = title.trim().replace(/\s*\bOrchestrator$/i, "").trim();
  return stripped || title.trim();
}

export const modes = {
  status: "Status",
  alphabetical: "Alphabetical",
  custom: "Custom",
  updated_at: "Last updated",
  created_at: "Date created",
};
export type Mode = keyof typeof modes;
type SectionSettings = {
  mode?: Mode;
  collapsed?: boolean;
  pinned?: boolean;
  keepPending?: boolean;
  hideOrchestratorSuffix?: boolean;
  order?: string[];
  pins?: string[];
};
export type Preferences = {
  groups: ThreadGroup[];
  assignments: Record<string, string | null>;
  projectAssignments?: Record<string, string | null>;
  hiddenSections?: string[];
  hiddenProjects?: string[];
  hiddenThreads?: string[];
  order: string[];
  sections: Record<string, SectionSettings>;
  mode: Mode;
  view?: "groups" | "projects" | "native";
  needsInput?: boolean;
};
export function defaults(): Preferences {
  return {
    groups: [],
    assignments: {},
    projectAssignments: {},
    hiddenSections: [],
    hiddenProjects: [],
    hiddenThreads: [],
    sections: {},
    order: [],
    mode: "custom",
  };
}

const LEGACY_ORCHESTRATORS_ID = "orchestrators";
const LEGACY_ORCHESTRATORS_KEY = "custom:" + LEGACY_ORCHESTRATORS_ID;
const LEGACY_ORCHESTRATORS_NAMES = new Set(["orchestrators"]);

export function migrateSidebarPreferences(saved: unknown): Preferences {
  const base = defaults();
  if (
    !saved ||
    typeof saved !== "object" ||
    !Array.isArray((saved as Record<string, unknown>).groups) ||
    !Array.isArray((saved as Record<string, unknown>).order)
  ) {
    return base;
  }
  const raw = saved as Partial<Preferences> & {
    groups: Array<{ id?: unknown; name?: unknown }>;
    order: unknown[];
  };
  const assignments: Record<string, string | null> =
    raw.assignments && typeof raw.assignments === "object" ? { ...raw.assignments } : {};
  const projectAssignments: Record<string, string | null> =
    raw.projectAssignments && typeof raw.projectAssignments === "object"
      ? { ...raw.projectAssignments }
      : {};
  const hasAssignedMember = (groupId: string) =>
    Object.values(assignments).includes(groupId) ||
    Object.values(projectAssignments).includes(groupId);
  const isDefaultEmptyLegacyOrchestrators = (g: { id?: unknown; name?: unknown }) => {
    if (g?.id !== LEGACY_ORCHESTRATORS_ID) return false;
    if (hasAssignedMember(LEGACY_ORCHESTRATORS_ID)) return false;
    const name = typeof g.name === "string" ? g.name.trim().toLowerCase() : "";
    return name === "" || LEGACY_ORCHESTRATORS_NAMES.has(name);
  };
  let prunedLegacyOrchestrators = false;
  const groups = raw.groups.filter((g) => {
    if (isDefaultEmptyLegacyOrchestrators(g)) {
      prunedLegacyOrchestrators = true;
      return false;
    }
    return true;
  }) as ThreadGroup[];
  const order = raw.order.filter(
    (k): k is string =>
      typeof k === "string" && !(prunedLegacyOrchestrators && k === LEGACY_ORCHESTRATORS_KEY),
  );
  const hiddenSections = Array.isArray(raw.hiddenSections)
    ? raw.hiddenSections.filter(
        (k): k is string =>
          typeof k === "string" && !(prunedLegacyOrchestrators && k === LEGACY_ORCHESTRATORS_KEY),
      )
    : [];
  const sections =
    raw.sections && typeof raw.sections === "object" ? { ...raw.sections } : {};
  if (prunedLegacyOrchestrators) {
    delete sections[LEGACY_ORCHESTRATORS_KEY];
  }
  return {
    ...base,
    ...raw,
    groups,
    order,
    sections,
    needsInput: false,
    assignments,
    projectAssignments,
    hiddenSections,
    hiddenProjects: Array.isArray(raw.hiddenProjects)
      ? raw.hiddenProjects.filter((k): k is string => typeof k === "string")
      : [],
    hiddenThreads: Array.isArray(raw.hiddenThreads)
      ? raw.hiddenThreads.filter((k): k is string => typeof k === "string")
      : [],
  };
}

export function isInboxThread(thread: Pick<Thread, "title"> | null | undefined): boolean {
  const title = thread?.title;
  if (typeof title !== "string" || title.length < 5) return false;
  const trimmed = title.trim();
  return trimmed.length === 5 && trimmed.toLowerCase() === "inbox";
}

function inboxCandidateTimestamp(thread: StatusThread): number {
  return (
    timestamp(thread.updatedAt) ||
    timestamp(thread.latestRun?.updatedAt) ||
    timestamp(thread.latestTurn?.completedAt) ||
    timestamp(thread.createdAt)
  );
}

/**
 * Tier 0 Inbox extraction matching Desktop (`src/sidebar-sections.js`):
 * picks the most recent non-archived thread titled "Inbox" (case-insensitive)
 * and moves it to the very top of the sidebar list, deduplicated from all lower sections.
 */
export function selectInboxRow(
  items: readonly ThreadListRowItem[],
  threads: Map<string, Thread>,
): { inboxKey: string; inboxRow: Row } | null {
  const candidates: Array<{ key: string; thread: StatusThread; row: Row }> = [];
  const seen = new Set<string>();
  for (const item of items) {
    if (item.type !== "list-thread") continue;
    const key = keyOf(item.item.thread);
    if (seen.has(key)) continue;
    const thread = (threads.get(key) ?? item.item.thread) as StatusThread;
    if (thread.archivedAt || !isInboxThread(thread)) continue;
    seen.add(key);
    candidates.push({
      key,
      thread,
      row: { ...item, item: { ...item.item, thread } },
    });
  }
  if (candidates.length === 0) return null;
  candidates.sort(
    (a, b) =>
      inboxCandidateTimestamp(b.thread) - inboxCandidateTimestamp(a.thread) ||
      a.key.localeCompare(b.key),
  );
  const top = candidates[0]!;
  return { inboxKey: top.key, inboxRow: top.row };
}

/**
 * Selects the most recent non-archived Inbox thread across unscoped threads,
 * optionally constrained to a single environment when filtering by host.
 * Intentionally does NOT filter by project (matches Desktop's unscoped Inbox).
 */
export function selectFallbackInboxThread<T extends StatusThread>(
  threads: readonly T[],
  environmentId: string | null,
): T | null {
  const candidates = threads
    .filter(
      (t) =>
        !t.archivedAt &&
        isInboxThread(t) &&
        (environmentId === null || t.environmentId === environmentId),
    )
    .sort(
      (a, b) =>
        (timestamp(b.updatedAt) || timestamp(b.createdAt) || 0) -
          (timestamp(a.updatedAt) || timestamp(a.createdAt) || 0) ||
        keyOf(a).localeCompare(keyOf(b)),
    );
  return candidates[0] ?? null;
}

/**
 * Pins the Inbox thread row to the very top of a flat/native list while preserving
 * the relative order of all other rows and avoiding duplicate Inbox entries.
 */
export function pinInboxRowFirst(
  items: readonly ThreadListRowItem[],
  threads: Map<string, Thread>,
  fallbackRow?: Row | null,
): ThreadListRowItem[] {
  const picked = selectInboxRow(items, threads);
  if (!picked) {
    return fallbackRow ? [fallbackRow, ...items] : [...items];
  }
  const rest = items.filter(
    (item) => !(item.type === "list-thread" && keyOf(item.item.thread) === picked.inboxKey),
  );
  const {
    outline: _outline,
    groupEnd: _groupEnd,
    groupActive: _groupActive,
    ...itemProps
  } = picked.inboxRow.item as Row["item"] & {
    outline?: unknown;
    groupEnd?: unknown;
    groupActive?: unknown;
  };
  const topRow: Row = {
    ...picked.inboxRow,
    item: {
      ...itemProps,
      variant: "card",
    } as Row["item"],
  };
  return [topRow, ...rest];
}

export const keyOf = (t: Pick<Thread, "environmentId" | "id">) => t.environmentId + ":" + t.id;
export const projectKeyOf = (t: Pick<Thread, "environmentId" | "projectId">) =>
  t.environmentId + ":" + t.projectId;
export const groupKey = (group: ThreadGroup) => "custom:" + group.id;
export type Attention = {
  input: boolean;
  approval: boolean;
  adr?: boolean;
  readyForTest?: boolean;
  question?: boolean;
};
export function attentionFor(thread: Thread, question?: Attention): Attention {
  return {
    input: !!(
      question?.input ||
      thread.hasPendingUserInput ||
      thread.pendingSubagentRequest === "user_input"
    ),
    approval: !!(
      question?.approval ||
      thread.hasPendingApprovals ||
      thread.pendingSubagentRequest === "approval"
    ),
    adr: !!question?.adr,
    readyForTest: !!question?.readyForTest,
    question: !!question,
  };
}
export function attentionStatus(a?: Attention) {
  if (a?.approval) return "approval";
  if (a?.input) return "input";
  if (a?.adr) return "adr";
  if (a?.readyForTest) return "ready_for_test";
  return undefined;
}
export function attentionRank(a?: Attention): number {
  if (a?.approval) return 1;
  if (a?.input) return 2;
  if (a?.adr) return 3;
  if (a?.readyForTest) return 4;
  return 5;
}
export function compareAttention(a?: Attention, b?: Attention): number {
  const rankDiff = attentionRank(a) - attentionRank(b);
  if (rankDiff !== 0) return rankDiff;
  if (Boolean(a?.approval) !== Boolean(b?.approval)) return a?.approval ? -1 : 1;
  if (Boolean(a?.input) !== Boolean(b?.input)) return a?.input ? -1 : 1;
  if (Boolean(a?.adr) !== Boolean(b?.adr)) return a?.adr ? -1 : 1;
  if (Boolean(a?.readyForTest) !== Boolean(b?.readyForTest)) return a?.readyForTest ? -1 : 1;
  return 0;
}
export function needsInput(a: Attention) {
  return !!(a.approval || a.input || a.adr || a.readyForTest);
}

// A bare ID is safe only when it identifies a single connected environment.
// Follow delegated work back to the visible parent, including cross-machine links.
export type QuestionRef = {
  env: string | null;
  bare: string;
  approval?: boolean;
  input?: boolean;
  adr?: boolean;
  readyForTest?: boolean;
};
export type ResolvedHostPendingRequests = {
  readonly loadedThreadKeys?: ReadonlySet<string> | null;
  readonly approvalCountsByThread?: ReadonlyMap<string, number> | null;
  readonly userInputCountsByThread?: ReadonlyMap<string, number> | null;
};
export type SidebarAttentionOptions = {
  readonly connectedEnvironmentIds?: ReadonlySet<string> | null;
  readonly hostPendingRequests?: ResolvedHostPendingRequests | null;
};

function isLiveHostApprovalCandidate(
  thread: Thread | undefined,
  connectedEnvironmentIds?: ReadonlySet<string> | null,
): thread is Thread {
  if (!thread) return false;
  const candidate = thread as unknown as HostApprovalThreadCandidate;
  if (isHostApprovalThreadArchived(candidate)) return false;
  if (isHostApprovalThreadSettled(candidate)) return false;
  if (connectedEnvironmentIds && !connectedEnvironmentIds.has(thread.environmentId)) return false;
  return true;
}

function collectLiveInboxKeys(allThreads: ReadonlyMap<string, Thread>): string[] {
  const keys: string[] = [];
  for (const [key, thread] of allThreads) {
    if (!thread || thread.archivedAt) continue;
    if (isHostApprovalThreadArchived(thread as unknown as HostApprovalThreadCandidate)) continue;
    if (isInboxThread(thread)) keys.push(key);
  }
  return keys;
}

function hasOwnNativeHostApproval(thread: Thread): boolean {
  return thread.hasPendingApprovals === true;
}

function hasOwnNativeHostUserInput(thread: Thread): boolean {
  return thread.hasPendingUserInput === true;
}

function hasUserActionBackgroundWait(thread: Thread): boolean {
  const raw = thread as unknown as {
    readonly pendingBackgroundTasks?: ReadonlyArray<{
      readonly needsUserAction?: boolean | null;
    }> | null;
    readonly source?: {
      readonly pendingBackgroundTasks?: ReadonlyArray<{
        readonly needsUserAction?: boolean | null;
      }> | null;
    } | null;
  };
  const tasks = raw.pendingBackgroundTasks ?? raw.source?.pendingBackgroundTasks;
  return Array.isArray(tasks) && tasks.some((task) => task?.needsUserAction === true);
}

function directParentKeysOf(thread: Thread): string[] {
  const parents: string[] = [];
  const remote = thread.delegatedFrom;
  if (remote?.environmentId && remote.threadId) {
    parents.push(`${remote.environmentId}:${remote.threadId}`);
  }
  const lineage = thread.lineage as
    | {
        readonly parentThreadId?: string | null;
        readonly relationshipToParent?: string | null;
        readonly sideChat?: boolean | null;
      }
    | null
    | undefined;
  if (
    lineage?.parentThreadId &&
    (lineage.relationshipToParent === "subagent" || lineage.sideChat === true)
  ) {
    parents.push(`${thread.environmentId}:${lineage.parentThreadId}`);
  }
  return parents;
}

/**
 * Collects every thread key that has at least one direct child (subagent, side chat, or
 * delegated thread) present in `allThreads` — including settled, archived, or expired children.
 * For those parents, upstream's derived `pendingSubagentRequest` is already explained by the
 * children in `allThreads`, so we must NOT count `pendingSubagentRequest` as a separate request.
 */
function collectParentKeysWithChildren(allThreads: ReadonlyMap<string, Thread>): Set<string> {
  const parents = new Set<string>();
  for (const [, thread] of allThreads) {
    if (!thread) continue;
    for (const parentKey of directParentKeysOf(thread)) {
      parents.add(parentKey);
    }
  }
  return parents;
}

function resolveNativeHostCounts(
  key: string,
  thread: Thread,
  resolved: ResolvedHostPendingRequests | null | undefined,
  parentKeysWithChildren: ReadonlySet<string>,
): { approval: number; input: number } {
  const hasUserActionWait = hasUserActionBackgroundWait(thread);
  if (resolved?.loadedThreadKeys?.has(key)) {
    const approval = Math.max(0, resolved.approvalCountsByThread?.get(key) ?? 0);
    const resolvedInput = Math.max(0, resolved.userInputCountsByThread?.get(key) ?? 0);
    return {
      approval,
      input: resolvedInput > 0 ? resolvedInput : hasUserActionWait ? 1 : 0,
    };
  }
  const directApproval = Math.max(0, resolved?.approvalCountsByThread?.get(key) ?? 0);
  const directInput = Math.max(0, resolved?.userInputCountsByThread?.get(key) ?? 0);
  // Only fall back to upstream's derived `pendingSubagentRequest` when no descendant in
  // `allThreads` explains it; otherwise the ancestor walk carries the child's real request up.
  const allowDerivedSubagentFlag = !parentKeysWithChildren.has(key);
  const fallbackApproval =
    hasOwnNativeHostApproval(thread) ||
    (allowDerivedSubagentFlag && thread.pendingSubagentRequest === "approval");
  const fallbackInput =
    hasOwnNativeHostUserInput(thread) ||
    hasUserActionWait ||
    (allowDerivedSubagentFlag && thread.pendingSubagentRequest === "user_input");
  return {
    approval: directApproval > 0 ? directApproval : fallbackApproval ? 1 : 0,
    input: directInput > 0 ? directInput : fallbackInput ? 1 : 0,
  };
}

/**
 * Merges Momento `rowAttentionMap` with live native T3 host approvals and user inputs
 * (including bridged approval-style user_input prompts and rolled-up parent/Inbox counts)
 * so `ThreadRowAttentionBadges` renders yellow Approval and blue Input badges stacked
 * cleanly with Green/Purple/Blue Momento badges.
 */
export function buildSidebarRowAttentionMap(
  allThreads: ReadonlyMap<string, Thread>,
  rowAttentionMap: ReadonlyMap<string, RowAttentionSummary>,
  options?: SidebarAttentionOptions,
): ReadonlyMap<string, RowAttentionSummary> {
  const connectedIds = options?.connectedEnvironmentIds ?? null;
  const hostPendingRequests = options?.hostPendingRequests ?? null;
  const inboxKeys = collectLiveInboxKeys(allThreads);
  const parentKeysWithChildren = collectParentKeysWithChildren(allThreads);
  const directNative = new Map<string, { approval: number; input: number }>();

  for (const [key, thread] of allThreads) {
    if (!isLiveHostApprovalCandidate(thread, connectedIds)) continue;
    const counts = resolveNativeHostCounts(key, thread, hostPendingRequests, parentKeysWithChildren);
    if (counts.approval === 0 && counts.input === 0) continue;
    directNative.set(key, counts);
  }

  if (directNative.size === 0) {
    return rowAttentionMap;
  }

  const childNative = new Map<string, { approval: number; input: number }>();
  function addChildCounts(targetKey: string, counts: { approval: number; input: number }) {
    const prev = childNative.get(targetKey);
    if (prev) {
      prev.approval += counts.approval;
      prev.input += counts.input;
    } else {
      childNative.set(targetKey, { approval: counts.approval, input: counts.input });
    }
  }

  for (const [sourceKey, counts] of directNative) {
    const visited = new Set<string>([sourceKey]);
    const queue: string[] = [sourceKey];
    for (const currentKey of queue) {
      const thread = allThreads.get(currentKey);
      if (!thread) continue;
      for (const parentKey of directParentKeysOf(thread)) {
        if (visited.has(parentKey)) continue;
        visited.add(parentKey);
        const parentThread = allThreads.get(parentKey);
        if (isLiveHostApprovalCandidate(parentThread, connectedIds)) {
          addChildCounts(parentKey, counts);
          queue.push(parentKey);
        }
      }
    }
    // Roll up live native host approvals/inputs from any other thread onto every live Inbox row
    // without double-counting if that Inbox row was already credited as an ancestor.
    for (const inboxKey of inboxKeys) {
      if (visited.has(inboxKey)) continue;
      addChildCounts(inboxKey, counts);
    }
  }

  const next = new Map<string, RowAttentionSummary>(rowAttentionMap);
  const touchedKeys = new Set<string>([...directNative.keys(), ...childNative.keys()]);
  for (const key of touchedKeys) {
    const existing = next.get(key);
    const direct = directNative.get(key) ?? { approval: 0, input: 0 };
    const child = childNative.get(key) ?? { approval: 0, input: 0 };

    const approvalCount = (existing?.approvalCount ?? 0) + direct.approval;
    const totalApproval = (existing?.totalApproval ?? 0) + direct.approval + child.approval;
    const inputCount = (existing?.inputCount ?? 0) + direct.input;
    const totalInput = (existing?.totalInput ?? 0) + direct.input + child.input;
    const adrCount = existing?.adrCount ?? 0;
    const readyForTestCount = existing?.readyForTestCount ?? 0;
    const totalAdr = existing?.totalAdr ?? 0;
    const totalReadyForTest = existing?.totalReadyForTest ?? 0;
    const hasDirect =
      approvalCount > 0 || inputCount > 0 || adrCount > 0 || readyForTestCount > 0;
    const fromChild = !hasDirect;

    next.set(key, {
      kind: classifyRowAttention({ totalInput, totalApproval, totalAdr, totalReadyForTest }),
      rank: getRowAttentionRank({ totalApproval, totalInput, totalAdr, totalReadyForTest }),
      inputCount,
      approvalCount,
      adrCount,
      readyForTestCount,
      totalInput,
      totalApproval,
      totalAdr,
      totalReadyForTest,
      fromChild,
    });
  }

  return next;
}

export function buildSidebarAttentionMap(
  allThreads: ReadonlyMap<string, Thread>,
  rowAttentionMap: ReadonlyMap<string, RowAttentionSummary>,
  options?: SidebarAttentionOptions,
): Map<string, Attention> {
  const alerts = new Map<string, Attention>();
  const queue: string[] = [];
  const connectedIds = options?.connectedEnvironmentIds ?? null;
  const hostPendingRequests = options?.hostPendingRequests ?? null;
  const parentKeysWithChildren = collectParentKeysWithChildren(allThreads);
  function merge(key: string, incoming: Attention, enqueue: boolean, requireLiveCandidate = false) {
    const thread = allThreads.get(key);
    if (!thread || thread.archivedAt) return;
    if (requireLiveCandidate && !isLiveHostApprovalCandidate(thread, connectedIds)) return;
    const previous = alerts.get(key);
    const flags: Attention = {
      input: incoming.input || !!previous?.input,
      approval: incoming.approval || !!previous?.approval,
      adr: !!(incoming.adr || previous?.adr),
      readyForTest: !!(incoming.readyForTest || previous?.readyForTest),
      question: !!(incoming.question || previous?.question),
    };
    if (
      previous &&
      previous.input === flags.input &&
      previous.approval === flags.approval &&
      !!previous.adr === flags.adr &&
      !!previous.readyForTest === flags.readyForTest &&
      !!previous.question === flags.question
    ) {
      return;
    }
    alerts.set(key, flags);
    if (enqueue) queue.push(key);
  }
  // 1. Seed and roll up live native T3 prompt flags across delegated/subagent/side-chat parents.
  //    Uses the same live-candidate filter and resolved bridged-approval classification as
  //    the Inbox pill so settled/deleted/disconnected threads never leak onto parents/Inbox.
  for (const [key, thread] of allThreads) {
    if (!isLiveHostApprovalCandidate(thread, connectedIds)) continue;
    const counts = resolveNativeHostCounts(key, thread, hostPendingRequests, parentKeysWithChildren);
    if (counts.approval > 0 || counts.input > 0) {
      merge(key, { approval: counts.approval > 0, input: counts.input > 0 }, true, true);
    }
  }
  for (const key of queue) {
    const thread = allThreads.get(key);
    if (!thread) continue;
    const current = alerts.get(key);
    if (!current) continue;
    for (const parentKey of directParentKeysOf(thread)) {
      merge(parentKey, current, true, true);
    }
  }
  // 1b. Roll up live native T3 host approvals and user input across all non-archived,
  //     non-settled, connected threads onto every live Inbox row (matching Desktop's
  //     `shouldShowNeedsInputIndicator(..., { inTrialShelf: "inbox" })` and mobile's
  //     `selectInboxApprovalThreads`).
  const inboxKeys = collectLiveInboxKeys(allThreads);
  if (inboxKeys.length > 0) {
    let inboxHasApproval = false;
    let inboxHasInput = false;
    for (const [key, thread] of allThreads) {
      if (!isLiveHostApprovalCandidate(thread, connectedIds)) continue;
      const counts = resolveNativeHostCounts(key, thread, hostPendingRequests, parentKeysWithChildren);
      if (counts.approval > 0) inboxHasApproval = true;
      if (counts.input > 0) inboxHasInput = true;
      if (inboxHasApproval && inboxHasInput) break;
    }
    if (inboxHasApproval || inboxHasInput) {
      for (const inboxKey of inboxKeys) {
        merge(inboxKey, { approval: inboxHasApproval, input: inboxHasInput }, false);
      }
    }
  }
  // 2. Merge Momento attention summaries directly without re-propagating (rowAttention.ts
  //    already applied settled-parent and cross-org guards when rolling up Momento items).
  for (const [key, summary] of rowAttentionMap) {
    if (summary.kind === "none") continue;
    merge(
      key,
      {
        input: summary.totalInput > 0,
        approval: summary.totalApproval > 0,
        adr: summary.totalAdr > 0,
        readyForTest: summary.totalReadyForTest > 0,
        question: true,
      },
      false,
    );
  }
  return alerts;
}

export function attentionIndex(threads: Map<string, Thread>, questions: QuestionRef[]) {
  const alerts = new Map<string, Attention>();
  const unique = new Map<string, string | null>();
  const queue: string[] = [];
  function merge(key: string, incoming: Attention) {
    const thread = threads.get(key);
    if (!thread || thread.archivedAt) return;
    const previous = alerts.get(key);
    const flags = {
      input: incoming.input || !!previous?.input,
      approval: incoming.approval || !!previous?.approval,
      adr: !!(incoming.adr || previous?.adr),
      readyForTest: !!(incoming.readyForTest || previous?.readyForTest),
      question: !!(incoming.question || previous?.question),
    };
    if (
      previous &&
      previous.input === flags.input &&
      previous.approval === flags.approval &&
      !!previous.adr === flags.adr &&
      !!previous.readyForTest === flags.readyForTest &&
      previous.question === flags.question
    )
      return;
    alerts.set(key, flags);
    queue.push(key);
  }
  for (const [key, thread] of threads) {
    if (thread.archivedAt) continue;
    unique.set(thread.id, unique.has(thread.id) ? null : key);
    const flags = attentionFor(thread);
    if (needsInput(flags)) merge(key, flags);
  }
  for (const ref of questions) {
    const key = ref.env ? ref.env + ":" + ref.bare : unique.get(ref.bare);
    if (!key) continue;
    const approval = Boolean(ref.approval);
    const adr = Boolean(ref.adr);
    const readyForTest = Boolean(ref.readyForTest);
    const input = ref.input !== undefined ? Boolean(ref.input) : (!approval && !adr && !readyForTest);
    merge(key, { approval, input, adr, readyForTest, question: true });
  }
  for (const key of queue) {
    const thread = threads.get(key)!;
    const remote = thread.delegatedFrom;
    if (remote) merge(remote.environmentId + ":" + remote.threadId, alerts.get(key)!);
    const lineage = thread.lineage;
    if (lineage?.relationshipToParent === "subagent" && lineage.parentThreadId)
      merge(thread.environmentId + ":" + lineage.parentThreadId, alerts.get(key)!);
  }
  return alerts;
}

export function groupsFor(prefs: Preferences, threads: readonly Thread[]) {
  const groups = new Map(prefs.groups.map((g) => [g.id, g]));
  for (const thread of threads) {
    if (thread.group && !thread.archivedAt) groups.set(thread.group.id, thread.group);
  }
  return groups;
}
export function membership(prefs: Preferences, thread: Thread) {
  if (thread.group) return thread.group.id;
  const key = keyOf(thread);
  if (Object.hasOwn(prefs.assignments, key)) return prefs.assignments[key];
  const projKey = projectKeyOf(thread);
  if (prefs.projectAssignments && Object.hasOwn(prefs.projectAssignments, projKey)) {
    return prefs.projectAssignments[projKey];
  }
  return null;
}
export function assignGroup(
  prefs: Preferences,
  key: string,
  group: ThreadGroup | null,
  synced: boolean,
): Preferences {
  // Keep the destination even if the last server-backed member leaves this device.
  const next = group && !synced ? editGroup(prefs, group.id, group) : prefs;
  const assignments = { ...next.assignments };
  if (group && synced) delete assignments[key];
  else assignments[key] = group?.id ?? null;
  return { ...next, assignments, view: group ? "groups" : next.view };
}
export function assignProjectGroup(
  prefs: Preferences,
  projectKeys: readonly string[],
  group: ThreadGroup | null,
): Preferences {
  const next = group ? editGroup(prefs, group.id, group) : prefs;
  const projectAssignments = { ...(next.projectAssignments ?? {}) };
  for (const projKey of projectKeys) {
    if (group) projectAssignments[projKey] = group.id;
    else delete projectAssignments[projKey];
  }
  return { ...next, projectAssignments, view: group ? "groups" : next.view };
}
export function editGroup(
  prefs: Preferences,
  id: string,
  group: ThreadGroup | null,
): Preferences {
  const groups = prefs.groups.filter((g) => g.id !== id);
  if (group)
    return {
      ...prefs,
      groups:
        groups.length === prefs.groups.length
          ? [...groups, group]
          : prefs.groups.map((g) => (g.id === id ? group : g)),
    };
  const key = "custom:" + id;
  const sections = { ...prefs.sections };
  delete sections[key];
  const assignments = { ...prefs.assignments };
  for (const [threadKey, assigned] of Object.entries(assignments)) {
    if (assigned === id) delete assignments[threadKey];
  }
  const projectAssignments = { ...(prefs.projectAssignments ?? {}) };
  for (const [projKey, assigned] of Object.entries(projectAssignments)) {
    if (assigned === id) delete projectAssignments[projKey];
  }
  const hiddenSections = (prefs.hiddenSections ?? []).filter((k) => k !== key);
  return {
    ...prefs,
    groups,
    sections,
    assignments,
    projectAssignments,
    hiddenSections,
    order: prefs.order.filter((k) => k !== key),
  };
}

export type HideKind = "section" | "project" | "thread";
export function hideItem(prefs: Preferences, kind: HideKind, key: string): Preferences {
  if (!key) return prefs;
  if (kind === "section") {
    // Pending holds chats needing input and must never be hidden.
    if (key === "pending") return prefs;
    const list = prefs.hiddenSections ?? [];
    return list.includes(key) ? prefs : { ...prefs, hiddenSections: [...list, key] };
  }
  if (kind === "project") {
    const list = prefs.hiddenProjects ?? [];
    return list.includes(key) ? prefs : { ...prefs, hiddenProjects: [...list, key] };
  }
  const list = prefs.hiddenThreads ?? [];
  return list.includes(key) ? prefs : { ...prefs, hiddenThreads: [...list, key] };
}
export function unhideItem(prefs: Preferences, kind: HideKind, key: string): Preferences {
  if (kind === "section") {
    return { ...prefs, hiddenSections: (prefs.hiddenSections ?? []).filter((k) => k !== key) };
  }
  if (kind === "project") {
    return { ...prefs, hiddenProjects: (prefs.hiddenProjects ?? []).filter((k) => k !== key) };
  }
  return { ...prefs, hiddenThreads: (prefs.hiddenThreads ?? []).filter((k) => k !== key) };
}
export function clearHidden(prefs: Preferences): Preferences {
  return { ...prefs, hiddenSections: [], hiddenProjects: [], hiddenThreads: [] };
}
export function hiddenCount(prefs: Preferences): number {
  return (
    (prefs.hiddenSections?.length ?? 0) +
    (prefs.hiddenProjects?.length ?? 0) +
    (prefs.hiddenThreads?.length ?? 0)
  );
}

export function usesCustomLayout(
  view: "groups" | "projects" | "native",
  _prefs: Preferences,
  searching: boolean,
): boolean {
  return !searching && view !== "native";
}

export function filterNativeThreads(threads: readonly Thread[], prefs: Preferences): Thread[] {
  const hiddenProjects = prefs.hiddenProjects?.length ? new Set(prefs.hiddenProjects) : null;
  const hiddenThreads = prefs.hiddenThreads?.length ? new Set(prefs.hiddenThreads) : null;
  if (!hiddenProjects && !hiddenThreads) return [...threads];
  return threads.filter(
    (t) => !hiddenThreads?.has(keyOf(t)) && !hiddenProjects?.has(projectKeyOf(t)),
  );
}

// Move only visible peers. Hidden projects and filtered threads keep their saved positions.
export function move(order: string[], visible: string[], key: string, delta: number) {
  const next = [...visible];
  const from = next.indexOf(key);
  const to = from + delta;
  if (from < 0 || !next[to]) return order;
  next.splice(from, 1);
  next.splice(to, 0, key);
  const peers = new Set(visible);
  let i = 0;
  const result = order.map((k) => (peers.has(k) ? next[i++]! : k));
  return result.concat(next.slice(i));
}

type Row = Extract<ThreadListRowItem, { type: "list-thread" }>;
export type Section = {
  type: "infinity-section";
  key: string;
  name: string;
  group?: ThreadGroup;
  projectKeys?: string[];
  rows: Row[];
  collapsed: boolean;
  count: number;
  mode: Mode;
};
export type Project = { key: string; name: string };
const defaultShelves = {
  pending: "Pending",
  everything: "Everything else",
  working: "Working",
  snoozed: "Snoozed",
  settled: "Settled",
};

function shelfLabel(id: keyof typeof defaultShelves, strings?: Pick<MobileSidebarStrings, "shelfPending" | "shelfEverything" | "shelfWorking" | "shelfSnoozed" | "shelfSettled">) {
  if (!strings) return defaultShelves[id];
  if (id === "pending") return strings.shelfPending;
  if (id === "everything") return strings.shelfEverything;
  if (id === "working") return strings.shelfWorking;
  if (id === "snoozed") return strings.shelfSnoozed;
  return strings.shelfSettled;
}

function rank(keys: string[]) {
  const positions = new Map(keys.map((k, i) => [k, i]));
  return (key: string) => positions.get(key) ?? keys.length;
}
// Some desktop-compatible servers supply more precise status fields than the mobile shell.
type StatusThread = Thread & {
  statusChangedAt?: string | number;
  latestRun?: { updatedAt?: string | number } | null;
  latestTurn?: { completedAt?: string | number } | null;
  status?: string;
  activeRunId?: string | null;
  runtime?: { latestRun?: { status?: string } | null } | null;
};
function timestamp(value?: string | number | null) {
  const ms = typeof value === "number" ? value : Date.parse(value ?? "");
  return Number.isFinite(ms) ? ms : 0;
}
/**
 * Builds a map of threadKey -> "working" | "waiting" matching Desktop's
 * running / active-in-background / paused-waiting semantics, including
 * rolling up active child delegates (subagents / side chats / delegatedFrom)
 * onto non-archived, non-settled parent threads.
 */
export type ThreadRunningStateDeps = {
  readonly isThreadShellActive: (thread: Record<string, unknown> | null | undefined) => boolean;
  readonly resolveThreadBackgroundStatus: (
    thread: Record<string, unknown> | null | undefined,
  ) => "working" | "waiting" | null;
};

/**
 * Builds a map of threadKey -> "working" | "waiting" matching Desktop's
 * running / active-in-background / paused-waiting semantics, including
 * rolling up active child delegates (subagents / side chats / delegatedFrom)
 * onto non-archived, non-settled parent threads.
 */
export function buildSidebarBackgroundStatusMap(
  allThreads: ReadonlyMap<string, Thread>,
  deps: Pick<ThreadRunningStateDeps, "resolveThreadBackgroundStatus">,
): Map<string, "working" | "waiting"> {
  const result = new Map<string, "working" | "waiting">();
  const queue: string[] = [];

  for (const [key, thread] of allThreads) {
    if (!thread) continue;
    const candidate = thread as unknown as HostApprovalThreadCandidate;
    if (isHostApprovalThreadArchived(candidate)) continue;
    const derived = deps.resolveThreadBackgroundStatus(thread as unknown as Record<string, unknown>);
    if (derived) {
      result.set(key, derived);
      if (derived === "working") {
        queue.push(key);
      }
    }
  }

  const visited = new Set<string>(queue);
  for (const childKey of queue) {
    const child = allThreads.get(childKey);
    if (!child) continue;
    for (const parentKey of directParentKeysOf(child)) {
      const parent = allThreads.get(parentKey);
      if (!parent) continue;
      const parentCandidate = parent as unknown as HostApprovalThreadCandidate;
      if (isHostApprovalThreadArchived(parentCandidate) || isHostApprovalThreadSettled(parentCandidate)) {
        continue;
      }
      if (result.get(parentKey) !== "working") {
        result.set(parentKey, "working");
      }
      if (!visited.has(parentKey)) {
        visited.add(parentKey);
        queue.push(parentKey);
      }
    }
  }

  return result;
}

function status(
  t: StatusThread,
  attention: Map<string, Attention>,
  isThreadShellActiveFn?: (thread: Record<string, unknown> | null | undefined) => boolean,
) {
  if (attention.has(keyOf(t)) || t.hasPendingApprovals || t.hasPendingUserInput) return 0;
  const states = [
    String(t.latestRun?.status ?? t.runtime?.latestRun?.status ?? "").toLowerCase(),
    String(t.status ?? t.runtime?.status ?? "").toLowerCase(),
  ];
  if (states.some((s) => s === "failed" || s === "error")) return 1;
  if (isThreadShellActiveFn) {
    if (isThreadShellActiveFn(t as unknown as Record<string, unknown>)) return 2;
    return 3;
  }
  const pendingBg = Array.isArray((t as Record<string, unknown>).pendingBackgroundTasks)
    ? ((t as Record<string, unknown>).pendingBackgroundTasks as unknown[]).length > 0
    : false;
  const runningSubagents =
    Number((t as Record<string, unknown>).runningSubagentCount ?? 0) > 0;
  if (
    states.some((s) => s === "running" || s === "starting" || s === "pending") ||
    Boolean(t.activeRunId ?? t.runtime?.activeRunId) ||
    Boolean((t as Record<string, unknown>).isWorking) ||
    Boolean((t as Record<string, unknown>).remoteWorking) ||
    Boolean((t as Record<string, unknown>).hasPendingChildRuns) ||
    pendingBg ||
    runningSubagents
  ) {
    return 2;
  }
  return 3;
}

type StatusTimes = Map<string, { bucket: number; changedAt: number }>;
// Match desktop's observed transition time. A later title edit must not move a chat
// within its current bucket. Run completion is not the thread's status timestamp.
function statusTimes(
  threads: readonly StatusThread[],
  attention: Map<string, Attention>,
  previous: StatusTimes = new Map(),
  isThreadShellActiveFn?: (thread: Record<string, unknown> | null | undefined) => boolean,
) {
  const next: StatusTimes = new Map();
  for (const thread of threads) {
    const key = keyOf(thread);
    const bucket = status(thread, attention, isThreadShellActiveFn);
    const last = previous.get(key);
    const changedAt =
      timestamp(thread.statusChangedAt) ||
      (last?.bucket === bucket && last.changedAt) ||
      timestamp(thread.latestRun?.updatedAt) ||
      timestamp(thread.latestTurn?.completedAt) ||
      timestamp(thread.updatedAt) ||
      timestamp(thread.createdAt) ||
      Date.now();
    next.set(key, { bucket, changedAt });
  }
  return next;
}

export function createStatusObserver(
  isThreadShellActiveFn?: (thread: Record<string, unknown> | null | undefined) => boolean,
) {
  let previous: StatusTimes | undefined;
  return (threads: readonly StatusThread[], attention: Map<string, Attention>) => {
    previous = statusTimes(threads, attention, previous, isThreadShellActiveFn);
    return previous;
  };
}

function sortRows(
  section: Section,
  settings: SectionSettings,
  times: StatusTimes,
  attention: Map<string, Attention>,
) {
  const pin = rank(settings.pins ?? []);
  const manual = rank(settings.order ?? []);
  section.rows.sort(({ item: a }, { item: b }) => {
    const left = a.thread,
      right = b.thread;
    const x = keyOf(left),
      y = keyOf(right);
    const priority = pin(x) - pin(y) || Number(b.pinned) - Number(a.pinned);
    if (priority) return priority;
    if (a.pinned && b.pinned) return section.mode === "custom" ? manual(x) - manual(y) : 0;
    const attnCmp = compareAttention(
      attentionFor(left, attention.get(x)),
      attentionFor(right, attention.get(y)),
    );
    if (attnCmp !== 0) return attnCmp;
    if (section.mode === "custom") return manual(x) - manual(y);
    const tie = () => x.localeCompare(y);
    if (section.mode === "alphabetical") {
      const leftTitle = settings.hideOrchestratorSuffix
        ? formatOrchestratorDisplayTitle(left.title)
        : left.title;
      const rightTitle = settings.hideOrchestratorSuffix
        ? formatOrchestratorDisplayTitle(right.title)
        : right.title;
      return (
        leftTitle.trim().localeCompare(rightTitle.trim(), undefined, { sensitivity: "base" }) ||
        tie()
      );
    }
    if (section.mode === "status") {
      const first = times.get(x)!;
      const second = times.get(y)!;
      return first.bucket - second.bucket || second.changedAt - first.changedAt || tie();
    }
    const field = section.mode === "created_at" ? "createdAt" : "updatedAt";
    return Date.parse(right[field]) - Date.parse(left[field]) || tie();
  });
}

export function organise(
  items: readonly ThreadListRowItem[],
  threads: Map<string, Thread>,
  prefs: Preferences,
  groups: Map<string, ThreadGroup>,
  attention: Map<string, Attention>,
  projects: Map<string, Project> | null,
  selected: string | null,
  settledCount: number,
  children: readonly ThreadListRowItem[] = [],
  observe = statusTimes,
  strings?: Pick<MobileSidebarStrings, "shelfPending" | "shelfEverything" | "shelfWorking" | "shelfSnoozed" | "shelfSettled">,
) {
  const hiddenSections = new Set((prefs.hiddenSections ?? []).filter((k) => k !== "pending"));
  const hiddenProjects = new Set(prefs.hiddenProjects ?? []);
  const hiddenThreads = new Set(prefs.hiddenThreads ?? []);
  const sections = new Map<string, Section>();
  const projectKeysBySection = new Map<string, string[]>();
  function add(key: string, name: string, group?: ThreadGroup) {
    const settings = prefs.sections[key];
    const collapsed = settings?.collapsed ?? ["working", "snoozed", "settled"].includes(key);
    const section: Section = {
      type: "infinity-section",
      key,
      name,
      ...(group ? { group } : {}),
      collapsed,
      rows: [],
      count: 0,
      mode: settings?.mode ?? prefs.mode,
    };
    sections.set(key, section);
    return section;
  }
  add("pending", shelfLabel("pending", strings));
  if (projects) {
    for (const [projKey, project] of projects.entries()) {
      const key = "project:" + project.key;
      const existingKeys = projectKeysBySection.get(key) ?? [];
      if (!existingKeys.includes(projKey)) existingKeys.push(projKey);
      projectKeysBySection.set(key, existingKeys);
      if (!sections.has(key)) add(key, project.name);
      sections.get(key)!.projectKeys = existingKeys;
    }
  } else {
    for (const g of groups.values()) add(groupKey(g), g.name, g);
  }
  for (const id of ["everything", "working", "snoozed", "settled"] as const) {
    add(id, shelfLabel(id, strings));
  }
  const pinned = (key: string) => Number(!!prefs.sections[key]?.pinned);
  const order = rank(prefs.order);
  const compare = (a: Section, b: Section) =>
    pinned(b.key) - pinned(a.key) || order(a.key) - order(b.key);
  const pickedInbox = selectInboxRow(items, threads);
  const inboxKey = pickedInbox?.inboxKey ?? null;
  const pending = sections.get("pending")!;
  const leading: ThreadListRowItem[] = [];
  let shelf = "everything";
  let inboxWasInSettled = false;
  for (const item of items) {
    if (item.type === "list-pending") {
      leading.push(item);
      continue;
    }
    if (item.type === "list-working-shelf") shelf = "working";
    if (item.type === "list-snoozed-shelf") shelf = "snoozed";
    if (item.type === "list-settled-shelf") shelf = "settled";
    if (item.type !== "list-thread") continue;
    const key = keyOf(item.item.thread);
    if (key === inboxKey) {
      if (shelf === "settled") inboxWasInSettled = true;
      continue;
    }
    const thread = threads.get(key) ?? item.item.thread;
    const projKey = projectKeyOf(thread);
    if (hiddenThreads.has(key) || hiddenProjects.has(projKey)) continue;
    const alert = attention.get(key);
    const parked = shelf === "settled" || shelf === "snoozed";
    let section = sections.get(shelf)!;
    if (!parked) {
      const project = projects?.get(projKey);
      if (projects) {
        const id = "project:" + (project?.key ?? projKey);
        section = sections.get(id) ?? add(id, project?.name ?? thread.projectId);
        if (!section.projectKeys?.includes(projKey)) {
          section.projectKeys = [...(section.projectKeys ?? []), projKey];
        }
      } else {
        const id = membership(prefs, thread);
        const custom = id && sections.get("custom:" + id);
        if (custom) section = custom;
      }
    }
    if (
      alert &&
      (parked
        ? alert.question
        : !prefs.sections[section.key]?.keepPending && compare(pending, section) <= 0)
    )
      section = pending;
    if (hiddenSections.has(section.key)) continue;
    section.rows.push({ ...item, item: { ...item.item, thread } });
  }
  const effectiveSettledCount = inboxWasInSettled ? Math.max(0, settledCount - 1) : settledCount;
  const ordered = [...sections.values()]
    .filter((section) => {
      if (hiddenSections.has(section.key)) return false;
      if (
        section.projectKeys?.length &&
        section.projectKeys.every((pk) => hiddenProjects.has(pk))
      ) {
        return false;
      }
      return (
        section.rows.length ||
        (section.key === "settled" && effectiveSettledCount > 0) ||
        section.group
      );
    })
    .sort(compare);
  const rows: (ThreadListRowItem | Section)[] = [
    ...(pickedInbox ? [pickedInbox.inboxRow] : []),
    ...leading,
  ];
  const owners = new Map<string, Section>();
  const times = observe(
    ordered.flatMap((section) =>
      section.mode === "status" ? section.rows.map((row) => row.item.thread) : [],
    ),
    attention,
  );
  for (const s of ordered) {
    s.count = s.key === "settled" ? effectiveSettledCount : s.rows.length;
    const settings = prefs.sections[s.key] ?? {};
    sortRows(s, settings, times, attention);
    rows.push(s);
    for (const row of s.rows) {
      const key = keyOf(row.item.thread);
      owners.set(key, s);
      if (
        !s.collapsed ||
        key === selected ||
        (attention.has(key) && settings.keepPending)
      ) {
        if (settings.hideOrchestratorSuffix) {
          const displayTitle = formatOrchestratorDisplayTitle(row.item.thread.title);
          if (displayTitle !== row.item.thread.title) {
            rows.push({
              ...row,
              item: {
                ...row.item,
                thread: { ...row.item.thread, title: displayTitle },
              },
            });
            continue;
          }
        }
        rows.push(row);
      }
    }
  }
  return {
    rows,
    owners,
    ordered: rows.filter((item): item is Section => item.type === "infinity-section"),
  };
}
