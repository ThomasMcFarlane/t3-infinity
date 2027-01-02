import { enabledEnvironmentIds } from "@t3tools/client-runtime/state/connections";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Notifications from "expo-notifications";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Linking, Platform } from "react-native";

import { environmentCatalog } from "../../connection/catalog";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { environmentShell } from "../../state/shell";
import { searchThreadShellsAtom } from "../../state/threads";
import {
  isApprovalQuestion,
  isQuestionExpired,
  isReadyForTestQuestion,
} from "./momento-api-client.mjs";
import { deriveWidgetScope, parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_CHANNELS,
  buildLiveThreadShellsNotificationSignature,
  createNotificationEngine,
  createPendingDeepLinkStore,
  ingestLiveEnvironmentThreadShells,
  momentoPausedToCandidate,
  momentoQuestionToCandidate,
  normalizeNotificationPreferences,
  parseNotificationTapPayload,
  readAutoPromptAttempted,
  resolveNotificationLocale,
  resolveNotificationTapDestination,
  shouldAutoPromptNotificationPermission,
  shouldFlushThreadShellsNotificationImmediately,
  type InboxThreadRef,
  type NotificationCandidate,
  type NotificationCategory,
  type NotificationDispatch,
  type NotificationLocale,
  type NotificationPreferences,
  type NotificationPreferencesPatch,
  type PendingNotificationTarget,
  type StoredInfinityNotifications,
} from "./notifications";
import {
  client as momentoClient,
  getMomentoSnapshot,
  hasMomentoSynced,
  MOMENTO_ORIGIN,
  refreshMomento,
  subscribeMomento,
  upsertMomentoQuestion,
} from "./useMomento";
import {
  clearBgNotificationsAuthPaused,
  configureBgNotifications,
  consumeInitialBgNotificationTap,
  pushSeenIdsToNative,
  startBgNotificationsIfAllowed,
  stopBgNotifications,
  subscribeBgNotificationTap,
  syncSeenIdsFromNative,
} from "./bgNotifications";

export type NotificationPermissionState =
  | "checking"
  | "granted"
  | "denied"
  | "undetermined"
  | "unsupported";

export type NotificationPermissionSnapshot = {
  readonly state: NotificationPermissionState;
  readonly canAskAgain: boolean;
};

// Single unified notification engine across Momento and all T3 environments so
// an item surfaced in both never notifies twice.
const engine = createNotificationEngine();

export const pendingDeepLinkStore = createPendingDeepLinkStore();

export function getPendingNotificationTarget(): PendingNotificationTarget | null {
  return pendingDeepLinkStore.getSnapshot();
}

export function peekPendingNotificationTarget(): PendingNotificationTarget | null {
  return pendingDeepLinkStore.peek();
}

export function consumePendingNotificationTarget(
  questionId?: string,
): PendingNotificationTarget | null {
  return pendingDeepLinkStore.consume(questionId);
}

export function clearPendingNotificationTarget(): void {
  pendingDeepLinkStore.clear();
}

export function subscribePendingNotificationTarget(listener: () => void): () => void {
  return pendingDeepLinkStore.subscribe(listener);
}

export function findInboxThread(
  threads: ReadonlyArray<{
    readonly environmentId?: string | null;
    readonly id?: string | null;
    readonly title?: string | null;
    readonly archivedAt?: string | null;
    readonly updatedAt?: string | null;
  }>,
): InboxThreadRef | null {
  let best: { ref: InboxThreadRef; updatedAt: string } | null = null;
  for (const thread of threads) {
    if (typeof thread.archivedAt === "string" && thread.archivedAt.trim()) continue;
    const envId = typeof thread.environmentId === "string" ? thread.environmentId.trim() : "";
    const threadId = typeof thread.id === "string" ? thread.id.trim() : "";
    if (!envId || !threadId) continue;
    if (deriveWidgetScope({ threadTitle: thread.title }) !== "inbox") continue;
    const updatedAt = typeof thread.updatedAt === "string" ? thread.updatedAt : "";
    if (!best || updatedAt > best.updatedAt) {
      best = { ref: { environmentId: envId, threadId }, updatedAt };
    }
  }
  return best ? best.ref : null;
}

