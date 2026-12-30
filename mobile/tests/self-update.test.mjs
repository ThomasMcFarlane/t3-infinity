import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import {
  APK_ASSET_NAME,
  AUTO_CHECK_INTERVAL_MS,
  FAILED_CHECK_RETRY_INTERVAL_MS,
  GITHUB_RELEASES_ATOM_URL,
  GITHUB_RELEASES_URL,
  MAX_ANDROID_VERSION_CODE,
  PINNED_RELEASE_DOWNLOAD_PREFIX,
  ReleaseCheckError,
  SELF_UPDATE_LANGUAGE_OPTIONS,
  SHA256_ASSET_NAME,
  SIG_ASSET_NAME,
  compareVersionCodes,
  computeProgressPercent,
  fetchExpectedSha256,
  fetchLatestReleaseStatus,
  fetchLatestUpdate,
  formatBytes,
  formatSelfUpdateErrorDetail,
  formatVersionLabel,
  getSelfUpdateErrorMessage,
  getSelfUpdateStrings,
  inspectLatestReleases,
  isBannerDismissed,
  isPinnedReleaseDownloadUrl,
  isTrustedReleaseUrl,
  parseBuildVersionCode,
  parsePersistedCandidate,
  parsePersistedReleasesCache,
  parsePersistedVerifiedApk,
  parseRateLimitResetHeader,
  parseReleasesAtom,
  parseSha256Sum,
  resolveSelfUpdateLocale,
  selectLatestUpdate,
  shouldAutoCheck,
  shouldRetryDownload,
  shouldShowUpdateBanner,
  verifySha256Hex,
} from "../overlay/apps/mobile/src/features/infinity/selfUpdateLogic.ts";

const VALID_HEX = "a".repeat(64);
const VALID_HEX_UPPER = "A".repeat(64);
const OTHER_HEX = "b".repeat(64);

function makeRelease(overrides = {}) {
  const versionCode = overrides.versionCode ?? 42;
  const tagName = overrides.tag_name ?? `android-build-${versionCode}`;
  return {
    tag_name: tagName,
    name: `T3 Infinity for Android · ${tagName}`,
    draft: false,
    prerelease: true,
    published_at: "2026-12-29T10:00:00Z",
    html_url: `https://github.com/ThomasMcFarlane/t3-infinity/releases/tag/${tagName}`,
    assets: [
      {
        name: APK_ASSET_NAME,
        browser_download_url: `https://github.com/ThomasMcFarlane/t3-infinity/releases/download/${tagName}/${APK_ASSET_NAME}`,
        size: 52_428_800,
      },
      {
        name: SHA256_ASSET_NAME,
        browser_download_url: `https://github.com/ThomasMcFarlane/t3-infinity/releases/download/${tagName}/${SHA256_ASSET_NAME}`,
        size: 82,
      },
      {
        name: SIG_ASSET_NAME,
        browser_download_url: `https://github.com/ThomasMcFarlane/t3-infinity/releases/download/${tagName}/${SIG_ASSET_NAME}`,
        size: 89,
      },
    ],
    ...overrides,
  };
}

test("F10: GitHub releases query requests per_page=20", () => {
  const parsed = new URL(GITHUB_RELEASES_URL);
  assert.equal(parsed.searchParams.get("per_page"), "20");
  assert.equal(
    GITHUB_RELEASES_ATOM_URL,
    "https://github.com/ThomasMcFarlane/t3-infinity/releases.atom",
  );
});

test("isTrustedReleaseUrl accepts only HTTPS GitHub release hosts without userinfo or custom ports", () => {
  assert.equal(isTrustedReleaseUrl("https://github.com/ThomasMcFarlane/t3-infinity/releases/download/android-build-1/T3-Infinity.apk"), true);
  assert.equal(isTrustedReleaseUrl("https://objects.githubusercontent.com/foo/bar"), true);
  assert.equal(isTrustedReleaseUrl("https://release-assets.githubusercontent.com/foo/bar"), true);
  assert.equal(isTrustedReleaseUrl("https://GITHUB.COM:443/foo"), true);

  assert.equal(isTrustedReleaseUrl("http://github.com/foo"), false);
  assert.equal(isTrustedReleaseUrl("https://evil.example/T3-Infinity.apk"), false);
  assert.equal(isTrustedReleaseUrl("https://github.com.evil.example/T3-Infinity.apk"), false);
  assert.equal(isTrustedReleaseUrl("https://user:pass@github.com/foo"), false);
  assert.equal(isTrustedReleaseUrl("https://github.com:8443/foo"), false);
  assert.equal(isTrustedReleaseUrl("file:///sdcard/T3-Infinity.apk"), false);
  assert.equal(isTrustedReleaseUrl(""), false);
  assert.equal(isTrustedReleaseUrl(null), false);
});

test("F8: isPinnedReleaseDownloadUrl pins initial URLs to this repo's releases/download path", () => {
  assert.equal(
    isPinnedReleaseDownloadUrl(
      `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-42/${APK_ASSET_NAME}`,
    ),
    true,
  );
  assert.equal(
    isPinnedReleaseDownloadUrl(
      `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-42/${SHA256_ASSET_NAME}`,
    ),
    true,
  );

  // Reject CDN hosts or other repositories as the initial download URL.
  assert.equal(
    isPinnedReleaseDownloadUrl("https://objects.githubusercontent.com/releases/android-build-42/T3-Infinity.apk"),
    false,
  );
  assert.equal(
    isPinnedReleaseDownloadUrl("https://release-assets.githubusercontent.com/releases/android-build-42/T3-Infinity.apk"),
    false,
  );
  assert.equal(
    isPinnedReleaseDownloadUrl("https://github.com/OtherOwner/t3-infinity/releases/download/android-build-42/T3-Infinity.apk"),
    false,
  );
  assert.equal(
    isPinnedReleaseDownloadUrl("https://github.com/ThomasMcFarlane/t3-infinity/archive/main.zip"),
    false,
  );
});

test("F11: parseBuildVersionCode parses strict android-build-<N> tags within 32-bit int range", () => {
  assert.equal(parseBuildVersionCode("android-build-1"), 1);
  assert.equal(parseBuildVersionCode("android-build-252"), 252);
  assert.equal(parseBuildVersionCode(" android-build-99 "), 99);
  assert.equal(parseBuildVersionCode(`android-build-${MAX_ANDROID_VERSION_CODE}`), MAX_ANDROID_VERSION_CODE);

  assert.equal(parseBuildVersionCode(`android-build-${MAX_ANDROID_VERSION_CODE + 1}`), null);
  assert.equal(parseBuildVersionCode("android-build-999999999999"), null);
  assert.equal(parseBuildVersionCode("android-build-0"), null);
  assert.equal(parseBuildVersionCode("android-build-01"), null);
  assert.equal(parseBuildVersionCode("android-build--5"), null);
  assert.equal(parseBuildVersionCode("v1.2.3"), null);
  assert.equal(parseBuildVersionCode("android-build-42-beta"), null);
  assert.equal(parseBuildVersionCode(null), null);
});

