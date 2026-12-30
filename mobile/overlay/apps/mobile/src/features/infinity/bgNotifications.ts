import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

import {
  buildNativeBgConfig,
  mergeCanonicalSeenIds,
  shouldRunBackgroundService,
  type NativeBgConfigPayload,
} from "./bgNotificationsLogic";
import type { NotificationEngine, NotificationPreferences } from "./notifications";

interface T3BgNotificationsNativeModule {
  configure(config: NativeBgConfigPayload): boolean;
  clearAuth(): boolean;
  clearAuthPaused(): boolean;
  syncSeenIds(ids: string[]): number;
  getSeenIds(): string[];
  setHydrated(hydrated: boolean): boolean;
  startService(): boolean;
  stopService(): boolean;
  isServiceRunning(): boolean;
  isIgnoringBatteryOptimizations?(): boolean;
  requestIgnoreBatteryOptimizations?(): boolean;
  consumeInitialNotificationTap?(): Record<string, string> | null;
  addListener?(
    eventName: "onNotificationTap",
    listener: (payload: Record<string, string>) => void,
  ): { remove(): void };
}

const nativeModule =
  Platform.OS === "android"
    ? requireOptionalNativeModule<T3BgNotificationsNativeModule>("T3BgNotifications")
    : null;

export function isBgNotificationsAvailable(): boolean {
  return Platform.OS === "android" && nativeModule !== null;
}

export function configureBgNotifications(input: {
  readonly baseUrl: string;
  readonly authToken?: string | null;
  readonly preferences: NotificationPreferences;
  readonly locale?: string | null;
  readonly hydrated?: boolean;
}): boolean {
  if (!nativeModule) return false;
  const payload = buildNativeBgConfig(input);
  if (!payload) {
    nativeModule.stopService();
    return false;
  }
  try {
    return nativeModule.configure(payload);
  } catch {
    return false;
  }
}

export function clearBgNotificationsAuth(): void {
  if (!nativeModule) return;
  try {
    nativeModule.clearAuth();
  } catch {
    // Non-fatal native cleanup failure.
  }
}

export function clearBgNotificationsAuthPaused(): void {
  if (!nativeModule) return;
  try {
    nativeModule.clearAuthPaused();
  } catch {
    // Non-fatal native cleanup failure.
  }
}

export function pushSeenIdsToNative(engine: NotificationEngine): void {
  if (!nativeModule) return;
  try {
    const ids = engine.exportSeenIds();
    if (ids.length > 0) {
      nativeModule.syncSeenIds(ids);
    }
  } catch {
    // Non-fatal sync failure.
  }
}

export function syncSeenIdsFromNative(engine: NotificationEngine): string[] {
  if (!nativeModule) return [];
  try {
    const nativeIds = nativeModule.getSeenIds();
    if (!Array.isArray(nativeIds) || nativeIds.length === 0) return [];
    const merged = mergeCanonicalSeenIds(engine.exportSeenIds(), nativeIds);
    engine.importSeenIds(merged);
    return nativeIds;
  } catch {
    return [];
  }
}

export function setBgNotificationsHydrated(hydrated: boolean): void {
  if (!nativeModule) return;
  try {
    nativeModule.setHydrated(hydrated);
  } catch {
    // Non-fatal.
  }
}

export function startBgNotificationsIfAllowed(input: {
  readonly baseUrl: string;
  readonly preferences: NotificationPreferences;
  readonly permissionGranted: boolean;
  readonly allowNativePermissionCheck?: boolean;
  readonly locale?: string | null;
  readonly engine: NotificationEngine;
}): boolean {
  if (!nativeModule) return false;
  const effectivePermission =
    input.permissionGranted || (Platform.OS === "android" && input.allowNativePermissionCheck === true);
  const allowed = shouldRunBackgroundService({
    platform: Platform.OS,
    enabled: input.preferences.enabled,
    permissionGranted: effectivePermission,
    baseUrl: input.baseUrl,
    preferences: input.preferences,
  });
  if (!allowed) {
    stopBgNotifications();
    return false;
  }
  configureBgNotifications({
    baseUrl: input.baseUrl,
    preferences: input.preferences,
    locale: input.locale,
    ...(input.engine.isSourceHydrated("momento") ? { hydrated: true } : {}),
  });
  pushSeenIdsToNative(input.engine);
  try {
    return nativeModule.startService();
  } catch {
    return false;
  }
}

export function stopBgNotifications(): void {
  if (!nativeModule) return;
  try {
    nativeModule.stopService();
  } catch {
    // Non-fatal.
  }
}

export function isIgnoringBatteryOptimizations(): boolean | null {
  if (!nativeModule || typeof nativeModule.isIgnoringBatteryOptimizations !== "function") {
    return null;
  }
  try {
    return Boolean(nativeModule.isIgnoringBatteryOptimizations());
  } catch {
    return null;
  }
}

export function requestIgnoreBatteryOptimizations(): boolean {
  if (!nativeModule || typeof nativeModule.requestIgnoreBatteryOptimizations !== "function") {
    return false;
  }
  try {
    return Boolean(nativeModule.requestIgnoreBatteryOptimizations());
  } catch {
    return false;
  }
}

export function consumeInitialBgNotificationTap(): Record<string, string> | null {
  if (!nativeModule || typeof nativeModule.consumeInitialNotificationTap !== "function") {
    return null;
  }
  try {
    const payload = nativeModule.consumeInitialNotificationTap();
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}

export function subscribeBgNotificationTap(
  listener: (payload: Record<string, string>) => void,
): () => void {
  if (!nativeModule || typeof nativeModule.addListener !== "function") {
    return () => {};
  }
  try {
    const sub = nativeModule.addListener("onNotificationTap", (payload) => {
      if (payload && typeof payload === "object") {
        listener(payload);
      }
    });
    return () => {
      try {
        sub?.remove?.();
      } catch {
        // Non-fatal.
      }
    };
  } catch {
    return () => {};
  }
}
