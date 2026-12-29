/**
 * Pure, testable helpers for T3 Infinity Android in-app self-updates.
 * Keep this module free of React Native and Expo imports so `node --test` can execute it directly.
 */

export const GITHUB_RELEASES_URL =
  "https://api.github.com/repos/ThomasMcFarlane/t3-infinity/releases?per_page=20";
export const GITHUB_RELEASES_ATOM_URL =
  "https://github.com/ThomasMcFarlane/t3-infinity/releases.atom";
export const PINNED_RELEASE_DOWNLOAD_PREFIX = "/ThomasMcFarlane/t3-infinity/releases/download/";
export const PINNED_RELEASE_TAG_PREFIX = "/ThomasMcFarlane/t3-infinity/releases/tag/";
export const APK_ASSET_NAME = "T3-Infinity.apk";
export const SHA256_ASSET_NAME = "T3-Infinity.apk.sha256";
export const SIG_ASSET_NAME = "T3-Infinity.apk.sig";
export const TRUSTED_RELEASE_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
export const MAX_ANDROID_VERSION_CODE = 2_147_483_647;
export const DEFAULT_CHECK_TIMEOUT_MS = 10_000;
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
export const FAILED_CHECK_RETRY_INTERVAL_MS = 30 * 60 * 1000;
export const PERIODIC_CHECK_POLL_INTERVAL_MS = 30 * 60 * 1000;

const ANDROID_BUILD_TAG_RE = /^android-build-(\d+)$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export type SelfUpdateStatus =
  | "idle"
  | "checking"
  | "up_to_date"
  | "unsigned_release"
  | "update_available"
  | "downloading"
  | "verifying"
  | "ready_to_install"
  | "permission_required"
  | "error";

export type SelfUpdateLocale = "en-GB" | "th";

export interface SelfUpdateLanguageOption {
  readonly locale: SelfUpdateLocale;
  readonly flag: string;
  readonly label: string;
}

export const SELF_UPDATE_LANGUAGE_OPTIONS: readonly SelfUpdateLanguageOption[] = [
  { locale: "en-GB", flag: "🇬🇧", label: "English (UK)" },
  { locale: "th", flag: "🇹🇭", label: "ไทย" },
];

export interface GitHubReleaseAsset {
  readonly name?: string;
  readonly browser_download_url?: string;
  readonly size?: number;
}

export interface GitHubRelease {
  readonly tag_name?: string;
  readonly name?: string;
  readonly draft?: boolean;
  readonly prerelease?: boolean;
  readonly published_at?: string | null;
  readonly html_url?: string;
  readonly assets?: readonly GitHubReleaseAsset[];
}

export interface UpdateCandidate {
  readonly versionCode: number;
  readonly tagName: string;
  readonly title: string;
  readonly publishedAt: string | null;
  readonly apkUrl: string;
  readonly apkSizeBytes: number | null;
  readonly sha256Url: string;
  readonly sigUrl: string;
  readonly releaseUrl: string | null;
}

export interface PersistedVerifiedApk {
  readonly path: string;
  readonly versionCode: number;
}

export interface SelfUpdateProgress {
  readonly bytesWritten: number;
  readonly totalBytes: number;
  readonly percent: number | null;
}

export function isTrustedReleaseUrl(rawUrl: string | undefined | null): rawUrl is string {
  if (typeof rawUrl !== "string" || rawUrl.trim() === "") return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "https:") return false;
    if (parsed.username !== "" || parsed.password !== "") return false;
    if (parsed.port !== "" && parsed.port !== "443") return false;
    const host = parsed.hostname.toLowerCase();
    return TRUSTED_RELEASE_HOSTS.has(host);
  } catch {
    return false;
  }
}

export function isPinnedReleaseDownloadUrl(rawUrl: string | undefined | null): rawUrl is string {
  if (!isTrustedReleaseUrl(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase() !== "github.com") return false;
    return parsed.pathname.startsWith(PINNED_RELEASE_DOWNLOAD_PREFIX);
  } catch {
    return false;
  }
}

export function parseBuildVersionCode(tagName: string | undefined | null): number | null {
  if (typeof tagName !== "string") return null;
  const match = ANDROID_BUILD_TAG_RE.exec(tagName.trim());
  if (!match) return null;
  const raw = match[1];
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > MAX_ANDROID_VERSION_CODE) {
    return null;
  }
  if (String(parsed) !== raw) return null;
  return parsed;
}

export function isValidVersionCode(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_ANDROID_VERSION_CODE
  );
}

export function compareVersionCodes(
  installedVersionCode: number,
  candidateVersionCode: number,
): "update_available" | "up_to_date" {
  return candidateVersionCode > installedVersionCode ? "update_available" : "up_to_date";
}

export interface UnsignedReleaseNotice {
  readonly versionCode: number;
  readonly tagName: string;
}

export type ReleaseCheckSource = "api" | "api_cache" | "atom";

export type ReleaseCheckErrorSource = "api" | "atom" | "unknown";

export type ReleaseCheckReasonCode =
  | "rate_limited"
  | "http_error"
  | "network_error"
  | "invalid_payload";

export interface SelfUpdateErrorDetail {
  readonly source: ReleaseCheckErrorSource;
  readonly reasonCode: ReleaseCheckReasonCode;
  readonly httpStatus: number | null;
  readonly fallbackStatus: number | null;
  readonly rateLimitResetAt: string | null;
  readonly message: string;
}

export class ReleaseCheckError extends Error {
  readonly detail: SelfUpdateErrorDetail;

  constructor(message: string, detail: SelfUpdateErrorDetail) {
    super(message);
    this.name = "ReleaseCheckError";
    this.detail = detail;
  }
}

export interface LatestReleaseInspection {
  readonly candidate: UpdateCandidate | null;
  readonly unsignedRelease: UnsignedReleaseNotice | null;
}

export interface ReleaseCheckResult extends LatestReleaseInspection {
  readonly source: ReleaseCheckSource;
  readonly etag: string | null;
  readonly notModified: boolean;
}

export interface PersistedReleasesCache {
  readonly etag: string;
  readonly installedVersionCode: number;
  readonly inspection: LatestReleaseInspection;
}