const TAP_RESOLUTION_WAIT_TIMEOUT_MS = 5_000;
const BG_TAP_DEDUP_WINDOW_MS = 2_000;
const THREAD_SHELLS_NOTIFICATION_DEBOUNCE_MS = 300;

let latestNavigationHandler: ((href: string) => void) | null = null;
let lastBgTapDedup: { readonly key: string; readonly at: number } | null = null;
let queuedTap: {
  readonly payload: NonNullable<ReturnType<typeof parseNotificationTapPayload>>;
  readonly handledResponseIds?: Set<string>;
  readonly now?: number;
  readonly timer: ReturnType<typeof setTimeout> | null;
} | null = null;

function buildBgTapDedupKey(raw: unknown): string | null {
  const parsed = parseNotificationTapPayload(raw);
  if (!parsed) return null;
  const rawRecord = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  const canonicalId =
    rawRecord && typeof rawRecord.canonicalId === "string" ? rawRecord.canonicalId.trim() : "";
  return [
    parsed.responseId ?? "",
    canonicalId,
    parsed.questionId ?? "",
    parsed.approvalId ?? "",
    parsed.tab,
    parsed.itemKind,
    parsed.sourceThreadId ?? "",
    parsed.environmentId ?? "",
    parsed.deepLink ?? "",
  ].join("|");
}

function shouldSkipDuplicateBgTap(raw: unknown, now = Date.now()): boolean {
  const key = buildBgTapDedupKey(raw);
  if (!key) return false;
  if (
    lastBgTapDedup &&
    lastBgTapDedup.key === key &&
    now - lastBgTapDedup.at >= 0 &&
    now - lastBgTapDedup.at < BG_TAP_DEDUP_WINDOW_MS
  ) {
    return true;
  }
  lastBgTapDedup = { key, at: now };
  return false;
}

function dispatchBgNotificationTap(payload: Record<string, string>): void {
  if (shouldSkipDuplicateBgTap(payload)) return;
  if (latestNavigationHandler) {
    handleInfinityNotificationResponse(payload, latestNavigationHandler);
    return;
  }
  const parsed = parseNotificationTapPayload(payload);
  const targetKey = parsed?.questionId ?? parsed?.approvalId;
  if (parsed && targetKey) {
    const now = Date.now();
    pendingDeepLinkStore.set({
      questionId: targetKey,
      approvalId: parsed.approvalId ?? null,
      tab: parsed.tab,
      itemKind: parsed.itemKind,
      sourceThreadId: parsed.sourceThreadId ?? null,
      environmentId: parsed.environmentId ?? null,
      targetDeepLink: parsed.deepLink ?? null,
      createdAt: now,
      expiresAt: now + 30_000,
    });
    queuedTap = { payload: parsed, timer: null };
    if (parsed.questionId) {
      hydrateMissingQuestion(parsed.questionId);
    }
  }
}

function drainInitialBgNotificationTap(): void {
  const initialBgTap = consumeInitialBgNotificationTap();
  if (initialBgTap) {
    dispatchBgNotificationTap(initialBgTap);
  }
}

function clearQueuedTap(): void {
  if (queuedTap?.timer) {
    clearTimeout(queuedTap.timer);
  }
  queuedTap = null;
}

function hydrateMissingQuestion(questionId: string): void {
  const hasInSnapshot = getMomentoSnapshot().questions.some((q) => q?.id === questionId);
  if (hasInSnapshot) return;
  if (typeof momentoClient.getQuestion === "function") {
    const controller = new AbortController();
    void momentoClient
      .getQuestion(questionId, controller.signal)
      .then((result) => {
        if (!upsertMomentoQuestion(result)) {
          refreshMomento();
        }
      })
      .catch(() => {
        refreshMomento();
      });
  } else {
    refreshMomento();
  }
}

