import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, RuntimeRequestId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderApprovalOption } from "@t3tools/contracts/providerPolicy";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { connectedEnvironmentIdsAtom } from "../../state/presentation";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { PendingApprovalCard } from "../threads/PendingApprovalCard";
import { serialiseApprovalUserInput } from "./host-approvals.mjs";
import { resolveProjectNameForAttention } from "./projectIconMatch";
import {
  bridgeApprovalUserInput,
  capHydratedApprovalThreads,
  deriveShellHostPendingSnapshot,
  earliestHostApprovalExpiryMs,
  filterExternalInboxHostApprovals,
  isUserInputApprovalCandidateThread,
  MAX_HYDRATED_HOST_APPROVAL_THREADS,
  MAX_HYDRATED_USER_INPUT_PROBE_THREADS,
  mergeHydratedHostApprovalsWithShellFallback,
  resolveHostApprovalExpiryMs,
  resolveHostApprovalProjectLabel,
  selectInboxApprovalThreads,
  summarizeHostPendingRequests,
  type BridgedApprovalUserInputResponse,
  type HostPendingRequestItem,
  type InboxHostApprovalEntry,
  type ResolvedHostPendingCounts,
} from "./hostApprovals";

type RawInboxHostApproval = {
  readonly thread: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  };
  readonly title: string;
  readonly projectId: string;
  readonly approval: ThreadPendingApproval;
  readonly userInputResponse?: BridgedApprovalUserInputResponse | null;
  readonly expiresAtMs?: number | null;
};

type HostPendingSnapshot = {
  readonly loadedThreadKeys: ReadonlySet<string>;
  readonly approvals: ReadonlyArray<RawInboxHostApproval>;
  readonly userInputs: ReadonlyArray<HostPendingRequestItem>;
};

const EMPTY_RAW_APPROVALS: ReadonlyArray<RawInboxHostApproval> = [];
const EMPTY_RAW_USER_INPUTS: ReadonlyArray<HostPendingRequestItem> = [];
const EMPTY_LOADED_KEYS: ReadonlySet<string> = new Set<string>();
const EMPTY_SNAPSHOT: HostPendingSnapshot = {
  loadedThreadKeys: EMPTY_LOADED_KEYS,
  approvals: EMPTY_RAW_APPROVALS,
  userInputs: EMPTY_RAW_USER_INPUTS,
};

const emptyRawApprovalsAtom = Atom.make<ReadonlyArray<RawInboxHostApproval>>(EMPTY_RAW_APPROVALS);

let previousShellSnapshot: HostPendingSnapshot = EMPTY_SNAPSHOT;
let previousShellWithBridgedSnapshot: HostPendingSnapshot = EMPTY_SNAPSHOT;
let previousHydratedSnapshot: HostPendingSnapshot = EMPTY_SNAPSHOT;

const MAX_EXPIRY_TIMER_MS = 2_147_483_647;

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) {
    if (!b.has(key)) return false;
  }
  return true;
}

function stabilizeHostPendingSnapshot(
  previous: HostPendingSnapshot,
  loadedThreadKeys: ReadonlySet<string>,
  nextApprovals: ReadonlyArray<RawInboxHostApproval>,
  nextUserInputs: ReadonlyArray<HostPendingRequestItem>,
): HostPendingSnapshot {
  if (loadedThreadKeys.size === 0 && nextApprovals.length === 0 && nextUserInputs.length === 0) {
    return EMPTY_SNAPSHOT;
  }
  const sameApprovals =
    nextApprovals.length === previous.approvals.length &&
    nextApprovals.every((entry, idx) => {
      const old = previous.approvals[idx]!;
      const sameApproval =
        old.userInputResponse === null && entry.userInputResponse === null && old.approval === entry.approval
          ? true
          : old.approval.requestId === entry.approval.requestId &&
            old.approval.requestKind === entry.approval.requestKind &&
            old.approval.responseCapability === entry.approval.responseCapability &&
            old.approval.detail === entry.approval.detail &&
            old.approval.appName === entry.approval.appName &&
            old.approval.reason === entry.approval.reason &&
            old.userInputResponse?.questionId === entry.userInputResponse?.questionId;
      return (
        sameApproval &&
        old.title === entry.title &&
        old.projectId === entry.projectId &&
        old.expiresAtMs === entry.expiresAtMs &&
        old.thread.environmentId === entry.thread.environmentId &&
        old.thread.threadId === entry.thread.threadId
      );
    });
  const sameUserInputs =
    nextUserInputs.length === previous.userInputs.length &&
    nextUserInputs.every((entry, idx) => {
      const old = previous.userInputs[idx]!;
      return (
        old.requestId === entry.requestId &&
        old.status === entry.status &&
        old.expiresAtMs === entry.expiresAtMs &&
        old.thread.environmentId === entry.thread.environmentId &&
        old.thread.threadId === entry.thread.threadId
      );
    });
  if (
    sameApprovals &&
    sameUserInputs &&
    sameStringSet(loadedThreadKeys, previous.loadedThreadKeys)
  ) {
    return previous;
  }
  return {
    loadedThreadKeys,
    approvals: sameApprovals ? previous.approvals : nextApprovals,
    userInputs: sameUserInputs ? previous.userInputs : nextUserInputs,
  };
}