export function inspectLatestReleases(
  releases: readonly GitHubRelease[],
  installedVersionCode: number,
): LatestReleaseInspection {
  if (!Array.isArray(releases)) return { candidate: null, unsignedRelease: null };
  // Fail closed when the installed versionCode is unknown or invalid.
  if (!isValidVersionCode(installedVersionCode)) return { candidate: null, unsignedRelease: null };
  let best: UpdateCandidate | null = null;
  let bestUnsigned: UnsignedReleaseNotice | null = null;

  for (const release of releases) {
    if (!release || release.draft === true) continue;
    const versionCode = parseBuildVersionCode(release.tag_name);
    if (versionCode === null || versionCode <= installedVersionCode) continue;

    const assets: readonly GitHubReleaseAsset[] = Array.isArray(release.assets)
      ? (release.assets as readonly GitHubReleaseAsset[])
      : [];
    const apkAsset = assets.find((asset: GitHubReleaseAsset) => asset?.name === APK_ASSET_NAME);
    const shaAsset = assets.find((asset: GitHubReleaseAsset) => asset?.name === SHA256_ASSET_NAME);
    const sigAsset = assets.find((asset: GitHubReleaseAsset) => asset?.name === SIG_ASSET_NAME);
    if (!apkAsset || !shaAsset) continue;
    if (!isPinnedReleaseDownloadUrl(apkAsset.browser_download_url)) continue;
    if (!isPinnedReleaseDownloadUrl(shaAsset.browser_download_url)) continue;

    const tagName = release.tag_name!.trim();
    if (!sigAsset || !isPinnedReleaseDownloadUrl(sigAsset.browser_download_url)) {
      if (bestUnsigned === null || versionCode > bestUnsigned.versionCode) {
        bestUnsigned = { versionCode, tagName };
      }
      continue;
    }

    if (best !== null && versionCode <= best.versionCode) continue;

    const title =
      typeof release.name === "string" && release.name.trim() !== ""
        ? release.name.trim()
        : tagName;
    const apkSizeBytes =
      typeof apkAsset.size === "number" && Number.isFinite(apkAsset.size) && apkAsset.size > 0
        ? apkAsset.size
        : null;
    const releaseUrl = isTrustedReleaseUrl(release.html_url) ? release.html_url : null;

    best = {
      versionCode,
      tagName,
      title,
      publishedAt:
        typeof release.published_at === "string" && release.published_at.trim() !== ""
          ? release.published_at
          : null,
      apkUrl: apkAsset.browser_download_url,
      apkSizeBytes,
      sha256Url: shaAsset.browser_download_url,
      sigUrl: sigAsset.browser_download_url,
      releaseUrl,
    };
  }

  return {
    candidate: best,
    unsignedRelease: best === null ? bestUnsigned : null,
  };
}

export function selectLatestUpdate(
  releases: readonly GitHubRelease[],
  installedVersionCode: number,
): UpdateCandidate | null {
  return inspectLatestReleases(releases, installedVersionCode).candidate;
}

function buildPinnedAssetUrl(tagName: string, assetName: string): string {
  return `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}${tagName}/${assetName}`;
}

function hasExactPinnedCandidateUrls(candidate: {
  readonly tagName: string;
  readonly apkUrl: string;
  readonly sha256Url: string;
  readonly sigUrl: string;
}): boolean {
  return (
    candidate.apkUrl === buildPinnedAssetUrl(candidate.tagName, APK_ASSET_NAME) &&
    candidate.sha256Url === buildPinnedAssetUrl(candidate.tagName, SHA256_ASSET_NAME) &&
    candidate.sigUrl === buildPinnedAssetUrl(candidate.tagName, SIG_ASSET_NAME)
  );
}

function validateCandidateObject(raw: unknown): UpdateCandidate | null {
  if (!raw || typeof raw !== "object") return null;
  const parsed = raw as Record<string, unknown>;
  const versionCode = parsed.versionCode;
  if (!isValidVersionCode(versionCode)) return null;
  const tagName = typeof parsed.tagName === "string" ? parsed.tagName.trim() : "";
  if (parseBuildVersionCode(tagName) !== versionCode) return null;
  const apkUrl = typeof parsed.apkUrl === "string" ? parsed.apkUrl : "";
  const sha256Url = typeof parsed.sha256Url === "string" ? parsed.sha256Url : "";
  const sigUrl = typeof parsed.sigUrl === "string" ? parsed.sigUrl : "";
  if (
    !isPinnedReleaseDownloadUrl(apkUrl) ||
    !isPinnedReleaseDownloadUrl(sha256Url) ||
    !isPinnedReleaseDownloadUrl(sigUrl)
  ) {
    return null;
  }
  if (!hasExactPinnedCandidateUrls({ tagName, apkUrl, sha256Url, sigUrl })) {
    return null;
  }
  const title =
    typeof parsed.title === "string" && parsed.title.trim() !== "" ? parsed.title.trim() : tagName;
  const publishedAt =
    typeof parsed.publishedAt === "string" && parsed.publishedAt.trim() !== ""
      ? parsed.publishedAt
      : null;
  const apkSizeBytes =
    typeof parsed.apkSizeBytes === "number" &&
    Number.isFinite(parsed.apkSizeBytes) &&
    parsed.apkSizeBytes > 0
      ? parsed.apkSizeBytes
      : null;
  const releaseUrl =
    typeof parsed.releaseUrl === "string" && isTrustedReleaseUrl(parsed.releaseUrl)
      ? parsed.releaseUrl
      : null;

  return {
    versionCode,
    tagName,
    title,
    publishedAt,
    apkUrl,
    apkSizeBytes,
    sha256Url,
    sigUrl,
    releaseUrl,
  };
}

export function parsePersistedCandidate(raw: string | null | undefined): UpdateCandidate | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    return validateCandidateObject(JSON.parse(raw));
  } catch {
    return null;
  }
}