function finalizeNotificationTap(
  payload: NonNullable<ReturnType<typeof parseNotificationTapPayload>>,
  navigate: (href: string) => void,
  options?: {
    readonly handledResponseIds?: Set<string>;
    readonly now?: number;
  },
): boolean {
  const handledIds = options?.handledResponseIds;
  if (payload.responseId && handledIds?.has(payload.responseId)) {
    return true;
  }

  const destination = readNotificationPreferences().tapDestination;
  const threads = appAtomRegistry.get(searchThreadShellsAtom);
  const inboxThread = Array.isArray(threads) ? findInboxThread(threads) : null;
  const resolved = resolveNotificationTapDestination({
    payload,
    destination,
    inboxThread,
    now: options?.now,
  });

  if (resolved.pendingTarget) {
    pendingDeepLinkStore.set(resolved.pendingTarget);
    if (payload.questionId) {
      hydrateMissingQuestion(payload.questionId);
    }
  }

  if (resolved.deepLink) {
    navigate(resolved.deepLink);
  }

  if (payload.responseId && handledIds) {
    handledIds.add(payload.responseId);
  }

  return true;
}

function areAllEnabledEnvironmentsLive(
  threads: ReadonlyArray<{ readonly environmentId?: string | null }>,
): boolean {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return false;
  const activeIds = Array.from(enabledEnvironmentIds(catalog));
  if (activeIds.length === 0) return true;
  const statuses = collectEnvironmentStatuses(threads);
  return activeIds.every((envId) => statuses.get(envId) === "live");
}

function areThreadsReadyForTapResolution(destination: "inbox" | "thread"): boolean {
  const threads = appAtomRegistry.get(searchThreadShellsAtom);
  if (!Array.isArray(threads)) return false;
  if (destination === "inbox") {
    if (findInboxThread(threads) !== null) return true;
    // Threads have finished loading across all enabled environments and no Inbox thread exists:
    // fall back immediately instead of waiting for the cold-launch timeout.
    return areAllEnabledEnvironmentsLive(threads);
  }
  if (threads.length > 0) return true;
  return areAllEnabledEnvironmentsLive(threads);
}

export function flushQueuedNotificationTap(force = false): boolean {
  if (!queuedTap) return false;
  const prefsReady = areNotificationPreferencesReady();
  const destination = readNotificationPreferences().tapDestination;
  const threadsReady = areThreadsReadyForTapResolution(destination);
  if (!force && (!prefsReady || !threadsReady)) {
    return false;
  }
  const pending = queuedTap;
  clearQueuedTap();
  const nav = latestNavigationHandler;
  if (!nav) return false;
  return finalizeNotificationTap(pending.payload, nav, {
    handledResponseIds: pending.handledResponseIds,
    now: pending.now,
  });
}

/**
 * Handle a tap on an Infinity / Momento notification (foreground, warm resume, or cold launch).
 * Returns `true` when the notification carried Infinity deep-link metadata and was handled.
 */
export function handleInfinityNotificationResponse(
  response: unknown,
  navigate: (href: string) => void,
  options?: {
    readonly handledResponseIds?: Set<string>;
    readonly now?: number;
    readonly waitTimeoutMs?: number;
  },
): boolean {
  const payload = parseNotificationTapPayload(response);
  if (!payload) return false;
  if (!payload.questionId && !payload.approvalId) return false;

  latestNavigationHandler = navigate;

  const handledIds = options?.handledResponseIds;
  if (payload.responseId && handledIds?.has(payload.responseId)) {
    return true;
  }

  const prefsReady = areNotificationPreferencesReady();
  const destination = readNotificationPreferences().tapDestination;
  const threadsReady = areThreadsReadyForTapResolution(destination);

  if (prefsReady && threadsReady) {
    clearQueuedTap();
    return finalizeNotificationTap(payload, navigate, options);
  }

  // Cold launch: persist pending target immediately so focused pills see it once mounted,
  // then wait briefly for both preferences and thread list before resolving final route.
  const targetKey = payload.questionId ?? payload.approvalId;
  if (targetKey) {
    const now = options?.now ?? Date.now();
    pendingDeepLinkStore.set({
      questionId: targetKey,
      approvalId: payload.approvalId ?? null,
      tab: payload.tab,
      itemKind: payload.itemKind,
      sourceThreadId: payload.sourceThreadId ?? null,
      environmentId: payload.environmentId ?? null,
      targetDeepLink: payload.deepLink ?? null,
      createdAt: now,
      expiresAt: now + 30_000,
    });
    if (payload.questionId) {
      hydrateMissingQuestion(payload.questionId);
    }
  }

  clearQueuedTap();
  const timeoutMs = options?.waitTimeoutMs ?? TAP_RESOLUTION_WAIT_TIMEOUT_MS;
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          flushQueuedNotificationTap(true);
        }, timeoutMs)
      : null;
  queuedTap = {
    payload,
    handledResponseIds: options?.handledResponseIds,
    now: options?.now,
    timer,
  };

  return true;
}