test("compareVersionCodes compares numeric build numbers", () => {
  assert.equal(compareVersionCodes(100, 101), "update_available");
  assert.equal(compareVersionCodes(100, 100), "up_to_date");
  assert.equal(compareVersionCodes(101, 100), "up_to_date");
});

test("F3/F8: selectLatestUpdate picks highest valid non-draft release with pinned assets and fails closed on unknown installed version", () => {
  const releases = [
    makeRelease({ versionCode: 100 }),
    makeRelease({ versionCode: 105, draft: true }),
    makeRelease({
      versionCode: 104,
      assets: [
        {
          name: APK_ASSET_NAME,
          browser_download_url: "https://github.com/ThomasMcFarlane/t3-infinity/releases/download/android-build-104/T3-Infinity.apk",
        },
      ],
    }),
    makeRelease({
      versionCode: 103,
      assets: [
        {
          name: APK_ASSET_NAME,
          browser_download_url: "https://evil.example/T3-Infinity.apk",
        },
        {
          name: SHA256_ASSET_NAME,
          browser_download_url: "https://github.com/ThomasMcFarlane/t3-infinity/releases/download/android-build-103/T3-Infinity.apk.sha256",
        },
      ],
    }),
    makeRelease({
      versionCode: 106,
      assets: [
        {
          name: APK_ASSET_NAME,
          browser_download_url: "https://github.com/OtherOwner/other/releases/download/android-build-106/T3-Infinity.apk",
        },
        {
          name: SHA256_ASSET_NAME,
          browser_download_url: "https://github.com/ThomasMcFarlane/t3-infinity/releases/download/android-build-106/T3-Infinity.apk.sha256",
        },
        {
          name: SIG_ASSET_NAME,
          browser_download_url: "https://github.com/ThomasMcFarlane/t3-infinity/releases/download/android-build-106/T3-Infinity.apk.sig",
        },
      ],
    }),
    makeRelease({
      versionCode: 107,
      assets: [
        {
          name: APK_ASSET_NAME,
          browser_download_url: "https://github.com/ThomasMcFarlane/t3-infinity/releases/download/android-build-107/T3-Infinity.apk",
        },
        {
          name: SHA256_ASSET_NAME,
          browser_download_url: "https://github.com/ThomasMcFarlane/t3-infinity/releases/download/android-build-107/T3-Infinity.apk.sha256",
        },
      ],
    }),
    makeRelease({ versionCode: 102 }),
    makeRelease({ tag_name: "v2.0.0" }),
  ];

  const picked = selectLatestUpdate(releases, 100);
  assert.ok(picked);
  assert.equal(picked.versionCode, 102);
  assert.equal(picked.tagName, "android-build-102");
  assert.equal(picked.apkSizeBytes, 52_428_800);

  // Returns null when already on latest or newer build.
  assert.equal(selectLatestUpdate(releases, 102), null);
  assert.equal(selectLatestUpdate(releases, 200), null);

  // F3: Fail closed on unknown/invalid installed versionCode.
  assert.equal(selectLatestUpdate(releases, 0), null);
  assert.equal(selectLatestUpdate(releases, -1), null);
  assert.equal(selectLatestUpdate(releases, Number.NaN), null);
});

test("selectLatestUpdate chooses highest numeric versionCode even when out of order", () => {
  const releases = [
    makeRelease({ versionCode: 9 }),
    makeRelease({ versionCode: 100 }),
    makeRelease({ versionCode: 25 }),
  ];
  const picked = selectLatestUpdate(releases, 5);
  assert.equal(picked?.versionCode, 100);
});

test("parseSha256Sum accepts standard and binary sha256sum lines and rejects malformed input", () => {
  assert.equal(parseSha256Sum(`${VALID_HEX}  T3-Infinity.apk\n`), VALID_HEX);
  assert.equal(parseSha256Sum(`${VALID_HEX_UPPER} *T3-Infinity.apk\r\n`), VALID_HEX);
  assert.equal(parseSha256Sum(`${OTHER_HEX}  other.apk\n${VALID_HEX}  T3-Infinity.apk\n`), VALID_HEX);

  assert.equal(parseSha256Sum(`${OTHER_HEX}  other.apk\n`), null);
  assert.equal(parseSha256Sum("not-a-checksum  T3-Infinity.apk"), null);
  assert.equal(parseSha256Sum(`${VALID_HEX}`), null);
  assert.equal(parseSha256Sum(`${VALID_HEX}  T3-Infinity.apk\n${OTHER_HEX}  T3-Infinity.apk\n`), null);
  assert.equal(parseSha256Sum(""), null);
  assert.equal(parseSha256Sum(null), null);
});

test("verifySha256Hex matches case-insensitively and rejects invalid or mismatched digests", () => {
  assert.equal(verifySha256Hex(VALID_HEX, VALID_HEX_UPPER), true);
  assert.equal(verifySha256Hex(` ${VALID_HEX} `, VALID_HEX), true);
  assert.equal(verifySha256Hex(VALID_HEX, OTHER_HEX), false);
  assert.equal(verifySha256Hex(VALID_HEX, "abc"), false);
  assert.equal(verifySha256Hex(null, VALID_HEX), false);
});

test("F5: shouldAutoCheck throttles both successful and failed checks and handles clock skew", () => {
  const t0 = 1_000_000;
  assert.equal(shouldAutoCheck(null, t0), true);
  assert.equal(shouldAutoCheck(t0, t0 + AUTO_CHECK_INTERVAL_MS - 1), false);
  assert.equal(shouldAutoCheck(t0, t0 + AUTO_CHECK_INTERVAL_MS), true);
  assert.equal(shouldAutoCheck(t0 + 5000, t0), true);

  // Failed-check backoff throttle.
  assert.equal(shouldAutoCheck(null, t0 + FAILED_CHECK_RETRY_INTERVAL_MS - 1, AUTO_CHECK_INTERVAL_MS, t0), false);
  assert.equal(shouldAutoCheck(null, t0 + FAILED_CHECK_RETRY_INTERVAL_MS, AUTO_CHECK_INTERVAL_MS, t0), true);
});

