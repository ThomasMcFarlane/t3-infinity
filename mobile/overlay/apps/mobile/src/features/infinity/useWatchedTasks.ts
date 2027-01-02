import { useIsFocused } from "@react-navigation/native";
import { useEffect, useMemo, useState } from "react";
import { AppState } from "react-native";
import {
  WATCHED_ISSUES_DEFAULT_LIMIT,
  isMomentoAuthError,
  isWatchedIssueIgnoredEvent,
  isWatchedIssueRefreshEvent,
  type WatchedIssue,
} from "./momento-api-client.mjs";
import { client as sharedClient } from "./useMomento";

const SSE_FALLBACK_COALESCE_MS = 500;

export interface WatchedTasksState {
  readonly items: WatchedIssue[];
  readonly loading: boolean;
  readonly syncPaused: boolean;
  readonly origin: string;
  readonly truncated: boolean;
}

interface WatchedTasksSnapshot {
  readonly threadId: string;
  readonly items: WatchedIssue[];
  readonly loading: boolean;
  readonly syncPaused: boolean;
}

function isAuthError(err: unknown): boolean {
  if (isMomentoAuthError(err)) return true;
  const status = err && typeof err === "object" && "status" in err ? err.status : null;
  return status === 401 || status === 403;
}

function watchedIssuesEqual(a: ReadonlyArray<WatchedIssue>, b: ReadonlyArray<WatchedIssue>): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const ia = a[i];
    const ib = b[i];
    if (ia === ib) continue;
    if (!ia || !ib) return false;
    if (
      ia.issue_id !== ib.issue_id ||
      ia.status !== ib.status ||
      ia.title !== ib.title ||
      ia.updated_at !== ib.updated_at ||
      ia.progress !== ib.progress ||
      ia.priority !== ib.priority ||
      ia.lease_expired !== ib.lease_expired ||
      ia.lease_expires_at !== ib.lease_expires_at ||
      ia.thread_link !== ib.thread_link
    ) {
      return false;
    }
  }
  return true;
}

export function useWatchedTasks(threadId?: string | null): WatchedTasksState {
  const focused = useIsFocused();
  const [appActive, setAppActive] = useState(() => AppState.currentState === "active");
  const cleanThreadId = typeof threadId === "string" ? threadId.trim() : "";

  const [snapshot, setSnapshot] = useState<WatchedTasksSnapshot>(() => {
    if (!cleanThreadId) {
      return { threadId: "", items: [], loading: false, syncPaused: false };
    }
    const cached = sharedClient.getCachedWatchedIssues(cleanThreadId);
    return {
      threadId: cleanThreadId,
      items: cached ?? [],
      loading: !cached,
      syncPaused: false,
    };
  });

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (nextState) => {
      setAppActive(nextState === "active");
    });
    return () => {
      subscription.remove();
    };
  }, []);

  useEffect(() => {
    if (!cleanThreadId) {
      setSnapshot({ threadId: "", items: [], loading: false, syncPaused: false });
      return undefined;
    }

    const cached = sharedClient.getCachedWatchedIssues(cleanThreadId);
    setSnapshot({
      threadId: cleanThreadId,
      items: cached ?? [],
      loading: !cached,
      syncPaused: false,
    });

    if (!focused || !appActive) {
      return undefined;
    }

    let disposed = false;
    const abortController = new AbortController();
    let inFlight = false;
    let pendingRefresh = false;
    let lastEventRefreshAt = 0;
    let needsRecoveryRefresh = false;

    const load = async () => {
      if (disposed) return;
      if (inFlight) {
        pendingRefresh = true;
        return;
      }
      inFlight = true;
      try {
        do {
          pendingRefresh = false;
          try {
            const next = await sharedClient.fetchWatchedIssues(
              { threadKey: cleanThreadId, includeCompleted: true, limit: WATCHED_ISSUES_DEFAULT_LIMIT },
              abortController.signal,
            );
            if (disposed) return;
            needsRecoveryRefresh = false;
            setSnapshot((prev) => {
              if (
                prev.threadId === cleanThreadId &&
                prev.syncPaused === false &&
                prev.loading === false &&
                watchedIssuesEqual(prev.items, next)
              ) {
                return prev;
              }
              return {
                threadId: cleanThreadId,
                items: next,
                syncPaused: false,
                loading: false,
              };
            });
          } catch (err) {
            const isAbort = Boolean(err && typeof err === "object" && "name" in err && err.name === "AbortError");
            if (disposed || isAbort) return;
            const authErr = isAuthError(err);
            needsRecoveryRefresh = true;
            setSnapshot((prev) => ({
              threadId: cleanThreadId,
              items: authErr ? [] : (prev.threadId === cleanThreadId ? prev.items : []),
              syncPaused: true,
              loading: false,
            }));
            if (authErr) return;
          }
        } while (pendingRefresh && !disposed);
      } finally {
        inFlight = false;
      }
    };

    void load();

    const stopLive = sharedClient.startLiveUpdates({
      onEvent: (evt, _id, eventName) => {
        if (isWatchedIssueRefreshEvent(evt, eventName)) {
          lastEventRefreshAt = Date.now();
          void load();
          return true;
        }
        if (isWatchedIssueIgnoredEvent(evt, eventName)) {
          return true;
        }
        return false;
      },
      onRefresh: (reason) => {
        if (reason !== "poll" && lastEventRefreshAt > 0 && (Date.now() - lastEventRefreshAt) < SSE_FALLBACK_COALESCE_MS) {
          return;
        }
        void load();
      },
      onOpen: () => {
        if (!disposed && needsRecoveryRefresh) {
          lastEventRefreshAt = 0;
          void load();
        }
      },
      onError: () => {
        if (!disposed) {
          needsRecoveryRefresh = true;
          setSnapshot((prev) =>
            prev.threadId === cleanThreadId
              ? { ...prev, syncPaused: true }
              : prev,
          );
        }
      },
    });

    return () => {
      disposed = true;
      abortController.abort();
      stopLive();
    };
  }, [cleanThreadId, focused, appActive]);

  const sameThread = snapshot.threadId === cleanThreadId;
  const cachedForThread = !sameThread && cleanThreadId
    ? sharedClient.getCachedWatchedIssues(cleanThreadId)
    : null;
  const items = sameThread ? snapshot.items : (cachedForThread ?? []);
  const loading = sameThread ? snapshot.loading : (Boolean(cleanThreadId) && !cachedForThread);
  const syncPaused = sameThread ? snapshot.syncPaused : false;

  return useMemo(
    () => ({
      items,
      loading,
      syncPaused,
      origin: sharedClient.origin,
      truncated: items.length >= WATCHED_ISSUES_DEFAULT_LIMIT,
    }),
    [items, loading, syncPaused],
  );
}
