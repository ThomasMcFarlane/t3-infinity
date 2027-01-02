import type {
  AdrSummary,
  createMomentoApiClient,
  filterQuestionsByScope,
  Question,
} from "./momento-api-client.mjs";

function deepEqualJson(a: unknown, b: unknown, depth = 0): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") return false;
  if (depth > 24) return false;
  const aIsArr = Array.isArray(a);
  if (aIsArr !== Array.isArray(b)) return false;
  if (aIsArr) {
    const arrA = a as unknown[];
    const arrB = b as unknown[];
    if (arrA.length !== arrB.length) return false;
    for (let i = 0; i < arrA.length; i += 1) {
      if (!deepEqualJson(arrA[i], arrB[i], depth + 1)) return false;
    }
    return true;
  }
  const objA = a as Record<string, unknown>;
  const objB = b as Record<string, unknown>;
  const keysA = Object.keys(objA);
  const keysB = Object.keys(objB);
  if (keysA.length !== keysB.length) return false;
  for (let i = 0; i < keysA.length; i += 1) {
    const k = keysA[i]!;
    if (!Object.prototype.hasOwnProperty.call(objB, k)) return false;
    if (!deepEqualJson(objA[k], objB[k], depth + 1)) return false;
  }
  return true;
}

function isAdrRefreshEvent(evt: unknown, eventName?: string | null): boolean {
  const e = evt && typeof evt === "object" ? (evt as Record<string, unknown>) : null;
  const rawType =
    (typeof e?.kind === "string" && e.kind.trim()) ||
    (typeof e?.type === "string" && e.type.trim()) ||
    (typeof eventName === "string" ? eventName.trim() : "");
  return rawType.toLowerCase().startsWith("adr.");
}

type Client = Pick<
  ReturnType<typeof createMomentoApiClient>,
  "listQuestions" | "startLiveUpdates" | "resetAuthBackoff"
> & Partial<Pick<ReturnType<typeof createMomentoApiClient>, "listAdrs">>;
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

function isAuthError(error: unknown): boolean {
  const status = error && typeof error === "object" && "status" in error ? error.status : null;
  return status === 401 || status === 403;
}

function reason(error: unknown) {
  if (isAuthError(error)) return "Momento could not authorise this device.";
  const status = error && typeof error === "object" && "status" in error ? error.status : null;
  if (typeof status === "number") return "Momento returned HTTP " + status + ".";
  return "Could not refresh all questions. Check the connection to Momento.";
}

export const DEFAULT_FEED_STALE_MS = 15_000;
export const DEFAULT_MAX_FEEDS = 200;

export type FeedCounts = {
  readonly running: number;
  readonly waiting: number;
  readonly readyForTest: number;
};

export type FeedEntry<TFeed = unknown> = {
  readonly data: TFeed;
  readonly updatedAt: number;
  readonly counts: FeedCounts;
};

export type FeedItemsSource<TTask = unknown> = {
  readonly project?: string | null;
  readonly allItems?: ReadonlyArray<TTask>;
  readonly projectIconUrls?: Record<string, string>;
};

