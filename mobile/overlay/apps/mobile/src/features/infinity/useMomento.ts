import { useIsFocused } from "@react-navigation/native";
import { fetch as nativeFetch } from "expo/fetch";
import { useCallback, useEffect, useMemo, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { useThreadShells } from "../../state/entities";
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
import { deriveWidgetScope, parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import {
  collectDescendantThreadKeys,
  createInbox,
  makeFeedScopeKey,
  mergeThreadKeys,
  selectScopedQuestions,
} from "./inbox";
import { syncDelay } from "./attention";
import { buildThreadAttentionMap, type ThreadAttentionCandidate } from "./rowAttention";

export const MOMENTO_ORIGIN = process.env.EXPO_PUBLIC_MOMENTO_ORIGIN || DEFAULT_MOMENTO_BASE_URL;
const origin = MOMENTO_ORIGIN;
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
export const hasMomentoSynced = inbox.hasSynced;
export const subscribeMomentoFeed = inbox.subscribeFeed;
export const getMomentoFeed = inbox.getFeed;
export const setMomentoFeed = inbox.setFeed;
export const clearMomentoFeeds = inbox.clearFeeds;
export const isMomentoFeedStale = inbox.isFeedStale;
export { makeFeedScopeKey };

function isAuthError(error: unknown): boolean {
  const status = error && typeof error === "object" && "status" in error ? error.status : null;
  return status === 401 || status === 403;
}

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
  try {
    const data = await client.loadPinnedFeedData(fullContext, effectiveSignal);
    if (effectiveSignal.aborted) return undefined;
    inbox.setFeed(feedKey, data);
    return data;
  } catch (error) {
    if (!effectiveSignal.aborted && isAuthError(error)) {
      inbox.clearFeeds();
    }
    throw error;
  }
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

type UseMomentoInput = Partial<Context> & {
  threadTitle?: string | null;
};

export function useMomento({
  scope: explicitScope,
  threadId,
  threadTitle,
  environmentId,
  workspacePath,
  projectKey: explicitProjectKey,
  projectAliases: explicitProjectAliases,
}: UseMomentoInput) {
  const focused = useIsFocused();
  const threadShells = useThreadShells();
  const snapshot = useSyncExternalStore(inbox.subscribe, inbox.getSnapshot);
  const derivedScope = deriveWidgetScope({ scope: explicitScope, threadTitle });
  const chatKey = environmentId && threadId ? environmentId + ":" + threadId : undefined;
  const feedKey = makeFeedScopeKey({
    scope: derivedScope === "inbox" ? "inbox" : derivedScope,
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
  const hostDescendantThreadKeysSig =
    derivedScope === "inbox"
      ? ""
      : collectDescendantThreadKeys(threadShells, {
          threadId,
          environmentId,
          chatKey,
        }).join("\0");
  const hostDescendantThreadKeys = useMemo(
    () => (hostDescendantThreadKeysSig ? hostDescendantThreadKeysSig.split("\0") : []),
    [hostDescendantThreadKeysSig],
  );
  const resolvedProjectKey = useMemo(
    () =>
      derivedScope === "inbox"
        ? null
        : resolveProjectKey({
            scope: derivedScope,
            projectKey: explicitProjectKey,
            workspacePath,
          }),
    [derivedScope, explicitProjectKey, workspacePath],
  );
  const projectKey = feed?.project ?? resolvedProjectKey;
  const projectAliases = useMemo(() => {
    const aliases = new Set<string>();
    if (explicitProjectAliases) {
      for (const alias of explicitProjectAliases) {
        if (typeof alias === "string" && alias.trim()) aliases.add(alias.trim());
      }
    }
    if (resolvedProjectKey && resolvedProjectKey.trim()) aliases.add(resolvedProjectKey.trim());
    return aliases.size ? [...aliases] : undefined;
  }, [explicitProjectAliases, resolvedProjectKey]);
  const combinedSubtaskThreadKeys = useMemo(
    () => mergeThreadKeys(feed?.treeThreadKeys, hostDescendantThreadKeys),
    [feed?.treeThreadKeys, hostDescendantThreadKeys],
  );
  const questions = useMemo(
    () =>
      selectScopedQuestions(snapshot.questions, filterQuestionsByScope, {
        scope: derivedScope,
        threadId,
        environmentId,
        chatKey,
        projectKey,
        projectAliases,
        subtaskThreadKeys: combinedSubtaskThreadKeys,
        issueIds: derivedScope === "thread" ? feed?.activeTreeIssueIds : undefined,
      }),
    [
      snapshot.questions,
      derivedScope,
      threadId,
      environmentId,
      chatKey,
      projectKey,
      projectAliases,
      combinedSubtaskThreadKeys,
      feed?.activeTreeIssueIds,
    ],
  );
  useEffect(() => {
    if (!focused) return;
    const context: Context =
      derivedScope === "inbox"
        ? { scope: "inbox" }
        : {
            scope: derivedScope,
            threadId,
            environmentId,
            workspacePath,
            chatKey,
            projectKey: resolvedProjectKey,
            subtaskThreadKeys: hostDescendantThreadKeys,
          };
    if (context.scope !== "inbox" && !context.projectKey) return;
    return inbox.watchFeed(async (signal) => {
      const data = await client.loadPinnedFeedData(context, signal);
      if (signal.aborted) return;
      // Publish healthy projects and cached fallbacks into the shared global store
      // in-place before scheduling a retry, so switching threads never flashes empty.
      inbox.setFeed(feedKey, data);
      if (data.unavailable) throw new Error("Some Momento tasks are unavailable.");
    });
  }, [
    focused,
    derivedScope,
    threadId,
    environmentId,
    chatKey,
    workspacePath,
    resolvedProjectKey,
    hostDescendantThreadKeys,
    feedKey,
  ]);
  const projectIcons = useMemo(() => {
    const map: Record<string, string> = {};
    const resolveIconUri = (rawUrl?: string | null): string | null => {
      if (typeof rawUrl !== "string") return null;
      const trimmed = rawUrl.trim();
      if (!trimmed) return null;
      if (trimmed.startsWith("/")) {
        if (trimmed.startsWith("//") || /[\u0000-\u001f\u007f\\\s]/.test(trimmed)) return null;
        try {
          const base = new URL(origin);
          if (base.protocol !== "https:") return null;
          const resolved = new URL(trimmed, base.origin);
          if (resolved.origin !== base.origin || resolved.username || resolved.password) return null;
          return resolved.href;
        } catch {
          return null;
        }
      }
      return trimmed;
    };
    const addIcon = (key?: string | null, url?: string | null) => {
      if (typeof key !== "string" || !key.trim()) return;
      const resolvedUrl = resolveIconUri(url);
      if (!resolvedUrl) return;
      if (!Object.prototype.hasOwnProperty.call(map, key.trim())) {
        map[key.trim()] = resolvedUrl;
      }
    };
    if (feed?.projectIconUrls && typeof feed.projectIconUrls === "object") {
      for (const [key, url] of Object.entries(feed.projectIconUrls)) {
        addIcon(key, url);
      }
    }
    for (const q of snapshot.questions ?? []) {
      addIcon(q?.project_key ?? q?.project, q?.project_icon_url ?? q?.icon_url);
    }
    for (const task of feed?.activeTasks ?? []) {
      addIcon(task?.project_key ?? task?.project, task?.project_icon_url ?? task?.icon_url);
    }
    for (const task of feed?.waitingTasks ?? []) {
      addIcon(task?.project_key ?? task?.project, task?.project_icon_url ?? task?.icon_url);
    }
    return map;
  }, [snapshot.questions, feed]);
  return { ...snapshot, questions, feed, focused, refresh: inbox.retry, resolve: inbox.resolve, projectIcons };
}
