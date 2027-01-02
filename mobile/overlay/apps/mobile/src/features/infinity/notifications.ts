export type NotificationCategory = "questions" | "approvals" | "alerts" | "prompts";

export type NotificationTapDestination = "inbox" | "thread";

export type NotificationTab = "questions" | "approvals";

export type NotificationItemKind = "question" | "approval" | "sign_off";

export type NotificationPreferences = {
  readonly enabled: boolean;
  readonly questions: boolean;
  readonly approvals: boolean;
  readonly alerts: boolean;
  readonly prompts: boolean;
  readonly tapDestination: NotificationTapDestination;
};

export type NotificationPreferencesPatch = Partial<NotificationPreferences>;

export type StoredInfinityNotifications = Partial<NotificationPreferences> & {
  readonly autoPromptAttempted?: boolean;
};

export const DEFAULT_NOTIFICATION_PREFERENCES: NotificationPreferences = Object.freeze({
  enabled: true,
  questions: true,
  approvals: true,
  alerts: true,
  prompts: true,
  tapDestination: "inbox",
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
      name: "Turns",
      description: "Finished agent turns and thread updates.",
      category: "prompts",
      importance: "default",
      vibrationPattern: [0, 120],
      lightColor: "#6366F1",
    },
  });

export function channelIdForCategory(category: NotificationCategory): string {
  return NOTIFICATION_CHANNELS[category].id;
}

export function normalizeNotificationTapDestination(raw: unknown): NotificationTapDestination {
  return raw === "thread" ? "thread" : "inbox";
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
    tapDestination: normalizeNotificationTapDestination(raw.tapDestination),
  };
}

export function readAutoPromptAttempted(
  raw?: { readonly autoPromptAttempted?: unknown } | null,
): boolean {
  return raw?.autoPromptAttempted === true;
}

export function shouldDeliverNotification(
  category: NotificationCategory,
  preferences: NotificationPreferences,
): boolean {
  return preferences.enabled && preferences[category];
}

/**
 * On Android 13+, `expo-notifications` (`getPermissionsWithPromiseImplApi33`) returns
 * `status: "denied"` with `granted: false` and `canAskAgain: true` on a fresh install
 * before the runtime permission prompt has ever been shown.
 */
