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
  earliestHostApprovalExpiryMs,
  filterExternalInboxHostApprovals,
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

let previousSnapshot: HostPendingSnapshot = EMPTY_SNAPSHOT;

const MAX_EXPIRY_TIMER_MS = 2_147_483_647;

function sameStringSet(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a.size !== b.size) return false;
  for (const key of a) {
    if (!b.has(key)) return false;
  }
  return true;
}

const allThreadsHostPendingSnapshotAtom = Atom.make((get): HostPendingSnapshot => {
  // Use the unfiltered threadShellsAtom (matching Desktop src/patch-pending.py) so
  // subagents, delegated tasks, side chats, workflow steps, and scratch threads are included.
  const threads = get(environmentThreadShells.threadShellsAtom);
  const connectedEnvironmentIds = get(connectedEnvironmentIdsAtom);
  const candidates = selectInboxApprovalThreads(threads, null, {
    connectedEnvironmentIds: new Set(connectedEnvironmentIds),
  });
  const loadedThreadKeys = new Set<string>();
  const nextApprovals: RawInboxHostApproval[] = [];
  const nextUserInputs: HostPendingRequestItem[] = [];
  for (const thread of candidates) {
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    // Only threads actively asking for approval or user input trigger a detail subscription.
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
      nextApprovals.push({
        thread: ref,
        title: thread.title,
        projectId: thread.projectId,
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
          threadTitle: thread.title,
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
      nextApprovals.push({
        thread: ref,
        title: thread.title,
        projectId: thread.projectId,
        approval: syntheticApproval,
        userInputResponse: bridged.userInputResponse,
        expiresAtMs: bridged.expiresAtMs,
      });
    }
  }
  if (loadedThreadKeys.size === 0 && nextApprovals.length === 0 && nextUserInputs.length === 0) {
    previousSnapshot = EMPTY_SNAPSHOT;
    return EMPTY_SNAPSHOT;
  }
  const sameApprovals =
    nextApprovals.length === previousSnapshot.approvals.length &&
    nextApprovals.every((entry, idx) => {
      const old = previousSnapshot.approvals[idx]!;
      const sameApproval =
        old.userInputResponse === null && entry.userInputResponse === null
          ? old.approval === entry.approval
          : old.approval.requestId === entry.approval.requestId &&
            old.approval.requestKind === entry.approval.requestKind &&
            old.approval.responseCapability === entry.approval.responseCapability &&
            old.approval.detail === entry.approval.detail &&
            old.approval.appName === entry.approval.appName &&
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
    nextUserInputs.length === previousSnapshot.userInputs.length &&
    nextUserInputs.every((entry, idx) => {
      const old = previousSnapshot.userInputs[idx]!;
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
    sameStringSet(loadedThreadKeys, previousSnapshot.loadedThreadKeys)
  ) {
    return previousSnapshot;
  }
  const snapshot: HostPendingSnapshot = {
    loadedThreadKeys,
    approvals: sameApprovals ? previousSnapshot.approvals : nextApprovals,
    userInputs: sameUserInputs ? previousSnapshot.userInputs : nextUserInputs,
  };
  previousSnapshot = snapshot;
  return snapshot;
});

const allThreadsPendingApprovalsAtom = Atom.make(
  (get) => get(allThreadsHostPendingSnapshotAtom).approvals,
);

export function useSidebarHostPendingRequests(nowMs: number): ResolvedHostPendingCounts {
  const snapshot = useAtomValue(allThreadsHostPendingSnapshotAtom);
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
  ownEnvironmentId,
  ownThreadId,
  ownApprovals,
  projects,
}: {
  enabled: boolean;
  ownEnvironmentId?: string;
  ownThreadId?: string;
  ownApprovals?: ReadonlyArray<{ readonly id: string }>;
  projects: ReadonlyArray<EnvironmentProject>;
}): ReadonlyArray<ResolvedInboxHostApproval> {
  const raw = useAtomValue(enabled ? allThreadsPendingApprovalsAtom : emptyRawApprovalsAtom);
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
