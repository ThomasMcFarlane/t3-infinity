import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  APK_ASSET_NAME,
  AUTO_CHECK_INTERVAL_MS,
  SHA256_ASSET_NAME,
  compareVersionCodes,
  computeProgressPercent,
  fetchExpectedSha256,
  fetchLatestUpdate,
  formatBytes,
  formatVersionLabel,
  getSelfUpdateStrings,
  isBannerDismissed,
  isTrustedReleaseUrl,
  parseBuildVersionCode,
  parseSha256Sum,
  resolveSelfUpdateLocale,
  selectLatestUpdate,
  shouldAutoCheck,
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
        browser_download_url: `https://objects.githubusercontent.com/releases/${tagName}/${SHA256_ASSET_NAME}`,
        size: 82,
      },
    ],
    ...overrides,
  };
}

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

test("parseBuildVersionCode parses strict android-build-<N> tags only", () => {
  assert.equal(parseBuildVersionCode("android-build-1"), 1);
  assert.equal(parseBuildVersionCode("android-build-252"), 252);
  assert.equal(parseBuildVersionCode(" android-build-99 "), 99);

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

test("selectLatestUpdate picks highest valid non-draft release with both trusted assets", () => {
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

test("shouldAutoCheck throttles checks and handles clock skew", () => {
  const t0 = 1_000_000;
  assert.equal(shouldAutoCheck(null, t0), true);
  assert.equal(shouldAutoCheck(t0, t0 + AUTO_CHECK_INTERVAL_MS - 1), false);
  assert.equal(shouldAutoCheck(t0, t0 + AUTO_CHECK_INTERVAL_MS), true);
  assert.equal(shouldAutoCheck(t0 + 5000, t0), true);
});

test("isBannerDismissed dismisses only up to the dismissed versionCode", () => {
  assert.equal(isBannerDismissed(null, 10), false);
  assert.equal(isBannerDismissed(10, 10), true);
  assert.equal(isBannerDismissed(10, 9), true);
  assert.equal(isBannerDismissed(10, 11), false);
});

test("formatting and progress helpers behave safely", () => {
  assert.equal(computeProgressPercent(50, 100), 50);
  assert.equal(computeProgressPercent(150, 100), 100);
  assert.equal(computeProgressPercent(10, -1), null);
  assert.equal(formatVersionLabel("0.1.19", 252), "0.1.19 (build 252)");
  assert.equal(formatVersionLabel("0.1.19", null), "0.1.19");
  assert.ok(formatBytes(52_428_800, "en-GB").includes("MB"));
  assert.ok(formatBytes(52_428_800, "th").includes("MB"));
  assert.equal(formatBytes(null, "en-GB"), "");
});

test("fetchLatestUpdate and fetchExpectedSha256 enforce headers and trusted URLs", async () => {
  let seenHeaders = null;
  const candidate = await fetchLatestUpdate({
    installedVersionCode: 10,
    fetchImpl: async (_url, init) => {
      seenHeaders = init?.headers;
      return new Response(JSON.stringify([makeRelease({ versionCode: 12 })]), { status: 200 });
    },
  });
  assert.equal(candidate?.versionCode, 12);
  assert.equal(seenHeaders?.Accept, "application/vnd.github+json");

  const hash = await fetchExpectedSha256({
    sha256Url: candidate.sha256Url,
    fetchImpl: async () => new Response(`${VALID_HEX}  ${APK_ASSET_NAME}\n`, { status: 200 }),
  });
  assert.equal(hash, VALID_HEX);

  await assert.rejects(
    () => fetchExpectedSha256({ sha256Url: "https://evil.example/a.sha256" }),
    /not an allowed HTTPS GitHub release host/,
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
