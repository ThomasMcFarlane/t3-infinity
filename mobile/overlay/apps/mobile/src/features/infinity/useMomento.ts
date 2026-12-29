import { useIsFocused } from "@react-navigation/native";
import { fetch as nativeFetch } from "expo/fetch";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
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
import { createInbox, makeFeedScopeKey } from "./inbox";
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
export const subscribeMomentoFeed = inbox.subscribeFeed;
export const getMomentoFeed = inbox.getFeed;
export const setMomentoFeed = inbox.setFeed;
export const isMomentoFeedStale = inbox.isFeedStale;
export { makeFeedScopeKey };

export async function prefetchMomentoFeed(context: Partial<Context>, signal?: AbortSignal) {
  const fullContext: Context = context.threadId
    ? {
        scope: "thread",
        threadId: context.threadId,
        environmentId: context.environmentId,
        workspacePath: context.workspacePath,
        chatKey: context.chatKey ?? (context.environmentId ? `${context.environmentId}:${context.threadId}` : context.threadId),
      }
    : { scope: "inbox" };
  if (fullContext.scope === "thread") {
    fullContext.projectKey = context.projectKey ?? resolveProjectKey(fullContext);
    if (!fullContext.projectKey) return undefined;
  }
  const feedKey = makeFeedScopeKey({
    scope: fullContext.scope,
    environmentId: fullContext.environmentId,
    threadId: fullContext.threadId,
  });
  const effectiveSignal = signal ?? new AbortController().signal;
  const data = await client.loadPinnedFeedData(fullContext, effectiveSignal);
  if (effectiveSignal.aborted) return undefined;
  inbox.setFeed(feedKey, data);
  return data;
}

const rowAttentionDeps = {
  extractThreadIdFromLink,
  hasConflictingQuestionEnvs,
  isApprovalQuestion,
  isQuestionExpired,
  parseThreadRef,
  parseT3ThreadHref,
};

const getQuestionsSnapshot = () => inbox.getSnapshot().questions;

export function useMomentoQuestions() {
  return useSyncExternalStore(inbox.subscribe, getQuestionsSnapshot);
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
  const feedKey = makeFeedScopeKey({
    scope: threadId ? "thread" : "inbox",
    environmentId,
    threadId,
  });
  const getFeedSnapshot = useCallback(
    () => inbox.getFeed<Feed>(feedKey),
    [feedKey],
  );
  const feed = useSyncExternalStore(
    inbox.subscribeFeed,
    getFeedSnapshot,
  );
  useEffect(() => {
    if (!focused) return;
    const context: Context = threadId
      ? {
          scope: "thread",
          threadId,
          environmentId,
          workspacePath,
          chatKey: environmentId + ":" + threadId,
        }
      : { scope: "inbox" };
    if (context.scope === "thread") {
      context.projectKey = resolveProjectKey(context);
      if (!context.projectKey) return;
    }
    return inbox.watchFeed(async (signal) => {
      const data = await client.loadPinnedFeedData(context, signal);
      if (signal.aborted) return;
      // Publish healthy projects and cached fallbacks into the shared global store
      // in-place before scheduling a retry, so switching threads never flashes empty.
      inbox.setFeed(feedKey, data);
      if (data.unavailable) throw new Error("Some Momento tasks are unavailable.");
    });
  }, [focused, threadId, environmentId, workspacePath, feedKey]);
  return { ...snapshot, feed, focused, refresh: inbox.retry, resolve: inbox.resolve };
}