export function setInfinityNotificationNavigator(navigate: ((href: string) => void) | null): void {
  latestNavigationHandler = navigate;
  if (navigate) {
    drainInitialBgNotificationTap();
    flushQueuedNotificationTap(false);
  }
}

let permissionSnapshot: NotificationPermissionSnapshot = {
  state: Platform.OS === "android" || Platform.OS === "ios" ? "checking" : "unsupported",
  canAskAgain: true,
};
const permissionListeners = new Set<() => void>();

function setPermissionSnapshot(next: NotificationPermissionSnapshot): void {
  if (
    permissionSnapshot.state === next.state &&
    permissionSnapshot.canAskAgain === next.canAskAgain
  ) {
    return;
  }
  permissionSnapshot = next;
  for (const listener of permissionListeners) listener();
}

export function subscribeNotificationPermission(listener: () => void): () => void {
  permissionListeners.add(listener);
  return () => {
    permissionListeners.delete(listener);
  };
}

export function getNotificationPermissionSnapshot(): NotificationPermissionSnapshot {
  return permissionSnapshot;
}

export function areNotificationPreferencesReady(): boolean {
  const result = appAtomRegistry.get(mobilePreferencesAtom);
  return AsyncResult.isSuccess(result) && !result.waiting;
}

function readStoredInfinityNotifications(): StoredInfinityNotifications | undefined {
  const result = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(result)) return undefined;
  return result.value.infinityNotifications;
}

export function readNotificationPreferences(): NotificationPreferences {
  const stored = readStoredInfinityNotifications();
  if (!stored) return DEFAULT_NOTIFICATION_PREFERENCES;
  return normalizeNotificationPreferences(stored);
}

export function useNotificationPreferences(): {
  readonly preferences: NotificationPreferences;
  readonly ready: boolean;
  readonly updatePreferences: (patch: NotificationPreferencesPatch) => Promise<void>;
} {
  const [preferences, setPreferences] = useState<NotificationPreferences>(readNotificationPreferences);
  const [ready, setReady] = useState<boolean>(areNotificationPreferencesReady);

  useEffect(() => {
    const sync = () => {
      const result = appAtomRegistry.get(mobilePreferencesAtom);
      if (AsyncResult.isSuccess(result)) {
        setPreferences(normalizeNotificationPreferences(result.value.infinityNotifications));
        setReady(!result.waiting);
      }
    };
    sync();
    return appAtomRegistry.subscribe(mobilePreferencesAtom, sync);
  }, []);

  const updatePreferences = async (patch: NotificationPreferencesPatch) => {
    const next: NotificationPreferences = {
      ...readNotificationPreferences(),
      ...patch,
    };
    setPreferences(next);
    const result = await runAtomCommand(appAtomRegistry, saveMobilePreferences, {
      transform: (current) => ({
        infinityNotifications: {
          ...normalizeNotificationPreferences(current.infinityNotifications),
          ...patch,
          ...(readAutoPromptAttempted(current.infinityNotifications)
            ? { autoPromptAttempted: true }
            : {}),
        },
      }),
    });
    if (result._tag === "Failure") {
      setPreferences(readNotificationPreferences());
    }
  };

  return { preferences, ready, updatePreferences };
}

