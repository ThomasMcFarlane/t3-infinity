export type NotificationCategory = "questions" | "approvals" | "alerts" | "prompts";

export type NotificationPreferences = {
  readonly enabled: boolean;
  readonly questions: boolean;
  readonly approvals: boolean;
  readonly alerts: boolean;
  readonly prompts: boolean;
};

export type NotificationPreferencesPatch = Partial<NotificationPreferences>;

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = Object.freeze({
  enabled: true,
  questions: true,
  approvals: true,
  alerts: true,
  prompts: true,
});

export const DEFAULT_SEEN_CACHE_LIMIT = 2000;

export type AndroidNotificationChannelSpec = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly category: NotificationCategory;
  readonly importance: "high" | "default";
  readonly vibrationPattern: readonly number[];
  readonly lightColor: string;
};

export const NOTIFICATION_CHANNELS: Readonly<Record<NotificationCategory, AndroidNotificationChannelSpec>> =
  Object.freeze({
    approvals: {
      id: "infinity-approvals",
      name: "Approvals",
      description: "Secret requests, pod raises, and permission approvals.",
      category: "approvals",
      importance: "high",
      vibrationPattern: [0, 250, 150, 250],
      lightColor: "#F59E0B",
    },
    questions: {
      id: "infinity-questions",
      name: "Questions",
      description: "Agent questions and decisions waiting for your reply.",
      category: "questions",
      importance: "high",
      vibrationPattern: [0, 200, 120, 200],
      lightColor: "#3B82F6",
    },
    alerts: {
      id: "infinity-alerts",
      name: "Alerts",
      description: "Sync issues, failures, and system warnings.",
      category: "alerts",
      importance: "default",
      vibrationPattern: [0, 180],
      lightColor: "#EF4444",
    },
    prompts: {
      id: "infinity-prompts",
      name: "Prompts & completions",
      description: "Thread prompts and finished agent turns.",
      category: "prompts",
      importance: "default",
      vibrationPattern: [0, 120],
      lightColor: "#6366F1",
    },
  });

export function channelIdForCategory(category: NotificationCategory): string {
  return NOTIFICATION_CHANNELS[category].id;
}

export function normalizeNotificationPreferences(
  raw?: Partial<Record<keyof NotificationPreferences, unknown>> | null,
): NotificationPreferences {
  if (!raw || typeof raw !== "object") return DEFAULT_NOTIFICATION_PREFERENCES;
  return {
    enabled: typeof raw.enabled === "boolean" ? raw.enabled : DEFAULT_NOTIFICATION_PREFERENCES.enabled,
    questions: typeof raw.questions === "boolean" ? raw.questions : DEFAULT_NOTIFICATION_PREFERENCES.questions,
    approvals: typeof raw.approvals === "boolean" ? raw.approvals : DEFAULT_NOTIFICATION_PREFERENCES.approvals,
    alerts: typeof raw.alerts === "boolean" ? raw.alerts : DEFAULT_NOTIFICATION_PREFERENCES.alerts,
    prompts: typeof raw.prompts === "boolean" ? raw.prompts : DEFAULT_NOTIFICATION_PREFERENCES.prompts,
  };
}

export function shouldDeliverNotification(
  category: NotificationCategory,
  preferences: NotificationPreferences,
): boolean {
  return preferences.enabled && preferences[category];
}

export function shouldAutoPromptNotificationPermission(input: {
  readonly platform: string;
  readonly preferencesEnabled: boolean;
  readonly permissionState: string;
  readonly canAskAgain: boolean;
  readonly alreadyAttempted: boolean;
}): boolean {
  return (
    input.platform === "android" &&
    input.preferencesEnabled &&
    input.permissionState === "undetermined" &&
    input.canAskAgain &&
    !input.alreadyAttempted
  );
}