/**
 * Lightweight shell-only host pending summary atom (mo-xyf6sj P0-2).
 * Reads ONLY `threadShellsAtom` + `connectedEnvironmentIdsAtom` and NEVER mounts
 * per-thread `environmentThreadDetails.pendingRequestsAtom` subscriptions in the
 * background when the sidebar is visible or the pill is collapsed.
 */
const shellHostPendingSnapshotAtom = Atom.make((get): HostPendingSnapshot => {
  const threads = get(environmentThreadShells.threadShellsAtom);
  const connectedEnvironmentIds = get(connectedEnvironmentIdsAtom);
  const derived = deriveShellHostPendingSnapshot(threads, {
    connectedEnvironmentIds: new Set(connectedEnvironmentIds),
  });
  const nextApprovals: RawInboxHostApproval[] = derived.approvals.map((entry) => ({
    thread: {
      environmentId: entry.thread.environmentId as EnvironmentId,
      threadId: entry.thread.threadId as ThreadId,
    },
    title: entry.title,
    projectId: entry.projectId,
    approval: {
      requestId: entry.approval.requestId as RuntimeRequestId,
      requestKind: (entry.approval.requestKind || "permission") as ThreadPendingApproval["requestKind"],
      createdAt: entry.approval.createdAt,
      ...(entry.approval.appName ? { appName: entry.approval.appName } : {}),
      ...(entry.approval.detail ? { detail: entry.approval.detail } : {}),
      ...(entry.approval.reason ? { reason: entry.approval.reason } : {}),
      options: [] as ReadonlyArray<ProviderApprovalOption>,
      responseCapability: "not_resumable",
    },
    userInputResponse: null,
    expiresAtMs: entry.expiresAtMs,
  }));
  const snapshot = stabilizeHostPendingSnapshot(
    previousShellSnapshot,
    derived.loadedThreadKeys,
    nextApprovals,
    derived.userInputs,
  );
  previousShellSnapshot = snapshot;
  return snapshot;
});

/**
 * Collapsed Inbox pill approvals atom (mo-xyf6sj P0-2 + R1 B3).
 * Starts from shell-derived approval summaries (0 detail WS syncs for normal
 * approval threads or idle threads) and probes ONLY the tiny bounded set of
 * threads with pending `user_input` requests (capped to 8) so approval-style
 * `user_input` prompts (Keywarden SSH, Cloudwarden `secret_request`,
 * agent-resource limit raises) still surface accurately on the Inbox pill.
 */
