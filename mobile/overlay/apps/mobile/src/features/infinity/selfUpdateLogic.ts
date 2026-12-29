/**
 * Pure, testable helpers for T3 Infinity Android in-app self-updates.
 * Keep this module free of React Native and Expo imports so `node --test` can execute it directly.
 */

export const GITHUB_RELEASES_URL =
  "https://api.github.com/repos/ThomasMcFarlane/t3-infinity/releases?per_page=15";
export const APK_ASSET_NAME = "T3-Infinity.apk";
export const SHA256_ASSET_NAME = "T3-Infinity.apk.sha256";
export const TRUSTED_RELEASE_HOSTS: ReadonlySet<string> = new Set([
  "github.com",
  "objects.githubusercontent.com",
  "release-assets.githubusercontent.com",
]);
export const DEFAULT_CHECK_TIMEOUT_MS = 10_000;
export const AUTO_CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;

const ANDROID_BUILD_TAG_RE = /^android-build-(\d+)$/;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;

export type SelfUpdateStatus =
  | "idle"
  | "checking"
  | "up_to_date"
  | "update_available"
  | "downloading"
  | "verifying"
  | "ready_to_install"
  | "permission_required"
  | "error";

export type SelfUpdateLocale = "en-GB" | "th";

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
  readonly releaseUrl: string | null;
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

export function parseBuildVersionCode(tagName: string | undefined | null): number | null {
  if (typeof tagName !== "string") return null;
  const match = ANDROID_BUILD_TAG_RE.exec(tagName.trim());
  if (!match) return null;
  const raw = match[1];
  if (!raw) return null;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  if (String(parsed) !== raw) return null;
  return parsed;
}

export function compareVersionCodes(
  installedVersionCode: number,
  candidateVersionCode: number,
): "update_available" | "up_to_date" {
  return candidateVersionCode > installedVersionCode ? "update_available" : "up_to_date";
}

export function selectLatestUpdate(
  releases: readonly GitHubRelease[],
  installedVersionCode: number,
): UpdateCandidate | null {
  if (!Array.isArray(releases)) return null;
  const baseline = Number.isFinite(installedVersionCode) ? installedVersionCode : 0;
  let best: UpdateCandidate | null = null;

  for (const release of releases) {
    if (!release || release.draft === true) continue;
    const versionCode = parseBuildVersionCode(release.tag_name);
    if (versionCode === null || versionCode <= baseline) continue;
    if (best !== null && versionCode <= best.versionCode) continue;

    const assets: readonly GitHubReleaseAsset[] = Array.isArray(release.assets)
      ? (release.assets as readonly GitHubReleaseAsset[])
      : [];
    const apkAsset = assets.find((asset: GitHubReleaseAsset) => asset?.name === APK_ASSET_NAME);
    const shaAsset = assets.find((asset: GitHubReleaseAsset) => asset?.name === SHA256_ASSET_NAME);
    if (!apkAsset || !shaAsset) continue;
    if (!isTrustedReleaseUrl(apkAsset.browser_download_url)) continue;
    if (!isTrustedReleaseUrl(shaAsset.browser_download_url)) continue;

    const tagName = release.tag_name!.trim();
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
      releaseUrl,
    };
  }

  return best;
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
): boolean {
  if (typeof lastCheckedAtMs !== "number" || !Number.isFinite(lastCheckedAtMs)) return true;
  if (nowMs < lastCheckedAtMs) return true;
  return nowMs - lastCheckedAtMs >= intervalMs;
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

export function formatVersionLabel(versionName: string, versionCode: number | null): string {
  if (versionCode !== null && Number.isFinite(versionCode) && versionCode > 0) {
    return `${versionName} (build ${versionCode})`;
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
  readonly updateAvailableTitle: (tagName: string) => string;
  readonly updateAvailableSubtitle: (versionCode: number, sizeText: string) => string;
  readonly downloadAndInstallButton: string;
  readonly downloadingLabel: (percent: number | null) => string;
  readonly verifyingLabel: string;
  readonly readyToInstallLabel: string;
  readonly installNowButton: string;
  readonly permissionTitle: string;
  readonly permissionDescription: string;
  readonly openSettingsButton: string;
  readonly retryButton: string;
  readonly errorGeneric: string;
  readonly errorChecksumMismatch: string;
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
  updateAvailableTitle: (tagName) => `Update available: ${tagName}`,
  updateAvailableSubtitle: (versionCode, sizeText) =>
    sizeText ? `Build ${versionCode} · ${sizeText}` : `Build ${versionCode}`,
  downloadAndInstallButton: "Download & Install",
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
  errorChecksumMismatch: "Checksum mismatch. The downloaded file was deleted for safety.",
  errorUnavailable: "In-app updates are available only on Android.",
  bannerTitle: (tagName) => `New build available: ${tagName}`,
  bannerAction: "View",
  bannerDismiss: "Dismiss update banner",
  languageToggleLabel: "Update section language",
  languageEnglish: "EN",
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
  updateAvailableTitle: (tagName) => `มีอัปเดตใหม่: ${tagName}`,
  updateAvailableSubtitle: (versionCode, sizeText) =>
    sizeText ? `บิลด์ ${versionCode} · ${sizeText}` : `บิลด์ ${versionCode}`,
  downloadAndInstallButton: "ดาวน์โหลดและติดตั้ง",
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
  errorChecksumMismatch: "ค่าตรวจสอบ SHA-256 ไม่ตรงกัน ระบบลบไฟล์ที่ดาวน์โหลดออกแล้วเพื่อความปลอดภัย",
  errorUnavailable: "การอัปเดตในแอปใช้งานได้เฉพาะบน Android เท่านั้น",
  bannerTitle: (tagName) => `มีบิลด์ใหม่: ${tagName}`,
  bannerAction: "ดู",
  bannerDismiss: "ปิดแถบแจ้งอัปเดต",
  languageToggleLabel: "ภาษาของส่วนอัปเดต",
  languageEnglish: "EN",
  languageThai: "ไทย",
};

export function getSelfUpdateStrings(locale: SelfUpdateLocale): SelfUpdateStrings {
  return locale === "th" ? TH_STRINGS : EN_GB_STRINGS;
}

export async function fetchLatestUpdate(params: {
  readonly installedVersionCode: number;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly releasesUrl?: string;
}): Promise<UpdateCandidate | null> {
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;
  const url = params.releasesUrl ?? GITHUB_RELEASES_URL;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(url, {
      method: "GET",
      headers: {
        Accept: "application/vnd.github+json",
        "User-Agent": "T3-Infinity-Android",
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Release check failed with HTTP ${response.status}.`);
    }
    const payload = (await response.json()) as unknown;
    if (!Array.isArray(payload)) {
      throw new Error("Unexpected GitHub releases response.");
    }
    return selectLatestUpdate(payload as readonly GitHubRelease[], params.installedVersionCode);
  } finally {
    clearTimeout(timer);
  }
}

export async function fetchExpectedSha256(params: {
  readonly sha256Url: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}): Promise<string> {
  if (!isTrustedReleaseUrl(params.sha256Url)) {
    throw new Error("Checksum URL is not an allowed HTTPS GitHub release host.");
  }
  const fetchFn = params.fetchImpl ?? globalThis.fetch;
  const timeoutMs = params.timeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(params.sha256Url, {
      method: "GET",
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
