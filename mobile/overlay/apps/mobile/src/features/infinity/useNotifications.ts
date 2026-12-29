import * as Notifications from "expo-notifications";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Linking, Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom, saveMobilePreferences } from "../../state/preferences";
import { isApprovalQuestion, isQuestionExpired } from "./momento-api-client.mjs";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_CHANNELS,
  createNotificationEngine,
  momentoQuestionToCandidate,
  normalizeNotificationPreferences,
  type NotificationCandidate,
  type NotificationCategory,
  type NotificationDispatch,
  type NotificationPreferences,
  type NotificationPreferencesPatch,
} from "./notifications";
import { getMomentoSnapshot, subscribeMomento } from "./useMomento";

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

export function startInfinityNotifications(): () => void {
  void ensureAndroidNotificationChannels().then(async () => {
    const status = await refreshNotificationPermission();
    // On Android 13+, request POST_NOTIFICATIONS cleanly once if undetermined and allowed.
    if (
      Platform.OS === "android" &&
      status.state === "undetermined" &&
      status.canAskAgain &&
      !autoPromptAttempted
    ) {
      autoPromptAttempted = true;
      await requestInfinityNotificationPermission();
    }
  });

  const handleMomentoSnapshot = () => {
    const snapshot = getMomentoSnapshot();
    const candidates = snapshot.questions.map((question) =>
      momentoQuestionToCandidate(question, adapterDeps),
    );
    const dispatches = engine.ingestSnapshot(candidates, readNotificationPreferences());
    for (const dispatch of dispatches) {
      void deliverNotification(dispatch);
    }
  };

  // Suppress items already open on initial startup snapshot.
  const initial = getMomentoSnapshot();
  if (initial.questions.length > 0 && !engine.isHydrated) {
    engine.hydrate(
      initial.questions.map((question) => momentoQuestionToCandidate(question, adapterDeps)),
    );
  }

  const unsubscribeMomento = subscribeMomento(handleMomentoSnapshot);
  const appStateSub = AppState.addEventListener("change", (state) => {
    if (state === "active") {
      void refreshNotificationPermission();
    }
  });

  return () => {
    unsubscribeMomento();
    appStateSub.remove();
  };
}