export function parsePersistedReleasesCache(
  raw: string | null | undefined,
): PersistedReleasesCache | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.etag !== "string") return null;
    const etag = parsed.etag.trim();
    if (etag === "" || etag.length > 256) return null;
    if (!isValidVersionCode(parsed.installedVersionCode)) return null;
    const installedVersionCode = parsed.installedVersionCode;
    if (!parsed.inspection || typeof parsed.inspection !== "object") return null;
    const rawInspection = parsed.inspection as Record<string, unknown>;

    let candidate: UpdateCandidate | null = null;
    if (rawInspection.candidate !== null && rawInspection.candidate !== undefined) {
      candidate = validateCandidateObject(rawInspection.candidate);
      if (!candidate || candidate.versionCode <= installedVersionCode) return null;
    }

    let unsignedRelease: UnsignedReleaseNotice | null = null;
    if (rawInspection.unsignedRelease !== null && rawInspection.unsignedRelease !== undefined) {
      if (typeof rawInspection.unsignedRelease !== "object") return null;
      const rawUnsigned = rawInspection.unsignedRelease as Record<string, unknown>;
      const versionCode = rawUnsigned.versionCode;
      const tagName = typeof rawUnsigned.tagName === "string" ? rawUnsigned.tagName.trim() : "";
      if (
        !isValidVersionCode(versionCode) ||
        versionCode <= installedVersionCode ||
        parseBuildVersionCode(tagName) !== versionCode
      ) {
        return null;
      }
      unsignedRelease = { versionCode, tagName };
    }

    return {
      etag,
      installedVersionCode,
      inspection: { candidate, unsignedRelease },
    };
  } catch {
    return null;
  }
}

export function parsePersistedVerifiedApk(
  raw: string | null | undefined,
): PersistedVerifiedApk | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.path !== "string" || parsed.path.trim() === "") return null;
    if (!isValidVersionCode(parsed.versionCode)) return null;
    return {
      path: parsed.path,
      versionCode: parsed.versionCode,
    };
  } catch {
    return null;
  }
}

export function parseSha256Sum(
  text: string | null | undefined,
  expectedFileName = APK_ASSET_NAME,
): string | null {
  if (typeof text !== "string") return null;
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  let matchedHash: string | null = null;
  for (const line of lines) {
    // Standard sha256sum format: "<64-hex>  <filename>" or "<64-hex> *<filename>"
    const match = /^([0-9a-fA-F]{64})\s+([*]?)(.+)$/.exec(line);
    if (!match || !match[1] || !match[3]) return null;
    const hash = match[1].toLowerCase();
    const fileName = match[3].trim();
    if (fileName !== expectedFileName) continue;
    if (matchedHash !== null && matchedHash !== hash) return null;
    matchedHash = hash;
  }

  return matchedHash;
}

export function verifySha256Hex(
  expectedHex: string | null | undefined,
  actualHex: string | null | undefined,
): boolean {
  if (typeof expectedHex !== "string" || typeof actualHex !== "string") return false;
  const expected = expectedHex.trim().toLowerCase();
  const actual = actualHex.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(expected) || !SHA256_HEX_RE.test(actual)) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) {
    diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  }
  return diff === 0;
}

export function shouldAutoCheck(
  lastCheckedAtMs: number | null | undefined,
  nowMs: number,
  intervalMs = AUTO_CHECK_INTERVAL_MS,
  lastFailedAtMs: number | null | undefined = null,
  failedRetryIntervalMs = FAILED_CHECK_RETRY_INTERVAL_MS,
): boolean {
  if (typeof lastFailedAtMs === "number" && Number.isFinite(lastFailedAtMs)) {
    if (nowMs >= lastFailedAtMs && nowMs - lastFailedAtMs < failedRetryIntervalMs) {
      return false;
    }
  }
  if (typeof lastCheckedAtMs !== "number" || !Number.isFinite(lastCheckedAtMs)) return true;
  if (nowMs < lastCheckedAtMs) return true;
  return nowMs - lastCheckedAtMs >= intervalMs;
}

export function shouldRetryDownload(
  errorCode: string | null | undefined,
  hasCandidate: boolean,
): boolean {
  if (!hasCandidate || !errorCode) return false;
  if (errorCode === "ERR_CHECK_FAILED" || errorCode === "ERR_VERSION_UNKNOWN") return false;
  return true;
}

export function isBannerDismissed(
  dismissedVersionCode: number | null | undefined,
  candidateVersionCode: number,
): boolean {
  if (typeof dismissedVersionCode !== "number" || !Number.isFinite(dismissedVersionCode)) {
    return false;
  }
  return dismissedVersionCode >= candidateVersionCode;
}

export function shouldShowUpdateBanner(params: {
  readonly supported: boolean;
  readonly status: SelfUpdateStatus;
  readonly errorCode: string | null;
  readonly candidate: UpdateCandidate | null;
  readonly installedVersionCode: number | null;
  readonly dismissedVersionCode: number | null;
}): boolean {
  if (!params.supported || params.candidate === null) return false;
  if (
    isValidVersionCode(params.installedVersionCode) &&
    params.candidate.versionCode <= params.installedVersionCode
  ) {
    return false;
  }
  if (isBannerDismissed(params.dismissedVersionCode, params.candidate.versionCode)) {
    return false;
  }
  if (
    params.status === "update_available" ||
    params.status === "ready_to_install" ||
    params.status === "permission_required"
  ) {
    return true;
  }
  return (
    params.status === "error" &&
    (params.errorCode === "ERR_CHECK_FAILED" || params.errorCode === "ERR_VERSION_UNKNOWN")
  );
}

export function computeProgressPercent(bytesWritten: number, totalBytes: number): number | null {
  if (!Number.isFinite(bytesWritten) || !Number.isFinite(totalBytes) || totalBytes <= 0) {
    return null;
  }
  const clamped = Math.min(100, Math.max(0, Math.round((bytesWritten / totalBytes) * 100)));
  return clamped;
}

export function formatBytes(bytes: number | null | undefined, locale: SelfUpdateLocale): string {
  if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "";
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  if (bytes < 1024) return `${formatter.format(bytes)} B`;
  if (bytes < 1024 * 1024) return `${formatter.format(bytes / 1024)} KB`;
  return `${formatter.format(bytes / (1024 * 1024))} MB`;
}

export function formatVersionLabel(
  versionName: string,
  versionCode: number | null,
  locale: SelfUpdateLocale = "en-GB",
): string {
  if (versionCode !== null && Number.isFinite(versionCode) && versionCode > 0) {
    return locale === "th"
      ? `${versionName} (บิลด์ ${versionCode})`
      : `${versionName} (build ${versionCode})`;
  }
  return versionName;
}

