import { useIsFocused } from "@react-navigation/native";
import { fetch as nativeFetch } from "expo/fetch";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { useThreadShells } from "../../state/entities";
import { DEFAULT_MOMENTO_BASE_URL } from "./momento-bridge.mjs";
import {
  RUNNING_TASK_STATUSES,
  createMomentoApiClient,
  extractThreadIdFromLink,
  filterAdrsByScope,
  filterQuestionsByScope,
  hasConflictingQuestionEnvs,
  isApprovalQuestion,
  isPendingAdrSignOff,
  isQuestionExpired,
  isReadyForTestQuestion,
  isTransientMomentoSyncError,
  parseThreadRef,
  resolveProjectKey,
  scopeItemsToThreadTree,
  selectFeedTasks,
  type AdrSummary,
  type Context,
  type Feed,
  type Question,
} from "./momento-api-client.mjs";
import { deriveWidgetScope, parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import {
  collectDescendantThreadKeys,
  createInbox,
  deriveThreadFeedFromSource,
  makeFeedScopeKey,
  mergeThreadKeys,
  selectScopedQuestions,
} from "./inbox";
import { syncDelay } from "./attention";
import {
  areAttentionMapsEqual,
  buildThreadAttentionMap,
  type RowAttentionSummary,
  type ThreadAttentionCandidate,
} from "./rowAttention";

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
export const findMomentoProjectFeed = inbox.findProjectFeed;
export const setMomentoFeed = inbox.setFeed;
export const clearMomentoFeeds = inbox.clearFeeds;
export const isMomentoFeedStale = inbox.isFeedStale;
export const upsertMomentoQuestion = inbox.upsertQuestion;
export const refreshMomento = inbox.refresh;
export const subscribeMomentoAdrRefresh = inbox.subscribeAdrRefresh;
export { makeFeedScopeKey };

const ICON_FETCH_CONCURRENCY = 4;
const MAX_ICON_CACHE_ENTRIES = 512;
const MAX_ICON_CACHE_BYTES = 16 * 1024 * 1024;
const MAX_ICON_ATTEMPTED_ENTRIES = 512;

export function isMomentoApiIconUrl(url: unknown, baseOrigin: string = origin): boolean {
  if (typeof url !== "string") return false;
  const trimmed = url.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("/api/")) return true;
  try {
    const base = new URL(baseOrigin);
    const parsed = new URL(trimmed);
    return parsed.origin === base.origin && parsed.pathname.startsWith("/api/");
  } catch {
    return false;
  }
}

function resolveRawIconUri(rawUrl: unknown, baseOrigin: string): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  if (trimmed.startsWith("/")) {
    if (trimmed.startsWith("//") || /[\u0000-\u001f\u007f\\\s]/.test(trimmed)) return null;
    try {
      const base = new URL(baseOrigin);
      if (base.protocol !== "https:") return null;
      const resolved = new URL(trimmed, base.origin);
      if (resolved.origin !== base.origin || resolved.username || resolved.password) return null;
      return resolved.href;
    } catch {
      return null;
    }
  }
  return trimmed;
}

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
  isReadyForTestQuestion,
  isPendingAdrSignOff,
  isQuestionExpired,
  parseThreadRef,
  parseT3ThreadHref,
};

function areAdrSummariesEqual(a: ReadonlyArray<AdrSummary>, b: ReadonlyArray<AdrSummary>): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const aa = a[i];
    const ab = b[i];
    if (aa === ab) continue;
    if (!aa || !ab) return false;
    if (
      aa.id !== ab.id ||
      aa.status !== ab.status ||
      aa.revision !== ab.revision ||
      aa.updated_at !== ab.updated_at ||
      aa.title !== ab.title
    ) {
      return false;
    }
    if (JSON.stringify(aa) !== JSON.stringify(ab)) return false;
  }
  return true;
}

const getQuestionsSnapshot = () => inbox.getSnapshot().questions;
const getAdrsSnapshot = () => inbox.getAdrs();

export function useMomentoQuestions() {
  return useSyncExternalStore(inbox.subscribe, getQuestionsSnapshot);
}

function computeExpiredFingerprint(
  questions: ReadonlyArray<Question>,
  now: number,
): string {
  let count = 0;
  let fingerprint = "";
  for (const q of questions) {
    if (isQuestionExpired(q, now)) {
      count += 1;
      fingerprint += (fingerprint ? "\0" : "") + String(q.id);
    }
  }
  return count === 0 ? "0" : `${count}:${fingerprint}`;
}