export type NotificationCandidate = {
  readonly category: NotificationCategory;
  readonly canonicalId?: string | null;
  readonly questionId?: string | null;
  readonly approvalId?: string | null;
  readonly issueId?: string | null;
  readonly promptId?: string | null;
  readonly alertId?: string | null;
  readonly eventId?: string | null;
  readonly requestId?: string | null;
  readonly turnId?: string | null;
  readonly status?: string | null;
  readonly expired?: boolean;
  readonly title: string;
  readonly body: string;
  readonly data?: Record<string, unknown>;
};

export type NotificationDispatch = {
  readonly id: string;
  readonly category: NotificationCategory;
  readonly channelId: string;
  readonly title: string;
  readonly body: string;
  readonly data: Record<string, unknown>;
};

function nonEmpty(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Derive a single canonical deduplication key for a logical notification item.
 * Deliberately excludes `threadId`, `environmentId`, and view context so the same
 * item surfaced in Inbox, an orchestrator thread, and a child thread maps to one ID.
 */
export function getCanonicalNotificationId(item: NotificationCandidate): string | null {
  const explicit = nonEmpty(item.canonicalId);
  if (explicit) {
    return explicit.includes(":") ? explicit : `${item.category}:${explicit}`;
  }

  if (item.category === "approvals") {
    const approvalId = nonEmpty(item.approvalId);
    if (approvalId) return `approval:${approvalId}`;
    const questionId = nonEmpty(item.questionId);
    if (questionId) return `approval:${questionId}`;
    const issueId = nonEmpty(item.issueId);
    const promptId = nonEmpty(item.promptId);
    if (issueId && promptId) return `approval:${issueId}:${promptId}`;
    return null;
  }

  if (item.category === "questions") {
    const questionId = nonEmpty(item.questionId);
    if (questionId) return `question:${questionId}`;
    const issueId = nonEmpty(item.issueId);
    const promptId = nonEmpty(item.promptId);
    if (issueId && promptId) return `question:${issueId}:${promptId}`;
    return null;
  }

  if (item.category === "alerts") {
    const alertId = nonEmpty(item.alertId) ?? nonEmpty(item.eventId);
    if (alertId) return `alert:${alertId}`;
    return null;
  }

  const promptKey = nonEmpty(item.requestId) ?? nonEmpty(item.turnId) ?? nonEmpty(item.promptId) ?? nonEmpty(item.eventId);
  if (promptKey) return `prompt:${promptKey}`;
  return null;
}

export type SeenIdCache = {
  readonly maxSize: number;
  has(id: string): boolean;
  add(id: string): void;
  readonly size: number;
  clear(): void;
  exportIds(): string[];
  importIds(ids: ReadonlyArray<string>): void;
};

/**
 * Bounded LRU set backed by Map insertion order.
 */
export function createSeenIdCache(maxSize = DEFAULT_SEEN_CACHE_LIMIT): SeenIdCache {
  const cap = Number.isFinite(maxSize) && maxSize > 0 ? Math.floor(maxSize) : DEFAULT_SEEN_CACHE_LIMIT;
  const entries = new Map<string, true>();

  function add(id: string): void {
    const key = nonEmpty(id);
    if (!key) return;
    if (entries.has(key)) {
      entries.delete(key);
    }
    entries.set(key, true);
    while (entries.size > cap) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
    }
  }

  function has(id: string): boolean {
    const key = nonEmpty(id);
    if (!key) return false;
    return entries.has(key);
  }

  return {
    maxSize: cap,
    has,
    add,
    get size() {
      return entries.size;
    },
    clear() {
      entries.clear();
    },
    exportIds() {
      return [...entries.keys()];
    },
    importIds(ids: ReadonlyArray<string>) {
      for (const id of ids) add(id);
    },
  };
}

export type NotificationEngine = {
  readonly isHydrated: boolean;
  hydrate(items: ReadonlyArray<NotificationCandidate>): void;
  ingestSnapshot(
    items: ReadonlyArray<NotificationCandidate>,
    preferences: NotificationPreferences,
    options?: { readonly initialSync?: boolean; readonly synced?: boolean },
  ): NotificationDispatch[];
  ingestEvent(
    item: NotificationCandidate,
    preferences: NotificationPreferences,
  ): NotificationDispatch | null;
  hasSeen(id: string): boolean;
  exportSeenIds(): string[];
  importSeenIds(ids: ReadonlyArray<string>): void;
  reset(): void;
};