export function resolveSelfUpdateLocale(rawLocale: string | null | undefined): SelfUpdateLocale {
  if (typeof rawLocale === "string" && rawLocale.trim().toLowerCase().startsWith("th")) {
    return "th";
  }
  return "en-GB";
}

export interface SelfUpdateStrings {
  readonly sectionTitle: string;
  readonly currentVersionLabel: string;
  readonly lastCheckedNever: string;
  readonly lastCheckedAt: (formattedTime: string) => string;
  readonly checkButton: string;
  readonly checkingLabel: string;
  readonly upToDateLabel: string;
  readonly unsignedReleaseLabel: string;
  readonly unsignedReleaseSubtitle: (tagName: string) => string;
  readonly updateAvailableTitle: (tagName: string) => string;
  readonly updateAvailableSubtitle: (versionCode: number, sizeText: string) => string;
  readonly downloadAndInstallButton: string;
  readonly cancelButton: string;
  readonly downloadingLabel: (percent: number | null) => string;
  readonly verifyingLabel: string;
  readonly readyToInstallLabel: string;
  readonly installNowButton: string;
  readonly permissionTitle: string;
  readonly permissionDescription: string;
  readonly openSettingsButton: string;
  readonly retryButton: string;
  readonly errorGeneric: string;
  readonly errorCheckFailed: string;
  readonly errorDownloadFailed: string;
  readonly errorInstallFailed: string;
  readonly errorChecksumMismatch: string;
  readonly errorSignatureMissing: string;
  readonly errorSignatureFetchFailed: string;
  readonly errorSignatureInvalid: string;
  readonly errorSignatureKeyUnconfigured: string;
  readonly errorUntrustedUrl: string;
  readonly errorInvalidChecksum: string;
  readonly errorInvalidApk: string;
  readonly errorPackageMismatch: string;
  readonly errorVersionMismatch: string;
  readonly errorDowngradeBlocked: string;
  readonly errorVersionUnknown: string;
  readonly errorInsufficientSpace: string;
  readonly errorFileTooLarge: string;
  readonly errorDownloadTimeout: string;
  readonly errorDownloadCancelled: string;
  readonly errorDownloadBusy: string;
  readonly errorFileMissing: string;
  readonly errorUnavailable: string;
  readonly bannerTitle: (tagName: string) => string;
  readonly bannerAction: string;
  readonly bannerDismiss: string;
  readonly languageToggleLabel: string;
  readonly languageEnglish: string;
  readonly languageThai: string;
}

const EN_GB_STRINGS: SelfUpdateStrings = {
  sectionTitle: "App Updates",
  currentVersionLabel: "Installed version",
  lastCheckedNever: "Not checked yet",
  lastCheckedAt: (formattedTime) => `Last checked ${formattedTime}`,
  checkButton: "Check for updates",
  checkingLabel: "Checking for updates…",
  upToDateLabel: "You are on the latest build.",
  unsignedReleaseLabel: "A newer build exists, but its update signature is missing.",
  unsignedReleaseSubtitle: (tagName) => `Release ${tagName} was blocked for safety.`,
  updateAvailableTitle: (tagName) => `Update available: ${tagName}`,
  updateAvailableSubtitle: (versionCode, sizeText) =>
    sizeText ? `Build ${versionCode} · ${sizeText}` : `Build ${versionCode}`,
  downloadAndInstallButton: "Download & Install",
  cancelButton: "Cancel",
  downloadingLabel: (percent) =>
    percent === null ? "Downloading update…" : `Downloading update… ${percent}%`,
  verifyingLabel: "Verifying SHA-256 checksum…",
  readyToInstallLabel: "Update verified and ready to install.",
  installNowButton: "Install now",
  permissionTitle: "Install permission required",
  permissionDescription:
    "Allow T3 Infinity to install unknown apps in Android Settings, then return here to finish installing.",
  openSettingsButton: "Allow app installs",
  retryButton: "Retry",
  errorGeneric: "Could not complete the update check or download.",
  errorCheckFailed: "Could not check for updates. Check your connection and try again.",
  errorDownloadFailed: "Could not download the update. Please try again.",
  errorInstallFailed: "Could not open the Android installer. Please try again.",
  errorChecksumMismatch: "Checksum mismatch. The downloaded file was deleted for safety.",
  errorSignatureMissing: "The release signature file is missing. The update was blocked.",
  errorSignatureFetchFailed:
    "Could not download the release signature file. Check your connection and try again.",
  errorSignatureInvalid: "Invalid Ed25519 signature. The downloaded file was deleted for safety.",
  errorSignatureKeyUnconfigured: "Update signature verification key is not configured in this build.",
  errorUntrustedUrl: "Blocked an untrusted download URL.",
  errorInvalidChecksum: "The release checksum file is invalid or missing.",
  errorInvalidApk: "The downloaded file is not a valid Android APK and was deleted.",
  errorPackageMismatch: "The downloaded APK does not match this app and was deleted.",
  errorVersionMismatch: "The downloaded APK version does not match the release and was deleted.",
  errorDowngradeBlocked: "Blocked an update that is not newer than the installed build.",
  errorVersionUnknown: "Could not read the installed app version.",
  errorInsufficientSpace: "Not enough free storage space to download and install this update.",
  errorFileTooLarge: "The update file exceeded the maximum allowed size.",
  errorDownloadTimeout: "The update download timed out. Please try again.",
  errorDownloadCancelled: "Update download cancelled.",
  errorDownloadBusy: "Another update download is already in progress.",
  errorFileMissing: "The verified APK file is no longer available. Please download again.",
  errorUnavailable: "In-app updates are available only on Android.",
  bannerTitle: (tagName) => `New build available: ${tagName}`,
  bannerAction: "View",
  bannerDismiss: "Dismiss update banner",
  languageToggleLabel: "Update section language",
  languageEnglish: "English (UK)",
  languageThai: "ไทย",
};

