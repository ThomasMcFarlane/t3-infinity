import { useIsFocused } from "@react-navigation/native";
import { fetch as nativeFetch } from "expo/fetch";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState } from "react-native";
import { DEFAULT_MOMENTO_BASE_URL } from "./momento-bridge.mjs";
import {
  createMomentoApiClient,
  filterQuestionsByScope,
  isTransientMomentoSyncError,
  resolveProjectKey,
  type Context,
  type Feed,
} from "./momento-api-client.mjs";
import { createInbox } from "./inbox";
import { syncDelay } from "./attention";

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
    let current: AbortController | undefined;
    const unsubscribe = inbox.watchFeed((signal) => {
      current?.abort();
      const request = new AbortController();
      current = request;
      const cancel = () => request.abort();
      signal.addEventListener("abort", cancel, { once: true });
      void client
        .loadPinnedFeedData(context, request.signal)
        .then((data) => {
          if (!request.signal.aborted) setFeed({ scope, data });
        })
        .catch(() => {
          /* Retain the last task feed until the next live update. */
        })
        .finally(() => signal.removeEventListener("abort", cancel));
    });
    return () => {
      unsubscribe();
      current?.abort();
    };
  }, [focused, threadId, environmentId, workspacePath, scope]);
  return { ...snapshot, feed, focused, refresh: inbox.retry, resolve: inbox.resolve };
}