export function deriveThreadFeedFromSource<TTask = unknown>(
  sourceFeed: FeedItemsSource<TTask> | null | undefined,
  deps: {
    scopeItemsToThreadTree: (
      items: ReadonlyArray<TTask>,
      options: {
        threadId?: string | null;
        chatKey?: string | null;
        environmentId?: string | null;
        subtaskThreadKeys?: ReadonlyArray<string>;
      },
    ) => {
      items: TTask[];
      treeIssueIds: string[];
      activeTreeIssueIds: string[];
      treeThreadKeys: string[];
    };
    selectFeedTasks: (items: ReadonlyArray<TTask>) => TTask[];
    runningStatuses: ReadonlySet<string>;
  },
  target: {
    threadId?: string | null;
    chatKey?: string | null;
    environmentId?: string | null;
    projectKey?: string | null;
    subtaskThreadKeys?: ReadonlyArray<string>;
  },
): {
  project: string | null;
  allItems: TTask[];
  scopedItems: TTask[];
  waitingTasks: TTask[];
  activeTasks: TTask[];
  treeIssueIds: string[];
  activeTreeIssueIds: string[];
  treeThreadKeys: string[];
  projectIconUrls?: Record<string, string>;
} | undefined {
  const allItems = sourceFeed?.allItems;
  if (!Array.isArray(allItems) || allItems.length === 0) return undefined;
  if (!target.threadId && !target.chatKey) return undefined;
  const tree = deps.scopeItemsToThreadTree(allItems, {
    threadId: target.threadId ?? null,
    chatKey: target.chatKey ?? null,
    environmentId: target.environmentId ?? null,
    subtaskThreadKeys: target.subtaskThreadKeys ?? [],
  });
  const scopedItems = Array.isArray(tree.items) ? tree.items : [];
  const runningTasks = deps.selectFeedTasks(scopedItems);
  const activeTasks: TTask[] = [];
  const waitingTasks: TTask[] = [];
  for (const task of runningTasks) {
    const status = task && typeof task === "object" && "status" in task ? String((task as { status?: unknown }).status ?? "") : "";
    if (deps.runningStatuses.has(status.toLowerCase())) activeTasks.push(task);
    else waitingTasks.push(task);
  }
  if (
    scopedItems.length === 0 &&
    activeTasks.length === 0 &&
    waitingTasks.length === 0 &&
    (!Array.isArray(tree.activeTreeIssueIds) || tree.activeTreeIssueIds.length === 0)
  ) {
    return undefined;
  }
  return {
    project: sourceFeed?.project ?? target.projectKey ?? null,
    allItems: [...allItems],
    scopedItems,
    waitingTasks,
    activeTasks,
    treeIssueIds: Array.isArray(tree.treeIssueIds) ? tree.treeIssueIds : [],
    activeTreeIssueIds: Array.isArray(tree.activeTreeIssueIds) ? tree.activeTreeIssueIds : [],
    treeThreadKeys: Array.isArray(tree.treeThreadKeys) ? tree.treeThreadKeys : [],
    ...(sourceFeed?.projectIconUrls ? { projectIconUrls: sourceFeed.projectIconUrls } : {}),
  };
}

export function makeFeedScopeKey(target: {
  scope?: string;
  environmentId?: string | null;
  threadId?: string | null;
}): string {
  if (target.scope === "inbox" || !target.threadId) return "inbox";
  const env = typeof target.environmentId === "string" ? target.environmentId.trim() : "";
  const tid = target.threadId.trim();
  if (!tid) return "inbox";
  return env ? `thread:${env}:${tid}` : `thread:${tid}`;
}

function computeFeedCounts(data: unknown): FeedCounts {
  const record = data && typeof data === "object" ? (data as Record<string, unknown>) : null;
  const active = Array.isArray(record?.activeTasks) ? record.activeTasks : [];
  const waiting = Array.isArray(record?.waitingTasks) ? record.waitingTasks : [];
  let readyForTest = 0;
  for (const task of waiting) {
    const status = task && typeof task === "object" && "status" in task ? String(task.status ?? "") : "";
    if (status.toLowerCase() === "ready_for_test") readyForTest++;
  }
  return {
    running: active.length,
    waiting: waiting.length,
    readyForTest,
  };
}