const shellWithBridgedUserInputsSnapshotAtom = Atom.make((get): HostPendingSnapshot => {
  const shellSnapshot = get(shellHostPendingSnapshotAtom);
  const threads = get(environmentThreadShells.threadShellsAtom);
  const connectedEnvironmentIds = get(connectedEnvironmentIdsAtom);
  const userInputCandidates = capHydratedApprovalThreads(
    selectInboxApprovalThreads(threads, null, {
      connectedEnvironmentIds: new Set(connectedEnvironmentIds),
    }).filter(isUserInputApprovalCandidateThread),
    MAX_HYDRATED_USER_INPUT_PROBE_THREADS,
  );
  if (userInputCandidates.length === 0) {
    previousShellWithBridgedSnapshot = shellSnapshot;
    return shellSnapshot;
  }

  const probedLoadedKeys = new Set<string>(shellSnapshot.loadedThreadKeys);
  const probedKeys = new Set<string>();
  const bridgedApprovals: RawInboxHostApproval[] = [];
  const hydratedUserInputs: HostPendingRequestItem[] = [];
  for (const thread of userInputCandidates) {
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    const pendingRequests = get(environmentThreadDetails.pendingRequestsAtom(ref));
    if (!pendingRequests) continue;
    const detailStatus = get(environmentThreadDetails.statusAtom(ref));
    const key = `${thread.environmentId}:${thread.id}`;
    const hasAnyRequest =
      (pendingRequests.approvals?.length ?? 0) > 0 ||
      (pendingRequests.userInputs?.length ?? 0) > 0;
    if (detailStatus === "live" || hasAnyRequest) {
      probedLoadedKeys.add(key);
      probedKeys.add(key);
    }
    const summary = thread.source?.pendingRuntimeRequest ?? null;
    for (const userInput of pendingRequests.userInputs ?? []) {
      const bridged = bridgeApprovalUserInput(
        userInput,
        serialiseApprovalUserInput,
        {
          environmentId: thread.environmentId,
          threadId: thread.id,
          threadTitle: thread.title ?? "",
        },
        summary,
      );
      if (!bridged) {
        hydratedUserInputs.push({
          thread: ref,
          requestId: userInput.requestId,
          status:
            "status" in userInput && typeof userInput.status === "string"
              ? userInput.status
              : null,
          expiresAtMs: resolveHostApprovalExpiryMs(userInput, summary),
        });
        continue;
      }
      const syntheticApproval: ThreadPendingApproval = {
        requestId: userInput.requestId as RuntimeRequestId,
        requestKind: "permission",
        createdAt: bridged.approval.createdAt,
        ...(bridged.approval.appName ? { appName: bridged.approval.appName } : {}),
        ...(bridged.approval.detail ? { detail: bridged.approval.detail } : {}),
        ...(bridged.approval.reason ? { reason: bridged.approval.reason } : {}),
        options: bridged.approval.options as ReadonlyArray<ProviderApprovalOption>,
        responseCapability: bridged.approval.responseCapability,
      };
      bridgedApprovals.push({
        thread: ref,
        title: thread.title ?? "",
        projectId: thread.projectId ?? "",
        approval: syntheticApproval,
        userInputResponse: bridged.userInputResponse,
        expiresAtMs: bridged.expiresAtMs,
      });
    }
  }

  if (probedKeys.size === 0 && bridgedApprovals.length === 0) {
    previousShellWithBridgedSnapshot = shellSnapshot;
    return shellSnapshot;
  }

  const nextApprovals =
    bridgedApprovals.length > 0
      ? [...shellSnapshot.approvals, ...bridgedApprovals]
      : shellSnapshot.approvals;
  const nextUserInputs = [
    ...shellSnapshot.userInputs.filter(
      (item) => !probedKeys.has(`${item.thread.environmentId}:${item.thread.threadId}`),
    ),
    ...hydratedUserInputs,
  ];
  const snapshot = stabilizeHostPendingSnapshot(
    previousShellWithBridgedSnapshot,
    probedLoadedKeys,
    nextApprovals,
    nextUserInputs,
  );
  previousShellWithBridgedSnapshot = snapshot;
  return snapshot;
});

const shellPendingApprovalsAtom = Atom.make(
  (get) => get(shellWithBridgedUserInputsSnapshotAtom).approvals,
);

/**
 * On-demand hydrated host pending snapshot atom (mo-xyf6sj P0-2 + R1 B2).
 * Mounted ONLY while the user has the Inbox Approvals tab open, and capped to
 * the most recently active candidate threads so background detail WS syncs stay
 * strictly bounded and tear down immediately on collapse or tab switch.
 * While a thread's details are still loading (`null`), or for candidates beyond
 * the hydration cap, shell-derived fallback rows are retained so the Approvals
 * drawer never flashes empty or self-closes on cold open.
 */