function isActiveCandidate(item: NotificationCandidate): boolean {
  if (item.expired) return false;
  const status = nonEmpty(item.status);
  if (status && status !== "open" && status !== "active" && status !== "pending") {
    return false;
  }
  return true;
}

export function createNotificationEngine(options?: {
  readonly maxSeenIds?: number;
  readonly initialSeenIds?: ReadonlyArray<string>;
}): NotificationEngine {
  const seen = createSeenIdCache(options?.maxSeenIds ?? DEFAULT_SEEN_CACHE_LIMIT);
  if (options?.initialSeenIds) {
    seen.importIds(options.initialSeenIds);
  }
  let hydrated = false;

  function processItem(
    item: NotificationCandidate,
    preferences: NotificationPreferences,
  ): NotificationDispatch | null {
    if (!isActiveCandidate(item)) return null;
    const id = getCanonicalNotificationId(item);
    if (!id) return null;
    if (seen.has(id)) return null;
    // Always record the canonical ID so re-enabling a muted category later
    // does not replay historical items as new notifications.
    seen.add(id);
    if (!shouldDeliverNotification(item.category, preferences)) return null;
    return {
      id,
      category: item.category,
      channelId: channelIdForCategory(item.category),
      title: item.title,
      body: item.body,
      data: {
        ...(item.data ?? {}),
        canonicalId: id,
        category: item.category,
      },
    };
  }

  function hydrate(items: ReadonlyArray<NotificationCandidate>): void {
    for (const item of items) {
      const id = getCanonicalNotificationId(item);
      if (id) seen.add(id);
    }
    hydrated = true;
  }

  return {
    get isHydrated() {
      return hydrated;
    },
    hydrate,
    ingestSnapshot(items, preferences, opts) {
      // Never hydrate on an unsynced/failed snapshot (e.g. startup 401/403 or exhausted retries).
      if (opts?.synced === false) {
        return [];
      }
      if (!hydrated || opts?.initialSync) {
        hydrate(items);
        return [];
      }
      const dispatches: NotificationDispatch[] = [];
      for (const item of items) {
        const dispatch = processItem(item, preferences);
        if (dispatch) dispatches.push(dispatch);
      }
      return dispatches;
    },
    ingestEvent(item, preferences) {
      if (!hydrated) {
        const id = getCanonicalNotificationId(item);
        if (id) seen.add(id);
        return null;
      }
      return processItem(item, preferences);
    },
    hasSeen: (id) => seen.has(id),
    exportSeenIds: () => seen.exportIds(),
    importSeenIds: (ids) => seen.importIds(ids),
    reset() {
      seen.clear();
      hydrated = false;
    },
  };
}

function encodeThreadDeepLink(environmentId: string, threadId: string): string | null {
  if (!environmentId || !threadId) return null;
  try {
    return `/threads/${encodeURIComponent(environmentId)}/${encodeURIComponent(threadId)}`;
  } catch {
    return null;
  }
}

export type MomentoQuestionLike = {
  readonly id?: string | null;
  readonly issue_id?: string | null;
  readonly issueId?: string | null;
  readonly status?: string | null;
  readonly project?: string | null;
  readonly title?: string | null;
  readonly summary?: string | null;
  readonly body?: string | null;
  readonly kind?: string | null;
  readonly environment_id?: string | null;
  readonly environmentId?: string | null;
  readonly thread_id?: string | null;
  readonly threadId?: string | null;
  readonly thread_link?: string | null;
  readonly leaseThreadLink?: string | null;
  readonly host_context?: {
    readonly kind?: string | null;
    readonly chat_key?: string | null;
    readonly environment_id?: string | null;
    readonly environmentId?: string | null;
    readonly thread_id?: string | null;
    readonly threadId?: string | null;
  } | null;
  readonly lease?: {
    readonly t3_thread_link?: string | null;
  } | null;
  readonly prompts?: ReadonlyArray<{
    readonly id?: string | null;
    readonly prompt?: string | null;
    readonly title?: string | null;
  }> | null;
  readonly approval?: {
    readonly approval_id?: string | null;
    readonly id?: string | null;
    readonly kind?: string | null;
    readonly action?: string | null;
    readonly controls?: ReadonlyArray<{ readonly type?: string }> | null;
    readonly requested?: Record<string, unknown> | null;
    readonly title?: string | null;
    readonly summary?: string | null;
    readonly subject?: {
      readonly thread?: string | null;
    } | null;
  } | null;
};