// One inbox per app. Global questions and per-thread task feeds live in this shared store
// so opening or switching threads renders cached state immediately without blanking.
export function createInbox(
  client: Client,
  filter: typeof filterQuestionsByScope,
  delay: (error: unknown, attempt: number) => number | null,
  options: {
    staleMs?: number;
    maxFeeds?: number;
  } = {},
) {
  const staleMs = options.staleMs ?? DEFAULT_FEED_STALE_MS;
  const maxFeeds = options.maxFeeds && options.maxFeeds > 0 ? Math.floor(options.maxFeeds) : DEFAULT_MAX_FEEDS;
  const listeners = new Set<Listener>();
  const adrListeners = new Set<Listener>();
  const feedListeners = new Set<Listener>();
  const adrRefreshListeners = new Set<Listener>();
  const feedByKey = new Map<string, FeedEntry>();
  const feeds = new Set<(signal: AbortSignal, source?: RefreshSource) => void>();
  let snapshot: Snapshot = { questions: [] };
  let adrsSnapshot: AdrSummary[] = [];
  let adrSubscribers = 0;
  let synced = false;
  let hasPublishedFirstSync = false;
  let session: AbortController | undefined;
  let refresh: (retry?: boolean) => void = () => {};
  let refreshAdrs: () => void = () => {};
  const settled = new Set<string>();

  function touchFeedLru(key: string, entry: FeedEntry) {
    feedByKey.delete(key);
    feedByKey.set(key, entry);
  }

  function evictFeedOverflow() {
    while (feedByKey.size > maxFeeds) {
      let evicted = false;
      for (const candidate of feedByKey.keys()) {
        if (candidate === "inbox" && feedByKey.size > 1) continue;
        feedByKey.delete(candidate);
        evicted = true;
        break;
      }
      if (!evicted) break;
    }
  }

  function feedTaskListShallowEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (!Array.isArray(a) || !Array.isArray(b)) return false;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      const ta = a[i] as Record<string, unknown> | null | undefined;
      const tb = b[i] as Record<string, unknown> | null | undefined;
      if (ta === tb) continue;
      if (!ta || !tb) return false;
      if (
        ta.id !== tb.id ||
        ta.status !== tb.status ||
        ta.updated_at !== tb.updated_at ||
        ta.title !== tb.title ||
        ta.activityLabel !== tb.activityLabel ||
        ta.priority !== tb.priority
      ) {
        return false;
      }
    }
    return true;
  }

  function feedsEqual(existing: FeedEntry, nextData: unknown, nextCounts: FeedCounts): boolean {
    if (Object.is(existing.data, nextData)) return true;
    if (
      existing.counts.running !== nextCounts.running ||
      existing.counts.waiting !== nextCounts.waiting ||
      existing.counts.readyForTest !== nextCounts.readyForTest
    ) {
      return false;
    }
    if (
      existing.data &&
      nextData &&
      typeof existing.data === "object" &&
      typeof nextData === "object" &&
      !Array.isArray(existing.data) &&
      !Array.isArray(nextData)
    ) {
      const a = existing.data as Record<string, unknown>;
      const b = nextData as Record<string, unknown>;
      if (
        a.project !== b.project ||
        a.unavailable !== b.unavailable ||
        a.stale !== b.stale ||
        !feedTaskListShallowEqual(a.activeTasks, b.activeTasks) ||
        !feedTaskListShallowEqual(a.waitingTasks, b.waitingTasks) ||
        !feedTaskListShallowEqual(a.allItems, b.allItems)
      ) {
        return false;
      }
    }
    return deepEqualJson(existing.data, nextData);
  }

  function readQuestionsEqual(a: Question[], b: Question[]): boolean {
    if (a === b) return true;
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      const qa = a[i];
      const qb = b[i];
      if (qa === qb) continue;
      if (!qa || !qb) return false;
      if (
        qa.id !== qb.id ||
        qa.status !== qb.status ||
        qa.updated_at !== qb.updated_at ||
        qa.created_at !== qb.created_at ||
        qa.expires_at !== qb.expires_at ||
        qa.title !== qb.title
      ) {
        return false;
      }
      if (!deepEqualJson(qa, qb)) return false;
    }
    return true;
  }

  function readAdrsEqual(a: AdrSummary[], b: AdrSummary[]): boolean {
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
      if (!deepEqualJson(aa, ab)) return false;
    }
    return true;
  }

  function publish(next: Snapshot, force = false) {
    if (
      !force &&
      snapshot.paused === next.paused &&
      snapshot.retrying === next.retrying &&
      readQuestionsEqual(snapshot.questions, next.questions)
    ) {
      return;
    }
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function notifyFeeds() {
    for (const listener of feedListeners) listener();
  }

  const authCacheClearers = new Set<() => void>();

  function clearFeeds() {
    for (const clearer of authCacheClearers) {
      try {
        clearer();
      } catch {
        // Best-effort auth cache cleanup.
      }
    }
    if (feedByKey.size === 0) return;
    feedByKey.clear();
    notifyFeeds();
  }

  function start() {
    const controller = new AbortController();
    session = controller;
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let questionEventTimer: ReturnType<typeof setTimeout> | undefined;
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
        const isFirstSync = !hasPublishedFirstSync;
        hasPublishedFirstSync = true;
        const questions = open.filter((q) => !settled.has(q.id));
        publish(streamError ? { questions, paused: streamError } : { questions }, isFirstSync);
      } catch (error) {
        if (signal.aborted || retryRequested) return;
        if (isAuthError(error)) clearFeeds();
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

    let adrPending = false;
    let adrQueued = false;
    async function readAdrs() {
      if (signal.aborted || adrSubscribers === 0 || typeof client.listAdrs !== "function") return;
      if (adrPending) {
        adrQueued = true;
        return;
      }
      adrQueued = false;
      adrPending = true;
      try {
        const res = await client.listAdrs({ status: "proposed", limit: 100 }, signal);
        if (signal.aborted) return;
        const nextAdrs = Array.isArray(res?.adrs) ? res.adrs : [];
        if (readAdrsEqual(adrsSnapshot, nextAdrs)) return;
        adrsSnapshot = nextAdrs;
        for (const listener of adrListeners) listener();
      } catch {
        // Graceful fallback: missing/failing /api/v1/adrs must never pause Momento sync.
      } finally {
        adrPending = false;
        if (adrQueued && !signal.aborted) void readAdrs();
      }
    }

    function scheduleQuestionEventRefresh() {
      if (questionEventTimer !== undefined) {
        clearTimeout(questionEventTimer);
      }
      questionEventTimer = setTimeout(() => {
        questionEventTimer = undefined;
        if (!signal.aborted) void readQuestions();
      }, 150);
    }

    function update(source?: RefreshSource) {
      if (signal.aborted) return;
      if (questionEventTimer !== undefined) {
        clearTimeout(questionEventTimer);
        questionEventTimer = undefined;
      }
      if (source === "poll") waitingForPoll = false;
      // Each scope coalesces its own reads, independently of question retries.
      void readQuestions();
      void readAdrs();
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
    refreshAdrs = () => {
      void readAdrs();
    };
    update();
    const stop = client.startLiveUpdates({
      onOpen() {
        if (signal.aborted) return;
        streamError = undefined;
        update();
      },
      onRefresh: update,
      onEvent(evt, _id, eventName) {
        if (signal.aborted) return;
        if (isAdrRefreshEvent(evt, eventName)) {
          void readAdrs();
          for (const listener of adrRefreshListeners) listener();
          return true;
        }
        const rawType =
          (typeof (evt as Record<string, unknown> | null)?.kind === "string" && String((evt as Record<string, unknown>).kind).trim()) ||
          (typeof (evt as Record<string, unknown> | null)?.type === "string" && String((evt as Record<string, unknown>).type).trim()) ||
          (typeof eventName === "string" ? eventName.trim() : "");
        const evtType = rawType.toLowerCase();
        if (evtType.startsWith("question.") || evtType === "approval.expired") {
          scheduleQuestionEventRefresh();
          return true;
        }
      },
      onError(error) {
        // Polling can succeed while the event stream is still unauthorised.
        if (signal.aborted || !isAuthError(error)) return;
        clearFeeds();
        streamError = reason(error);
        publish({ questions: snapshot.questions, paused: streamError });
      },
    });
    return () => {
      controller.abort();
      stop();
      clearTimeout(timer);
      if (questionEventTimer !== undefined) {
        clearTimeout(questionEventTimer);
        questionEventTimer = undefined;
      }
      session = undefined;
      refresh = () => {};
      refreshAdrs = () => {};
    };
  }

  return {
    start,
    getSnapshot: () => snapshot,
    getAdrs: () => adrsSnapshot,
    subscribeAdrs(listener: Listener) {
      adrListeners.add(listener);
      adrSubscribers += 1;
      if (adrSubscribers === 1) refreshAdrs();
      return () => {
        if (adrListeners.delete(listener)) {
          adrSubscribers = Math.max(0, adrSubscribers - 1);
        }
      };
    },
    hasSynced: () => synced,
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscribeAdrRefresh(listener: Listener) {
      adrRefreshListeners.add(listener);
      return () => {
        adrRefreshListeners.delete(listener);
      };
    },
    getFeed<TFeed = unknown>(key: string): TFeed | undefined {
      const entry = feedByKey.get(key);
      if (!entry) return undefined;
      return entry.data as TFeed;
    },
    findProjectFeed<TFeed = unknown>(projectKey?: string | null): TFeed | undefined {
      const targetProj = nonEmptyTrimmed(projectKey)?.toLowerCase() ?? null;
      if (targetProj) {
        let best: FeedEntry | undefined;
        for (const [key, entry] of feedByKey.entries()) {
          if (key === "inbox") continue;
          const record = entry?.data && typeof entry.data === "object" ? (entry.data as Record<string, unknown>) : null;
          const allItems = record?.allItems;
          if (!Array.isArray(allItems) || allItems.length === 0) continue;
          const entryProj = nonEmptyTrimmed(record?.project)?.toLowerCase() ?? null;
          if (entryProj !== targetProj) continue;
          if (!best || (entry.updatedAt || 0) >= (best.updatedAt || 0)) {
            best = entry;
          }
        }
        if (best) return best.data as TFeed;
      }
      const inboxEntry = feedByKey.get("inbox");
      const inboxRecord = inboxEntry?.data && typeof inboxEntry.data === "object"
        ? (inboxEntry.data as Record<string, unknown>)
        : null;
      if (Array.isArray(inboxRecord?.allItems) && inboxRecord.allItems.length > 0) {
        return inboxEntry!.data as TFeed;
      }
      return undefined;
    },
    getFeedEntry<TFeed = unknown>(key: string): FeedEntry<TFeed> | undefined {
      const entry = feedByKey.get(key);
      if (!entry) return undefined;
      return entry as FeedEntry<TFeed>;
    },
    setFeed<TFeed = unknown>(key: string, data: TFeed, nowMs = Date.now()) {
      if (!key) return;
      const existing = feedByKey.get(key);
      const nextCounts = computeFeedCounts(data);
      if (existing && feedsEqual(existing, data, nextCounts)) {
        const refreshed: FeedEntry = { ...existing, updatedAt: nowMs };
        touchFeedLru(key, refreshed);
        return;
      }
      const entry: FeedEntry = {
        data,
        updatedAt: nowMs,
        counts: nextCounts,
      };
      touchFeedLru(key, entry);
      evictFeedOverflow();
      notifyFeeds();
    },
    clearFeeds,
    registerAuthCacheClearer(clearer: () => void) {
      authCacheClearers.add(clearer);
      return () => {
        authCacheClearers.delete(clearer);
      };
    },
    feedSize(): number {
      return feedByKey.size;
    },
    isFeedStale(key: string, nowMs = Date.now(), maxAgeMs = staleMs): boolean {
      const entry = feedByKey.get(key);
      if (!entry || !entry.updatedAt) return true;
      return nowMs - entry.updatedAt >= maxAgeMs;
    },
    subscribeFeed(listener: Listener) {
      feedListeners.add(listener);
      return () => {
        feedListeners.delete(listener);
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
          if (isAuthError(error)) clearFeeds();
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
    refresh: () => refresh(false),
    refreshAdrs: () => refreshAdrs(),
    upsertQuestion(raw: Question | { question: Question }) {
      const candidate =
        raw && typeof raw === "object" && "question" in raw ? raw.question : raw;
      if (!candidate || typeof candidate !== "object" || typeof candidate.id !== "string" || !candidate.id.trim()) {
        return false;
      }
      if (settled.has(candidate.id)) return false;
      const existingIndex = snapshot.questions.findIndex((q) => q?.id === candidate.id);
      const nextQuestions =
        existingIndex >= 0
          ? snapshot.questions.map((q, idx) => (idx === existingIndex ? candidate : q))
          : [candidate, ...snapshot.questions];
      publish({ ...snapshot, questions: nextQuestions });
      return true;
    },
    resolve(id: string) {
      settled.add(id);
      publish({ ...snapshot, questions: snapshot.questions.filter((q) => q.id !== id) });
      refresh();
    },
  };
}