const hydratedHostPendingSnapshotAtom = Atom.make((get): HostPendingSnapshot => {
  // Use the unfiltered threadShellsAtom (matching Desktop src/patch-pending.py) so
  // subagents, delegated tasks, side chats, workflow steps, and scratch threads are included.
  const shellSnapshot = get(shellWithBridgedUserInputsSnapshotAtom);
  const threads = get(environmentThreadShells.threadShellsAtom);
  const connectedEnvironmentIds = get(connectedEnvironmentIdsAtom);
  const candidates = capHydratedApprovalThreads(
    selectInboxApprovalThreads(threads, null, {
      connectedEnvironmentIds: new Set(connectedEnvironmentIds),
    }),
    MAX_HYDRATED_HOST_APPROVAL_THREADS,
  );
  const loadedThreadKeys = new Set<string>();
  const hydratedApprovals: RawInboxHostApproval[] = [];
  const nextUserInputs: HostPendingRequestItem[] = [];
  for (const thread of candidates) {
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    // Only hydrated on-demand while the Approvals tab is actively open.
    const pendingRequests = get(environmentThreadDetails.pendingRequestsAtom(ref));
    if (!pendingRequests) continue;
    const detailStatus = get(environmentThreadDetails.statusAtom(ref));
    const hasAnyRequest =
      (pendingRequests.approvals?.length ?? 0) > 0 ||
      (pendingRequests.userInputs?.length ?? 0) > 0;
    // Treat empty pendingRequests as authoritative only when the detail subscription is live,
    // so a stale cached/synchronizing detail cannot hide a newly arrived approval.
    if (detailStatus === "live" || hasAnyRequest) {
      loadedThreadKeys.add(`${thread.environmentId}:${thread.id}`);
    }
    const summary = thread.source?.pendingRuntimeRequest ?? null;
    for (const approval of pendingRequests.approvals ?? []) {
      hydratedApprovals.push({
        thread: ref,
        title: thread.title ?? "",
        projectId: thread.projectId ?? "",
        approval,
        userInputResponse: null,
        expiresAtMs: resolveHostApprovalExpiryMs(approval, summary),
      });
    }
    for (const userInput of pendingRequests.userInputs ?? []) {
      const bridged = bridgeApprovalUserInput(
        userInput,
        serialiseApprovalUserInput,
        {
          environmentId: thread.environmentId,
          threadId: thread.id,
          threadTitle: thread.title ?? "",
        },
        summary,
      );
      if (!bridged) {
        nextUserInputs.push({
          thread: ref,
          requestId: userInput.requestId,
          status:
            "status" in userInput && typeof userInput.status === "string"
              ? userInput.status
              : null,
          expiresAtMs: resolveHostApprovalExpiryMs(userInput, summary),
        });
        continue;
      }
      const syntheticApproval: ThreadPendingApproval = {
        requestId: userInput.requestId as RuntimeRequestId,
        requestKind: "permission",
        createdAt: bridged.approval.createdAt,
        ...(bridged.approval.appName ? { appName: bridged.approval.appName } : {}),
        ...(bridged.approval.detail ? { detail: bridged.approval.detail } : {}),
        ...(bridged.approval.reason ? { reason: bridged.approval.reason } : {}),
        options: bridged.approval.options as ReadonlyArray<ProviderApprovalOption>,
        responseCapability: bridged.approval.responseCapability,
      };
      hydratedApprovals.push({
        thread: ref,
        title: thread.title ?? "",
        projectId: thread.projectId ?? "",
        approval: syntheticApproval,
        userInputResponse: bridged.userInputResponse,
        expiresAtMs: bridged.expiresAtMs,
      });
    }
  }
  const nextApprovals = mergeHydratedHostApprovalsWithShellFallback(
    shellSnapshot.approvals,
    hydratedApprovals,
    loadedThreadKeys,
  );
  const snapshot = stabilizeHostPendingSnapshot(
    previousHydratedSnapshot,
    loadedThreadKeys,
    nextApprovals,
    nextUserInputs,
  );
  previousHydratedSnapshot = snapshot;
  return snapshot;
});

const hydratedPendingApprovalsAtom = Atom.make(
  (get) => get(hydratedHostPendingSnapshotAtom).approvals,
);

