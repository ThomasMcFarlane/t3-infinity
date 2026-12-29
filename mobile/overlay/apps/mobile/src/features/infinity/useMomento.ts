import { useIsFocused } from "@react-navigation/native";
import { fetch as nativeFetch } from "expo/fetch";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { DEFAULT_MOMENTO_BASE_URL } from "./momento-bridge.mjs";
import {
  createMomentoApiClient,
  extractThreadIdFromLink,
  filterQuestionsByScope,
  hasConflictingQuestionEnvs,
  isApprovalQuestion,
  isQuestionExpired,
  isTransientMomentoSyncError,
  parseThreadRef,
  resolveProjectKey,
  type Context,
  type Feed,
} from "./momento-api-client.mjs";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import { createInbox, selectScopedQuestions } from "./inbox";
import { syncDelay } from "./attention";
import { buildThreadAttentionMap, type ThreadAttentionCandidate } from "./rowAttention";

const origin = process.env.EXPO_PUBLIC_MOMENTO_ORIGIN || DEFAULT_MOMENTO_BASE_URL;
export const client = createMomentoApiClient({
  origin,
  // expo/fetch supports streaming bodies. Spread reconnects across phones after a rollout.
  fetchImpl: async (url: string, init: RequestInit) => {
    if (url.includes("/api/v1/events") && !init.signal?.aborted) {
      await new Promise((resolve) => setTimeout(resolve, Math.round(Math.random() * 250)));
    }
    return nativeFetch(url, init);
  },
});

const inbox = createInbox(client, filterQuestionsByScope, (error, attempt) =>
  syncDelay(error, isTransientMomentoSyncError(error), attempt),
);

export const subscribeMomento = inbox.subscribe;
export const getMomentoSnapshot = inbox.getSnapshot;

const rowAttentionDeps = {
  extractThreadIdFromLink,
  hasConflictingQuestionEnvs,
  isApprovalQuestion,
  isQuestionExpired,
  parseThreadRef,
  parseT3ThreadHref,
};

export function useMomentoQuestions() {
  return useSyncExternalStore(inbox.subscribe, () => inbox.getSnapshot().questions);
}

export function useMomentoThreadAttentionMap(threads: ReadonlyArray<ThreadAttentionCandidate>) {
  const questions = useMomentoQuestions();
  return useMemo(
    () => buildThreadAttentionMap(questions, threads, rowAttentionDeps),
    [questions, threads],
  );
}

export function startMomento() {
  let stop = AppState.currentState === "active" ? inbox.start() : undefined;
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") stop ??= inbox.start();
    else {
      stop?.();
      stop = undefined;
    }
  });
  return () => {
    subscription.remove();
    stop?.();
  };
}

export function useMomento({ threadId, environmentId, workspacePath }: Partial<Context>) {
  const focused = useIsFocused();
  const snapshot = useSyncExternalStore(inbox.subscribe, inbox.getSnapshot);
  const scope = JSON.stringify([environmentId, threadId, workspacePath]);
  const [lastFeed, setFeed] = useState<{ scope: string; data: Feed }>();
  const feed = lastFeed?.scope === scope ? lastFeed.data : undefined;
  const questions = useMemo(
    () =>
      selectScopedQuestions(snapshot.questions, filterQuestionsByScope, {
        threadId,
        environmentId,
        subtaskThreadKeys: feed?.treeThreadKeys,
        issueIds: feed?.activeTreeIssueIds,
      }),
    [snapshot.questions, threadId, environmentId, feed?.treeThreadKeys, feed?.activeTreeIssueIds],
  );
  useEffect(() => {
    if (!focused) return;
    const context: Context = threadId
      ? {
          scope: "thread",
          threadId,
          environmentId,
          workspacePath,
          chatKey: environmentId ? environmentId + ":" + threadId : undefined,
        }
      : { scope: "inbox" };
    if (context.scope === "thread") {
      context.projectKey = resolveProjectKey(context);
      if (!context.projectKey) return;
    }
    return inbox.watchFeed(async (signal) => {
      const data = await client.loadPinnedFeedData(context, signal);
      if (signal.aborted) return;
      // Publish healthy projects and cached fallbacks before scheduling a retry.
      setFeed({ scope, data });
      if (data.unavailable) throw new Error("Some Momento tasks are unavailable.");
    });
  }, [focused, threadId, environmentId, workspacePath, scope]);
  return { ...snapshot, questions, feed, focused, refresh: inbox.retry, resolve: inbox.resolve };
}
