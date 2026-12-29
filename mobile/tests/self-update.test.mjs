import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  APK_ASSET_NAME,
  AUTO_CHECK_INTERVAL_MS,
  FAILED_CHECK_RETRY_INTERVAL_MS,
  GITHUB_RELEASES_URL,
  MAX_ANDROID_VERSION_CODE,
  PINNED_RELEASE_DOWNLOAD_PREFIX,
  SHA256_ASSET_NAME,
  SIG_ASSET_NAME,
  compareVersionCodes,
  computeProgressPercent,
  fetchExpectedSha256,
  fetchLatestUpdate,
  formatBytes,
  formatVersionLabel,
  getSelfUpdateErrorMessage,
  getSelfUpdateStrings,
  isBannerDismissed,
  isPinnedReleaseDownloadUrl,
  isTrustedReleaseUrl,
  parseBuildVersionCode,
  parsePersistedCandidate,
  parsePersistedVerifiedApk,
  parseSha256Sum,
  resolveSelfUpdateLocale,
  selectLatestUpdate,
  shouldAutoCheck,
  shouldRetryDownload,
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

test("F10: GitHub releases query requests per_page=100", () => {
  const parsed = new URL(GITHUB_RELEASES_URL);
  assert.equal(parsed.searchParams.get("per_page"), "100");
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

  // F4: Size cap, disk margin, overall deadline, cooperative cancel.
  assert.match(kt, /HARD_MAX_APK_BYTES = 512L \* 1024L \* 1024L/);
  assert.match(kt, /MIN_INSTALL_MARGIN_BYTES = 350L \* 1024L \* 1024L/);
  assert.match(kt, /DOWNLOAD_DEADLINE_MS/);
  assert.match(kt, /Function\("cancelDownload"\)/);
  assert.match(kt, /activeConnection\.getAndSet\(null\)\?\.disconnect\(\)/);

  // F8: Pinned initial download URL.
  assert.match(kt, /PINNED_RELEASE_DOWNLOAD_PREFIX = "\/ThomasMcFarlane\/t3-infinity\/releases\/download\/"/);
  assert.match(kt, /isPinnedReleaseDownloadUrl/);

  // F9: Unique temp file, sync + close before hashing on disk, delete target on failure.
  assert.match(kt, /File\.createTempFile\("T3-Infinity-\$versionCode-", "\.part", dir\)/);
  assert.match(kt, /output\.fd\.sync\(\)/);
  assert.match(kt, /sha256File\(uniquePart, deadlineMs\)/);
  assert.match(kt, /if \(touchedTarget\) \{\s*targetFile\?\.delete\(\)/);

  // F1: Detached Ed25519 verification via Tink (Android 10-15) with 4 KiB cap, pinned public key, and fail-closed unconfigured key check.
  assert.match(kt, /import com\.google\.crypto\.tink\.subtle\.Ed25519Verify/);
  assert.match(kt, /AsyncFunction\("fetchExpectedSignature"\)/);
  assert.match(kt, /MAX_SIGNATURE_BYTES = 4 \* 1024/);
  assert.match(kt, /ERR_SIGNATURE_KEY_UNCONFIGURED/);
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

  // F1: CI workflow signs raw 32-byte SHA-256 digest when project-prefixed secret is configured.
  const workflow = readFileSync(".github/workflows/android-apk.yml", "utf8");
  assert.match(workflow, /T3INFINITY_ANDROID_UPDATE_ED25519_PRIVATE_KEY_BASE64/);
  assert.match(workflow, /secrets\.T3INFINITY_ANDROID_UPDATE_ED25519_PRIVATE_KEY_BASE64/);
  assert.doesNotMatch(workflow, /(?<!T3INFINITY_)ANDROID_UPDATE_ED25519_PRIVATE_KEY_BASE64/);
  assert.match(workflow, /openssl dgst -sha256 -binary T3-Infinity\.apk/);
  assert.match(workflow, /openssl pkeyutl -sign -rawin/);
  assert.match(workflow, /T3-Infinity\.apk\.sig/);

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