export function useNotificationPermission(): NotificationPermissionSnapshot {
  return useSyncExternalStore(
    subscribeNotificationPermission,
    getNotificationPermissionSnapshot,
    getNotificationPermissionSnapshot,
  );
}

let channelsConfigured = false;

export async function ensureAndroidNotificationChannels(): Promise<void> {
  if (Platform.OS !== "android" || channelsConfigured) return;
  try {
    const categories: NotificationCategory[] = ["approvals", "questions", "alerts", "prompts"];
    for (const category of categories) {
      const spec = NOTIFICATION_CHANNELS[category];
      await Notifications.setNotificationChannelAsync(spec.id, {
        name: spec.name,
        description: spec.description,
        importance:
          spec.importance === "high"
            ? Notifications.AndroidImportance.HIGH
            : Notifications.AndroidImportance.DEFAULT,
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
        vibrationPattern: [...spec.vibrationPattern],
        lightColor: spec.lightColor,
        enableVibrate: true,
        sound: "default",
      });
    }
    channelsConfigured = true;
  } catch (error) {
    console.warn("[infinity-notifications] failed to configure Android channels", error);
  }
}

export async function refreshNotificationPermission(): Promise<NotificationPermissionSnapshot> {
  if (Platform.OS !== "android" && Platform.OS !== "ios") {
    const unsupported: NotificationPermissionSnapshot = { state: "unsupported", canAskAgain: false };
    setPermissionSnapshot(unsupported);
    return unsupported;
  }
  try {
    const existing = await Notifications.getPermissionsAsync();
    const next: NotificationPermissionSnapshot = existing.granted
      ? { state: "granted", canAskAgain: true }
      : {
          state: existing.status === "denied" ? "denied" : "undetermined",
          canAskAgain: existing.canAskAgain,
        };
    setPermissionSnapshot(next);
    return next;
  } catch (error) {
    console.warn("[infinity-notifications] failed to read notification permission", error);
    const fallback: NotificationPermissionSnapshot = { state: "denied", canAskAgain: true };
    setPermissionSnapshot(fallback);
    return fallback;
  }
}

export async function requestInfinityNotificationPermission(): Promise<NotificationPermissionSnapshot> {
  if (Platform.OS !== "android" && Platform.OS !== "ios") {
    return refreshNotificationPermission();
  }
  await ensureAndroidNotificationChannels();
  const current = await refreshNotificationPermission();
  if (current.state === "granted" || !current.canAskAgain) {
    return current;
  }
  try {
    const requested = await Notifications.requestPermissionsAsync({
      ios: { allowAlert: true, allowBadge: true, allowSound: true },
    });
    const next: NotificationPermissionSnapshot = requested.granted
      ? { state: "granted", canAskAgain: true }
      : {
          state: requested.status === "denied" ? "denied" : "undetermined",
          canAskAgain: requested.canAskAgain,
        };
    setPermissionSnapshot(next);
    return next;
  } catch (error) {
    console.warn("[infinity-notifications] failed to request notification permission", error);
    return refreshNotificationPermission();
  }
}

export async function openNotificationSystemSettings(): Promise<void> {
  await Linking.openSettings();
}

async function deliverNotification(dispatch: NotificationDispatch): Promise<void> {
  if (Platform.OS !== "android" && Platform.OS !== "ios") return;
  if (permissionSnapshot.state !== "granted") {
    const refreshed = await refreshNotificationPermission();
    if (refreshed.state !== "granted") return;
  }
  await ensureAndroidNotificationChannels();
  try {
    await Notifications.scheduleNotificationAsync({
      identifier: dispatch.id,
      content: {
        title: dispatch.title,
        body: dispatch.body,
        data: dispatch.data,
        sound: "default",
      },
      trigger:
        Platform.OS === "android"
          ? { channelId: dispatch.channelId }
          : null,
    });
  } catch (error) {
    console.warn("[infinity-notifications] failed to schedule local notification", error);
  }
}