test("F5: persistence parsers validate stored candidate and verified APK metadata", () => {
  const validCandidate = {
    versionCode: 120,
    tagName: "android-build-120",
    title: "T3 Infinity 120",
    publishedAt: "2026-12-29T10:00:00Z",
    apkUrl: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-120/${APK_ASSET_NAME}`,
    apkSizeBytes: 52_428_800,
    sha256Url: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-120/${SHA256_ASSET_NAME}`,
    sigUrl: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-120/${SIG_ASSET_NAME}`,
    releaseUrl: "https://github.com/ThomasMcFarlane/t3-infinity/releases/tag/android-build-120",
  };
  assert.deepEqual(parsePersistedCandidate(JSON.stringify(validCandidate)), validCandidate);
  assert.equal(
    parsePersistedCandidate(JSON.stringify({ ...validCandidate, versionCode: MAX_ANDROID_VERSION_CODE + 1 })),
    null,
  );
  assert.equal(
    parsePersistedCandidate(JSON.stringify({ ...validCandidate, apkUrl: "https://evil.example/a.apk" })),
    null,
  );
  assert.equal(
    parsePersistedCandidate(JSON.stringify({ ...validCandidate, sigUrl: "https://evil.example/a.sig" })),
    null,
  );
  assert.equal(parsePersistedCandidate("not-json"), null);

  assert.deepEqual(
    parsePersistedVerifiedApk(JSON.stringify({ path: "/cache/updates/T3-Infinity-120.apk", versionCode: 120 })),
    { path: "/cache/updates/T3-Infinity-120.apk", versionCode: 120 },
  );
  assert.equal(parsePersistedVerifiedApk(JSON.stringify({ path: "", versionCode: 120 })), null);
  assert.equal(parsePersistedVerifiedApk(JSON.stringify({ path: "/a.apk", versionCode: 0 })), null);
});

test("F7: shouldRetryDownload distinguishes check failures from download failures", () => {
  assert.equal(shouldRetryDownload("ERR_CHECK_FAILED", true), false);
  assert.equal(shouldRetryDownload("ERR_CHECK_FAILED", false), false);
  assert.equal(shouldRetryDownload("ERR_VERSION_UNKNOWN", true), false);
  assert.equal(shouldRetryDownload("ERR_DOWNLOAD_FAILED", false), false);
  assert.equal(shouldRetryDownload("ERR_DOWNLOAD_FAILED", true), true);
  assert.equal(shouldRetryDownload("ERR_CHECKSUM_MISMATCH", true), true);
  assert.equal(shouldRetryDownload("ERR_DOWNLOAD_TIMEOUT", true), true);
  assert.equal(shouldRetryDownload("ERR_INSUFFICIENT_SPACE", true), true);
});

test("isBannerDismissed dismisses only up to the dismissed versionCode", () => {
  assert.equal(isBannerDismissed(null, 10), false);
  assert.equal(isBannerDismissed(10, 10), true);
  assert.equal(isBannerDismissed(10, 9), true);
  assert.equal(isBannerDismissed(10, 11), false);
});

test("F6: formatting and progress helpers localise build label in en-GB and th", () => {
  assert.equal(computeProgressPercent(50, 100), 50);
  assert.equal(computeProgressPercent(150, 100), 100);
  assert.equal(computeProgressPercent(10, -1), null);
  assert.equal(formatVersionLabel("0.1.19", 252), "0.1.19 (build 252)");
  assert.equal(formatVersionLabel("0.1.19", 252, "en-GB"), "0.1.19 (build 252)");
  assert.equal(formatVersionLabel("0.1.19", 252, "th"), "0.1.19 (บิลด์ 252)");
  assert.equal(formatVersionLabel("0.1.19", null, "th"), "0.1.19");
  assert.ok(formatBytes(52_428_800, "en-GB").includes("MB"));
  assert.ok(formatBytes(52_428_800, "th").includes("MB"));
  assert.equal(formatBytes(null, "en-GB"), "");
});

test("F6: getSelfUpdateErrorMessage maps error codes to localised en-GB and th strings", () => {
  const codes = [
    "ERR_CHECK_FAILED",
    "ERR_DOWNLOAD_FAILED",
    "ERR_INSTALL_FAILED",
    "ERR_CHECKSUM_MISMATCH",
    "ERR_SIGNATURE_MISSING",
    "ERR_SIGNATURE_FETCH_FAILED",
    "ERR_SIGNATURE_INVALID",
    "ERR_SIGNATURE_KEY_UNCONFIGURED",
    "ERR_UNTRUSTED_URL",
    "ERR_INVALID_CHECKSUM",
    "ERR_INVALID_APK",
    "ERR_PACKAGE_MISMATCH",
    "ERR_VERSION_MISMATCH",
    "ERR_DOWNGRADE_BLOCKED",
    "ERR_VERSION_UNKNOWN",
    "ERR_INSUFFICIENT_SPACE",
    "ERR_FILE_TOO_LARGE",
    "ERR_DOWNLOAD_TIMEOUT",
    "ERR_DOWNLOAD_CANCELLED",
    "ERR_DOWNLOAD_BUSY",
    "ERR_FILE_MISSING",
  ];
  for (const code of codes) {
    const en = getSelfUpdateErrorMessage(code, "en-GB");
    const th = getSelfUpdateErrorMessage(code, "th");
    assert.ok(en.length > 0, `Missing en-GB message for ${code}`);
    assert.ok(th.length > 0, `Missing th message for ${code}`);
    assert.notEqual(th, en, `Thai message should differ from English for ${code}`);
  }
  assert.doesNotMatch(getSelfUpdateErrorMessage("ERR_SIGNATURE_FETCH_FAILED", "en-GB"), /deleted/i);
  assert.doesNotMatch(getSelfUpdateErrorMessage("ERR_SIGNATURE_FETCH_FAILED", "th"), /ลบ/);
  assert.equal(getSelfUpdateErrorMessage("ERR_UNKNOWN_XYZ", "th"), getSelfUpdateStrings("th").errorGeneric);
});

test("fetchLatestUpdate and fetchExpectedSha256 enforce headers, versionCode, and pinned URLs", async () => {
  let seenHeaders = null;
  let seenRedirect = null;
  const candidate = await fetchLatestUpdate({
    installedVersionCode: 10,
    fetchImpl: async (_url, init) => {
      seenHeaders = init?.headers;
      return new Response(JSON.stringify([makeRelease({ versionCode: 12 })]), { status: 200 });
    },
  });
  assert.equal(candidate?.versionCode, 12);
  assert.equal(seenHeaders?.Accept, "application/vnd.github+json");

  await assert.rejects(
    () => fetchLatestUpdate({ installedVersionCode: 0, fetchImpl: async () => new Response("[]") }),
    /unknown or invalid/,
  );

  const hash = await fetchExpectedSha256({
    sha256Url: candidate.sha256Url,
    fetchImpl: async (_url, init) => {
      seenRedirect = init?.redirect;
      return new Response(`${VALID_HEX}  ${APK_ASSET_NAME}\n`, { status: 200 });
    },
  });
  assert.equal(hash, VALID_HEX);
  assert.equal(seenRedirect, "error");

  await assert.rejects(
    () => fetchExpectedSha256({ sha256Url: "https://evil.example/a.sha256" }),
    /not a pinned HTTPS GitHub release download URL/,
  );
  await assert.rejects(
    () => fetchExpectedSha256({ sha256Url: "https://objects.githubusercontent.com/a.sha256" }),
    /not a pinned HTTPS GitHub release download URL/,
  );
});

test("en-GB and th localization dictionaries are complete and non-empty", () => {
  assert.equal(resolveSelfUpdateLocale("th"), "th");
  assert.equal(resolveSelfUpdateLocale("th-TH"), "th");
  assert.equal(resolveSelfUpdateLocale("en-GB"), "en-GB");
  assert.equal(resolveSelfUpdateLocale(undefined), "en-GB");

  const en = getSelfUpdateStrings("en-GB");
  const th = getSelfUpdateStrings("th");
  assert.deepEqual(Object.keys(th).sort(), Object.keys(en).sort());

  for (const key of Object.keys(en)) {
    const enVal = en[key];
    const thVal = th[key];
    if (typeof enVal === "function") {
      assert.equal(typeof thVal, "function", `${key} should be a function in th`);
      const sampleEn = key === "downloadingLabel" ? enVal(42) : key === "updateAvailableSubtitle" ? enVal(42, "50 MB") : enVal("android-build-42");
      const sampleTh = key === "downloadingLabel" ? thVal(42) : key === "updateAvailableSubtitle" ? thVal(42, "50 MB") : thVal("android-build-42");
      assert.ok(sampleEn.length > 0, `${key} en-GB output must be non-empty`);
      assert.ok(sampleTh.length > 0, `${key} th output must be non-empty`);
    } else {
      assert.ok(typeof enVal === "string" && enVal.trim().length > 0, `${key} en-GB must be non-empty`);
      assert.ok(typeof thVal === "string" && thVal.trim().length > 0, `${key} th must be non-empty`);
    }
  }
});

test("F2/F3/F4/F8/F9: Kotlin native module enforces checksum redirect validation, APK identity checks, limits, cancellation, and atomic temp file hashing", () => {
  const ktPath =
    "mobile/overlay/apps/mobile/modules/t3-self-update/android/src/main/java/expo/modules/t3selfupdate/T3SelfUpdateModule.kt";
  const kt = readFileSync(ktPath, "utf8");

  // F2: Checksum fetched in Kotlin via openTrustedConnection with 64 KiB cap.
  assert.match(kt, /AsyncFunction\("fetchExpectedSha256"\)/);
  assert.match(kt, /MAX_CHECKSUM_BYTES = 64 \* 1024/);
  assert.match(kt, /instanceFollowRedirects = false/);

  // F3: PackageManager.getPackageArchiveInfo with Android 13+ PackageInfoFlags + identity/downgrade checks.
  assert.match(kt, /getPackageArchiveInfo/);
  assert.match(kt, /PackageInfoFlags\.of\(0\)/);
  assert.match(kt, /archiveInfo\.packageName != context\.packageName/);
  assert.match(kt, /ERR_PACKAGE_MISMATCH/);
  assert.match(kt, /ERR_VERSION_MISMATCH/);
  assert.match(kt, /ERR_DOWNGRADE_BLOCKED/);

  // F4/S3: Size cap, disk margin, stall timeout + overall ceiling, cooperative cancel.
  assert.match(kt, /HARD_MAX_APK_BYTES = 512L \* 1024L \* 1024L/);
  assert.match(kt, /MIN_INSTALL_MARGIN_BYTES = 350L \* 1024L \* 1024L/);
  assert.match(kt, /DOWNLOAD_STALL_TIMEOUT_MS = 90_000L/);
  assert.match(kt, /DOWNLOAD_MAX_DURATION_MS = 60L \* 60L \* 1000L/);
  assert.match(kt, /ensureNotStalled\(lastProgressMs, overallDeadlineMs\)/);
  assert.match(kt, /Function\("cancelDownload"\)/);
  assert.match(kt, /activeConnection\.getAndSet\(null\)\?\.disconnect\(\)/);

  // F8: Pinned initial download URL.
  assert.match(kt, /PINNED_RELEASE_DOWNLOAD_PREFIX = "\/ThomasMcFarlane\/t3-infinity\/releases\/download\/"/);
  assert.match(kt, /isPinnedReleaseDownloadUrl/);

  // F9: Unique temp file, sync + close before hashing on disk, delete target on failure.
  assert.match(kt, /File\.createTempFile\("T3-Infinity-\$versionCode-", "\.part", dir\)/);
  assert.match(kt, /output\.fd\.sync\(\)/);
  assert.match(kt, /sha256File\(uniquePart, overallDeadlineMs\)/);
  assert.match(kt, /if \(touchedTarget\) \{\s*targetFile\?\.delete\(\)/);

  // F1/S2: Detached Ed25519 verification via Tink (Android 10-15) with 4 KiB cap, pinned public key, and distinct fetch error.
  assert.match(kt, /import com\.google\.crypto\.tink\.subtle\.Ed25519Verify/);
  assert.match(kt, /AsyncFunction\("fetchExpectedSignature"\)/);
  assert.match(kt, /MAX_SIGNATURE_BYTES = 4 \* 1024/);
  assert.match(kt, /ERR_SIGNATURE_KEY_UNCONFIGURED/);
  assert.match(kt, /ERR_SIGNATURE_FETCH_FAILED/);
  assert.match(kt, /ERR_SIGNATURE_INVALID/);
  assert.match(kt, /verifyEd25519Signature\(signatureBytes, actualBytes\)/);
  assert.match(
    kt,
    /PINNED_UPDATE_ED25519_PUBLIC_KEY_HEX =\s*"4ff672942b6d73fe400a66e79cbc9b4ca0ee9235942f43c9ddb1afcee46ba416"/,
  );
  assert.match(kt, /publicKeyHex == UNCONFIGURED_ED25519_PUBLIC_KEY_HEX/);

  const gradle = readFileSync(
    "mobile/overlay/apps/mobile/modules/t3-self-update/android/build.gradle",
    "utf8",
  );
  assert.match(gradle, /com\.google\.crypto\.tink:tink-android:/);

  // B1: CI workflow fails closed without signing key, sets umask 077, and verifies signature against the exact pinned public key.
  const workflow = readFileSync(".github/workflows/android-apk.yml", "utf8");
  assert.match(workflow, /T3INFINITY_ANDROID_UPDATE_ED25519_PRIVATE_KEY_BASE64/);
  assert.match(workflow, /secrets\.T3INFINITY_ANDROID_UPDATE_ED25519_PRIVATE_KEY_BASE64/);
  assert.doesNotMatch(workflow, /(?<!T3INFINITY_)ANDROID_UPDATE_ED25519_PRIVATE_KEY_BASE64/);
  assert.match(workflow, /umask 077/);
  assert.match(workflow, /refusing to publish an unsigned Android release/);
  assert.match(workflow, /openssl dgst -sha256 -binary T3-Infinity\.apk/);
  assert.match(workflow, /openssl pkeyutl -sign -rawin/);
  assert.match(workflow, /openssl pkeyutl -verify -rawin -pubin -keyform DER/);
  assert.match(workflow, /302a300506032b6570032100/);
  assert.match(workflow, /T3-Infinity\.apk\.sig/);

  const ktPubKey = kt.match(/PINNED_UPDATE_ED25519_PUBLIC_KEY_HEX =\s*"([0-9a-f]{64})"/)?.[1];
  const ciPubKey = workflow.match(/PINNED_UPDATE_ED25519_PUBLIC_KEY_HEX:\s*"([0-9a-f]{64})"/)?.[1];
  assert.ok(ktPubKey, "Kotlin pinned Ed25519 public key must be present");
  assert.ok(ciPubKey, "CI pinned Ed25519 public key must be present");
  assert.equal(ciPubKey, ktPubKey, "CI and Kotlin pinned Ed25519 public keys must match exactly");

  // Ensure JS wrapper uses native fetchExpectedSha256 and fetchExpectedSignature and never falls back to 0.
  const ts = readFileSync("mobile/overlay/apps/mobile/src/features/infinity/selfUpdate.ts", "utf8");
  assert.match(ts, /nativeModule\.fetchExpectedSha256\(candidate\.sha256Url\)/);
  assert.match(ts, /nativeModule\.fetchExpectedSignature\(candidate\.sigUrl\)/);
  assert.doesNotMatch(ts, /installedVersionCode \?\? 0/);
});

test("native Android self-update module manifest and FileProvider are properly scoped", () => {
  const base = "mobile/overlay/apps/mobile/modules/t3-self-update/android/src/main/";
  const manifest = readFileSync(`${base}AndroidManifest.xml`, "utf8");
  assert.match(manifest, /android\.permission\.REQUEST_INSTALL_PACKAGES/);
  assert.match(manifest, /android:name="\.T3SelfUpdateFileProvider"/);
  assert.match(manifest, /android:authorities="\$\{applicationId\}\.t3selfupdate\.fileprovider"/);
  assert.match(manifest, /android:exported="false"/);
  assert.match(manifest, /android:grantUriPermissions="true"/);

  const paths = readFileSync(`${base}res/xml/t3_self_update_file_paths.xml`, "utf8");
  assert.match(paths, /<cache-path name="apk_updates" path="updates\/" \/>/);
});

test("B1: inspectLatestReleases reports unsigned_release when newer build lacks .apk.sig", async () => {
  const unsignedOnly = [
    makeRelease({ versionCode: 100 }),
    makeRelease({
      versionCode: 110,
      assets: [
        {
          name: APK_ASSET_NAME,
          browser_download_url: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-110/${APK_ASSET_NAME}`,
        },
        {
          name: SHA256_ASSET_NAME,
          browser_download_url: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-110/${SHA256_ASSET_NAME}`,
        },
      ],
    }),
  ];

  const inspected = inspectLatestReleases(unsignedOnly, 100);
  assert.equal(inspected.candidate, null);
  assert.deepEqual(inspected.unsignedRelease, { versionCode: 110, tagName: "android-build-110" });

  const status = await fetchLatestReleaseStatus({
    installedVersionCode: 100,
    fetchImpl: async () => new Response(JSON.stringify(unsignedOnly), { status: 200 }),
  });
  assert.equal(status.candidate, null);
  assert.deepEqual(status.unsignedRelease, { versionCode: 110, tagName: "android-build-110" });

  assert.equal(
    getSelfUpdateStrings("en-GB").unsignedReleaseLabel,
    "A newer build exists, but its update signature is missing.",
  );
  assert.ok(getSelfUpdateStrings("th").unsignedReleaseLabel.length > 0);
});

test("S4: shouldShowUpdateBanner keeps banner visible on failed check errors", () => {
  const candidate = {
    versionCode: 120,
    tagName: "android-build-120",
    title: "T3 Infinity 120",
    publishedAt: null,
    apkUrl: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-120/${APK_ASSET_NAME}`,
    apkSizeBytes: 50_000_000,
    sha256Url: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-120/${SHA256_ASSET_NAME}`,
    sigUrl: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-120/${SIG_ASSET_NAME}`,
    releaseUrl: null,
  };

  assert.equal(
    shouldShowUpdateBanner({
      supported: true,
      status: "error",
      errorCode: "ERR_CHECK_FAILED",
      candidate,
      installedVersionCode: 100,
      dismissedVersionCode: null,
    }),
    true,
  );
  assert.equal(
    shouldShowUpdateBanner({
      supported: true,
      status: "error",
      errorCode: "ERR_VERSION_UNKNOWN",
      candidate,
      installedVersionCode: 100,
      dismissedVersionCode: null,
    }),
    true,
  );
  assert.equal(
    shouldShowUpdateBanner({
      supported: true,
      status: "error",
      errorCode: "ERR_CHECK_FAILED",
      candidate,
      installedVersionCode: 120,
      dismissedVersionCode: null,
    }),
    false,
  );
  assert.equal(
    shouldShowUpdateBanner({
      supported: true,
      status: "error",
      errorCode: "ERR_CHECK_FAILED",
      candidate,
      installedVersionCode: 100,
      dismissedVersionCode: 120,
    }),
    false,
  );
});