export function useMomentoThreadAttentionMap(
  threads: ReadonlyArray<ThreadAttentionCandidate>,
  now: number,
) {
  const questions = useMomentoQuestions();
  const adrs = useSyncExternalStore(inbox.subscribeAdrs, getAdrsSnapshot);
  const lastAttentionMapRef = useRef<{ map: ReadonlyMap<string, RowAttentionSummary> } | null>(null);
  const expiredFingerprint = useMemo(
    () => computeExpiredFingerprint(questions, now),
    [questions, now],
  );
  const nextMap = useMemo(
    () => buildThreadAttentionMap(questions, threads, rowAttentionDeps, now, adrs),
    // Depend on expiredFingerprint instead of raw `now` so 1s clock ticks never trigger
    // full O(Q * T) attention rebuilds when no question has crossed its expiry boundary,
    // while passing the real `now` whenever an expiry boundary is actually crossed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [questions, adrs, threads, expiredFingerprint],
  );
  const existing = lastAttentionMapRef.current;
  if (
    existing &&
    areAttentionMapsEqual(existing.map, nextMap)
  ) {
    return existing.map;
  }
  lastAttentionMapRef.current = { map: nextMap };
  return nextMap;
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
  const directFeed = useSyncExternalStore(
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
  const getFallbackFeedSourceSnapshot = useCallback(
    () => (derivedScope === "thread" ? inbox.findProjectFeed<Feed>(resolvedProjectKey) : undefined),
    [derivedScope, resolvedProjectKey],
  );
  const fallbackFeedSource = useSyncExternalStore(
    inbox.subscribeFeed,
    getFallbackFeedSourceSnapshot,
  );
  const feed = useMemo(() => {
    if (directFeed) return directFeed;
    if (derivedScope !== "thread" || !fallbackFeedSource) return undefined;
    return deriveThreadFeedFromSource(
      fallbackFeedSource,
      {
        scopeItemsToThreadTree,
        selectFeedTasks,
        runningStatuses: RUNNING_TASK_STATUSES,
      },
      {
        threadId,
        chatKey,
        environmentId,
        projectKey: resolvedProjectKey,
        subtaskThreadKeys: hostDescendantThreadKeys,
      },
    ) as Feed | undefined;
  }, [
    directFeed,
    derivedScope,
    fallbackFeedSource,
    threadId,
    chatKey,
    environmentId,
    resolvedProjectKey,
    hostDescendantThreadKeys,
  ]);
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
  const [rawAdrs, setRawAdrs] = useState<AdrSummary[]>([]);
  const rawProjectIcons = useMemo(() => {
    const map: Record<string, string> = {};
    const addIcon = (key?: string | null, url?: string | null) => {
      if (typeof key !== "string" || !key.trim()) return;
      const resolvedUrl = resolveRawIconUri(url, origin);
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
    for (const adr of rawAdrs) {
      const adrRecord = adr as AdrSummary & {
        project_key?: string | null;
        project_icon_url?: string | null;
        icon_url?: string | null;
      };
      addIcon(adrRecord?.project_key ?? adrRecord?.project, adrRecord?.project_icon_url ?? adrRecord?.icon_url);
    }
    return map;
  }, [snapshot.questions, feed, rawAdrs]);
  const [resolvedIconDataUris, setResolvedIconDataUris] = useState<Record<string, string | null>>({});
  const fetchedIconAttemptedRef = useRef<Set<string>>(new Set());
  const wasPausedRef = useRef(false);
  const currentIsPaused = Boolean(snapshot.paused);
  useEffect(() => {
    if (currentIsPaused && !wasPausedRef.current) {
      fetchedIconAttemptedRef.current.clear();
      setResolvedIconDataUris((prev) => (Object.keys(prev).length ? {} : prev));
    }
    wasPausedRef.current = currentIsPaused;
  }, [currentIsPaused]);
  const neededApiIconUrlsSig = useMemo(() => {
    const urls = new Set<string>();
    for (const rawUrl of Object.values(rawProjectIcons)) {
      if (isMomentoApiIconUrl(rawUrl, origin)) urls.add(rawUrl);
    }
    return [...urls].sort().join("\0");
  }, [rawProjectIcons]);
  useEffect(() => {
    if (!focused || currentIsPaused || !neededApiIconUrlsSig) return undefined;
    if (typeof client?.fetchProjectIconDataUri !== "function") return undefined;
    const needed = neededApiIconUrlsSig
      .split("\0")
      .filter((url) => url && !fetchedIconAttemptedRef.current.has(url));
    if (needed.length === 0) return undefined;

    const ac = new AbortController();
    const startedUrls: string[] = [];
    const completedUrls = new Set<string>();
    for (const url of needed) {
      fetchedIconAttemptedRef.current.add(url);
      while (fetchedIconAttemptedRef.current.size > MAX_ICON_ATTEMPTED_ENTRIES) {
        const oldest = fetchedIconAttemptedRef.current.values().next().value;
        if (oldest === undefined) break;
        fetchedIconAttemptedRef.current.delete(oldest);
      }
      startedUrls.push(url);
    }

    const writeEntry = (url: string, dataUri: string | null) => {
      completedUrls.add(url);
      setResolvedIconDataUris((prev) => {
        if (prev[url] === dataUri) return prev;
        const entryBytes = typeof dataUri === "string" ? dataUri.length * 2 : 0;
        if (entryBytes > MAX_ICON_CACHE_BYTES) return prev;
        const next: Record<string, string | null> = { ...prev, [url]: dataUri };
        const keys = Object.keys(next);
        let totalBytes = 0;
        for (const k of keys) {
          const val = next[k];
          if (typeof val === "string") totalBytes += val.length * 2;
        }
        let dropCount = 0;
        while (
          (keys.length - dropCount > MAX_ICON_CACHE_ENTRIES || totalBytes > MAX_ICON_CACHE_BYTES)
          && keys.length - dropCount > 1
        ) {
          const evicted = keys[dropCount];
          if (evicted === undefined || evicted === url) break;
          const evictedVal = next[evicted];
          if (typeof evictedVal === "string") totalBytes -= evictedVal.length * 2;
          fetchedIconAttemptedRef.current.delete(evicted);
          dropCount += 1;
        }
        if (dropCount > 0) {
          const trimmed: Record<string, string | null> = {};
          for (let i = dropCount; i < keys.length; i += 1) {
            const k = keys[i];
            if (k !== undefined) trimmed[k] = next[k] ?? null;
          }
          return trimmed;
        }
        return next;
      });
    };

    let cursor = 0;
    const runWorker = async () => {
      while (!ac.signal.aborted) {
        const index = cursor;
        cursor += 1;
        if (index >= startedUrls.length) return;
        const url = startedUrls[index];
        if (!url) continue;
        try {
          const dataUri = await client.fetchProjectIconDataUri(url, ac.signal);
          if (ac.signal.aborted) {
            fetchedIconAttemptedRef.current.delete(url);
            return;
          }
          writeEntry(url, typeof dataUri === "string" && dataUri.trim() ? dataUri.trim() : null);
        } catch {
          if (ac.signal.aborted) {
            fetchedIconAttemptedRef.current.delete(url);
            return;
          }
          writeEntry(url, null);
        }
      }
    };

    const workerCount = Math.min(ICON_FETCH_CONCURRENCY, startedUrls.length);
    for (let i = 0; i < workerCount; i += 1) {
      void runWorker();
    }

    return () => {
      ac.abort();
      for (const url of startedUrls) {
        if (!completedUrls.has(url)) {
          fetchedIconAttemptedRef.current.delete(url);
        }
      }
    };
  }, [focused, currentIsPaused, neededApiIconUrlsSig]);
  const projectIcons = useMemo(() => {
    const map: Record<string, string> = {};
    for (const [key, rawUrl] of Object.entries(rawProjectIcons)) {
      if (isMomentoApiIconUrl(rawUrl, origin)) {
        const dataUri = resolvedIconDataUris[rawUrl];
        if (typeof dataUri === "string" && dataUri.trim()) {
          map[key] = dataUri.trim();
        }
        // Never expose raw unauthenticated Momento /api/... icon URLs to <Image>.
        continue;
      }
      map[key] = rawUrl;
    }
    return map;
  }, [rawProjectIcons, resolvedIconDataUris]);
  const fetchAdrs = useCallback(async (signal?: AbortSignal) => {
    try {
      const res = await client.listAdrs(
        derivedScope === "inbox"
          ? { status: "proposed", limit: 100 }
          : (resolvedProjectKey ? { project: resolvedProjectKey, status: "proposed", limit: 100 } : { status: "proposed", limit: 100 }),
        signal,
      );
      if (signal?.aborted) return;
      const nextAdrs = Array.isArray(res?.adrs) ? res.adrs : [];
      setRawAdrs((prev) => (areAdrSummariesEqual(prev, nextAdrs) ? prev : nextAdrs));
    } catch {
      // Graceful fallback: missing/failing /api/v1/adrs must never pause Momento sync.
    }
  }, [derivedScope, resolvedProjectKey]);
  useEffect(() => {
    if (!focused) return;
    const ac = new AbortController();
    void fetchAdrs(ac.signal);
    const unsubscribeAdr = inbox.subscribeAdrRefresh(() => void fetchAdrs(ac.signal));
    const timer = setInterval(() => void fetchAdrs(ac.signal), 30_000);
    return () => {
      ac.abort();
      unsubscribeAdr();
      clearInterval(timer);
    };
  }, [focused, fetchAdrs]);
  const adrs = useMemo(
    () =>
      filterAdrsByScope(
        rawAdrs.filter(isPendingAdrSignOff),
        {
          scope: derivedScope,
          projectKey,
          projectAliases,
        },
      ),
    [rawAdrs, derivedScope, projectKey, projectAliases],
  );
  const refresh = inbox.retry;
  const resolve = inbox.resolve;
  return useMemo(() => {
    return { ...snapshot, questions, adrs, refreshAdrs: fetchAdrs, feed, focused, refresh, resolve, projectIcons };
  }, [snapshot, questions, adrs, fetchAdrs, feed, focused, refresh, resolve, projectIcons]);
}
