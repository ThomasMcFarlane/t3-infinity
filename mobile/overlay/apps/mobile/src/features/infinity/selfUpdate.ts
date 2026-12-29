import * as Application from "expo-application";
import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo";
import Storage from "expo-sqlite/kv-store";
import { useEffect, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";

import { useFormattingLocale } from "../../i18n/formattingLocale";
import {
  computeProgressPercent,
  fetchExpectedSha256,
  fetchLatestUpdate,
  isBannerDismissed,
  resolveSelfUpdateLocale,
  shouldAutoCheck,
  type SelfUpdateLocale,
  type SelfUpdateProgress,
  type SelfUpdateStatus,
  type UpdateCandidate,
} from "./selfUpdateLogic";

const LAST_CHECKED_KEY = "infinity.selfUpdate.lastCheckedAt";
const DISMISSED_VERSION_KEY = "infinity.selfUpdate.dismissedVersionCode";
const LOCALE_OVERRIDE_KEY = "infinity.selfUpdate.localeOverride";

interface NativeDownloadProgressEvent {
  readonly versionCode: number;
  readonly bytesWritten: number;
  readonly totalBytes: number;
  readonly percent: number | null;
}

interface T3SelfUpdateNativeModule {
  getInstalledVersion(): Promise<{ versionName: string; versionCode: number }>;
  cleanupStaleApks(installedVersionCode: number): Promise<number>;
  downloadAndVerifyApk(
    apkUrl: string,
    versionCode: number,
    expectedSha256: string,
  ): Promise<{ path: string; sha256: string; bytesWritten: number; versionCode: number }>;
  canRequestPackageInstalls(): boolean;
  openUnknownAppSourcesSettings(): boolean;
  installApk(apkPath: string): Promise<boolean>;
  addListener?(
    eventName: "onDownloadProgress",
    listener: (event: NativeDownloadProgressEvent) => void,
  ): { remove(): void };
}

const nativeModule =
  Platform.OS === "android"
    ? requireOptionalNativeModule<T3SelfUpdateNativeModule>("T3SelfUpdate")
    : null;

export interface SelfUpdateSnapshot {
  readonly supported: boolean;
  readonly status: SelfUpdateStatus;
  readonly installedVersionName: string;
  readonly installedVersionCode: number | null;
  readonly candidate: UpdateCandidate | null;
  readonly verifiedApkPath: string | null;
  readonly progress: SelfUpdateProgress | null;
  readonly lastCheckedAt: number | null;
  readonly dismissedVersionCode: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly localeOverride: SelfUpdateLocale | null;
}

function readStoredNumber(key: string): number | null {
  try {
    const raw = Storage.getItemSync(key);
    if (!raw) return null;
    const parsed = Number(raw);
    return Number.isFinite(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeStoredValue(key: string, value: string | null): void {
  try {
    if (value === null) Storage.removeItemSync(key);
    else Storage.setItemSync(key, value);
  } catch {
    // Non-fatal persistence failure.
  }
}

function readStoredLocaleOverride(): SelfUpdateLocale | null {
  try {
    const raw = Storage.getItemSync(LOCALE_OVERRIDE_KEY);
    return raw === "th" || raw === "en-GB" ? raw : null;
  } catch {
    return null;
  }
}

function getFallbackBuildCode(): number | null {
  const raw = Application.nativeBuildVersion;
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

let snapshot: SelfUpdateSnapshot = {
  supported: Platform.OS === "android" && nativeModule !== null,
  status: "idle",
  installedVersionName: Constants.expoConfig?.version ?? "0.0.0",
  installedVersionCode: getFallbackBuildCode(),
  candidate: null,
  verifiedApkPath: null,
  progress: null,
  lastCheckedAt: readStoredNumber(LAST_CHECKED_KEY),
  dismissedVersionCode: readStoredNumber(DISMISSED_VERSION_KEY),
  errorCode: null,
  errorMessage: null,
  localeOverride: readStoredLocaleOverride(),
};

const listeners = new Set<() => void>();
let initialized = false;
let checkInFlight = false;
let downloadInFlight = false;

function emit(patch: Partial<SelfUpdateSnapshot>): void {
  snapshot = { ...snapshot, ...patch };
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): SelfUpdateSnapshot {
  return snapshot;
}

async function ensureInitialized(): Promise<SelfUpdateSnapshot> {
  if (initialized) return snapshot;
  initialized = true;
  if (Platform.OS !== "android" || !nativeModule) return snapshot;

  try {
    const info = await nativeModule.getInstalledVersion();
    const versionCode = Number.isSafeInteger(info.versionCode) && info.versionCode > 0 ? info.versionCode : null;
    emit({
      installedVersionName: info.versionName || snapshot.installedVersionName,
      installedVersionCode: versionCode,
    });
    if (versionCode !== null) {
      await nativeModule.cleanupStaleApks(versionCode);
    }
  } catch {
    // Keep fallback version info.
  }

  nativeModule.addListener?.("onDownloadProgress", (event: NativeDownloadProgressEvent) => {
    if (snapshot.status !== "downloading") return;
    emit({
      progress: {
        bytesWritten: event.bytesWritten,
        totalBytes: event.totalBytes,
        percent:
          typeof event.percent === "number"
            ? event.percent
            : computeProgressPercent(event.bytesWritten, event.totalBytes),
      },
    });
  });

  return snapshot;
}

export async function checkForSelfUpdate(options?: { readonly force?: boolean }): Promise<void> {
  if (Platform.OS !== "android" || !nativeModule) return;
  if (checkInFlight || downloadInFlight) return;
  checkInFlight = true;

  try {
    const current = await ensureInitialized();
    const nowMs = Date.now();
    if (!options?.force && !shouldAutoCheck(current.lastCheckedAt, nowMs)) {
      return;
    }

    emit({ status: "checking", errorCode: null, errorMessage: null });
    const installedVersionCode = current.installedVersionCode ?? 0;
    const candidate = await fetchLatestUpdate({ installedVersionCode });
    const checkedAt = Date.now();
    writeStoredValue(LAST_CHECKED_KEY, String(checkedAt));

    if (candidate) {
      emit({
        status: "update_available",
        candidate,
        verifiedApkPath: null,
        progress: null,
        lastCheckedAt: checkedAt,
        errorCode: null,
        errorMessage: null,
      });
    } else {
      emit({
        status: "up_to_date",
        candidate: null,
        verifiedApkPath: null,
        progress: null,
        lastCheckedAt: checkedAt,
        errorCode: null,
        errorMessage: null,
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emit({
      status: "error",
      errorCode: "ERR_CHECK_FAILED",
      errorMessage: message,
    });
  } finally {
    checkInFlight = false;
  }
}

export async function downloadAndInstallSelfUpdate(): Promise<void> {
  if (Platform.OS !== "android" || !nativeModule) return;
  const candidate = snapshot.candidate;
  if (!candidate || downloadInFlight) return;

  // Reuse an already verified file if present.
  if (snapshot.verifiedApkPath && (snapshot.status === "ready_to_install" || snapshot.status === "permission_required")) {
    await triggerInstall(snapshot.verifiedApkPath);
    return;
  }

  downloadInFlight = true;
  emit({
    status: "downloading",
    progress: { bytesWritten: 0, totalBytes: candidate.apkSizeBytes ?? -1, percent: null },
    errorCode: null,
    errorMessage: null,
  });

  try {
    const expectedSha256 = await fetchExpectedSha256({ sha256Url: candidate.sha256Url });
    const result = await nativeModule.downloadAndVerifyApk(
      candidate.apkUrl,
      candidate.versionCode,
      expectedSha256,
    );
    emit({
      status: "verifying",
      verifiedApkPath: result.path,
      errorCode: null,
      errorMessage: null,
    });
    await triggerInstall(result.path);
  } catch (error) {
    const code =
      typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
        ? error.code
        : "ERR_DOWNLOAD_FAILED";
    const message = error instanceof Error ? error.message : String(error);
    emit({
      status: "error",
      progress: null,
      verifiedApkPath: null,
      errorCode: code,
      errorMessage: message,
    });
  } finally {
    downloadInFlight = false;
  }
}

async function triggerInstall(apkPath: string): Promise<void> {
  if (!nativeModule) return;
  if (!nativeModule.canRequestPackageInstalls()) {
    emit({ status: "permission_required", verifiedApkPath: apkPath });
    return;
  }
  try {
    const launched = await nativeModule.installApk(apkPath);
    if (!launched) {
      emit({ status: "permission_required", verifiedApkPath: apkPath });
      return;
    }
    emit({ status: "ready_to_install", verifiedApkPath: apkPath });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    emit({
      status: "error",
      errorCode: "ERR_INSTALL_FAILED",
      errorMessage: message,
    });
  }
}

export function openInstallPermissionSettings(): void {
  if (Platform.OS !== "android" || !nativeModule) return;
  nativeModule.openUnknownAppSourcesSettings();
}

export function dismissUpdateBanner(versionCode: number): void {
  writeStoredValue(DISMISSED_VERSION_KEY, String(versionCode));
  emit({ dismissedVersionCode: versionCode });
}

export function setSelfUpdateLocaleOverride(locale: SelfUpdateLocale | null): void {
  writeStoredValue(LOCALE_OVERRIDE_KEY, locale);
  emit({ localeOverride: locale });
}

export function useSelfUpdate(options?: { readonly autoCheck?: boolean }) {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const appFormattingLocale = useFormattingLocale();
  const locale = state.localeOverride ?? resolveSelfUpdateLocale(appFormattingLocale);

  useEffect(() => {
    let active = true;
    void ensureInitialized().then(() => {
      if (!active || !options?.autoCheck) return;
      void checkForSelfUpdate({ force: false });
    });

    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState !== "active" || !nativeModule) return;
      if (snapshot.status === "permission_required" && snapshot.verifiedApkPath) {
        if (nativeModule.canRequestPackageInstalls()) {
          emit({ status: "ready_to_install" });
        }
      }
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, [options?.autoCheck]);

  const showBanner =
    state.supported &&
    state.candidate !== null &&
    !isBannerDismissed(state.dismissedVersionCode, state.candidate.versionCode) &&
    (state.status === "update_available" ||
      state.status === "ready_to_install" ||
      state.status === "permission_required");

  return {
    ...state,
    locale,
    showBanner,
    checkForUpdate: () => checkForSelfUpdate({ force: true }),
    downloadAndInstall: downloadAndInstallSelfUpdate,
    openPermissionSettings: openInstallPermissionSettings,
    dismissBanner: () => {
      if (state.candidate) dismissUpdateBanner(state.candidate.versionCode);
    },
    setLocale: setSelfUpdateLocaleOverride,
  };
}
