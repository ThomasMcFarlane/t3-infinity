import * as Notifications from "expo-notifications";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Linking, Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { searchThreadShellsAtom } from "../../state/threads";
import {
  filterQuestionsByScope,
  isApprovalQuestion,
  isQuestionExpired,
} from "./momento-api-client.mjs";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_CHANNELS,
  createBackgroundSyncCoordinator,
  createNotificationEngine,
  momentoPausedToCandidate,
  momentoQuestionToCandidate,
  normalizeNotificationPreferences,
  shouldAutoPromptNotificationPermission,
  threadShellsToCandidates,
  type NotificationCandidate,
  type NotificationCategory,
  type NotificationDispatch,
  type NotificationPreferences,
  type NotificationPreferencesPatch,
} from "./notifications";
import {
  client as momentoClient,
  getMomentoSnapshot,
  hasMomentoSynced,
  subscribeMomento,
} from "./useMomento";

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

const engine = createNotificationEngine();
const threadEngine = createNotificationEngine();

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

export function readNotificationPreferences(): NotificationPreferences {
  const result = appAtomRegistry.get(mobilePreferencesAtom);
  if (!AsyncResult.isSuccess(result)) return DEFAULT_NOTIFICATION_PREFERENCES;
  return normalizeNotificationPreferences(result.value.infinityNotifications);
}

export function useNotificationPreferences(): {
  readonly preferences: NotificationPreferences;
  readonly ready: boolean;
  readonly updatePreferences: (patch: NotificationPreferencesPatch) => Promise<void>;
} {
  const [preferences, setPreferences] = useState<NotificationPreferences>(readNotificationPreferences);
  const [ready, setReady] = useState<boolean>(() =>
    AsyncResult.isSuccess(appAtomRegistry.get(mobilePreferencesAtom)),
  );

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
    await saveMobilePreferences.run(appAtomRegistry, {
      infinityNotifications: next,
    });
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
  const dispatch = engine.ingestEvent(item, readNotificationPreferences());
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

let autoPromptAttempted = false;
let activePauseAlertKey: string | null = null;

function dispatchAll(dispatches: ReadonlyArray<NotificationDispatch>): void {
  for (const dispatch of dispatches) {
    void deliverNotification(dispatch);
  }
}

function handlePausedAlert(paused: string | undefined, preferences: NotificationPreferences): void {
  if (!paused) {
    activePauseAlertKey = null;
    return;
  }
  const candidate = momentoPausedToCandidate(paused);
  if (!candidate || !candidate.alertId) return;
  // Deduplicate repeated publishes of the same pause reason while paused.
  if (activePauseAlertKey === candidate.alertId) return;
  // Only alert after initial hydration so cold-start auth backoff does not spam.
  if (!engine.isHydrated) return;
  activePauseAlertKey = candidate.alertId;
  const dispatch = engine.ingestEvent(candidate, preferences);
  if (dispatch) {
    void deliverNotification(dispatch);
  }
}

async function pollMomentoForBackground(signal: AbortSignal): Promise<void> {
  const items = await momentoClient.listQuestions({ status: "open" }, signal);
  if (signal.aborted) return;
  const meta = items?.__fetchMeta;
  if (!Array.isArray(items) || meta?.truncated || meta?.complete === false || meta?.failedCount) {
    return;
  }
  const open = filterQuestionsByScope(items, { scope: "inbox", requireValidRows: true }).filter(
    (q) => q.status === undefined || q.status === "open",
  );
  const candidates = open.map((question) => momentoQuestionToCandidate(question, adapterDeps));
  dispatchAll(engine.ingestSnapshot(candidates, readNotificationPreferences(), { synced: true }));
}

export function startInfinityNotifications(): () => void {
  let disposed = false;
  let autoPromptChecking = false;

  const maybeAutoPrompt = async () => {
    if (disposed || autoPromptAttempted || autoPromptChecking) return;
    const prefsResult = appAtomRegistry.get(mobilePreferencesAtom);
    if (!AsyncResult.isSuccess(prefsResult)) return;
    const prefs = normalizeNotificationPreferences(prefsResult.value.infinityNotifications);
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
          canAskAgain: status.canAskAgain,
          alreadyAttempted: autoPromptAttempted,
        })
      ) {
        return;
      }
      autoPromptAttempted = true;
      await requestInfinityNotificationPermission();
    } finally {
      autoPromptChecking = false;
    }
  };

  void maybeAutoPrompt();
  const unsubscribePrefs = appAtomRegistry.subscribe(mobilePreferencesAtom, () => {
    if (!autoPromptAttempted) {
      void maybeAutoPrompt();
    }
  });

  const handleMomentoSnapshot = () => {
    const snapshot = getMomentoSnapshot();
    const synced = hasMomentoSynced();
    const prefs = readNotificationPreferences();
    if (synced) {
      const candidates = snapshot.questions.map((question) =>
        momentoQuestionToCandidate(question, adapterDeps),
      );
      dispatchAll(engine.ingestSnapshot(candidates, prefs, { synced: true }));
    }
    handlePausedAlert(snapshot.paused, prefs);
  };

  const handleThreadShellsSnapshot = () => {
    const threads = appAtomRegistry.get(searchThreadShellsAtom);
    if (!Array.isArray(threads)) return;
    if (threads.length === 0 && !threadEngine.isHydrated) return;
    const candidates = threadShellsToCandidates(threads);
    dispatchAll(
      threadEngine.ingestSnapshot(candidates, readNotificationPreferences(), { synced: true }),
    );
  };

  // Only hydrate on startup if Momento has already completed a valid read.
  const initial = getMomentoSnapshot();
  if (hasMomentoSynced() && !engine.isHydrated) {
    engine.hydrate(
      initial.questions.map((question) => momentoQuestionToCandidate(question, adapterDeps)),
    );
  }
  handleThreadShellsSnapshot();

  const backgroundSync = createBackgroundSyncCoordinator({
    isEnabled: () => readNotificationPreferences().enabled,
    sync: async (signal, reason) => {
      if (reason === "background-poll") {
        await pollMomentoForBackground(signal);
      } else {
        handleMomentoSnapshot();
        handleThreadShellsSnapshot();
      }
    },
  });

  const unsubscribeMomento = subscribeMomento(handleMomentoSnapshot);
  const unsubscribeThreads = appAtomRegistry.subscribe(
    searchThreadShellsAtom,
    handleThreadShellsSnapshot,
  );
  const appStateSub = AppState.addEventListener("change", (state) => {
    if (state === "active") {
      void refreshNotificationPermission();
    }
    backgroundSync.onAppStateChange(state);
  });

  return () => {
    disposed = true;
    backgroundSync.dispose();
    unsubscribePrefs();
    unsubscribeMomento();
    unsubscribeThreads();
    appStateSub.remove();
  };
}
