import * as Application from "expo-application";
import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo";
import Storage from "expo-sqlite/kv-store";
import { useEffect, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";

import { useFormattingLocale } from "../../i18n/formattingLocale";
import {
  PERIODIC_CHECK_POLL_INTERVAL_MS,
  ReleaseCheckError,
  computeProgressPercent,
  fetchLatestReleaseStatus,
  isValidVersionCode,
  parsePersistedCandidate,
  parsePersistedReleasesCache,
  parsePersistedVerifiedApk,
  resolveSelfUpdateLocale,
  shouldAutoCheck,
  shouldShowUpdateBanner,
  type PersistedReleasesCache,
  type SelfUpdateErrorDetail,
  type SelfUpdateLocale,
  type SelfUpdateProgress,
  type SelfUpdateStatus,
  type UnsignedReleaseNotice,
  type UpdateCandidate,
} from "./selfUpdateLogic";

const LAST_CHECKED_KEY = "infinity.selfUpdate.lastCheckedAt";
const LAST_FAILED_CHECK_KEY = "infinity.selfUpdate.lastFailedCheckAt";
const DISMISSED_VERSION_KEY = "infinity.selfUpdate.dismissedVersionCode";
const LOCALE_OVERRIDE_KEY = "infinity.selfUpdate.localeOverride";
const AVAILABLE_UPDATE_KEY = "infinity.selfUpdate.availableUpdate";
const VERIFIED_APK_KEY = "infinity.selfUpdate.verifiedApk";
const RELEASES_CACHE_KEY = "infinity.selfUpdate.releasesCache";

interface NativeDownloadProgressEvent {
  readonly versionCode: number;
  readonly bytesWritten: number;
  readonly totalBytes: number;
  readonly percent: number | null;
}

interface T3SelfUpdateNativeModule {
  getInstalledVersion(): Promise<{ versionName: string; versionCode: number }>;
  cleanupStaleApks(installedVersionCode: number): Promise<number>;
  fetchExpectedSha256(sha256Url: string): Promise<string>;
  fetchExpectedSignature(sigUrl: string): Promise<string>;
  cancelDownload(): boolean;
  downloadAndVerifyApk(
    apkUrl: string,
    versionCode: number,
    expectedSha256: string,
    expectedSignatureBase64: string,
    expectedSizeBytes: number,
  ): Promise<{ path: string; sha256: string; bytesWritten: number; versionCode: number }>;
  canRequestPackageInstalls(): boolean;
  openUnknownAppSourcesSettings(): boolean;
  installApk(apkPath: string, expectedVersionCode: number): Promise<boolean>;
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
  readonly unsignedRelease: UnsignedReleaseNotice | null;
  readonly verifiedApkPath: string | null;
  readonly verifiedApkVersionCode: number | null;
  readonly progress: SelfUpdateProgress | null;
  readonly lastCheckedAt: number | null;
  readonly lastFailedCheckAt: number | null;
  readonly dismissedVersionCode: number | null;
  readonly errorCode: string | null;
  readonly errorMessage: string | null;
  readonly errorDetail: SelfUpdateErrorDetail | null;
  readonly localeOverride: SelfUpdateLocale | null;
}

function readStoredString(key: string): string | null {
  try {
    return Storage.getItemSync(key);
  } catch {
    return null;
  }
}

function readStoredNumber(key: string): number | null {
  const raw = readStoredString(key);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : null;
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
  const raw = readStoredString(LOCALE_OVERRIDE_KEY);
  return raw === "th" || raw === "en-GB" ? raw : null;
}

function getFallbackBuildCode(): number | null {
  const raw = Application.nativeBuildVersion;
  if (!raw) return null;
  const parsed = Number(raw);
  return isValidVersionCode(parsed) ? parsed : null;
}

function extractErrorCode(error: unknown, fallback: string): string {
  if (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string") {
    return error.code;
  }
  return fallback;
}

const persistedCandidate = parsePersistedCandidate(readStoredString(AVAILABLE_UPDATE_KEY));
const persistedVerifiedApk = parsePersistedVerifiedApk(readStoredString(VERIFIED_APK_KEY));
const initialVerifiedPath =
  persistedCandidate &&
  persistedVerifiedApk &&
  persistedVerifiedApk.versionCode === persistedCandidate.versionCode
    ? persistedVerifiedApk.path
    : null;
const initialVerifiedVersionCode = initialVerifiedPath ? persistedCandidate!.versionCode : null;

let snapshot: SelfUpdateSnapshot = {
  supported: Platform.OS === "android" && nativeModule !== null,
  status: initialVerifiedPath
    ? nativeModule?.canRequestPackageInstalls()
      ? "ready_to_install"
      : "permission_required"
    : persistedCandidate
      ? "update_available"
      : "idle",
  installedVersionName: Constants.expoConfig?.version ?? "0.0.0",
  installedVersionCode: getFallbackBuildCode(),
  candidate: persistedCandidate,
  unsignedRelease: null,
  verifiedApkPath: initialVerifiedPath,
  verifiedApkVersionCode: initialVerifiedVersionCode,
  progress: null,
  lastCheckedAt: readStoredNumber(LAST_CHECKED_KEY),
  lastFailedCheckAt: readStoredNumber(LAST_FAILED_CHECK_KEY),
  dismissedVersionCode: readStoredNumber(DISMISSED_VERSION_KEY),
  errorCode: null,
  errorMessage: null,
  errorDetail: null,
  localeOverride: readStoredLocaleOverride(),
};

const listeners = new Set<() => void>();
let initialized = false;
let checkInFlight = false;
let downloadInFlight = false;
let downloadGeneration = 0;
let downloadCancelRequested = false;

function isDownloadCancelled(generation: number): boolean {
  return downloadCancelRequested || downloadGeneration !== generation;
}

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
    const versionCode = isValidVersionCode(info.versionCode) ? info.versionCode : null;

    let candidate = snapshot.candidate;
    let verifiedApkPath = snapshot.verifiedApkPath;
    let verifiedApkVersionCode = snapshot.verifiedApkVersionCode;
    let nextStatus = snapshot.status;

    if (versionCode !== null && candidate && candidate.versionCode <= versionCode) {
      candidate = null;
      verifiedApkPath = null;
      verifiedApkVersionCode = null;
      nextStatus = "idle";
      writeStoredValue(AVAILABLE_UPDATE_KEY, null);
      writeStoredValue(VERIFIED_APK_KEY, null);
    } else if (candidate && verifiedApkPath) {
      nextStatus = nativeModule.canRequestPackageInstalls()
        ? "ready_to_install"
        : "permission_required";
    }

    emit({
      installedVersionName: info.versionName || snapshot.installedVersionName,
      installedVersionCode: versionCode,
      candidate,
      verifiedApkPath,
      verifiedApkVersionCode,
      status: nextStatus,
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
    if (
      !options?.force &&
      !shouldAutoCheck(current.lastCheckedAt, nowMs, undefined, current.lastFailedCheckAt)
    ) {
      return;
    }

    emit({ status: "checking", errorCode: null, errorMessage: null, errorDetail: null });

    if (!isValidVersionCode(current.installedVersionCode)) {
      const failedAt = Date.now();
      writeStoredValue(LAST_FAILED_CHECK_KEY, String(failedAt));
      emit({
        status: "error",
        lastFailedCheckAt: failedAt,
        errorCode: "ERR_VERSION_UNKNOWN",
        errorMessage: null,
        errorDetail: null,
      });
      return;
    }

    const cachedReleases = parsePersistedReleasesCache(readStoredString(RELEASES_CACHE_KEY));
    const result = await fetchLatestReleaseStatus({
      installedVersionCode: current.installedVersionCode,
      cachedReleases,
    });
    const { candidate, unsignedRelease } = result;
    if ((result.source === "api" || result.source === "api_cache") && result.etag) {
      const nextCache: PersistedReleasesCache = {
        etag: result.etag,
        installedVersionCode: current.installedVersionCode,
        inspection: { candidate, unsignedRelease },
      };
      writeStoredValue(RELEASES_CACHE_KEY, JSON.stringify(nextCache));
    }
    const checkedAt = Date.now();
    writeStoredValue(LAST_CHECKED_KEY, String(checkedAt));
    writeStoredValue(LAST_FAILED_CHECK_KEY, null);

    if (candidate) {
      const sameCandidate = snapshot.candidate?.versionCode === candidate.versionCode;
      const keepVerifiedPath =
        sameCandidate && snapshot.verifiedApkVersionCode === candidate.versionCode
          ? snapshot.verifiedApkPath
          : null;
      const keepVerifiedVersionCode = keepVerifiedPath ? candidate.versionCode : null;
      writeStoredValue(AVAILABLE_UPDATE_KEY, JSON.stringify(candidate));
      if (!sameCandidate) {
        writeStoredValue(VERIFIED_APK_KEY, null);
      }
      const nextStatus: SelfUpdateStatus = keepVerifiedPath
        ? nativeModule.canRequestPackageInstalls()
          ? "ready_to_install"
          : "permission_required"
        : "update_available";

      emit({
        status: nextStatus,
        candidate,
        unsignedRelease: null,
        verifiedApkPath: keepVerifiedPath,
        verifiedApkVersionCode: keepVerifiedVersionCode,
        progress: null,
        lastCheckedAt: checkedAt,
        lastFailedCheckAt: null,
        errorCode: null,
        errorMessage: null,
        errorDetail: null,
      });
    } else if (unsignedRelease) {
      writeStoredValue(AVAILABLE_UPDATE_KEY, null);
      writeStoredValue(VERIFIED_APK_KEY, null);
      emit({
        status: "unsigned_release",
        candidate: null,
        unsignedRelease,
        verifiedApkPath: null,
        verifiedApkVersionCode: null,
        progress: null,
        lastCheckedAt: checkedAt,
        lastFailedCheckAt: null,
        errorCode: null,
        errorMessage: null,
        errorDetail: null,
      });
    } else {
      writeStoredValue(AVAILABLE_UPDATE_KEY, null);
      writeStoredValue(VERIFIED_APK_KEY, null);
      emit({
        status: "up_to_date",
        candidate: null,
        unsignedRelease: null,
        verifiedApkPath: null,
        verifiedApkVersionCode: null,
        progress: null,
        lastCheckedAt: checkedAt,
        lastFailedCheckAt: null,
        errorCode: null,
        errorMessage: null,
        errorDetail: null,
      });
    }
  } catch (error) {
    const failedAt = Date.now();
    writeStoredValue(LAST_FAILED_CHECK_KEY, String(failedAt));
    const message = error instanceof Error ? error.message : String(error);
    const errorDetail: SelfUpdateErrorDetail =
      error instanceof ReleaseCheckError
        ? error.detail
        : {
            source: "unknown",
            reasonCode: "network_error",
            httpStatus: null,
            fallbackStatus: null,
            rateLimitResetAt: null,
            message,
          };
    const hasNewerCandidate =
      snapshot.candidate !== null &&
      (!isValidVersionCode(snapshot.installedVersionCode) ||
        snapshot.candidate.versionCode > snapshot.installedVersionCode);
    const isBackgroundCheck = !options?.force;
    if (isBackgroundCheck && hasNewerCandidate) {
      // S4: Keep known newer update visible across failed background checks.
      const preservedStatus: SelfUpdateStatus =
        snapshot.verifiedApkPath && snapshot.verifiedApkVersionCode === snapshot.candidate!.versionCode
          ? nativeModule.canRequestPackageInstalls()
            ? "ready_to_install"
            : "permission_required"
          : "update_available";
      emit({
        status: preservedStatus,
        lastFailedCheckAt: failedAt,
        errorCode: null,
        errorMessage: null,
        errorDetail: null,
      });
      return;
    }
    emit({
      status: "error",
      lastFailedCheckAt: failedAt,
      errorCode: "ERR_CHECK_FAILED",
      errorMessage: message,
      errorDetail,
    });
  } finally {
    checkInFlight = false;
  }
}

export async function downloadAndInstallSelfUpdate(): Promise<void> {
  if (Platform.OS !== "android" || !nativeModule) return;
  const candidate = snapshot.candidate;
  if (!candidate || downloadInFlight) return;

  // S1: Reuse an already verified file for this versionCode (including Retry after installer launch error).
  if (
    snapshot.verifiedApkPath &&
    snapshot.verifiedApkVersionCode === candidate.versionCode &&
    (snapshot.status === "ready_to_install" ||
      snapshot.status === "permission_required" ||
      snapshot.status === "error")
  ) {
    await triggerInstall(snapshot.verifiedApkPath, candidate.versionCode);
    return;
  }

  downloadInFlight = true;
  const currentGeneration = ++downloadGeneration;
  downloadCancelRequested = false;

  emit({
    status: "downloading",
    progress: { bytesWritten: 0, totalBytes: candidate.apkSizeBytes ?? -1, percent: null },
    errorCode: null,
    errorMessage: null,
    errorDetail: null,
  });

  try {
    // B2: Check cancellation before and after metadata/checksum/signature fetch.
    if (isDownloadCancelled(currentGeneration)) {
      emit({
        status: "update_available",
        progress: null,
        errorCode: null,
        errorMessage: null,
      });
      return;
    }

    // F2: Fetch checksum and detached Ed25519 signature inside Kotlin via openTrustedConnection.
    const [expectedSha256, expectedSignature] = await Promise.all([
      nativeModule.fetchExpectedSha256(candidate.sha256Url),
      nativeModule.fetchExpectedSignature(candidate.sigUrl),
    ]);

    if (isDownloadCancelled(currentGeneration)) {
      emit({
        status: "update_available",
        progress: null,
        errorCode: null,
        errorMessage: null,
      });
      return;
    }

    const result = await nativeModule.downloadAndVerifyApk(
      candidate.apkUrl,
      candidate.versionCode,
      expectedSha256,
      expectedSignature,
      candidate.apkSizeBytes ?? -1,
    );

    if (isDownloadCancelled(currentGeneration)) {
      emit({
        status: "update_available",
        progress: null,
        verifiedApkPath: null,
        verifiedApkVersionCode: null,
        errorCode: null,
        errorMessage: null,
      });
      return;
    }

    writeStoredValue(
      VERIFIED_APK_KEY,
      JSON.stringify({ path: result.path, versionCode: result.versionCode }),
    );
    emit({
      status: "verifying",
      verifiedApkPath: result.path,
      verifiedApkVersionCode: result.versionCode,
      errorCode: null,
      errorMessage: null,
    });
    await triggerInstall(result.path, result.versionCode);
  } catch (error) {
    const code = extractErrorCode(error, "ERR_DOWNLOAD_FAILED");
    const message = error instanceof Error ? error.message : String(error);
    writeStoredValue(VERIFIED_APK_KEY, null);
    if (code === "ERR_DOWNLOAD_CANCELLED" || isDownloadCancelled(currentGeneration)) {
      emit({
        status: "update_available",
        progress: null,
        verifiedApkPath: null,
        verifiedApkVersionCode: null,
        errorCode: null,
        errorMessage: null,
      });
    } else {
      emit({
        status: "error",
        progress: null,
        verifiedApkPath: null,
        verifiedApkVersionCode: null,
        errorCode: code,
        errorMessage: message,
        errorDetail: null,
      });
    }
  } finally {
    downloadInFlight = false;
  }
}

export function cancelSelfUpdateDownload(): void {
  if (Platform.OS !== "android" || !nativeModule) return;
  downloadCancelRequested = true;
  downloadGeneration += 1;
  nativeModule.cancelDownload();
}

async function triggerInstall(apkPath: string, expectedVersionCode: number): Promise<void> {
  if (!nativeModule) return;
  if (!nativeModule.canRequestPackageInstalls()) {
    emit({
      status: "permission_required",
      verifiedApkPath: apkPath,
      verifiedApkVersionCode: expectedVersionCode,
      errorCode: null,
      errorMessage: null,
    });
    return;
  }
  try {
    const launched = await nativeModule.installApk(apkPath, expectedVersionCode);
    if (!launched) {
      emit({
        status: "permission_required",
        verifiedApkPath: apkPath,
        verifiedApkVersionCode: expectedVersionCode,
        errorCode: null,
        errorMessage: null,
      });
      return;
    }
    emit({
      status: "ready_to_install",
      verifiedApkPath: apkPath,
      verifiedApkVersionCode: expectedVersionCode,
      errorCode: null,
      errorMessage: null,
    });
  } catch (error) {
    const code = extractErrorCode(error, "ERR_INSTALL_FAILED");
    const message = error instanceof Error ? error.message : String(error);
    if (
      code === "ERR_FILE_MISSING" ||
      code === "ERR_INVALID_APK" ||
      code === "ERR_PACKAGE_MISMATCH" ||
      code === "ERR_VERSION_MISMATCH" ||
      code === "ERR_DOWNGRADE_BLOCKED"
    ) {
      writeStoredValue(VERIFIED_APK_KEY, null);
      emit({
        status: "error",
        verifiedApkPath: null,
        verifiedApkVersionCode: null,
        errorCode: code,
        errorMessage: message,
        errorDetail: null,
      });
      return;
    }
    emit({
      status: "error",
      verifiedApkPath: apkPath,
      verifiedApkVersionCode: expectedVersionCode,
      errorCode: code,
      errorMessage: message,
      errorDetail: null,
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
      if (options?.autoCheck) {
        void checkForSelfUpdate({ force: false });
      }
    });

    const intervalId = options?.autoCheck
      ? setInterval(() => {
          void checkForSelfUpdate({ force: false });
        }, PERIODIC_CHECK_POLL_INTERVAL_MS)
      : null;

    return () => {
      active = false;
      subscription.remove();
      if (intervalId !== null) clearInterval(intervalId);
    };
  }, [options?.autoCheck]);

  const showBanner = shouldShowUpdateBanner({
    supported: state.supported,
    status: state.status,
    errorCode: state.errorCode,
    candidate: state.candidate,
    installedVersionCode: state.installedVersionCode,
    dismissedVersionCode: state.dismissedVersionCode,
  });

  return {
    ...state,
    locale,
    showBanner,
    checkForUpdate: () => checkForSelfUpdate({ force: true }),
    downloadAndInstall: downloadAndInstallSelfUpdate,
    cancelDownload: cancelSelfUpdateDownload,
    openPermissionSettings: openInstallPermissionSettings,
    dismissBanner: () => {
      if (state.candidate) dismissUpdateBanner(state.candidate.versionCode);
    },
    setLocale: setSelfUpdateLocaleOverride,
  };
}