const TH_STRINGS: SelfUpdateStrings = {
  sectionTitle: "อัปเดตแอป",
  currentVersionLabel: "เวอร์ชันที่ติดตั้ง",
  lastCheckedNever: "ยังไม่เคยตรวจสอบ",
  lastCheckedAt: (formattedTime) => `ตรวจสอบล่าสุด ${formattedTime}`,
  checkButton: "ตรวจสอบอัปเดต",
  checkingLabel: "กำลังตรวจสอบอัปเดต…",
  upToDateLabel: "คุณกำลังใช้งานเวอร์ชันล่าสุดแล้ว",
  unsignedReleaseLabel: "มีบิลด์ใหม่กว่า แต่ไม่พบลายเซ็นตรวจสอบอัปเดต",
  unsignedReleaseSubtitle: (tagName) => `ระบบบล็อกรีลีส ${tagName} เพื่อความปลอดภัย`,
  updateAvailableTitle: (tagName) => `มีอัปเดตใหม่: ${tagName}`,
  updateAvailableSubtitle: (versionCode, sizeText) =>
    sizeText ? `บิลด์ ${versionCode} · ${sizeText}` : `บิลด์ ${versionCode}`,
  downloadAndInstallButton: "ดาวน์โหลดและติดตั้ง",
  cancelButton: "ยกเลิก",
  downloadingLabel: (percent) =>
    percent === null ? "กำลังดาวน์โหลดอัปเดต…" : `กำลังดาวน์โหลดอัปเดต… ${percent}%`,
  verifyingLabel: "กำลังตรวจสอบค่า SHA-256…",
  readyToInstallLabel: "ตรวจสอบไฟล์เรียบร้อยแล้ว พร้อมติดตั้ง",
  installNowButton: "ติดตั้งตอนนี้",
  permissionTitle: "ต้องอนุญาตการติดตั้งแอป",
  permissionDescription:
    "กรุณาอนุญาตให้ T3 Infinity ติดตั้งแอปที่ไม่รู้จักในการตั้งค่า Android แล้วกลับมาเพื่อดำเนินการติดตั้งต่อ",
  openSettingsButton: "อนุญาตการติดตั้งแอป",
  retryButton: "ลองอีกครั้ง",
  errorGeneric: "ไม่สามารถตรวจสอบหรือดาวน์โหลดอัปเดตได้",
  errorCheckFailed: "ไม่สามารถตรวจสอบอัปเดตได้ กรุณาตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง",
  errorDownloadFailed: "ไม่สามารถดาวน์โหลดอัปเดตได้ กรุณาลองอีกครั้ง",
  errorInstallFailed: "ไม่สามารถเปิดตัวติดตั้งของ Android ได้ กรุณาลองอีกครั้ง",
  errorChecksumMismatch: "ค่าตรวจสอบ SHA-256 ไม่ตรงกัน ระบบลบไฟล์ที่ดาวน์โหลดออกแล้วเพื่อความปลอดภัย",
  errorSignatureMissing: "ไม่พบไฟล์ลายเซ็นดิจิทัลของรีลีส ระบบบล็อกการอัปเดตแล้ว",
  errorSignatureFetchFailed:
    "ไม่สามารถดาวน์โหลดไฟล์ลายเซ็นดิจิทัลได้ กรุณาตรวจสอบการเชื่อมต่อแล้วลองอีกครั้ง",
  errorSignatureInvalid: "ลายเซ็นดิจิทัล Ed25519 ไม่ถูกต้อง ระบบลบไฟล์ที่ดาวน์โหลดออกแล้วเพื่อความปลอดภัย",
  errorSignatureKeyUnconfigured: "ยังไม่ได้ตั้งค่าคีย์สาธารณะสำหรับตรวจสอบลายเซ็นอัปเดตในบิลด์นี้",
  errorUntrustedUrl: "ระบบบล็อกลิงก์ดาวน์โหลดที่ไม่น่าเชื่อถือ",
  errorInvalidChecksum: "ไฟล์ตรวจสอบ SHA-256 ไม่ถูกต้องหรือไม่ครบถ้วน",
  errorInvalidApk: "ไฟล์ที่ดาวน์โหลดไม่ใช่ไฟล์ APK ที่ถูกต้อง ระบบลบออกแล้ว",
  errorPackageMismatch: "แพ็กเกจของไฟล์ APK ไม่ตรงกับแอปนี้ ระบบลบออกแล้ว",
  errorVersionMismatch: "เวอร์ชันของไฟล์ APK ไม่ตรงกับรีลีสที่เลือก ระบบลบออกแล้ว",
  errorDowngradeBlocked: "ระบบบล็อกอัปเดตที่มีเวอร์ชันไม่ใหม่กว่าเวอร์ชันที่ติดตั้ง",
  errorVersionUnknown: "ไม่สามารถอ่านเวอร์ชันของแอปที่ติดตั้งอยู่ได้",
  errorInsufficientSpace: "พื้นที่จัดเก็บไม่เพียงพอสำหรับดาวน์โหลดและติดตั้งอัปเดตนี้",
  errorFileTooLarge: "ไฟล์อัปเดตมีขนาดเกินขีดจำกัดที่อนุญาต",
  errorDownloadTimeout: "การดาวน์โหลดอัปเดตหมดเวลา กรุณาลองอีกครั้ง",
  errorDownloadCancelled: "ยกเลิกการดาวน์โหลดอัปเดตแล้ว",
  errorDownloadBusy: "มีการดาวน์โหลดอัปเดตอื่นกำลังทำงานอยู่",
  errorFileMissing: "ไม่พบไฟล์ APK ที่ตรวจสอบแล้ว กรุณาดาวน์โหลดใหม่อีกครั้ง",
  errorUnavailable: "การอัปเดตในแอปใช้งานได้เฉพาะบน Android เท่านั้น",
  bannerTitle: (tagName) => `มีบิลด์ใหม่: ${tagName}`,
  bannerAction: "ดู",
  bannerDismiss: "ปิดแถบแจ้งอัปเดต",
  languageToggleLabel: "ภาษาของส่วนอัปเดต",
  languageEnglish: "English (UK)",
  languageThai: "ไทย",
};

export function getSelfUpdateStrings(locale: SelfUpdateLocale): SelfUpdateStrings {
  return locale === "th" ? TH_STRINGS : EN_GB_STRINGS;
}

