import type { createMomentoApiClient, filterQuestionsByScope, Question } from "./momento-api-client.mjs";

type Client = Pick<
  ReturnType<typeof createMomentoApiClient>,
  "listQuestions" | "startLiveUpdates" | "resetAuthBackoff"
>;
type Snapshot = { questions: Question[]; paused?: string; retrying?: boolean };
type Listener = () => void;
type RefreshSource = "poll" | "retry";
export type ThreadLineageNode = {
  readonly environmentId: string;
  readonly id: string;
  readonly lineage?: { readonly parentThreadId?: string | null } | null;
  readonly delegatedFrom?: { readonly environmentId: string; readonly threadId: string } | null;
};

function nonEmptyTrimmed(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/**
 * Collect transitive descendant thread keys (`env:threadId`) for the given
 * parent thread using native T3 host lineage (`lineage.parentThreadId` and
 * `delegatedFrom`). Cycle-safe and strictly scoped to the parent->child direction.
 */
export function collectDescendantThreadKeys(
  threads: ReadonlyArray<ThreadLineageNode> | null | undefined,
  {
    threadId,
    environmentId,
    chatKey,
  }: {
    threadId?: string | null;
    environmentId?: string | null;
    chatKey?: string | null;
  } = {},
): string[] {
  if (!Array.isArray(threads) || threads.length === 0) return [];
  const cleanChatKey = nonEmptyTrimmed(chatKey);
  const cleanThreadId = nonEmptyTrimmed(threadId);
  const cleanEnvId = nonEmptyTrimmed(environmentId);
  const seedKey = cleanChatKey ?? (cleanEnvId && cleanThreadId ? `${cleanEnvId}:${cleanThreadId}` : cleanThreadId);
  if (!seedKey) return [];

  const childrenByParent = new Map<string, Set<string>>();
  const addEdge = (parentKey: string, childKey: string) => {
    if (!parentKey || !childKey || parentKey === childKey) return;
    let children = childrenByParent.get(parentKey);
    if (!children) {
      children = new Set();
      childrenByParent.set(parentKey, children);
    }
    children.add(childKey);
  };

  for (const thread of threads) {
    const childId = nonEmptyTrimmed(thread?.id);
    if (!childId) continue;
    const childEnv = nonEmptyTrimmed(thread?.environmentId);
    const childKey = childEnv ? `${childEnv}:${childId}` : childId;

    const lineageParentId = nonEmptyTrimmed(thread?.lineage?.parentThreadId);
    if (lineageParentId) {
      const parentKey = childEnv ? `${childEnv}:${lineageParentId}` : lineageParentId;
      addEdge(parentKey, childKey);
    }

    const delegatedParentId = nonEmptyTrimmed(thread?.delegatedFrom?.threadId);
    if (delegatedParentId) {
      const delegatedEnv = nonEmptyTrimmed(thread?.delegatedFrom?.environmentId) ?? childEnv;
      const parentKey = delegatedEnv ? `${delegatedEnv}:${delegatedParentId}` : delegatedParentId;
      addEdge(parentKey, childKey);
    }
  }

  const visited = new Set<string>([seedKey]);
  const queue: string[] = [seedKey];
  const descendants: string[] = [];
  while (queue.length > 0) {
    const current = queue.shift()!;
    const children = childrenByParent.get(current);
    if (!children) continue;
    for (const childKey of children) {
      if (visited.has(childKey)) continue;
      visited.add(childKey);
      descendants.push(childKey);
      queue.push(childKey);
    }
  }
  return descendants;
}

export function mergeThreadKeys(
  ...lists: ReadonlyArray<ReadonlyArray<string> | null | undefined>
): string[] {
  const out = new Set<string>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const key of list) {
      const clean = nonEmptyTrimmed(key);
      if (clean) out.add(clean);
    }
  }
  return [...out];
}

export type QuestionScope = {
  scope?: "inbox" | "project" | "thread";
  threadId?: string | null;
  environmentId?: string | null;
  chatKey?: string | null;
  projectKey?: string | null;
  projectAliases?: readonly string[];
  subtaskThreadKeys?: readonly string[];
  issueIds?: readonly string[];
};