export function useSidebarHostPendingRequests(nowMs: number): ResolvedHostPendingCounts {
  const snapshot = useAtomValue(shellWithBridgedUserInputsSnapshotAtom);
  const [tickNowMs, setTickNowMs] = useState(() => Date.now());
  const effectiveNowMs = Math.max(nowMs, tickNowMs);
  const nextExpiryMs = useMemo(() => {
    if (snapshot.approvals.length === 0 && snapshot.userInputs.length === 0) return null;
    return earliestHostApprovalExpiryMs(
      [...snapshot.approvals, ...snapshot.userInputs],
      effectiveNowMs,
    );
  }, [snapshot, effectiveNowMs]);
  useEffect(() => {
    if (nextExpiryMs === null) return undefined;
    const delay = Math.max(0, Math.min(MAX_EXPIRY_TIMER_MS, nextExpiryMs - Date.now()));
    const timer = setTimeout(() => setTickNowMs(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [nextExpiryMs]);

  return useMemo(
    () => summarizeHostPendingRequests(snapshot, effectiveNowMs),
    [snapshot, effectiveNowMs],
  );
}

export type ResolvedInboxHostApproval = InboxHostApprovalEntry<ThreadPendingApproval> & {
  readonly thread: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  };
};

const EMPTY_RESOLVED_APPROVALS: ReadonlyArray<ResolvedInboxHostApproval> = [];

export function useInboxHostApprovals({
  enabled,
  hydrateDetails = true,
  ownEnvironmentId,
  ownThreadId,
  ownApprovals,
  projects,
}: {
  enabled: boolean;
  hydrateDetails?: boolean;
  ownEnvironmentId?: string;
  ownThreadId?: string;
  ownApprovals?: ReadonlyArray<{ readonly id: string }>;
  projects: ReadonlyArray<EnvironmentProject>;
}): ReadonlyArray<ResolvedInboxHostApproval> {
  const sourceAtom = !enabled
    ? emptyRawApprovalsAtom
    : hydrateDetails
      ? hydratedPendingApprovalsAtom
      : shellPendingApprovalsAtom;
  const raw = useAtomValue(sourceAtom);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const nextExpiryMs = useMemo(
    () => (enabled ? earliestHostApprovalExpiryMs(raw, nowMs) : null),
    [enabled, raw, nowMs],
  );
  useEffect(() => {
    if (nextExpiryMs === null) return undefined;
    const delay = Math.max(0, Math.min(MAX_EXPIRY_TIMER_MS, nextExpiryMs - Date.now()));
    const timer = setTimeout(() => setNowMs(Date.now()), delay);
    return () => clearTimeout(timer);
  }, [nextExpiryMs]);

  return useMemo(() => {
    if (!enabled || raw.length === 0) return EMPTY_RESOLVED_APPROVALS;
    const ownEnv = ownEnvironmentId?.trim() ?? "";
    const ownTid = ownThreadId?.trim() ?? "";
    const external = raw
      .filter(
        (entry) =>
          !(ownEnv && ownTid && entry.thread.environmentId === ownEnv && entry.thread.threadId === ownTid),
      )
      .map((entry) => ({
        thread: entry.thread,
        title: entry.title,
        projectLabel: resolveHostApprovalProjectLabel(
          { environmentId: entry.thread.environmentId, projectId: entry.projectId },
          projects,
          resolveProjectNameForAttention,
        ),
        approval: entry.approval,
        userInputResponse: entry.userInputResponse ?? null,
        expiresAtMs: entry.expiresAtMs ?? null,
      }));
    return filterExternalInboxHostApprovals(ownApprovals, external, nowMs);
  }, [enabled, raw, ownEnvironmentId, ownThreadId, ownApprovals, projects, nowMs]);
}

export function InboxHostApprovalCard({ entry }: { entry: ResolvedInboxHostApproval }) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respondApproval = useAtomCommand(threadEnvironment.respondToApproval, {
    reportFailure: false,
  });
  const respondUserInput = useAtomCommand(threadEnvironment.respondToUserInput, {
    reportFailure: false,
  });
  const submittingRef = useRef(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    submittingRef.current = false;
    setSubmitted(false);
    setError(null);
  }, [entry.approval.requestId]);

  return (
    <View className="min-w-0 gap-2">
      {entry.title ? (
        <AppText className="font-t3-medium text-xs text-foreground-muted" numberOfLines={2}>
          From {entry.title}
        </AppText>
      ) : null}
      <PendingApprovalCard
        environmentId={entry.thread.environmentId}
        canOperateThread={canRespond}
        approval={entry.approval}
        respondingApprovalId={submitted ? entry.approval.requestId : null}
        onRespond={async (requestId, decision) => {
          if (!canRespond || submittingRef.current || submitted) return;
          submittingRef.current = true;
          setSubmitted(true);
          setError(null);
          let result;
          if (entry.userInputResponse) {
            const answerValue = entry.userInputResponse.decisionToAnswerValue[decision];
            if (!answerValue) {
              submittingRef.current = false;
              setSubmitted(false);
              setError("Unsupported approval decision for this prompt.");
              return;
            }
            result = await respondUserInput({
              environmentId: entry.thread.environmentId,
              input: {
                threadId: entry.thread.threadId,
                requestId,
                answers: { [entry.userInputResponse.questionId]: answerValue },
              },
            });
          } else {
            result = await respondApproval({
              environmentId: entry.thread.environmentId,
              input: { threadId: entry.thread.threadId, requestId, decision },
            });
          }
          if (result._tag === "Failure") {
            submittingRef.current = false;
            setSubmitted(false);
            if (!isAtomCommandInterrupted(result)) {
              const failure = squashAtomCommandFailure(result);
              setError(
                failure instanceof Error ? failure.message : "Failed to submit approval decision.",
              );
            }
          }
          // On Success, keep `submitted` true so buttons stay disabled until the
          // request clears from the server projection.
          return result;
        }}
      />
      {error !== null ? (
        <AppText
          accessibilityRole="alert"
          accessibilityLiveRegion="polite"
          className="font-sans text-sm text-danger-foreground"
        >
          {error}
        </AppText>
      ) : null}
    </View>
  );
}
