import { useIsFocused } from "@react-navigation/native";
import { fetch as nativeFetch } from "expo/fetch";
import { createContext, useContext, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { DEFAULT_MOMENTO_BASE_URL } from "./momento-bridge.mjs";
import {
  createMomentoApiClient,
  filterQuestionsByScope,
  isMomentoAuthError,
  isTransientMomentoSyncError,
  pickHighestSeverityMomentoError,
  resolveProjectKey,
  type Context,
  type Feed,
  type Question,
} from "./momento-api-client.mjs";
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

type Snapshot = { questions: Question[]; feed?: Feed; paused?: boolean };
export const InboxContext = createContext<(Snapshot & { refresh: () => void }) | null>(null);

export function useMomento(
  { threadId, environmentId, workspacePath }: Partial<Context>,
  active = true,
) {
  const inbox = useContext(InboxContext);
  const shared = !threadId && inbox !== null;
  const focused = useIsFocused();
  const [snapshot, setSnapshot] = useState<Snapshot>({ questions: [] });
  const request = useRef<() => void>(() => {});
  useEffect(() => {
    if (!focused || shared || !active) return;
    const context: Context = threadId
      ? {
          scope: "thread",
          threadId,
          environmentId,
          workspacePath,
          chatKey: environmentId + ":" + threadId,
        }
      : { scope: "inbox" };
    context.projectKey = resolveProjectKey(context);
    function start() {
      const controller = new AbortController();
      const { signal } = controller;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let attempt = 0;
      let inFlight = false;
      let queued = false;
      async function refresh() {
        if (signal.aborted) return;
        if (inFlight) {
          queued = true;
          return;
        }
        inFlight = true;
        clearTimeout(timer);
        const [questions, tasks] = await Promise.allSettled([
          client.listQuestionsForThread(context, signal),
          client.loadPinnedFeedData(context, signal),
        ]);
        if (signal.aborted) return;
        const errors = [questions, tasks].flatMap((r) =>
          r.status === "rejected" ? [r.reason] : [],
        );
        const error = pickHighestSeverityMomentoError(errors);
        const failed = questions.status === "rejected" || isMomentoAuthError(error);
        const delay = failed
          ? syncDelay(error, isTransientMomentoSyncError(error), attempt)
          : null;
        attempt = failed ? attempt + 1 : 0;
        setSnapshot((previous) => {
          const feed = tasks.status === "fulfilled" ? tasks.value : previous.feed;
          return {
            feed,
            questions:
              questions.status === "fulfilled"
                ? filterQuestionsByScope(questions.value, {
                    ...context,
                    subtaskThreadKeys: feed?.treeThreadKeys,
                    issueIds: feed?.activeTreeIssueIds,
                  })
                : previous.questions,
            paused: failed && (delay === null || previous.paused),
          };
        });
        inFlight = false;
        if (queued) {
          queued = false;
          void refresh();
        } else if (delay !== null) timer = setTimeout(refresh, delay);
      }
      request.current = () => {
        client.resetAuthBackoff();
        attempt = 0;
        void refresh();
      };
      void refresh();
      const stop = client.startLiveUpdates({ onRefresh: refresh, onOpen: refresh });
      return () => {
        controller.abort();
        stop();
        clearTimeout(timer);
        request.current = () => {};
      };
    }
    let stop = AppState.currentState === "active" ? start() : undefined;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") stop = stop ?? start();
      else {
        stop?.();
        stop = undefined;
      }
    });
    return () => {
      subscription.remove();
      stop?.();
    };
  }, [focused, shared, active, threadId, environmentId, workspacePath]);
  return shared ? inbox : { ...snapshot, refresh: () => request.current() };
}