export type MomentoQuestionAdapterDeps = {
  readonly isApprovalQuestion: (question: MomentoQuestionLike) => boolean;
  readonly isQuestionExpired: (question: MomentoQuestionLike, now?: number) => boolean;
  readonly parseT3ThreadHref?: (href: string) => {
    ok: boolean;
    environmentId?: string;
    threadId?: string;
  } | null;
};

function resolveDeepLink(
  question: MomentoQuestionLike,
  deps: MomentoQuestionAdapterDeps,
): { deepLink?: string; environmentId?: string; threadId?: string } {
  const link = nonEmpty(question.thread_link) ?? nonEmpty(question.leaseThreadLink) ?? nonEmpty(question.lease?.t3_thread_link);
  if (link && deps.parseT3ThreadHref) {
    const parsed = deps.parseT3ThreadHref(link);
    if (parsed?.ok && parsed.environmentId && parsed.threadId) {
      const deepLink = encodeThreadDeepLink(parsed.environmentId, parsed.threadId);
      if (deepLink) {
        return { deepLink, environmentId: parsed.environmentId, threadId: parsed.threadId };
      }
    }
  }
  const envId =
    nonEmpty(question.environment_id) ??
    nonEmpty(question.environmentId) ??
    nonEmpty(question.host_context?.environment_id) ??
    nonEmpty(question.host_context?.environmentId);
  const threadId =
    nonEmpty(question.thread_id) ??
    nonEmpty(question.threadId) ??
    nonEmpty(question.host_context?.thread_id) ??
    nonEmpty(question.host_context?.threadId);
  if (envId && threadId) {
    const deepLink = encodeThreadDeepLink(envId, threadId);
    if (deepLink) return { deepLink, environmentId: envId, threadId };
  }
  return {};
}

function approvalKindLabel(kind: string | null): string {
  if (!kind) return "Approval requested";
  switch (kind) {
    case "secret_request":
      return "Secret request";
    case "pod_raise":
      return "Pod raise approval";
    case "gws_token":
      return "Google Workspace approval";
    default:
      return "Approval requested";
  }
}

export function momentoQuestionToCandidate(
  question: MomentoQuestionLike,
  deps: MomentoQuestionAdapterDeps,
  now = Date.now(),
): NotificationCandidate {
  const approval = deps.isApprovalQuestion(question);
  const expired = deps.isQuestionExpired(question, now);
  const firstPrompt = question.prompts?.[0];
  const project = nonEmpty(question.project);
  const rawTitle = approval
    ? nonEmpty(question.approval?.title) ??
      nonEmpty(question.title) ??
      approvalKindLabel(nonEmpty(question.approval?.kind) ?? nonEmpty(question.kind))
    : nonEmpty(question.title) ?? "Question needs your reply";
  const title = project ? `${rawTitle} · ${project}` : rawTitle;
  const body =
    nonEmpty(question.approval?.summary) ??
    nonEmpty(firstPrompt?.prompt) ??
    nonEmpty(firstPrompt?.title) ??
    nonEmpty(question.summary) ??
    nonEmpty(question.body) ??
    "Tap to open in T3 Infinity.";
  const target = resolveDeepLink(question, deps);
  const data: Record<string, unknown> = {};
  if (target.deepLink) data.deepLink = target.deepLink;
  if (target.environmentId) data.environmentId = target.environmentId;
  if (target.threadId) data.threadId = target.threadId;
  if (nonEmpty(question.id)) data.questionId = nonEmpty(question.id);
  if (nonEmpty(question.approval?.approval_id)) data.approvalId = nonEmpty(question.approval?.approval_id);

  return {
    category: approval ? "approvals" : "questions",
    questionId: nonEmpty(question.id),
    approvalId: nonEmpty(question.approval?.approval_id) ?? nonEmpty(question.approval?.id),
    issueId: nonEmpty(question.issue_id) ?? nonEmpty(question.issueId),
    promptId: nonEmpty(firstPrompt?.id),
    status: nonEmpty(question.status),
    expired,
    title,
    body,
    data,
  };
}