export function selectScopedQuestions(
  questions: Question[],
  filter: typeof filterQuestionsByScope,
  {
    scope = "thread",
    threadId,
    environmentId,
    chatKey,
    projectKey,
    projectAliases,
    subtaskThreadKeys,
    issueIds,
  }: QuestionScope = {},
): Question[] {
  const cleanThreadId = typeof threadId === "string" && threadId.trim() ? threadId.trim() : undefined;
  const cleanEnvId = typeof environmentId === "string" && environmentId.trim() ? environmentId.trim() : undefined;
  const cleanChatKey = typeof chatKey === "string" && chatKey.trim()
    ? chatKey.trim()
    : cleanThreadId && cleanEnvId
      ? `${cleanEnvId}:${cleanThreadId}`
      : undefined;
  const cleanProjectKey = typeof projectKey === "string" && projectKey.trim() ? projectKey.trim() : undefined;
  if (scope === "inbox") {
    return filter(questions, { scope: "inbox" }).filter(
      (q) => q.status === undefined || q.status === "open",
    );
  }
  if (scope === "project") {
    if (!cleanProjectKey && !cleanThreadId && !cleanChatKey) return [];
    return filter(questions, {
      scope: "project",
      projectKey: cleanProjectKey,
      projectAliases: projectAliases ? [...projectAliases] : undefined,
      threadId: cleanThreadId,
      environmentId: cleanEnvId,
      chatKey: cleanChatKey,
      subtaskThreadKeys: subtaskThreadKeys ? [...subtaskThreadKeys] : undefined,
    }).filter((q) => q.status === undefined || q.status === "open");
  }
  if (!cleanThreadId && !cleanChatKey) return [];
  return filter(questions, {
    scope: "thread",
    threadId: cleanThreadId,
    environmentId: cleanEnvId,
    chatKey: cleanChatKey,
    subtaskThreadKeys: subtaskThreadKeys ? [...subtaskThreadKeys] : undefined,
    issueIds: issueIds ? [...issueIds] : undefined,
  }).filter((q) => q.status === undefined || q.status === "open");
}

function reason(error: unknown) {
  const status = error && typeof error === "object" && "status" in error ? error.status : null;
  if (status === 401 || status === 403) return "Momento could not authorise this device.";
  if (typeof status === "number") return "Momento returned HTTP " + status + ".";
  return "Could not refresh all questions. Check the connection to Momento.";
}