export function getSelfUpdateErrorMessage(
  errorCode: string | null | undefined,
  locale: SelfUpdateLocale,
): string {
  const strings = getSelfUpdateStrings(locale);
  switch (errorCode) {
    case "ERR_CHECK_FAILED":
      return strings.errorCheckFailed;
    case "ERR_DOWNLOAD_FAILED":
      return strings.errorDownloadFailed;
    case "ERR_INSTALL_FAILED":
      return strings.errorInstallFailed;
    case "ERR_CHECKSUM_MISMATCH":
      return strings.errorChecksumMismatch;
    case "ERR_SIGNATURE_MISSING":
      return strings.errorSignatureMissing;
    case "ERR_SIGNATURE_FETCH_FAILED":
      return strings.errorSignatureFetchFailed;
    case "ERR_SIGNATURE_INVALID":
      return strings.errorSignatureInvalid;
    case "ERR_SIGNATURE_KEY_UNCONFIGURED":
      return strings.errorSignatureKeyUnconfigured;
    case "ERR_UNTRUSTED_URL":
      return strings.errorUntrustedUrl;
    case "ERR_INVALID_CHECKSUM":
      return strings.errorInvalidChecksum;
    case "ERR_INVALID_APK":
      return strings.errorInvalidApk;
    case "ERR_PACKAGE_MISMATCH":
      return strings.errorPackageMismatch;
    case "ERR_VERSION_MISMATCH":
      return strings.errorVersionMismatch;
    case "ERR_DOWNGRADE_BLOCKED":
      return strings.errorDowngradeBlocked;
    case "ERR_VERSION_UNKNOWN":
      return strings.errorVersionUnknown;
    case "ERR_INSUFFICIENT_SPACE":
      return strings.errorInsufficientSpace;
    case "ERR_FILE_TOO_LARGE":
      return strings.errorFileTooLarge;
    case "ERR_DOWNLOAD_TIMEOUT":
      return strings.errorDownloadTimeout;
    case "ERR_DOWNLOAD_CANCELLED":
      return strings.errorDownloadCancelled;
    case "ERR_DOWNLOAD_BUSY":
      return strings.errorDownloadBusy;
    case "ERR_FILE_MISSING":
      return strings.errorFileMissing;
    default:
      return strings.errorGeneric;
  }
}

export function parseRateLimitResetHeader(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || raw.trim() === "") return null;
  const seconds = Number(raw.trim());
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  const ms = seconds * 1000;
  if (!Number.isFinite(ms)) return null;
  try {
    return new Date(ms).toISOString();
  } catch {
    return null;
  }
}

function formatRateLimitResetTime(iso: string, locale: SelfUpdateLocale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat(locale, {
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return iso;
  }
}

export function formatSelfUpdateErrorDetail(
  detail: SelfUpdateErrorDetail | null | undefined,
  locale: SelfUpdateLocale,
): string | null {
  if (!detail) return null;
  const parts: string[] = [];
  if (detail.source === "api") {
    parts.push(locale === "th" ? "แหล่งข้อมูล: GitHub API" : "Source: GitHub API");
  } else if (detail.source === "atom") {
    parts.push(locale === "th" ? "แหล่งข้อมูล: Atom feed" : "Source: Atom feed");
  }
  if (detail.httpStatus !== null && Number.isFinite(detail.httpStatus)) {
    parts.push(`HTTP ${detail.httpStatus}`);
  }
  if (detail.reasonCode === "rate_limited") {
    parts.push(
      locale === "th" ? "เกินขีดจำกัดคำขอของ GitHub API" : "GitHub API rate limit reached",
    );
  } else if (detail.reasonCode === "network_error") {
    parts.push(locale === "th" ? "ข้อผิดพลาดเครือข่าย" : "Network error");
  } else if (detail.reasonCode === "invalid_payload") {
    parts.push(
      locale === "th"
        ? "ข้อมูลตอบกลับจากเซิร์ฟเวอร์ไม่ถูกต้อง"
        : "Unexpected response from server",
    );
  } else if (detail.reasonCode === "http_error" && detail.httpStatus === null) {
    parts.push(locale === "th" ? "เซิร์ฟเวอร์ตอบกลับผิดพลาด" : "Request failed");
  }
  if (detail.fallbackStatus !== null && Number.isFinite(detail.fallbackStatus)) {
    parts.push(
      locale === "th"
        ? `Atom feed สำรองล้มเหลว (HTTP ${detail.fallbackStatus})`
        : `Fallback Atom feed failed (HTTP ${detail.fallbackStatus})`,
    );
  }
  if (detail.rateLimitResetAt) {
    const resetText = formatRateLimitResetTime(detail.rateLimitResetAt, locale);
    parts.push(locale === "th" ? `รีเซ็ตโควต้า: ${resetText}` : `Reset: ${resetText}`);
  }
  return parts.length > 0 ? parts.join(" · ") : null;
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

function extractXmlTagText(block: string, tagName: string): string | null {
  const openTag = `<${tagName}`;
  const start = block.indexOf(openTag);
  if (start === -1) return null;
  const gt = block.indexOf(">", start + openTag.length);
  if (gt === -1) return null;
  const close = block.indexOf(`</${tagName}>`, gt + 1);
  if (close === -1) return null;
  return decodeXmlEntities(block.slice(gt + 1, close)).trim();
}

function extractAtomEntryHref(block: string): string | null {
  const linkIdx = block.indexOf("<link");
  if (linkIdx === -1) return null;
  const endIdx = block.indexOf(">", linkIdx);
  if (endIdx === -1) return null;
  const tag = block.slice(linkIdx, endIdx + 1);
  const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/.exec(tag);
  const raw = hrefMatch?.[1] ?? hrefMatch?.[2];
  return raw ? decodeXmlEntities(raw).trim() : null;
}

function isPinnedReleaseTagUrl(rawUrl: string | null | undefined): rawUrl is string {
  if (!isTrustedReleaseUrl(rawUrl)) return false;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname.toLowerCase() !== "github.com") return false;
    return parsed.pathname.startsWith(PINNED_RELEASE_TAG_PREFIX);
  } catch {
    return false;
  }
}