test("S5: language selector uses flag dropdown options for en-GB and th", () => {
  assert.deepEqual(
    SELF_UPDATE_LANGUAGE_OPTIONS.map((o) => ({ locale: o.locale, flag: o.flag, label: o.label })),
    [
      { locale: "en-GB", flag: "🇬🇧", label: "English (UK)" },
      { locale: "th", flag: "🇹🇭", label: "ไทย" },
    ],
  );
  const section = readFileSync(
    "mobile/overlay/apps/mobile/src/features/infinity/SelfUpdateSection.tsx",
    "utf8",
  );
  assert.match(section, /SELF_UPDATE_LANGUAGE_OPTIONS/);
  assert.match(section, /<Modal/);
  assert.match(section, /accessibilityState=\{\{ expanded: languageMenuOpen \}\}/);
  assert.match(section, /accessibilityRole="menuitem"/);
  assert.match(section, /chevron\.down/);
  assert.match(section, /\bbg-card\b/);
  assert.doesNotMatch(section, /\bbg-surface\b/);
});

// Harness to import the real selfUpdate.ts with mocked Expo / React Native native modules.
const mockState = {
  storage: new Map(),
  native: null,
  fetchImpl: async () => new Response("[]", { status: 200 }),
};
globalThis.__T3_SELF_UPDATE_TEST_MOCK__ = mockState;