export async function notifyInfinityEvent(item: NotificationCandidate): Promise<boolean> {
  if (!areNotificationPreferencesReady()) return false;
  const dispatch = engine.ingestEvent(item, readNotificationPreferences(), {
    preferencesReady: true,
  });
  if (!dispatch) return false;
  await deliverNotification(dispatch);
  return true;
}

export async function sendTestInfinityNotification(): Promise<
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "permission_denied" | "unsupported" | "error" }
> {
  if (Platform.OS !== "android" && Platform.OS !== "ios") {
    return { ok: false, reason: "unsupported" };
  }
  const permission = await requestInfinityNotificationPermission();
  if (permission.state !== "granted") {
    return { ok: false, reason: "permission_denied" };
  }
  try {
    await ensureAndroidNotificationChannels();
    await Notifications.scheduleNotificationAsync({
      identifier: `infinity-test-${Date.now()}`,
      content: {
        title: "T3 Infinity",
        body: "Notifications are active on this device.",
        data: { category: "alerts", test: true },
        sound: "default",
      },
      trigger:
        Platform.OS === "android"
          ? { channelId: NOTIFICATION_CHANNELS.alerts.id }
          : null,
    });
    return { ok: true };
  } catch (error) {
    console.warn("[infinity-notifications] failed to send test notification", error);
    return { ok: false, reason: "error" };
  }
}

const adapterDeps = {
  isApprovalQuestion: (q: unknown) => isApprovalQuestion(q as Parameters<typeof isApprovalQuestion>[0]),
  isReadyForTestQuestion: (q: unknown) =>
    isReadyForTestQuestion(q as Parameters<typeof isReadyForTestQuestion>[0]),
  isQuestionExpired: (q: unknown, now?: number) =>
    isQuestionExpired(q as Parameters<typeof isQuestionExpired>[0], now),
  parseT3ThreadHref,
};

let autoPromptAttemptedInSession = false;
let activeNotificationLocale: NotificationLocale | null = null;

function resolveActiveNotificationLocale(): NotificationLocale {
  if (activeNotificationLocale) return activeNotificationLocale;
  try {
    return resolveNotificationLocale(Intl.DateTimeFormat().resolvedOptions().locale);
  } catch {
    return "en-GB";
  }
}

export function setNotificationLocale(locale: string | null | undefined): void {
  const next = resolveNotificationLocale(locale);
  if (activeNotificationLocale === next) return;
  activeNotificationLocale = next;
  if (areNotificationPreferencesReady()) {
    configureBgNotifications({
      baseUrl: MOMENTO_ORIGIN,
      preferences: readNotificationPreferences(),
      locale: next,
      ...(engine.isSourceHydrated("momento") ? { hydrated: true } : {}),
    });
  }
}

function dispatchAll(dispatches: ReadonlyArray<NotificationDispatch>): void {
  for (const dispatch of dispatches) {
    void deliverNotification(dispatch);
  }
}

function collectEnvironmentStatuses(
  threads: ReadonlyArray<{ readonly environmentId?: string | null }>,
): Map<string, string> {
  const envIds = new Set<string>();
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  if (catalog.isReady) {
    for (const envId of enabledEnvironmentIds(catalog)) {
      envIds.add(envId);
    }
  }
  for (const thread of threads) {
    if (typeof thread.environmentId === "string" && thread.environmentId.trim().length > 0) {
      envIds.add(thread.environmentId);
    }
  }
  const statuses = new Map<string, string>();
  for (const envId of envIds) {
    const state = appAtomRegistry.get(environmentShell.stateValueAtom(envId as EnvironmentId));
    statuses.set(envId, state.status);
  }
  return statuses;
}

