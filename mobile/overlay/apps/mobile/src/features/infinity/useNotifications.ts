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
import { isApprovalQuestion, isQuestionExpired } from "./momento-api-client.mjs";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_CHANNELS,
  createNotificationEngine,
  ingestLiveEnvironmentThreadShells,
  momentoPausedToCandidate,
  momentoQuestionToCandidate,
  normalizeNotificationPreferences,
  readAutoPromptAttempted,
  resolveNotificationLocale,
  shouldAutoPromptNotificationPermission,
  type NotificationCandidate,
  type NotificationCategory,
  type NotificationDispatch,
  type NotificationLocale,
  type NotificationPreferences,
  type NotificationPreferencesPatch,
  type StoredInfinityNotifications,
} from "./notifications";
import { getMomentoSnapshot, hasMomentoSynced, MOMENTO_ORIGIN, subscribeMomento } from "./useMomento";
import {
  clearBgNotificationsAuthPaused,
  configureBgNotifications,
  pushSeenIdsToNative,
  startBgNotificationsIfAllowed,
  stopBgNotifications,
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

  const handleThreadShellsSnapshot = () => {
    if (!areNotificationPreferencesReady()) return;
    const threads = appAtomRegistry.get(searchThreadShellsAtom);
    if (!Array.isArray(threads)) return;
    const envStatuses = collectEnvironmentStatuses(threads);
    const dispatches = ingestLiveEnvironmentThreadShells(
      engine,
      threads,
      envStatuses,
      readNotificationPreferences(),
      { preferencesReady: true },
    );
    dispatchAll(dispatches);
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
          handleThreadShellsSnapshot,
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
    handleThreadShellsSnapshot,
  );
  const appStateSub = AppState.addEventListener("change", (state) => {
    if (state === "active") {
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
    unsubscribePrefs();
    unsubscribeCatalog();
    for (const unsub of envStatusUnsubs.values()) unsub();
    envStatusUnsubs.clear();
    unsubscribeMomento();
    unsubscribeThreads();
    appStateSub.remove();
  };
}
