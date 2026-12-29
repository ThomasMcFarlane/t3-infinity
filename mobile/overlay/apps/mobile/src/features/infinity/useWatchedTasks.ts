import { useEffect, useState } from "react";
import { isWatchedIssueRefreshEvent, type WatchedIssue } from "./momento-api-client.mjs";
import { client as sharedClient } from "./useMomento";

export interface WatchedTasksState {
  readonly items: WatchedIssue[];
  readonly loading: boolean;
  readonly syncPaused: boolean;
  readonly origin: string;
}

export function useWatchedTasks(threadId?: string | null): WatchedTasksState {
  const cleanThreadId = typeof threadId === "string" ? threadId.trim() : "";
  const [items, setItems] = useState<WatchedIssue[]>(() => {
    if (!cleanThreadId) return [];
    return sharedClient.getCachedWatchedIssues(cleanThreadId) ?? [];
  });
  const [loading, setLoading] = useState<boolean>(() => {
    if (!cleanThreadId) return false;
    return !sharedClient.getCachedWatchedIssues(cleanThreadId);
  });
  const [syncPaused, setSyncPaused] = useState(false);

  useEffect(() => {
    if (!cleanThreadId) {
      setItems([]);
      setLoading(false);
      setSyncPaused(false);
      return undefined;
    }

    let disposed = false;
    const cached = sharedClient.getCachedWatchedIssues(cleanThreadId);
    if (cached) {
      setItems(cached);
      setLoading(false);
    } else {
      setItems([]);
      setLoading(true);
    }
    setSyncPaused(false);

    let abortController: AbortController | null = null;
    const load = async () => {
      if (disposed) return;
      abortController?.abort();
      abortController = new AbortController();
      try {
        const next = await sharedClient.fetchWatchedIssues(
          { threadKey: cleanThreadId, includeCompleted: true },
          abortController.signal,
        );
        if (disposed) return;
        setItems(next);
        setSyncPaused(false);
        setLoading(false);
      } catch (err) {
        const isAbort = Boolean(err && typeof err === "object" && "name" in err && err.name === "AbortError");
        if (disposed || isAbort) return;
        // Retain last-known-good watched items on transient errors.
        setSyncPaused(true);
        setLoading(false);
      }
    };

    void load();

    const stopLive = sharedClient.startLiveUpdates({
      onEvent: (evt, _id, eventName) => {
        if (isWatchedIssueRefreshEvent(evt, eventName)) {
          void load();
          return true;
        }
        return false;
      },
      onRefresh: () => {
        void load();
      },
      onOpen: () => {
        // Initial load already ran; reconnect triggers onRefresh from client.
      },
      onError: () => {
        if (!disposed) setSyncPaused(true);
      },
    });

    return () => {
      disposed = true;
      abortController?.abort();
      stopLive();
    };
  }, [cleanThreadId]);

  return {
    items,
    loading,
    syncPaused,
    origin: sharedClient.origin,
  };
}