const MOCK_MODULES = {
  "expo-application": "export const nativeBuildVersion = '100';",
  "expo-constants": "export default { expoConfig: { version: '0.1.0' } };",
  expo: "export function requireOptionalNativeModule() { return globalThis.__T3_SELF_UPDATE_TEST_MOCK__.native; }",
  "expo-sqlite/kv-store": `export default {
    getItemSync: (k) => globalThis.__T3_SELF_UPDATE_TEST_MOCK__.storage.get(k) ?? null,
    setItemSync: (k, v) => { globalThis.__T3_SELF_UPDATE_TEST_MOCK__.storage.set(k, v); },
    removeItemSync: (k) => { globalThis.__T3_SELF_UPDATE_TEST_MOCK__.storage.delete(k); },
  };`,
  react: `export function useEffect() {}
    export function useSyncExternalStore(_sub, getSnap) { return getSnap(); }`,
  "react-native": `export const Platform = { OS: 'android' };
    export const AppState = { addEventListener: () => ({ remove() {} }) };`,
  "../../i18n/formattingLocale": "export function useFormattingLocale() { return 'en-GB'; }",
};

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (Object.hasOwn(MOCK_MODULES, specifier)) {
      return { url: `data:text/javascript,${encodeURIComponent(MOCK_MODULES[specifier])}`, shortCircuit: true };
    }
    if (specifier === "./selfUpdateLogic" && context.parentURL?.includes("/infinity/selfUpdate.ts")) {
      return nextResolve("./selfUpdateLogic.ts", context);
    }
    return nextResolve(specifier, context);
  },
});

