import { useAtomValue } from "@effect/atom-react";
import { AuthOrchestrationOperateScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import type { ThreadPendingApproval } from "@t3tools/client-runtime/state/thread-requests";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import * as Atom from "effect/reactivity/Atom";
import { useMemo, useState } from "react";
import { View } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { useEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  threadEnvironment,
} from "../../state/threads";
import { useAtomCommand } from "../../state/use-atom-command";
import { PendingApprovalCard } from "../threads/PendingApprovalCard";
import {
  filterExternalInboxHostApprovals,
  resolveHostApprovalProjectLabel,
  selectInboxApprovalThreads,
  type InboxHostApprovalEntry,
} from "./hostApprovals";

type RawInboxHostApproval = {
  readonly thread: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  };
  readonly title: string;
  readonly projectId: string;
  readonly approval: ThreadPendingApproval;
};

const EMPTY_RAW_APPROVALS: ReadonlyArray<RawInboxHostApproval> = [];

const emptyRawApprovalsAtom = Atom.make<ReadonlyArray<RawInboxHostApproval>>(EMPTY_RAW_APPROVALS);

let previousRawApprovals: ReadonlyArray<RawInboxHostApproval> = EMPTY_RAW_APPROVALS;

const allThreadsPendingApprovalsAtom = Atom.make((get) => {
  const threads = get(environmentThreadShells.liveNavigationThreadShellsAtom);
  const candidates = selectInboxApprovalThreads(threads);
  const next: RawInboxHostApproval[] = [];
  for (const thread of candidates) {
    const ref = { environmentId: thread.environmentId, threadId: thread.id };
    // Only threads actively asking for approval trigger a detail subscription.
    const pending = get(environmentThreadDetails.pendingRequestsAtom(ref))?.approvals ?? [];
    for (const approval of pending) {
      next.push({
        thread: ref,
        title: thread.title,
        projectId: thread.projectId,
        approval,
      });
    }
  }
  if (next.length === 0) {
    previousRawApprovals = EMPTY_RAW_APPROVALS;
    return EMPTY_RAW_APPROVALS;
  }
  if (
    next.length === previousRawApprovals.length &&
    next.every((entry, idx) => {
      const old = previousRawApprovals[idx]!;
      return (
        old.approval === entry.approval &&
        old.title === entry.title &&
        old.projectId === entry.projectId &&
        old.thread.environmentId === entry.thread.environmentId &&
        old.thread.threadId === entry.thread.threadId
      );
    })
  ) {
    return previousRawApprovals;
  }
  previousRawApprovals = next;
  return next;
});

export type ResolvedInboxHostApproval = InboxHostApprovalEntry<ThreadPendingApproval> & {
  readonly thread: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
  };
};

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
  return useMemo(() => {
    if (!enabled || raw.length === 0) return [];
    const ownEnv = ownEnvironmentId?.trim() ?? "";
    const ownTid = ownThreadId?.trim() ?? "";
    const external = raw
      .filter((entry) => !(ownEnv && ownTid && entry.thread.environmentId === ownEnv && entry.thread.threadId === ownTid))
      .map((entry) => ({
        thread: entry.thread,
        title: entry.title,
        projectLabel: resolveHostApprovalProjectLabel(
          { environmentId: entry.thread.environmentId, projectId: entry.projectId },
          projects,
        ),
        approval: entry.approval,
      }));
    return filterExternalInboxHostApprovals(ownApprovals, external);
  }, [enabled, raw, ownEnvironmentId, ownThreadId, ownApprovals, projects]);
}

export function InboxHostApprovalCard({ entry }: { entry: ResolvedInboxHostApproval }) {
  const canRespond = useEnvironmentScope(entry.thread.environmentId, AuthOrchestrationOperateScope);
  const respond = useAtomCommand(threadEnvironment.respondToApproval, { reportFailure: false });
  const [responding, setResponding] = useState(false);
  const [error, setError] = useState<string | null>(null);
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
        respondingApprovalId={responding ? entry.approval.requestId : null}
        onRespond={async (requestId, decision) => {
          if (!canRespond || responding) return;
          setResponding(true);
          setError(null);
          const result = await respond({
            environmentId: entry.thread.environmentId,
            input: { threadId: entry.thread.threadId, requestId, decision },
          });
          if (result._tag === "Failure" && !isAtomCommandInterrupted(result)) {
            const failure = squashAtomCommandFailure(result);
            setError(
              failure instanceof Error ? failure.message : "Failed to submit approval decision.",
            );
          }
          setResponding(false);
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