export function parseReleasesAtom(xml: string | null | undefined): UpdateCandidate[] {
  if (typeof xml !== "string" || xml.trim() === "") return [];
  const byVersion = new Map<number, UpdateCandidate>();
  let cursor = 0;

  while (cursor < xml.length) {
    const entryStart = xml.indexOf("<entry", cursor);
    if (entryStart === -1) break;
    const entryEnd = xml.indexOf("</entry>", entryStart);
    if (entryEnd === -1) break;
    const entry = xml.slice(entryStart, entryEnd + "</entry>".length);
    cursor = entryEnd + "</entry>".length;

    const href = extractAtomEntryHref(entry);
    let tagName: string | null = null;
    let releaseUrl: string | null = null;

    if (href !== null) {
      if (!isPinnedReleaseTagUrl(href)) continue;
      const parsed = new URL(href);
      const rawTag = parsed.pathname.slice(PINNED_RELEASE_TAG_PREFIX.length);
      if (rawTag.includes("/") || rawTag.includes("..")) continue;
      tagName = rawTag.trim();
      releaseUrl = href;
    } else {
      const idText = extractXmlTagText(entry, "id");
      if (!idText) continue;
      const idMatch = /^tag:github\.com,\d+:Repository\/\d+\/([^/\s]+)$/.exec(idText);
      if (!idMatch?.[1]) continue;
      tagName = idMatch[1].trim();
    }

    const versionCode = parseBuildVersionCode(tagName);
    if (versionCode === null || !tagName) continue;

    const apkUrl = `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}${tagName}/${APK_ASSET_NAME}`;
    const sha256Url = `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}${tagName}/${SHA256_ASSET_NAME}`;
    const sigUrl = `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}${tagName}/${SIG_ASSET_NAME}`;

    if (
      !isPinnedReleaseDownloadUrl(apkUrl) ||
      !isPinnedReleaseDownloadUrl(sha256Url) ||
      !isPinnedReleaseDownloadUrl(sigUrl)
    ) {
      continue;
    }

    if (byVersion.has(versionCode)) continue;

    const rawTitle = extractXmlTagText(entry, "title");
    const title = rawTitle && rawTitle !== "" ? rawTitle : tagName;
    const rawUpdated = extractXmlTagText(entry, "updated");
    const publishedAt = rawUpdated && rawUpdated !== "" ? rawUpdated : null;

    byVersion.set(versionCode, {
      versionCode,
      tagName,
      title,
      publishedAt,
      apkUrl,
      apkSizeBytes: null,
      sha256Url,
      sigUrl,
      releaseUrl,
    });
  }

  return Array.from(byVersion.values()).sort((a, b) => b.versionCode - a.versionCode);
}

async function checkReleaseAssetExists(params: {
  readonly url: string;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs: number;
}): Promise<boolean> {
  if (!isPinnedReleaseDownloadUrl(params.url)) {
    throw new Error("Asset URL is not a pinned HTTPS GitHub release download URL.");
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  try {
    const response = await params.fetchImpl(params.url, {
      method: "HEAD",
      redirect: "manual",
      headers: {
        "User-Agent": "T3-Infinity-Android",
      },
      signal: controller.signal,
    });
    if (response.status === 404) return false;
    if (response.status >= 200 && response.status < 300) return true;
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || location.trim() === "") {
        throw new Error(
          `Missing redirect Location header while checking release asset (HTTP ${response.status}).`,
        );
      }
      if (!isTrustedReleaseUrl(location)) {
        throw new Error("Untrusted redirect target while checking release asset.");
      }
      return true;
    }
    throw new Error(`Asset check failed with HTTP ${response.status}.`);
  } finally {
    clearTimeout(timer);
  }
}

function toReleaseCheckDetail(
  error: unknown,
  source: ReleaseCheckErrorSource,
): SelfUpdateErrorDetail {
  if (error instanceof ReleaseCheckError) return error.detail;
  const message = error instanceof Error ? error.message : String(error);
  return {
    source,
    reasonCode: "network_error",
    httpStatus: null,
    fallbackStatus: null,
    rateLimitResetAt: null,
    message,
  };
}