export function shouldAutoPromptNotificationPermission(input: {
  readonly platform: string;
  readonly preferencesEnabled: boolean;
  readonly permissionState: string;
  readonly granted?: boolean;
  readonly canAskAgain: boolean;
  readonly alreadyAttempted: boolean;
}): boolean {
  const isGranted = input.granted === true || input.permissionState === "granted";
  return (
    input.platform === "android" &&
    input.preferencesEnabled &&
    !isGranted &&
    input.permissionState !== "checking" &&
    input.permissionState !== "unsupported" &&
    input.canAskAgain === true &&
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
  /**
   * When true, the engine evicts this canonical ID from the seen cache once the
   * item disappears from a synced snapshot for its source, so a subsequent
   * occurrence notifies again after the state clears.
   */
  readonly rearmOnClear?: boolean;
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

/** Deterministic FNV-1a 32-bit hex fingerprint for stable dedup keys. */
export function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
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

  const promptKey =
    nonEmpty(item.requestId) ??
    nonEmpty(item.turnId) ??
    nonEmpty(item.promptId) ??
    nonEmpty(item.eventId);
  if (promptKey) return `prompt:${promptKey}`;
  return null;
}

export type SeenIdCache = {
  readonly maxSize: number;
  has(id: string): boolean;
  add(id: string): void;
  delete(id: string): boolean;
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

  function remove(id: string): boolean {
    const key = nonEmpty(id);
    if (!key) return false;
    return entries.delete(key);
  }

  return {
    maxSize: cap,
    has,
    add,
    delete: remove,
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
  isSourceHydrated(sourceId: string): boolean;
  hydrate(items: ReadonlyArray<NotificationCandidate>, sourceId?: string): void;
  ingestSnapshot(
    items: ReadonlyArray<NotificationCandidate>,
    preferences: NotificationPreferences,
    options?: {
      readonly sourceId?: string;
      readonly initialSync?: boolean;
      readonly synced?: boolean;
      readonly preferencesReady?: boolean;
    },
  ): NotificationDispatch[];
  ingestEvent(
    item: NotificationCandidate,
    preferences: NotificationPreferences,
    options?: {
      readonly sourceId?: string;
      readonly preferencesReady?: boolean;
    },
  ): NotificationDispatch | null;
  hasSeen(id: string): boolean;
  clearSeen(id: string): boolean;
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

const DEFAULT_SOURCE_ID = "default";

export function createNotificationEngine(options?: {
  readonly maxSeenIds?: number;
  readonly initialSeenIds?: ReadonlyArray<string>;
}): NotificationEngine {
  const seen = createSeenIdCache(options?.maxSeenIds ?? DEFAULT_SEEN_CACHE_LIMIT);
  if (options?.initialSeenIds) {
    seen.importIds(options.initialSeenIds);
  }
  const hydratedSources = new Set<string>();
  const activeRearmableBySource = new Map<string, Set<string>>();

  function collectRearmableIds(items: ReadonlyArray<NotificationCandidate>): Set<string> {
    const active = new Set<string>();
    for (const item of items) {
      if (!item.rearmOnClear || !isActiveCandidate(item)) continue;
      const id = getCanonicalNotificationId(item);
      if (id) active.add(id);
    }
    return active;
  }

  function reconcileRearmable(sourceId: string, items: ReadonlyArray<NotificationCandidate>): void {
    const previous = activeRearmableBySource.get(sourceId);
    const next = collectRearmableIds(items);
    if (previous) {
      for (const prevId of previous) {
        if (!next.has(prevId)) {
          seen.delete(prevId);
        }
      }
    }
    activeRearmableBySource.set(sourceId, next);
  }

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

  function hydrate(items: ReadonlyArray<NotificationCandidate>, sourceId = DEFAULT_SOURCE_ID): void {
    const key = nonEmpty(sourceId) ?? DEFAULT_SOURCE_ID;
    for (const item of items) {
      const id = getCanonicalNotificationId(item);
      if (id) seen.add(id);
    }
    activeRearmableBySource.set(key, collectRearmableIds(items));
    hydratedSources.add(key);
  }

  return {
    get isHydrated() {
      return hydratedSources.size > 0;
    },
    isSourceHydrated(sourceId: string) {
      const key = nonEmpty(sourceId) ?? DEFAULT_SOURCE_ID;
      return hydratedSources.has(key);
    },
    hydrate,
    ingestSnapshot(items, preferences, opts) {
      // Never hydrate or emit on an unsynced/failed snapshot or while preferences are still loading.
      if (opts?.synced === false || opts?.preferencesReady === false) {
        return [];
      }
      const sourceId = nonEmpty(opts?.sourceId) ?? DEFAULT_SOURCE_ID;
      if (!hydratedSources.has(sourceId) || opts?.initialSync) {
        hydrate(items, sourceId);
        return [];
      }
      reconcileRearmable(sourceId, items);
      const dispatches: NotificationDispatch[] = [];
      for (const item of items) {
        const dispatch = processItem(item, preferences);
        if (dispatch) dispatches.push(dispatch);
      }
      return dispatches;
    },
    ingestEvent(item, preferences, opts) {
      if (opts?.preferencesReady === false) {
        return null;
      }
      const explicitSource = nonEmpty(opts?.sourceId);
      const isReady = explicitSource
        ? hydratedSources.has(explicitSource)
        : hydratedSources.size > 0;
      if (!isReady) {
        const id = getCanonicalNotificationId(item);
        if (id) seen.add(id);
        return null;
      }
      return processItem(item, preferences);
    },
    hasSeen: (id) => seen.has(id),
    clearSeen: (id) => seen.delete(id),
    exportSeenIds: () => seen.exportIds(),
    importSeenIds: (ids) => seen.importIds(ids),
    reset() {
      seen.clear();
      hydratedSources.clear();
      activeRearmableBySource.clear();
    },
  };
}

function isSafePathSegment(value: string): boolean {
  if (!value || value === "." || value === "..") return false;
  if (value.includes("/") || value.includes("\\") || value.includes("\0")) return false;
  return true;
}

function encodeThreadDeepLink(environmentId: string, threadId: string): string | null {
  if (!isSafePathSegment(environmentId) || !isSafePathSegment(threadId)) return null;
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
  readonly isReadyForTestQuestion?: (question: MomentoQuestionLike) => boolean;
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
  const link =
    nonEmpty(question.thread_link) ??
    nonEmpty(question.leaseThreadLink) ??
    nonEmpty(question.lease?.t3_thread_link);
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
  const readyForTest = !approval && Boolean(deps.isReadyForTestQuestion?.(question));
  const itemKind: NotificationItemKind = approval ? "approval" : readyForTest ? "sign_off" : "question";
  const tab: NotificationTab = approval ? "approvals" : "questions";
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
  const questionId = nonEmpty(question.id);
  const approvalId = nonEmpty(question.approval?.approval_id) ?? nonEmpty(question.approval?.id);
  const data: Record<string, unknown> = {
    tab,
    itemKind,
  };
  if (target.deepLink) data.deepLink = target.deepLink;
  if (target.environmentId) data.environmentId = target.environmentId;
  if (target.threadId) {
    data.threadId = target.threadId;
    data.sourceThreadId = target.threadId;
  }
  if (questionId) data.questionId = questionId;
  if (approvalId) data.approvalId = approvalId;

  return {
    category: approval ? "approvals" : "questions",
    questionId,
    approvalId,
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
  return (
    value
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "sync-paused"
  );
}

export function momentoPausedToCandidate(
  paused: string | null | undefined,
): NotificationCandidate | null {
  const message = nonEmpty(paused);
  if (!message) return null;
  return {
    category: "alerts",
    alertId: `momento-paused:${slugForAlert(message)}`,
    status: "open",
    rearmOnClear: true,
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
  readonly pendingSubagentRequest?: "approval" | "user_input" | null;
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
  readonly source?: {
    readonly pendingRuntimeRequest?: {
      readonly id?: string | null;
      readonly kind?: string | null;
      readonly createdAt?: unknown;
    } | null;
  } | null;
};

/**
 * React Native pauses JS `setTimeout` timers while Android is backgrounded, so
 * shell notification ingestion must flush immediately when outside the active
 * foreground state and only debounce rapid foreground streaming deltas (mo-xyf6sj R1 B6).
 */
export function shouldFlushThreadShellsNotificationImmediately(
  appState: string | null | undefined,
): boolean {
  return appState !== "active";
}

/**
 * Compute a lightweight signature of ONLY the notification-relevant fields across
 * live thread shells, environment statuses, and notification toggles so unrelated
 * streaming deltas (token text, updatedAt, message counts) skip full candidate
 * rebuilds, deep-link encoding, and hashing in O(T) cheap property checks.
 */
export function buildLiveThreadShellsNotificationSignature(
  threads: ReadonlyArray<ThreadShellNotificationLike>,
  envStatuses: ReadonlyMap<string, string>,
  preferences: NotificationPreferences,
): string {
  const parts: string[] = [
    preferences.enabled ? "1" : "0",
    preferences.approvals ? "1" : "0",
    preferences.questions ? "1" : "0",
    preferences.alerts ? "1" : "0",
    preferences.prompts ? "1" : "0",
  ];
  const liveEnvs: string[] = [];
  for (const [envId, status] of envStatuses) {
    if (status === "live") liveEnvs.push(envId);
  }
  liveEnvs.sort();
  parts.push(liveEnvs.join(","));

  for (const thread of threads) {
    if (nonEmpty(thread.archivedAt)) continue;
    const envId = nonEmpty(thread.environmentId);
    if (!envId || envStatuses.get(envId) !== "live") continue;
    const threadId = nonEmpty(thread.id);
    if (!threadId) continue;
    const settled = nonEmpty(thread.settledAt) !== null;
    const lastError = settled ? null : nonEmpty(thread.runtime?.lastError);
    const runId = settled ? null : nonEmpty(thread.latestRun?.runId);
    const runCompleted =
      runId !== null &&
      nonEmpty(thread.latestRun?.status) === "completed" &&
      nonEmpty(thread.latestRun?.completedAt) !== null;
    const hasApproval = Boolean(thread.hasPendingApprovals);
    const hasInput = Boolean(thread.hasPendingUserInput);
    const subagentReq = thread.pendingSubagentRequest ?? null;
    const hasPlan = Boolean(thread.hasActionableProposedPlan);
    if (!hasApproval && !hasInput && !subagentReq && !hasPlan && !lastError && !runCompleted) {
      continue;
    }
    const pendingReq = thread.source?.pendingRuntimeRequest ?? null;
    parts.push(
      `${envId}:${threadId}|${hasApproval ? 1 : 0}|${hasInput ? 1 : 0}|${subagentReq ?? ""}|${hasPlan ? 1 : 0}|${nonEmpty(thread.pendingUserInputAt) ?? ""}|${nonEmpty(pendingReq?.id) ?? ""}|${nonEmpty(pendingReq?.kind) ?? ""}|${lastError ?? ""}|${runCompleted ? runId : ""}|${nonEmpty(thread.title) ?? ""}`,
    );
  }
  return parts.join("\n");
}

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

    const settled = nonEmpty(thread.settledAt) !== null;
    const lastError = settled ? null : nonEmpty(thread.runtime?.lastError);
    const runId = settled ? null : nonEmpty(thread.latestRun?.runId);
    const runStatus = runId ? nonEmpty(thread.latestRun?.status) : null;
    const completedAt = runStatus === "completed" ? nonEmpty(thread.latestRun?.completedAt) : null;
    const hasCompletedRun = Boolean(runId && runStatus === "completed" && completedAt);

    if (
      !thread.hasPendingApprovals &&
      thread.pendingSubagentRequest !== "approval" &&
      !lastError &&
      !thread.hasPendingUserInput &&
      thread.pendingSubagentRequest !== "user_input" &&
      !thread.hasActionableProposedPlan &&
      !hasCompletedRun
    ) {
      continue;
    }

    const title = nonEmpty(thread.title) ?? "Thread update";
    const deepLink = encodeThreadDeepLink(envId, threadId);
    const baseData: Record<string, unknown> = {
      environmentId: envId,
      threadId,
      source: "t3-thread",
      ...(deepLink ? { deepLink } : {}),
    };

    const pendingReq = thread.source?.pendingRuntimeRequest ?? null;
    const pendingReqId = nonEmpty(pendingReq?.id);
    const pendingReqKind = nonEmpty(pendingReq?.kind);

    if (thread.hasPendingApprovals) {
      const hasUniqueApprovalId =
        pendingReqId !== null && pendingReqKind !== "user_input" && pendingReqKind !== "auth_refresh";
      candidates.push({
        category: "approvals",
        approvalId: hasUniqueApprovalId
          ? `runtime-req:${pendingReqId}`
          : `thread-approval:${envId}:${threadId}`,
        rearmOnClear: !hasUniqueApprovalId,
        status: "open",
        title: `Approval needed · ${title}`,
        body: "Tap to review the pending approval request.",
        data: baseData,
      });
    } else if (thread.pendingSubagentRequest === "approval") {
      candidates.push({
        category: "approvals",
        approvalId: `subagent-approval:${envId}:${threadId}`,
        rearmOnClear: true,
        status: "open",
        title: `Subagent approval needed · ${title}`,
        body: "A subagent is waiting for your approval.",
        data: baseData,
      });
    }

    if (lastError) {
      const errorFingerprint = stableHash(lastError);
      candidates.push({
        category: "alerts",
        alertId: `thread-error:${envId}:${threadId}:${errorFingerprint}`,
        rearmOnClear: true,
        status: "open",
        title: `Run error · ${title}`,
        body: "A run failed. Tap to inspect the error in T3 Infinity.",
        data: baseData,
      });
    }

    if (thread.hasPendingUserInput) {
      const hasUniqueInputId = pendingReqId !== null && pendingReqKind === "user_input";
      const pendingAt = nonEmpty(thread.pendingUserInputAt);
      candidates.push({
        category: "prompts",
        requestId: hasUniqueInputId
          ? `input-req:${pendingReqId}`
          : pendingAt
            ? `input:${envId}:${threadId}:${pendingAt}`
            : `input:${envId}:${threadId}`,
        rearmOnClear: !hasUniqueInputId && !pendingAt,
        status: "open",
        title: `Prompt waiting · ${title}`,
        body: "An agent is waiting for your input.",
        data: baseData,
      });
    } else if (thread.pendingSubagentRequest === "user_input") {
      candidates.push({
        category: "prompts",
        requestId: `subagent-input:${envId}:${threadId}`,
        rearmOnClear: true,
        status: "open",
        title: `Subagent waiting · ${title}`,
        body: "A subagent is waiting for your input.",
        data: baseData,
      });
    }

    if (thread.hasActionableProposedPlan) {
      candidates.push({
        category: "prompts",
        requestId: `plan:${envId}:${threadId}`,
        rearmOnClear: true,
        status: "open",
        title: `Plan ready · ${title}`,
        body: "Review the proposed plan to continue.",
        data: baseData,
      });
    }

    if (hasCompletedRun && runId) {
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

/**
 * Ingest thread shells per environment, hydrating each environment separately
 * ONLY after its shell status reaches `"live"`.
 */
export function ingestLiveEnvironmentThreadShells(
  engine: NotificationEngine,
  threads: ReadonlyArray<ThreadShellNotificationLike>,
  envStatuses: ReadonlyMap<string, string>,
  preferences: NotificationPreferences,
  options?: { readonly preferencesReady?: boolean },
): NotificationDispatch[] {
  if (options?.preferencesReady === false) {
    return [];
  }
  const byEnv = new Map<string, ThreadShellNotificationLike[]>();
  for (const thread of threads) {
    const envId = nonEmpty(thread.environmentId);
    if (!envId) continue;
    const list = byEnv.get(envId);
    if (list) list.push(thread);
    else byEnv.set(envId, [thread]);
  }
  const envIds = new Set<string>([...envStatuses.keys(), ...byEnv.keys()]);
  const dispatches: NotificationDispatch[] = [];
  for (const envId of envIds) {
    if (envStatuses.get(envId) !== "live") {
      continue;
    }
    const envThreads = byEnv.get(envId) ?? [];
    const candidates = threadShellsToCandidates(envThreads);
    const next = engine.ingestSnapshot(candidates, preferences, {
      sourceId: `thread-env:${envId}`,
      synced: true,
      preferencesReady: options?.preferencesReady,
    });
    for (const item of next) dispatches.push(item);
  }
  return dispatches;
}

export type NotificationTapPayload = {
  readonly questionId?: string | null;
  readonly approvalId?: string | null;
  readonly tab: NotificationTab;
  readonly itemKind: NotificationItemKind;
  readonly sourceThreadId?: string | null;
  readonly environmentId?: string | null;
  readonly deepLink?: string | null;
  readonly category?: string | null;
  readonly responseId?: string | null;
};

export type PendingNotificationTarget = {
  readonly questionId: string;
  readonly approvalId?: string | null;
  readonly tab: NotificationTab;
  readonly itemKind: NotificationItemKind;
  readonly sourceThreadId?: string | null;
  readonly environmentId?: string | null;
  readonly targetDeepLink?: string | null;
  readonly createdAt: number;
  readonly expiresAt: number;
};

export type InboxThreadRef = {
  readonly environmentId: string;
  readonly threadId: string;
};

export const DEFAULT_PENDING_DEEPLINK_TTL_MS = 30_000;

function readNotificationDataRecord(input: unknown): {
  data: Record<string, unknown> | null;
  responseId: string | null;
} {
  if (!input || typeof input !== "object") return { data: null, responseId: null };
  const record = input as Record<string, unknown>;
  const notification = record.notification;
  if (notification && typeof notification === "object") {
    const request = (notification as Record<string, unknown>).request;
    if (request && typeof request === "object") {
      const req = request as Record<string, unknown>;
      const content = req.content;
      const data =
        content && typeof content === "object"
          ? (content as Record<string, unknown>).data
          : null;
      return {
        data: data && typeof data === "object" ? (data as Record<string, unknown>) : null,
        responseId: nonEmpty(req.identifier),
      };
    }
  }
  return { data: record, responseId: null };
}

function normalizeNotificationTab(rawTab: unknown, category: string | null): NotificationTab {
  if (rawTab === "approvals" || rawTab === "approval") return "approvals";
  if (rawTab === "questions" || rawTab === "question" || rawTab === "input") return "questions";
  return category === "approvals" ? "approvals" : "questions";
}

function normalizeNotificationItemKind(
  rawKind: unknown,
  tab: NotificationTab,
): NotificationItemKind {
  if (rawKind === "approval") return "approval";
  if (rawKind === "sign_off" || rawKind === "sign-off" || rawKind === "ready_for_test") {
    return "sign_off";
  }
  if (rawKind === "question") return "question";
  return tab === "approvals" ? "approval" : "question";
}

function normalizeSafeThreadDeepLink(raw: unknown): string | null {
  const value = nonEmpty(raw);
  if (!value || value.startsWith("//") || value.includes("?") || value.includes("#")) {
    return null;
  }
  const parts = value.split("/");
  if (parts.length !== 4 || parts[0] !== "" || parts[1] !== "threads") return null;
  const rawEnv = parts[2] ?? "";
  const rawThread = parts[3] ?? "";
  if (!isSafePathSegment(rawEnv) || !isSafePathSegment(rawThread)) return null;
  try {
    const envId = decodeURIComponent(rawEnv);
    const threadId = decodeURIComponent(rawThread);
    if (!isSafePathSegment(envId) || !isSafePathSegment(threadId)) return null;
    return encodeThreadDeepLink(envId, threadId);
  } catch {
    return null;
  }
}

/**
 * Parse a notification response (from `expo-notifications`) or raw extras payload
 * (from a native background service such as `mo-kzsau5`) into the shared deep-link contract.
 */
export function parseNotificationTapPayload(input: unknown): NotificationTapPayload | null {
  const { data, responseId } = readNotificationDataRecord(input);
  if (!data) return null;
  const questionId = nonEmpty(data.questionId);
  const approvalId = nonEmpty(data.approvalId);
  const sourceThreadId = nonEmpty(data.sourceThreadId) ?? nonEmpty(data.threadId);
  const environmentId = nonEmpty(data.environmentId);
  const deepLink =
    normalizeSafeThreadDeepLink(data.deepLink) ??
    (environmentId && sourceThreadId ? encodeThreadDeepLink(environmentId, sourceThreadId) : null);
  const category = nonEmpty(data.category);
  if (!questionId && !approvalId && !sourceThreadId && !deepLink) return null;
  const tab = normalizeNotificationTab(data.tab, category);
  const itemKind = normalizeNotificationItemKind(data.itemKind, tab);
  return {
    questionId,
    approvalId,
    tab,
    itemKind,
    sourceThreadId,
    environmentId,
    deepLink,
    category,
    responseId,
  };
}

/**
 * Resolve where a notification tap should navigate based on the user's
 * `tapDestination` preference ("inbox" vs "thread").
 */
export function resolveNotificationTapDestination(input: {
  readonly payload: NotificationTapPayload;
  readonly destination: NotificationTapDestination;
  readonly inboxThread?: InboxThreadRef | null;
  readonly now?: number;
  readonly ttlMs?: number;
}): {
  readonly deepLink: string | null;
  readonly resolvedMode: "inbox" | "thread" | "none";
  readonly pendingTarget: PendingNotificationTarget | null;
} {
  const { payload, destination, inboxThread } = input;
  const now = input.now ?? Date.now();
  const ttlMs = input.ttlMs ?? DEFAULT_PENDING_DEEPLINK_TTL_MS;
  const inboxDeepLink =
    inboxThread?.environmentId && inboxThread?.threadId
      ? encodeThreadDeepLink(inboxThread.environmentId, inboxThread.threadId)
      : null;
  const threadDeepLink =
    payload.deepLink ??
    (payload.environmentId && payload.sourceThreadId
      ? encodeThreadDeepLink(payload.environmentId, payload.sourceThreadId)
      : null);

  let deepLink: string | null = null;
  let resolvedMode: "inbox" | "thread" | "none" = "none";

  if (destination === "inbox") {
    if (inboxDeepLink) {
      deepLink = inboxDeepLink;
      resolvedMode = "inbox";
    } else if (threadDeepLink) {
      deepLink = threadDeepLink;
      resolvedMode = "thread";
    }
  } else {
    if (threadDeepLink) {
      deepLink = threadDeepLink;
      resolvedMode = "thread";
    } else if (inboxDeepLink) {
      deepLink = inboxDeepLink;
      resolvedMode = "inbox";
    }
  }

  const targetKey = payload.questionId ?? payload.approvalId ?? null;
  const pendingTarget: PendingNotificationTarget | null = targetKey
    ? {
        questionId: targetKey,
        approvalId: payload.approvalId ?? null,
        tab: payload.tab,
        itemKind: payload.itemKind,
        sourceThreadId: payload.sourceThreadId ?? null,
        environmentId: payload.environmentId ?? null,
        targetDeepLink: deepLink,
        createdAt: now,
        expiresAt: now + ttlMs,
      }
    : null;

  return { deepLink, resolvedMode, pendingTarget };
}

export type PendingDeepLinkStore = {
  set(target: PendingNotificationTarget): void;
  peek(now?: number): PendingNotificationTarget | null;
  consume(questionId?: string, now?: number): PendingNotificationTarget | null;
  clear(): void;
  getSnapshot(): PendingNotificationTarget | null;
  subscribe(listener: () => void): () => void;
};

/**
 * One-shot TTL store for notification tap deep-link targets. Survives thread
 * navigation resets during cold launch and async Momento hydration.
 */
export function createPendingDeepLinkStore(options?: {
  readonly now?: () => number;
}): PendingDeepLinkStore {
  const clock = options?.now ?? (() => Date.now());
  let current: PendingNotificationTarget | null = null;
  const listeners = new Set<() => void>();

  function emit(): void {
    for (const listener of listeners) listener();
  }

  function peek(now = clock()): PendingNotificationTarget | null {
    if (!current) return null;
    if (now >= current.expiresAt) {
      current = null;
      emit();
      return null;
    }
    return current;
  }

  return {
    set(target) {
      current = target;
      emit();
    },
    peek,
    consume(questionId, now = clock()) {
      const active = peek(now);
      if (!active) return null;
      if (questionId && active.questionId !== questionId) return null;
      current = null;
      emit();
      return active;
    },
    clear() {
      if (!current) return;
      current = null;
      emit();
    },
    getSnapshot() {
      return current;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export type NotificationLocale = "en-GB" | "th";

export function resolveNotificationLocale(locale?: string | null): NotificationLocale {
  const normalized = nonEmpty(locale)?.toLowerCase().replaceAll("_", "-");
  if (normalized && (normalized === "th" || normalized.startsWith("th-"))) {
    return "th";
  }
  return "en-GB";
}

export type NotificationSettingsStrings = {
  readonly screenTitle: string;
  readonly languageLabel: string;
  readonly languageValue: string;
  readonly sectionPermission: string;
  readonly enableLabel: string;
  readonly statusAllowed: string;
  readonly statusChecking: string;
  readonly statusUnsupported: string;
  readonly statusBlocked: string;
  readonly statusNeeded: string;
  readonly allowNotifications: string;
  readonly openSystemSettings: string;
  readonly androidSettings: string;
  readonly androidSettingsValue: string;
  readonly sectionCategories: string;
  readonly questionsLabel: string;
  readonly questionsSubtitle: string;
  readonly approvalsLabel: string;
  readonly approvalsSubtitle: string;
  readonly alertsLabel: string;
  readonly alertsSubtitle: string;
  readonly promptsLabel: string;
  readonly promptsSubtitle: string;
  readonly sectionDiagnostics: string;
  readonly sectionTapDestination: string;
  readonly tapDestinationInbox: string;
  readonly tapDestinationInboxSubtitle: string;
  readonly tapDestinationThread: string;
  readonly tapDestinationThreadSubtitle: string;
  readonly sendTest: string;
  readonly sendingTest: string;
  readonly sendTestValue: string;
  readonly dedupFootnote: string;
  readonly dialogBlockedTitle: string;
  readonly dialogBlockedBody: string;
  readonly dialogPermissionTitle: string;
  readonly dialogPermissionBody: string;
  readonly dialogTestSentTitle: string;
  readonly dialogTestSentBody: string;
  readonly dialogTestDeniedBody: string;
  readonly dialogTestUnavailableTitle: string;
  readonly dialogTestUnavailableBody: string;
  readonly cancel: string;
  readonly openSettingsButton: string;
};

export const NOTIFICATION_SETTINGS_STRINGS: Readonly<
  Record<NotificationLocale, NotificationSettingsStrings>
> = Object.freeze({
  "en-GB": {
    screenTitle: "Notifications",
    languageLabel: "Language",
    languageValue: "English (UK)",
    sectionPermission: "Device permission",
    enableLabel: "Enable notifications",
    statusAllowed: "Allowed",
    statusChecking: "Checking permission",
    statusUnsupported: "Unavailable on this platform",
    statusBlocked: "Blocked in system settings",
    statusNeeded: "Permission needed",
    allowNotifications: "Allow notifications",
    openSystemSettings: "Open system settings",
    androidSettings: "Android notification settings",
    androidSettingsValue: "Manage channels, sound, and vibration",
    sectionCategories: "Categories",
    questionsLabel: "Questions",
    questionsSubtitle: "Agent questions and decisions waiting for your reply.",
    approvalsLabel: "Approvals",
    approvalsSubtitle: "Secret requests, pod raises, and permission approvals.",
    alertsLabel: "Alerts",
    alertsSubtitle: "Sync issues, failures, and system warnings.",
    promptsLabel: "Turns",
    promptsSubtitle: "Finished agent turns and thread updates.",
    sectionDiagnostics: "Diagnostics",
    sectionTapDestination: "Notification tap destination",
    tapDestinationInbox: "Inbox",
    tapDestinationInboxSubtitle: "Open Inbox and show the question or approval",
    tapDestinationThread: "Source thread",
    tapDestinationThreadSubtitle: "Open the source thread and show the question or approval",
    sendTest: "Send test notification",
    sendingTest: "Sending test notification...",
    sendTestValue: "Posts a local notification using the Alerts channel.",
    dedupFootnote:
      "Each question, approval, alert, or turn notifies at most once across Inbox, orchestrator threads, and child threads.",
    dialogBlockedTitle: "Notifications blocked",
    dialogBlockedBody: "Enable notifications for T3 Infinity in Android system settings.",
    dialogPermissionTitle: "Permission required",
    dialogPermissionBody: "Enable notifications for T3 Infinity in Android system settings.",
    dialogTestSentTitle: "Test notification sent",
    dialogTestSentBody: "Check your Android notification shade.",
    dialogTestDeniedBody: "Allow notifications for T3 Infinity in system settings to receive alerts.",
    dialogTestUnavailableTitle: "Could not send test",
    dialogTestUnavailableBody: "Notifications are unavailable on this device.",
    cancel: "Cancel",
    openSettingsButton: "Open settings",
  },
  th: {
    screenTitle: "การแจ้งเตือน",
    languageLabel: "ภาษา",
    languageValue: "ไทย",
    sectionPermission: "สิทธิ์ของอุปกรณ์",
    enableLabel: "เปิดใช้การแจ้งเตือน",
    statusAllowed: "อนุญาตแล้ว",
    statusChecking: "กำลังตรวจสอบสิทธิ์",
    statusUnsupported: "ไม่รองรับบนแพลตฟอร์มนี้",
    statusBlocked: "ถูกปิดกั้นในการตั้งค่าระบบ",
    statusNeeded: "ต้องได้รับอนุญาต",
    allowNotifications: "อนุญาตการแจ้งเตือน",
    openSystemSettings: "เปิดการตั้งค่าระบบ",
    androidSettings: "การตั้งค่าการแจ้งเตือนของ Android",
    androidSettingsValue: "จัดการช่องการแจ้งเตือน เสียง และการสั่น",
    sectionCategories: "หมวดหมู่",
    questionsLabel: "คำถาม",
    questionsSubtitle: "คำถามและการตัดสินใจจากเอเจนต์ที่รอคำตอบของคุณ",
    approvalsLabel: "การอนุมัติ",
    approvalsSubtitle: "คำขอข้อมูลลับ การขยายพอด และการอนุมัติสิทธิ์",
    alertsLabel: "การแจ้งเตือนระบบ",
    alertsSubtitle: "ปัญหาการซิงค์ ข้อผิดพลาด และคำเตือนของระบบ",
    promptsLabel: "เทิร์น",
    promptsSubtitle: "รอบการทำงานของเอเจนต์ที่เสร็จสิ้นและการอัปเดตเธรด",
    sectionDiagnostics: "การวินิจฉัย",
    sectionTapDestination: "ปลายทางเมื่อแตะการแจ้งเตือน",
    tapDestinationInbox: "กล่องขาเข้า",
    tapDestinationInboxSubtitle: "เปิดกล่องขาเข้าและแสดงคำถามหรือรายการอนุมัติ",
    tapDestinationThread: "เธรดต้นทาง",
    tapDestinationThreadSubtitle: "เปิดเธรดต้นทางและแสดงคำถามหรือรายการอนุมัติ",
    sendTest: "ส่งการแจ้งเตือนทดสอบ",
    sendingTest: "กำลังส่งการแจ้งเตือนทดสอบ...",
    sendTestValue: "ส่งการแจ้งเตือนในเครื่องผ่านช่องการแจ้งเตือนระบบ",
    dedupFootnote:
      "คำถาม การอนุมัติ การแจ้งเตือน หรือเทิร์นแต่ละรายการจะแจ้งเตือนไม่เกินหนึ่งครั้งข้ามกล่องขาเข้า เธรดผู้ประสานงาน และเธรดย่อย",
    dialogBlockedTitle: "การแจ้งเตือนถูกปิดกั้น",
    dialogBlockedBody: "เปิดใช้การแจ้งเตือนสำหรับ T3 Infinity ในการตั้งค่าระบบ Android",
    dialogPermissionTitle: "ต้องได้รับอนุญาต",
    dialogPermissionBody: "เปิดใช้การแจ้งเตือนสำหรับ T3 Infinity ในการตั้งค่าระบบ Android",
    dialogTestSentTitle: "ส่งการแจ้งเตือนทดสอบแล้ว",
    dialogTestSentBody: "ตรวจสอบแถบการแจ้งเตือนของ Android",
    dialogTestDeniedBody: "อนุญาตการแจ้งเตือนสำหรับ T3 Infinity ในการตั้งค่าระบบเพื่อรับการแจ้งเตือน",
    dialogTestUnavailableTitle: "ไม่สามารถส่งการทดสอบได้",
    dialogTestUnavailableBody: "ไม่สามารถใช้การแจ้งเตือนบนอุปกรณ์นี้ได้",
    cancel: "ยกเลิก",
    openSettingsButton: "เปิดการตั้งค่า",
  },
});