function slugForAlert(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 64) || "sync-paused";
}

export function momentoPausedToCandidate(paused: string | null | undefined): NotificationCandidate | null {
  const message = nonEmpty(paused);
  if (!message) return null;
  return {
    category: "alerts",
    alertId: `momento-paused:${slugForAlert(message)}`,
    status: "open",
    title: "Momento sync paused",
    body: message,
    data: { source: "momento-sync", paused: message },
  };
}

export type ThreadShellNotificationLike = {
  readonly environmentId?: string | null;
  readonly id?: string | null;
  readonly title?: string | null;
  readonly updatedAt?: string | null;
  readonly archivedAt?: string | null;
  readonly settledAt?: string | null;
  readonly hasPendingApprovals?: boolean;
  readonly hasPendingUserInput?: boolean;
  readonly pendingUserInputAt?: string | null;
  readonly hasActionableProposedPlan?: boolean;
  readonly latestRun?: {
    readonly runId?: string | null;
    readonly status?: string | null;
    readonly completedAt?: string | null;
  } | null;
  readonly runtime?: {
    readonly status?: string | null;
    readonly lastError?: string | null;
    readonly lastErrorSource?: string | null;
    readonly updatedAt?: string | null;
  } | null;
};

/**
 * Derive real notification candidates from live T3 thread shells so the
 * `approvals`, `alerts`, and `prompts` toggles control actual native events.
 */
export function threadShellsToCandidates(
  threads: ReadonlyArray<ThreadShellNotificationLike>,
): NotificationCandidate[] {
  const candidates: NotificationCandidate[] = [];
  for (const thread of threads) {
    if (nonEmpty(thread.archivedAt)) continue;
    const envId = nonEmpty(thread.environmentId);
    const threadId = nonEmpty(thread.id);
    if (!envId || !threadId) continue;
    const title = nonEmpty(thread.title) ?? "Thread update";
    const deepLink = encodeThreadDeepLink(envId, threadId);
    const baseData: Record<string, unknown> = {
      environmentId: envId,
      threadId,
      source: "t3-thread",
      ...(deepLink ? { deepLink } : {}),
    };

    if (thread.hasPendingApprovals) {
      candidates.push({
        category: "approvals",
        approvalId: `thread:${envId}:${threadId}`,
        status: "open",
        title: `Approval needed · ${title}`,
        body: "Tap to review the pending approval request.",
        data: baseData,
      });
    }

    const lastError = nonEmpty(thread.runtime?.lastError);
    if (lastError && !nonEmpty(thread.settledAt)) {
      const errorKey = nonEmpty(thread.runtime?.lastErrorSource) ?? nonEmpty(thread.runtime?.updatedAt) ?? "error";
      candidates.push({
        category: "alerts",
        alertId: `thread-error:${envId}:${threadId}:${errorKey}`,
        status: "open",
        title: `Run error · ${title}`,
        body: lastError,
        data: baseData,
      });
    }

    if (thread.hasPendingUserInput) {
      const inputKey = nonEmpty(thread.pendingUserInputAt) ?? nonEmpty(thread.updatedAt) ?? "pending";
      candidates.push({
        category: "prompts",
        requestId: `input:${threadId}:${inputKey}`,
        status: "open",
        title: `Prompt waiting · ${title}`,
        body: "An agent is waiting for your input.",
        data: baseData,
      });
    }

    if (thread.hasActionableProposedPlan) {
      const planKey = nonEmpty(thread.updatedAt) ?? "plan";
      candidates.push({
        category: "prompts",
        requestId: `plan:${threadId}:${planKey}`,
        status: "open",
        title: `Plan ready · ${title}`,
        body: "Review the proposed plan to continue.",
        data: baseData,
      });
    }

    const runId = nonEmpty(thread.latestRun?.runId);
    const runStatus = nonEmpty(thread.latestRun?.status);
    const completedAt = nonEmpty(thread.latestRun?.completedAt);
    if (runId && runStatus === "completed" && completedAt && !nonEmpty(thread.settledAt)) {
      candidates.push({
        category: "prompts",
        turnId: `run:${runId}`,
        status: "open",
        title: `Turn completed · ${title}`,
        body: "Tap to view the latest response.",
        data: baseData,
      });
    }
  }
  return candidates;
}