async function fetchReleasesFromAtomFallback(params: {
  readonly installedVersionCode: number;
  readonly fetchImpl: typeof fetch;
  readonly timeoutMs: number;
  readonly atomUrl: string;
}): Promise<ReleaseCheckResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);
  let xml: string;
  try {
    const response = await params.fetchImpl(params.atomUrl, {
      method: "GET",
      headers: {
        Accept: "application/atom+xml, application/xml, text/xml",
        "User-Agent": "T3-Infinity-Android",
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      const msg = `Release feed failed with HTTP ${response.status}.`;
      throw new ReleaseCheckError(msg, {
        source: "atom",
        reasonCode: response.status === 429 ? "rate_limited" : "http_error",
        httpStatus: response.status,
        fallbackStatus: null,
        rateLimitResetAt: parseRateLimitResetHeader(response.headers.get("x-ratelimit-reset")),
        message: msg,
      });
    }
    xml = await response.text();
  } catch (error) {
    if (error instanceof ReleaseCheckError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new ReleaseCheckError(message, {
      source: "atom",
      reasonCode: "network_error",
      httpStatus: null,
      fallbackStatus: null,
      rateLimitResetAt: null,
      message,
    });
  } finally {
    clearTimeout(timer);
  }

  const candidates = parseReleasesAtom(xml).filter(
    (entry) => entry.versionCode > params.installedVersionCode,
  );
  let bestUnsigned: UnsignedReleaseNotice | null = null;

  for (const entry of candidates) {
    let shaExists: boolean;
    let sigExists: boolean;
    try {
      [shaExists, sigExists] = await Promise.all([
        checkReleaseAssetExists({
          url: entry.sha256Url,
          fetchImpl: params.fetchImpl,
          timeoutMs: params.timeoutMs,
        }),
        checkReleaseAssetExists({
          url: entry.sigUrl,
          fetchImpl: params.fetchImpl,
          timeoutMs: params.timeoutMs,
        }),
      ]);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new ReleaseCheckError(message, {
        source: "atom",
        reasonCode: "http_error",
        httpStatus: null,
        fallbackStatus: null,
        rateLimitResetAt: null,
        message,
      });
    }

    if (!shaExists) continue;
    if (!sigExists) {
      if (bestUnsigned === null || entry.versionCode > bestUnsigned.versionCode) {
        bestUnsigned = { versionCode: entry.versionCode, tagName: entry.tagName };
      }
      continue;
    }

    return {
      candidate: entry,
      unsignedRelease: null,
      source: "atom",
      etag: null,
      notModified: false,
    };
  }

  return {
    candidate: null,
    unsignedRelease: bestUnsigned,
    source: "atom",
    etag: null,
    notModified: false,
  };
}

function isUsableReleasesCache(
  cache: PersistedReleasesCache | null | undefined,
  installedVersionCode: number,
): cache is PersistedReleasesCache {
  if (!cache || cache.installedVersionCode !== installedVersionCode) return false;
  if (cache.etag.trim() === "") return false;
  const { candidate, unsignedRelease } = cache.inspection;
  if (candidate !== null) {
    if (candidate.versionCode <= installedVersionCode) return false;
    if (parseBuildVersionCode(candidate.tagName) !== candidate.versionCode) return false;
    if (!hasExactPinnedCandidateUrls(candidate)) return false;
  }
  if (unsignedRelease !== null) {
    if (unsignedRelease.versionCode <= installedVersionCode) return false;
    if (parseBuildVersionCode(unsignedRelease.tagName) !== unsignedRelease.versionCode) {
      return false;
    }
  }
  return true;
}

export async function fetchLatestReleaseStatus(params: {
  readonly installedVersionCode: number;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly releasesUrl?: string;
  readonly atomUrl?: string;
  readonly cachedReleases?: PersistedReleasesCache | null;
}): Promise<ReleaseCheckResult> {
  if (!isValidVersionCode(params.installedVersionCode)) {
    throw new ReleaseCheckError("Installed app versionCode is unknown or invalid.", {
      source: "unknown",
      reasonCode: "invalid_payload",
      httpStatus: null,
      fallbackStatus: null,
      rateLimitResetAt: null,
      message: "Installed app versionCode is unknown or invalid.",
    });
  }
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const url = params.releasesUrl ?? GITHUB_RELEASES_URL;
  const atomUrl = params.atomUrl ?? GITHUB_RELEASES_ATOM_URL;
  const usableCache = isUsableReleasesCache(params.cachedReleases, params.installedVersionCode)
    ? params.cachedReleases
    : null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let apiError: SelfUpdateErrorDetail | null = null;
  try {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "T3-Infinity-Android",
    };
    // Conditional requests save bandwidth and skip JSON parsing on 304.
    // Note: unauthenticated GitHub REST API 304 responses still count against the 60/hr IP quota;
    // the releases.atom fallback below handles 403/429 rate limits.
    if (usableCache) {
      headers["If-None-Match"] = usableCache.etag;
    }
    const response = await fetchFn(url, {
      method: "GET",
      headers,
      signal: controller.signal,
    });
    if (response.status === 304 && usableCache) {
      return {
        candidate: usableCache.inspection.candidate,
        unsignedRelease: usableCache.inspection.unsignedRelease,
        source: "api_cache",
        etag: response.headers.get("etag") ?? usableCache.etag,
        notModified: true,
      };
    }
    if (!response.ok) {
      const rateLimitResetAt = parseRateLimitResetHeader(
        response.headers.get("x-ratelimit-reset"),
      );
      const isRateLimit =
        response.status === 429 ||
        (response.status === 403 &&
          (response.headers.get("x-ratelimit-remaining") === "0" || rateLimitResetAt !== null));
      const msg = isRateLimit
        ? `GitHub API rate limit reached (HTTP ${response.status}).`
        : `Release check failed with HTTP ${response.status}.`;
      apiError = {
        source: "api",
        reasonCode: isRateLimit ? "rate_limited" : "http_error",
        httpStatus: response.status,
        fallbackStatus: null,
        rateLimitResetAt,
        message: msg,
      };
    } else {
      const payload = (await response.json()) as unknown;
      if (!Array.isArray(payload)) {
        apiError = {
          source: "api",
          reasonCode: "invalid_payload",
          httpStatus: response.status,
          fallbackStatus: null,
          rateLimitResetAt: null,
          message: "Unexpected GitHub releases response.",
        };
      } else {
        const inspection = inspectLatestReleases(
          payload as readonly GitHubRelease[],
          params.installedVersionCode,
        );
        return {
          ...inspection,
          source: "api",
          etag: response.headers.get("etag") ?? null,
          notModified: false,
        };
      }
    }
  } catch (error) {
    apiError = toReleaseCheckDetail(error, "api");
  } finally {
    clearTimeout(timer);
  }

  try {
    return await fetchReleasesFromAtomFallback({
      installedVersionCode: params.installedVersionCode,
      fetchImpl: fetchFn,
      timeoutMs,
      atomUrl,
    });
  } catch (fallbackError) {
    const atomError = toReleaseCheckDetail(fallbackError, "atom");
    const combinedMessage = `${apiError?.message ?? "API check failed."} Fallback Atom feed failed: ${atomError.message}`;
    throw new ReleaseCheckError(combinedMessage, {
      source: "api",
      reasonCode: apiError?.reasonCode ?? atomError.reasonCode,
      httpStatus: apiError?.httpStatus ?? atomError.httpStatus,
      fallbackStatus: atomError.httpStatus,
      rateLimitResetAt: apiError?.rateLimitResetAt ?? atomError.rateLimitResetAt,
      message: combinedMessage,
    });
  }
}

export async function fetchLatestUpdate(params: {
  readonly installedVersionCode: number;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly releasesUrl?: string;
  readonly atomUrl?: string;
  readonly cachedReleases?: PersistedReleasesCache | null;
}): Promise<UpdateCandidate | null> {
  const result = await fetchLatestReleaseStatus(params);
  return result.candidate;
}

export async function fetchExpectedSha256(params: {
  readonly sha256Url: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}): Promise<string> {
  if (!isPinnedReleaseDownloadUrl(params.sha256Url)) {
    throw new Error("Checksum URL is not a pinned HTTPS GitHub release download URL.");
  }
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(params.sha256Url, {
      method: "GET",
      redirect: "error",
      headers: {
        Accept: "text/plain",
        "User-Agent": "T3-Infinity-Android",
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Checksum download failed with HTTP ${response.status}.`);
    }
    const text = await response.text();
    const hash = parseSha256Sum(text, APK_ASSET_NAME);
    if (!hash) {
      throw new Error("Checksum file is missing a valid SHA-256 entry for T3-Infinity.apk.");
    }
    return hash;
  } finally {
    clearTimeout(timer);
  }
}