// One inbox per app. Navigation changes only the task feed, never the question scope.
export function createInbox(
  client: Client,
  filter: typeof filterQuestionsByScope,
  delay: (error: unknown, attempt: number) => number | null,
) {
  const listeners = new Set<Listener>();
  const feeds = new Set<(signal: AbortSignal, source?: RefreshSource) => void>();
  let snapshot: Snapshot = { questions: [] };
  let synced = false;
  let session: AbortController | undefined;
  let refresh: (retry?: boolean) => void = () => {};
  const settled = new Set<string>();

  function publish(next: Snapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function start() {
    const controller = new AbortController();
    session = controller;
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let streamError: string | undefined;
    let pending = false;
    let queued = false;
    let waitingForPoll = false;
    let retryRequested = false;

    async function readQuestions() {
      if (signal.aborted || waitingForPoll || timer !== undefined) return;
      if (pending) {
        queued = true;
        return;
      }
      queued = false;
      pending = true;
      try {
        const items = await client.listQuestions({ status: "open" }, signal);
        if (signal.aborted) return;
        // Publish only a complete snapshot. Even merging a partial read can
        // replace a cached question with an incomplete version of the same id.
        const meta = items?.__fetchMeta;
        if (!Array.isArray(items) || meta?.truncated || meta?.complete === false || meta?.failedCount) {
          throw new Error("Incomplete inbox");
        }
        const open = filter(items, { scope: "inbox", requireValidRows: true }).filter(
          (q) => q.status === undefined || q.status === "open",
        );
        const ids = new Set(open.map((q) => q.id));
        for (const id of settled) if (!ids.has(id)) settled.delete(id);
        attempt = 0;
        synced = true;
        const questions = open.filter((q) => !settled.has(q.id));
        publish(streamError ? { questions, paused: streamError } : { questions });
      } catch (error) {
        if (signal.aborted || retryRequested) return;
        // A scheduled retry covers events received during the failed read
        // and the backoff. Only a user retry can bring that deadline forward.
        queued = false;
        const wait = delay(error, attempt++);
        if (wait === null) {
          // The live client's periodic poll is the recovery deadline. Neither
          // events nor reconnects can restart the exhausted retry sequence.
          waitingForPoll = true;
          publish({ questions: snapshot.questions, paused: reason(error) });
        } else {
          timer = setTimeout(() => {
            timer = undefined;
            void readQuestions();
          }, wait);
        }
      } finally {
        pending = false;
        retryRequested = false;
        if (queued) void readQuestions();
      }
    }

    function update(source?: RefreshSource) {
      if (signal.aborted) return;
      if (source === "poll") waitingForPoll = false;
      // Each scope coalesces its own reads, independently of question retries.
      void readQuestions();
      for (const feed of feeds) feed(signal, source);
    }
    refresh = (retry) => {
      if (retry) {
        waitingForPoll = false;
        retryRequested = pending;
        clearTimeout(timer);
        timer = undefined;
        client.resetAuthBackoff();
        attempt = 0;
        if (snapshot.paused) publish({ ...snapshot, retrying: true });
      }
      update(retry ? "retry" : undefined);
    };
    update();
    const stop = client.startLiveUpdates({
      onOpen() {
        if (signal.aborted) return;
        streamError = undefined;
        update();
      },
      onRefresh: update,
      onError(error) {
        // Polling can succeed while the event stream is still unauthorised.
        if (signal.aborted || (error?.status !== 401 && error?.status !== 403)) return;
        streamError = reason(error);
        publish({ questions: snapshot.questions, paused: streamError });
      },
    });
    return () => {
      controller.abort();
      stop();
      clearTimeout(timer);
      session = undefined;
      refresh = () => {};
    };
  }

  return {
    start,
    getSnapshot: () => snapshot,
    hasSynced: () => synced,
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    watchFeed(feed: (signal: AbortSignal) => Promise<void>) {
      // Each focused scope owns its request. A burst of changes needs only
      // one follow-up after that request has had a chance to publish.
      let current: AbortController | undefined;
      let queued = false;
      let attempt = 0;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let waitingForPoll = false;
      let active: AbortSignal | undefined;

      function resetBackoff() {
        clearTimeout(timer);
        timer = undefined;
        waitingForPoll = false;
        attempt = 0;
      }
      function cancel() {
        active?.removeEventListener("abort", cancel);
        active = undefined;
        current?.abort();
        current = undefined;
        queued = false;
        resetBackoff();
      }
      async function update(signal: AbortSignal, source?: RefreshSource) {
        if (signal.aborted) return;
        if (active !== signal) {
          active = signal;
          signal.addEventListener("abort", cancel, { once: true });
        }
        if (source === "retry") resetBackoff();
        if (source === "poll") waitingForPoll = false;
        if (timer !== undefined || waitingForPoll) return;
        if (current) {
          queued = true;
          return;
        }
        const request = new AbortController();
        current = request;
        queued = false;
        try {
          await feed(request.signal);
          if (!request.signal.aborted) attempt = 0;
        } catch (error) {
          if (request.signal.aborted) return;
          // The retry covers events queued during this read and its cooldown.
          queued = false;
          const wait = delay(error, attempt++);
          if (wait === null) waitingForPoll = true;
          else {
            timer = setTimeout(() => {
              timer = undefined;
              void update(signal);
            }, wait);
          }
        } finally {
          if (current === request) {
            current = undefined;
            if (queued && !request.signal.aborted) void update(signal);
          }
        }
      }
      feeds.add(update);
      if (session) void update(session.signal);
      return () => {
        feeds.delete(update);
        cancel();
      };
    },
    retry: () => refresh(true),
    resolve(id: string) {
      settled.add(id);
      publish({ ...snapshot, questions: snapshot.questions.filter((q) => q.id !== id) });
      refresh();
    },
  };
}