async function loadFreshSelfUpdate(tag, nativeOverrides = {}) {
  const calls = {
    fetchExpectedSha256: 0,
    fetchExpectedSignature: 0,
    downloadAndVerifyApk: 0,
    installApk: 0,
    cancelDownload: 0,
  };
  mockState.storage = new Map();
  mockState.native = {
    getInstalledVersion: async () => ({ versionName: "0.1.0", versionCode: 100 }),
    cleanupStaleApks: async () => 0,
    fetchExpectedSha256: async () => {
      calls.fetchExpectedSha256 += 1;
      return VALID_HEX;
    },
    fetchExpectedSignature: async () => {
      calls.fetchExpectedSignature += 1;
      return "AAAA";
    },
    cancelDownload: () => {
      calls.cancelDownload += 1;
      return true;
    },
    downloadAndVerifyApk: async () => {
      calls.downloadAndVerifyApk += 1;
      return {
        path: "/cache/updates/T3-Infinity-120.apk",
        sha256: VALID_HEX,
        bytesWritten: 1024,
        versionCode: 120,
      };
    },
    canRequestPackageInstalls: () => true,
    openUnknownAppSourcesSettings: () => true,
    installApk: async () => {
      calls.installApk += 1;
      return true;
    },
    addListener: () => ({ remove() {} }),
    ...nativeOverrides,
  };

  const mod = await import(
    `../overlay/apps/mobile/src/features/infinity/selfUpdate.ts?case=${encodeURIComponent(tag)}`
  );
  return { mod, calls };
}