export const DEFAULT_BACKGROUND_SYNC_INTERVAL_MS = 60_000;

export type BackgroundSyncCoordinator = {
  onAppStateChange(state: string): void;
  dispose(): void;
  readonly isBackgrounded: boolean;
  readonly isRunning: boolean;
};

/**
 * Coordinates foreground resume catch-up and bounded background polling without
 * requiring native packages absent from the upstream lockfile.
 */
export function createBackgroundSyncCoordinator(options: {
  readonly sync: (signal: AbortSignal, reason: "background-poll" | "resume") => Promise<void>;
  readonly isEnabled: () => boolean;
  readonly intervalMs?: number;
  readonly setIntervalFn?: typeof setInterval;
  readonly clearIntervalFn?: typeof clearInterval;
}): BackgroundSyncCoordinator {
  const intervalMs =
    typeof options.intervalMs === "number" && Number.isFinite(options.intervalMs) && options.intervalMs > 0
      ? options.intervalMs
      : DEFAULT_BACKGROUND_SYNC_INTERVAL_MS;
  const setIntervalFn = options.setIntervalFn ?? setInterval;
  const clearIntervalFn = options.clearIntervalFn ?? clearInterval;

  let backgrounded = false;
  let disposed = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  let inFlight: AbortController | undefined;

  function stopTimer(): void {
    if (timer !== undefined) {
      clearIntervalFn(timer);
      timer = undefined;
    }
  }

  function abortInFlight(): void {
    if (inFlight) {
      inFlight.abort();
      inFlight = undefined;
    }
  }

  function runSync(reason: "background-poll" | "resume"): void {
    if (disposed || inFlight || !options.isEnabled()) return;
    const controller = new AbortController();
    inFlight = controller;
    void options
      .sync(controller.signal, reason)
      .catch(() => {
        // Swallow background sync failures so callers never mark hydration complete.
      })
      .finally(() => {
        if (inFlight === controller) {
          inFlight = undefined;
        }
      });
  }

  function startBackgroundPolling(): void {
    if (disposed || timer !== undefined || !options.isEnabled()) return;
    timer = setIntervalFn(() => {
      if (!backgrounded || disposed || !options.isEnabled()) {
        stopTimer();
        return;
      }
      runSync("background-poll");
    }, intervalMs);
  }

  return {
    get isBackgrounded() {
      return backgrounded;
    },
    get isRunning() {
      return inFlight !== undefined;
    },
    onAppStateChange(state: string) {
      if (disposed) return;
      if (state === "active") {
        const wasBackgrounded = backgrounded;
        backgrounded = false;
        stopTimer();
        abortInFlight();
        if (wasBackgrounded) {
          runSync("resume");
        }
      } else {
        backgrounded = true;
        startBackgroundPolling();
      }
    },
    dispose() {
      disposed = true;
      stopTimer();
      abortInFlight();
    },
  };
}