export function startInfinityNotifications(): () => void {
  let disposed = false;
  let autoPromptChecking = false;

  const maybeAutoPrompt = async () => {
    if (disposed || autoPromptAttemptedInSession || autoPromptChecking) return;
    if (!areNotificationPreferencesReady()) return;
    const stored = readStoredInfinityNotifications();
    const persistedAttempted = readAutoPromptAttempted(stored);
    if (persistedAttempted) {
      autoPromptAttemptedInSession = true;
      autoPromptChecking = true;
      try {
        await ensureAndroidNotificationChannels();
        await refreshNotificationPermission();
      } finally {
        autoPromptChecking = false;
      }
      return;
    }
    const prefs = normalizeNotificationPreferences(stored);
    autoPromptChecking = true;
    try {
      await ensureAndroidNotificationChannels();
      const status = await refreshNotificationPermission();
      if (
        disposed ||
        !shouldAutoPromptNotificationPermission({
          platform: Platform.OS,
          preferencesEnabled: prefs.enabled,
          permissionState: status.state,
          granted: status.state === "granted",
          canAskAgain: status.canAskAgain,
          alreadyAttempted: autoPromptAttemptedInSession || persistedAttempted,
        })
      ) {
        return;
      }
      autoPromptAttemptedInSession = true;
      await runAtomCommand(appAtomRegistry, saveMobilePreferences, {
        transform: (current) => ({
          infinityNotifications: {
            ...normalizeNotificationPreferences(current.infinityNotifications),
            autoPromptAttempted: true,
          },
        }),
      });
      await requestInfinityNotificationPermission();
    } finally {
      autoPromptChecking = false;
    }
  };

  const handleMomentoSnapshot = () => {
    if (!areNotificationPreferencesReady()) return;
    const snapshot = getMomentoSnapshot();
    const synced = hasMomentoSynced();
    if (!synced) return;
    const prefs = readNotificationPreferences();
    const candidates: NotificationCandidate[] = snapshot.questions.map((question) =>
      momentoQuestionToCandidate(question, adapterDeps),
    );
    const pauseCandidate = momentoPausedToCandidate(snapshot.paused);
    if (pauseCandidate && engine.isSourceHydrated("momento")) {
      candidates.push(pauseCandidate);
    }
    dispatchAll(
      engine.ingestSnapshot(candidates, prefs, {
        sourceId: "momento",
        synced: true,
        preferencesReady: true,
      }),
    );
  };

  let threadShellsDebounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastThreadShellsNotificationSignature: string | null = null;

  const cancelScheduledThreadShellsSnapshot = () => {
    if (threadShellsDebounceTimer !== null) {
      clearTimeout(threadShellsDebounceTimer);
      threadShellsDebounceTimer = null;
    }
  };

  const handleThreadShellsSnapshot = () => {
    cancelScheduledThreadShellsSnapshot();
    if (disposed || !areNotificationPreferencesReady()) return;
    const threads = appAtomRegistry.get(searchThreadShellsAtom);
    if (!Array.isArray(threads)) return;
    const envStatuses = collectEnvironmentStatuses(threads);
    const prefs = readNotificationPreferences();
    const signature = buildLiveThreadShellsNotificationSignature(threads, envStatuses, prefs);
    if (signature === lastThreadShellsNotificationSignature) {
      return;
    }
    lastThreadShellsNotificationSignature = signature;
    const dispatches = ingestLiveEnvironmentThreadShells(
      engine,
      threads,
      envStatuses,
      prefs,
      { preferencesReady: true },
    );
    dispatchAll(dispatches);
  };

  const scheduleThreadShellsSnapshot = () => {
    if (disposed || !areNotificationPreferencesReady()) return;
    // React Native pauses setTimeout while Android is backgrounded; flush
    // immediately outside the foreground active state so approval/error/turn
    // notifications are never delayed until the app reopens (mo-xyf6sj R1 B6).
    if (shouldFlushThreadShellsNotificationImmediately(AppState.currentState)) {
      handleThreadShellsSnapshot();
      return;
    }
    if (threadShellsDebounceTimer !== null) return;
    threadShellsDebounceTimer = setTimeout(() => {
      threadShellsDebounceTimer = null;
      handleThreadShellsSnapshot();
    }, THREAD_SHELLS_NOTIFICATION_DEBOUNCE_MS);
  };

  const envStatusUnsubs = new Map<string, () => void>();
  const syncEnvStatusSubscriptions = () => {
    const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
    const activeIds = new Set<string>(catalog.isReady ? enabledEnvironmentIds(catalog) : []);
    for (const [envId, unsub] of envStatusUnsubs) {
      if (!activeIds.has(envId)) {
        unsub();
        envStatusUnsubs.delete(envId);
      }
    }
    for (const envId of activeIds) {
      if (!envStatusUnsubs.has(envId)) {
        const unsub = appAtomRegistry.subscribe(
          environmentShell.statusAtom(envId as EnvironmentId),
          () => {
            flushQueuedNotificationTap(false);
            handleThreadShellsSnapshot();
          },
        );
        envStatusUnsubs.set(envId, unsub);
      }
    }
  };

  const handlePreferencesChange = () => {
    if (!areNotificationPreferencesReady()) return;
    const prefs = readNotificationPreferences();
    configureBgNotifications({
      baseUrl: MOMENTO_ORIGIN,
      preferences: prefs,
      locale: resolveActiveNotificationLocale(),
      ...(engine.isSourceHydrated("momento") ? { hydrated: true } : {}),
    });
    if (
      !prefs.enabled ||
      (permissionSnapshot.state !== "granted" && permissionSnapshot.state !== "checking")
    ) {
      stopBgNotifications();
    }
    if (!autoPromptAttemptedInSession) {
      void maybeAutoPrompt();
    }
    flushQueuedNotificationTap(false);
    handleMomentoSnapshot();
    handleThreadShellsSnapshot();
  };

  syncEnvStatusSubscriptions();
  // Always refresh permission snapshot on startup so cold-start -> Home has accurate state.
  void refreshNotificationPermission();
  handlePreferencesChange();
  if (AppState.currentState === "active") {
    stopBgNotifications();
    clearBgNotificationsAuthPaused();
    syncSeenIdsFromNative(engine);
  }

  const unsubscribePrefs = appAtomRegistry.subscribe(mobilePreferencesAtom, handlePreferencesChange);
  const unsubscribeCatalog = appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, () => {
    syncEnvStatusSubscriptions();
    handleThreadShellsSnapshot();
  });
  const unsubscribeMomento = subscribeMomento(handleMomentoSnapshot);
  const unsubscribeThreads = appAtomRegistry.subscribe(
    searchThreadShellsAtom,
    () => {
      flushQueuedNotificationTap(false);
      scheduleThreadShellsSnapshot();
    },
  );
  const unsubscribeBgTap = subscribeBgNotificationTap((payload) => {
    dispatchBgNotificationTap(payload);
  });
  drainInitialBgNotificationTap();
  const appStateSub = AppState.addEventListener("change", (state) => {
    if (state === "active") {
      drainInitialBgNotificationTap();
      stopBgNotifications();
      clearBgNotificationsAuthPaused();
      syncSeenIdsFromNative(engine);
      void refreshNotificationPermission().then((status) => {
        if (disposed) return;
        const prefs = readNotificationPreferences();
        if (!prefs.enabled || status.state !== "granted") {
          stopBgNotifications();
        }
      });
      handleMomentoSnapshot();
      handleThreadShellsSnapshot();
    } else if (state === "background" || state === "inactive") {
      if (!areNotificationPreferencesReady()) return;
      const prefs = readNotificationPreferences();
      startBgNotificationsIfAllowed({
        baseUrl: MOMENTO_ORIGIN,
        preferences: prefs,
        permissionGranted: permissionSnapshot.state === "granted",
        allowNativePermissionCheck: permissionSnapshot.state === "checking",
        locale: resolveActiveNotificationLocale(),
        engine,
      });
      pushSeenIdsToNative(engine);
    }
  });

  return () => {
    disposed = true;
    cancelScheduledThreadShellsSnapshot();
    clearQueuedTap();
    unsubscribePrefs();
    unsubscribeCatalog();
    for (const unsub of envStatusUnsubs.values()) unsub();
    envStatusUnsubs.clear();
    unsubscribeMomento();
    unsubscribeThreads();
    unsubscribeBgTap();
    appStateSub.remove();
  };
}