test("B2: cancelling during checksum/signature fetch aborts before downloadAndVerifyApk and installApk", async () => {
  let resolveSha;
  let resolveSig;
  const shaPromise = new Promise((r) => {
    resolveSha = r;
  });
  const sigPromise = new Promise((r) => {
    resolveSig = r;
  });

  const { mod, calls } = await loadFreshSelfUpdate("b2-cancel", {
    fetchExpectedSha256: async () => {
      calls.fetchExpectedSha256 += 1;
      return shaPromise;
    },
    fetchExpectedSignature: async () => {
      calls.fetchExpectedSignature += 1;
      return sigPromise;
    },
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify([makeRelease({ versionCode: 120 })]), { status: 200 });
  try {
    await mod.checkForSelfUpdate({ force: true });
    assert.equal(mod.useSelfUpdate().status, "update_available");

    const downloadPromise = mod.downloadAndInstallSelfUpdate();
    await Promise.resolve();
    assert.equal(calls.fetchExpectedSha256, 1);
    assert.equal(calls.fetchExpectedSignature, 1);

    mod.cancelSelfUpdateDownload();
    assert.equal(calls.cancelDownload, 1);

    resolveSha(VALID_HEX);
    resolveSig("AAAA");
    await downloadPromise;

    assert.equal(calls.downloadAndVerifyApk, 0, "downloadAndVerifyApk must NOT be called after cancel");
    assert.equal(calls.installApk, 0, "installApk must NOT be called after cancel");
    assert.equal(mod.useSelfUpdate().status, "update_available");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("S1: Retry after installApk fails with ERR_INSTALL_FAILED reuses verified APK without re-downloading", async () => {
  let attempt = 0;
  const { mod, calls } = await loadFreshSelfUpdate("s1-retry", {
    installApk: async () => {
      calls.installApk += 1;
      attempt += 1;
      if (attempt === 1) {
        const err = new Error("Installer failed to open");
        err.code = "ERR_INSTALL_FAILED";
        throw err;
      }
      return true;
    },
  });

  const origFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify([makeRelease({ versionCode: 120 })]), { status: 200 });
  try {
    await mod.checkForSelfUpdate({ force: true });
    await mod.downloadAndInstallSelfUpdate();

    assert.equal(calls.downloadAndVerifyApk, 1);
    assert.equal(calls.installApk, 1);
    assert.equal(mod.useSelfUpdate().status, "error");
    assert.equal(mod.useSelfUpdate().errorCode, "ERR_INSTALL_FAILED");

    // Retry should reuse the already verified APK on disk.
    await mod.downloadAndInstallSelfUpdate();
    assert.equal(calls.fetchExpectedSha256, 1, "must NOT re-fetch checksum on installer retry");
    assert.equal(calls.fetchExpectedSignature, 1, "must NOT re-fetch signature on installer retry");
    assert.equal(calls.downloadAndVerifyApk, 1, "must NOT re-download APK on installer retry");
    assert.equal(calls.installApk, 2, "must re-attempt installApk");
    assert.equal(mod.useSelfUpdate().status, "ready_to_install");
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("S4: failed background check preserves known update candidate and keeps banner visible", async () => {
  const { mod } = await loadFreshSelfUpdate("s4-bg-check");
  const origFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () =>
      new Response(JSON.stringify([makeRelease({ versionCode: 120 })]), { status: 200 });
    await mod.checkForSelfUpdate({ force: true });
    assert.equal(mod.useSelfUpdate().status, "update_available");
    assert.equal(mod.useSelfUpdate().showBanner, true);

    // Simulate lastCheckedAt older than AUTO_CHECK_INTERVAL_MS so background check runs.
    const origNow = Date.now;
    Date.now = () => origNow() + AUTO_CHECK_INTERVAL_MS + 60_000;
    try {
      globalThis.fetch = async () => {
        throw new Error("Network offline");
      };
      await mod.checkForSelfUpdate({ force: false });
      const snap = mod.useSelfUpdate();
      assert.equal(snap.candidate?.versionCode, 120);
      assert.equal(snap.showBanner, true);
      assert.equal(snap.status, "update_available");
    } finally {
      Date.now = origNow;
    }
  } finally {
    globalThis.fetch = origFetch;
  }
});

function makeAtomFeed(entries) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <title>Release notes from t3-infinity</title>
  ${entries.join("\n")}
</feed>`;
}

function makeAtomEntry(tagName, overrides = {}) {
  const href =
    overrides.href ??
    `https://github.com/ThomasMcFarlane/t3-infinity/releases/tag/${tagName}`;
  const title = overrides.title ?? `T3 Infinity for Android · ${tagName}`;
  const updated = overrides.updated ?? "2026-12-29T10:00:00Z";
  const id = overrides.id ?? `tag:github.com,2008:Repository/12345/${tagName}`;
  return `<entry>
    <id>${id}</id>
    <updated>${updated}</updated>
    <link rel="alternate" type="text/html" href="${href}"/>
    <title>${title}</title>
  </entry>`;
}

test("mo-ujzj15: ETag 304 Not Modified reuses cached release candidate to save bandwidth and skip JSON parsing", async () => {
  const expectedCandidate = selectLatestUpdate([makeRelease({ versionCode: 385 })], 377);
  const cachedReleases = {
    etag: 'W/"abc123"',
    installedVersionCode: 377,
    inspection: {
      candidate: expectedCandidate,
      unsignedRelease: null,
    },
  };

  assert.deepEqual(parsePersistedReleasesCache(JSON.stringify(cachedReleases)), cachedReleases);
  assert.equal(
    parsePersistedReleasesCache(JSON.stringify({ ...cachedReleases, etag: "" })),
    null,
  );
  assert.equal(
    parsePersistedReleasesCache(
      JSON.stringify({
        ...cachedReleases,
        inspection: {
          candidate: { ...expectedCandidate, apkUrl: "https://evil.example/a.apk" },
          unsignedRelease: null,
        },
      }),
    ),
    null,
  );
  // Reject downgraded or equal cached candidate/unsignedRelease versions.
  assert.equal(
    parsePersistedReleasesCache(
      JSON.stringify({
        ...cachedReleases,
        installedVersionCode: 385,
      }),
    ),
    null,
  );
  assert.equal(
    parsePersistedReleasesCache(
      JSON.stringify({
        ...cachedReleases,
        installedVersionCode: 390,
      }),
    ),
    null,
  );
  assert.equal(
    parsePersistedReleasesCache(
      JSON.stringify({
        ...cachedReleases,
        installedVersionCode: 390,
        inspection: {
          candidate: null,
          unsignedRelease: { versionCode: 385, tagName: "android-build-385" },
        },
      }),
    ),
    null,
  );
  // Reject cached candidate whose pinned URLs do not match its own tagName.
  assert.equal(
    parsePersistedReleasesCache(
      JSON.stringify({
        ...cachedReleases,
        inspection: {
          candidate: {
            ...expectedCandidate,
            apkUrl: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-380/${APK_ASSET_NAME}`,
          },
          unsignedRelease: null,
        },
      }),
    ),
    null,
  );
  assert.equal(
    parsePersistedReleasesCache(
      JSON.stringify({
        ...cachedReleases,
        inspection: {
          candidate: {
            ...expectedCandidate,
            sha256Url: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-380/${SHA256_ASSET_NAME}`,
          },
          unsignedRelease: null,
        },
      }),
    ),
    null,
  );
  assert.equal(
    parsePersistedReleasesCache(
      JSON.stringify({
        ...cachedReleases,
        inspection: {
          candidate: {
            ...expectedCandidate,
            sigUrl: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-380/${SIG_ASSET_NAME}`,
          },
          unsignedRelease: null,
        },
      }),
    ),
    null,
  );

  // Also reject tampered in-memory cachedReleases passed straight to fetchLatestReleaseStatus.
  let seenIfNoneMatchTampered = null;
  await fetchLatestReleaseStatus({
    installedVersionCode: 377,
    cachedReleases: {
      ...cachedReleases,
      inspection: {
        candidate: {
          ...expectedCandidate,
          sigUrl: `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-380/${SIG_ASSET_NAME}`,
        },
        unsignedRelease: null,
      },
    },
    fetchImpl: async (_url, init) => {
      seenIfNoneMatchTampered = init?.headers?.["If-None-Match"] ?? null;
      return new Response(JSON.stringify([makeRelease({ versionCode: 385 })]), { status: 200 });
    },
  });
  assert.equal(seenIfNoneMatchTampered, null);

  let seenIfNoneMatch = null;
  const result = await fetchLatestReleaseStatus({
    installedVersionCode: 377,
    cachedReleases,
    fetchImpl: async (url, init) => {
      assert.equal(String(url), GITHUB_RELEASES_URL);
      seenIfNoneMatch = init?.headers?.["If-None-Match"];
      return new Response(null, {
        status: 304,
        headers: { etag: 'W/"abc123"' },
      });
    },
  });

  assert.equal(seenIfNoneMatch, 'W/"abc123"');
  assert.equal(result.source, "api_cache");
  assert.equal(result.notModified, true);
  assert.equal(result.etag, 'W/"abc123"');
  assert.deepEqual(result.candidate, expectedCandidate);
  assert.equal(result.unsignedRelease, null);
});

test("mo-ujzj15: selfUpdate persists ETag and reuses cached candidate on 304 Not Modified", async () => {
  const { mod } = await loadFreshSelfUpdate("mo-ujzj15-etag-cache");
  const origFetch = globalThis.fetch;
  let calls = 0;
  let seenIfNoneMatch = null;
  try {
    globalThis.fetch = async (_url, init) => {
      calls += 1;
      seenIfNoneMatch = init?.headers?.["If-None-Match"] ?? null;
      if (calls === 1) {
        return new Response(JSON.stringify([makeRelease({ versionCode: 125 })]), {
          status: 200,
          headers: { etag: 'W/"etag-v1"' },
        });
      }
      return new Response(null, {
        status: 304,
        headers: { etag: 'W/"etag-v1"' },
      });
    };

    await mod.checkForSelfUpdate({ force: true });
    assert.equal(mod.useSelfUpdate().status, "update_available");
    assert.equal(mod.useSelfUpdate().candidate?.versionCode, 125);
    assert.equal(seenIfNoneMatch, null);

    await mod.checkForSelfUpdate({ force: true });
    assert.equal(seenIfNoneMatch, 'W/"etag-v1"');
    assert.equal(mod.useSelfUpdate().status, "update_available");
    assert.equal(mod.useSelfUpdate().candidate?.versionCode, 125);
    assert.equal(mod.useSelfUpdate().errorCode, null);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test("mo-ujzj15: API 403/429 rate limit falls back to releases.atom and verifies signed candidate", async () => {
  for (const rateLimitStatus of [403, 429]) {
    const requested = [];
    const result = await fetchLatestReleaseStatus({
      installedVersionCode: 377,
      fetchImpl: async (url, init) => {
        const u = String(url);
        requested.push({ url: u, method: init?.method ?? "GET" });
        if (u === GITHUB_RELEASES_URL) {
          return new Response("API rate limit exceeded", {
            status: rateLimitStatus,
            headers: {
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": "1767000000",
            },
          });
        }
        if (u === GITHUB_RELEASES_ATOM_URL) {
          return new Response(
            makeAtomFeed([
              makeAtomEntry("v1.0.0"),
              makeAtomEntry("android-build-370"),
              makeAtomEntry("android-build-385"),
              makeAtomEntry("android-build-380"),
            ]),
            { status: 200 },
          );
        }
        if (u.endsWith("/android-build-385/T3-Infinity.apk.sha256") && init?.method === "HEAD") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://objects.githubusercontent.com/sha256-385" },
          });
        }
        if (u.endsWith("/android-build-385/T3-Infinity.apk.sig") && init?.method === "HEAD") {
          return new Response(null, {
            status: 302,
            headers: { location: "https://release-assets.githubusercontent.com/sig-385" },
          });
        }
        throw new Error(`Unexpected fetch: ${init?.method} ${u}`);
      },
    });

    assert.equal(result.source, "atom");
    assert.equal(result.notModified, false);
    assert.equal(result.unsignedRelease, null);
    assert.ok(result.candidate);
    assert.equal(result.candidate.versionCode, 385);
    assert.equal(result.candidate.tagName, "android-build-385");
    assert.equal(
      result.candidate.apkUrl,
      `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-385/${APK_ASSET_NAME}`,
    );
    assert.equal(
      result.candidate.sha256Url,
      `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-385/${SHA256_ASSET_NAME}`,
    );
    assert.equal(
      result.candidate.sigUrl,
      `https://github.com${PINNED_RELEASE_DOWNLOAD_PREFIX}android-build-385/${SIG_ASSET_NAME}`,
    );
    assert.ok(requested.some((r) => r.url === GITHUB_RELEASES_ATOM_URL));
  }
});

test("mo-ujzj15: Atom fallback fails closed to unsigned_release when .apk.sig returns 404", async () => {
  const result = await fetchLatestReleaseStatus({
    installedVersionCode: 377,
    fetchImpl: async (url, init) => {
      const u = String(url);
      if (u === GITHUB_RELEASES_URL) {
        return new Response("rate limited", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
      }
      if (u === GITHUB_RELEASES_ATOM_URL) {
        return new Response(makeAtomFeed([makeAtomEntry("android-build-386")]), { status: 200 });
      }
      if (u.endsWith("/android-build-386/T3-Infinity.apk.sha256") && init?.method === "HEAD") {
        return new Response(null, { status: 200 });
      }
      if (u.endsWith("/android-build-386/T3-Infinity.apk.sig") && init?.method === "HEAD") {
        return new Response(null, { status: 404 });
      }
      throw new Error(`Unexpected fetch: ${init?.method} ${u}`);
    },
  });

  assert.equal(result.source, "atom");
  assert.equal(result.candidate, null);
  assert.deepEqual(result.unsignedRelease, {
    versionCode: 386,
    tagName: "android-build-386",
  });
});

test("mo-ujzj15: parseReleasesAtom rejects malformed and untrusted URLs", () => {
  const xml = makeAtomFeed([
    makeAtomEntry("android-build-500", {
      href: "https://evil.example/ThomasMcFarlane/t3-infinity/releases/tag/android-build-500",
    }),
    makeAtomEntry("android-build-501", {
      href: "https://github.com/OtherOwner/t3-infinity/releases/tag/android-build-501",
    }),
    makeAtomEntry("android-build-502", {
      href: "http://github.com/ThomasMcFarlane/t3-infinity/releases/tag/android-build-502",
    }),
    makeAtomEntry("android-build-503", {
      href: "https://github.com/ThomasMcFarlane/t3-infinity/releases/tag/android-build-503/extra",
    }),
    makeAtomEntry("android-build-504", {
      href: "https://github.com/ThomasMcFarlane/t3-infinity/releases/tag/android-build-504",
    }),
  ]);

  const parsed = parseReleasesAtom(xml);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0]?.versionCode, 504);
  assert.equal(isPinnedReleaseDownloadUrl(parsed[0]?.apkUrl), true);
  assert.equal(isPinnedReleaseDownloadUrl(parsed[0]?.sha256Url), true);
  assert.equal(isPinnedReleaseDownloadUrl(parsed[0]?.sigUrl), true);
});

test("mo-ujzj15: structured error detail is surfaced and formatted in en-GB and th when primary and fallback both fail", async () => {
  const resetEpoch = "1767000000";
  const expectedResetIso = parseRateLimitResetHeader(resetEpoch);
  assert.ok(expectedResetIso);
  assert.equal(parseRateLimitResetHeader("not-a-number"), null);

  let caught = null;
  try {
    await fetchLatestReleaseStatus({
      installedVersionCode: 377,
      fetchImpl: async (url) => {
        const u = String(url);
        if (u === GITHUB_RELEASES_URL) {
          return new Response("API rate limit exceeded", {
            status: 403,
            headers: {
              "x-ratelimit-remaining": "0",
              "x-ratelimit-reset": resetEpoch,
            },
          });
        }
        if (u === GITHUB_RELEASES_ATOM_URL) {
          return new Response("Service Unavailable", { status: 503 });
        }
        throw new Error(`Unexpected fetch: ${u}`);
      },
    });
  } catch (error) {
    caught = error;
  }

  assert.ok(caught instanceof ReleaseCheckError);
  assert.equal(caught.detail.source, "api");
  assert.equal(caught.detail.reasonCode, "rate_limited");
  assert.equal(caught.detail.httpStatus, 403);
  assert.equal(caught.detail.fallbackStatus, 503);
  assert.equal(caught.detail.rateLimitResetAt, expectedResetIso);
  assert.match(caught.detail.message, /403/);
  assert.match(caught.detail.message, /503/);

  const enFormatted = formatSelfUpdateErrorDetail(caught.detail, "en-GB");
  const thFormatted = formatSelfUpdateErrorDetail(caught.detail, "th");
  assert.ok(enFormatted);
  assert.ok(thFormatted);
  assert.match(enFormatted, /Source: GitHub API/);
  assert.match(enFormatted, /HTTP 403/);
  assert.match(enFormatted, /GitHub API rate limit reached/);
  assert.match(enFormatted, /Fallback Atom feed failed \(HTTP 503\)/);
  assert.match(enFormatted, /Reset:/);
  assert.match(thFormatted, /แหล่งข้อมูล: GitHub API/);
  assert.match(thFormatted, /HTTP 403/);
  assert.match(thFormatted, /เกินขีดจำกัดคำขอของ GitHub API/);
  assert.match(thFormatted, /Atom feed สำรองล้มเหลว \(HTTP 503\)/);
  assert.match(thFormatted, /รีเซ็ตโควต้า:/);
  assert.equal(thFormatted.match(/HTTP 403/g)?.length, 1, "HTTP 403 must not be duplicated");
  assert.doesNotMatch(thFormatted, /rate limit reached/i);
  assert.doesNotMatch(thFormatted, /Fallback Atom feed failed/i);
  assert.doesNotMatch(thFormatted, /Release feed failed/i);
  assert.notEqual(thFormatted, enFormatted);
});

test("mo-ujzj15: Atom fallback HEAD check rejects 503, untrusted redirect Location, and 3xx without Location", async () => {
  const cases = [
    {
      name: ".apk.sig returns 503",
      sigResponse: () => new Response("Service Unavailable", { status: 503 }),
      expectedPattern: /HTTP 503/,
    },
    {
      name: ".apk.sig redirects to untrusted host",
      sigResponse: () =>
        new Response(null, {
          status: 302,
          headers: { location: "https://evil.example/T3-Infinity.apk.sig" },
        }),
      expectedPattern: /Untrusted redirect target/,
    },
    {
      name: ".apk.sig returns 302 without Location header",
      sigResponse: () => new Response(null, { status: 302 }),
      expectedPattern: /Missing redirect Location header/,
    },
  ];

  for (const tc of cases) {
    await assert.rejects(
      () =>
        fetchLatestReleaseStatus({
          installedVersionCode: 377,
          fetchImpl: async (url, init) => {
            const u = String(url);
            if (u === GITHUB_RELEASES_URL) {
              return new Response("rate limited", {
                status: 403,
                headers: { "x-ratelimit-remaining": "0" },
              });
            }
            if (u === GITHUB_RELEASES_ATOM_URL) {
              return new Response(makeAtomFeed([makeAtomEntry("android-build-386")]), { status: 200 });
            }
            if (u.endsWith("/android-build-386/T3-Infinity.apk.sha256") && init?.method === "HEAD") {
              return new Response(null, { status: 200 });
            }
            if (u.endsWith("/android-build-386/T3-Infinity.apk.sig") && init?.method === "HEAD") {
              return tc.sigResponse();
            }
            throw new Error(`Unexpected fetch: ${init?.method} ${u}`);
          },
        }),
      tc.expectedPattern,
      tc.name,
    );
  }
});
