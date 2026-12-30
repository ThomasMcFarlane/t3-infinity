import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  NOTIFICATION_CHANNELS,
  createNotificationEngine,
} from "../overlay/apps/mobile/src/features/infinity/notifications.ts";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const MODULE_DIR = join(
  REPO_ROOT,
  "mobile/overlay/apps/mobile/modules/t3-bg-notifications",
);
const SRC_DIR = join(
  MODULE_DIR,
  "android/src/main/java/expo/modules/t3bgnotifications",
);
const INFINITY_DIR = join(
  REPO_ROOT,
  "mobile/overlay/apps/mobile/src/features/infinity",
);

async function loadBgLogic() {
  // Node 24 native TS stripping requires explicit extensions; register a tiny hook
  // scoped to ./notifications -> ./notifications.ts so the mobile TS source stays idiomatic.
  const { registerHooks } = await import("node:module");
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        specifier === "./notifications" &&
        context.parentURL?.endsWith("bgNotificationsLogic.ts")
      ) {
        return nextResolve("./notifications.ts", context);
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    return await import("../overlay/apps/mobile/src/features/infinity/bgNotificationsLogic.ts");
  } finally {
    hooks.deregister();
  }
}

test("mo-kzsau5: native Expo module files and config exist", () => {
  const requiredFiles = [
    join(MODULE_DIR, "expo-module.config.json"),
    join(MODULE_DIR, "android/build.gradle"),
    join(MODULE_DIR, "android/src/main/AndroidManifest.xml"),
    join(SRC_DIR, "T3BgConfigStore.kt"),
    join(SRC_DIR, "T3BgMomentoClient.kt"),
    join(SRC_DIR, "T3BgNotificationHelper.kt"),
    join(SRC_DIR, "T3BgRestartWorker.kt"),
    join(SRC_DIR, "T3BgSyncService.kt"),
    join(SRC_DIR, "T3BgNotificationsModule.kt"),
  ];
  for (const file of requiredFiles) {
    assert.ok(existsSync(file), `Missing required native module file: ${file}`);
  }

  const config = JSON.parse(readFileSync(join(MODULE_DIR, "expo-module.config.json"), "utf8"));
  assert.deepEqual(config.platforms, ["android"]);
  assert.deepEqual(config.android.modules, [
    "expo.modules.t3bgnotifications.T3BgNotificationsModule",
  ]);
});

test("mo-kzsau5: AndroidManifest declares FGS dataSync permissions and non-exported service", () => {
  const manifest = readFileSync(
    join(MODULE_DIR, "android/src/main/AndroidManifest.xml"),
    "utf8",
  );
  assert.match(manifest, /android\.permission\.FOREGROUND_SERVICE"/);
  assert.match(manifest, /android\.permission\.FOREGROUND_SERVICE_DATA_SYNC"/);
  assert.match(manifest, /android\.permission\.POST_NOTIFICATIONS"/);
  assert.match(manifest, /android\.permission\.INTERNET"/);
  assert.match(manifest, /android:name="\.T3BgSyncService"/);
  assert.match(manifest, /android:exported="false"/);
  assert.match(manifest, /android:foregroundServiceType="dataSync"/);
});

test("mo-kzsau5: T3BgSyncService and T3BgMomentoClient handle B1-B3, M1, M4, M5, and minor polish", () => {
  const service = readFileSync(join(SRC_DIR, "T3BgSyncService.kt"), "utf8");
  const client = readFileSync(join(SRC_DIR, "T3BgMomentoClient.kt"), "utf8");
  const worker = readFileSync(join(SRC_DIR, "T3BgRestartWorker.kt"), "utf8");

  // B2: Typed PollResult enum, no silent exit on retry.
  assert.match(client, /enum class PollResult\s*\{[\s\S]*OK,[\s\S]*RETRY,[\s\S]*AUTH_PAUSED,[\s\S]*STOPPED/);
  assert.match(service, /T3BgMomentoClient\.PollResult\.RETRY/);
  assert.match(service, /sleepBackoff\(failures\+\+\)/);

  // B3: onTimeout schedules direct WorkManager fallback polling (never restarts FGS from background).
  assert.match(service, /override fun onTimeout\(startId: Int, fgsType: Int\)/);
  assert.match(service, /T3BgRestartWorker\.scheduleFallbackPoll/);
  assert.match(worker, /T3BgMomentoClient\.pollQuestions/);
  assert.match(worker, /schedulePeriodicFallback/);
  assert.doesNotMatch(worker, /startIfAllowed/);
  assert.doesNotMatch(worker, /startForegroundService/);

  // B1: Auth pause has backoff and recovery.
  assert.match(client, /code == 401 \|\| code == 403/);
  assert.match(client, /handleAuthFailure/);
  assert.match(service, /isAuthPausedActive/);

  // M1: Mirror JS approval detection including host_context markers.
  assert.match(client, /APPROVAL_HOST_CONTEXT_KINDS/);
  assert.match(client, /hasApprovalHostContext/);
  assert.match(client, /APPROVAL_SOURCES/);
  assert.match(client, /"approval:\$approvalId"/);
  assert.match(client, /"question:\$questionId"/);

  // M4: Filter heartbeat/draft/expired SSE noise and debounce SSE-triggered polls.
  assert.match(client, /"lease\.heartbeat"/);
  assert.match(client, /"question\.draft_updated"/);
  assert.match(client, /"question_draft_updated"/);
  assert.match(client, /"approval\.expired"/);
  assert.match(client, /"approval_expired"/);
  assert.match(service, /SSE_POLL_DEBOUNCE_MS/);
  assert.match(service, /scheduleDebouncedPoll/);

  // M5: Separate shouldRun/pendingStop and synchronous stop await latch.
  assert.match(service, /pendingStop/);
  assert.match(service, /shouldRun/);
  assert.match(service, /requestStopAndAwait/);

  // Minor polish: expires_at timestamp check, startForeground failure check, separate connection refs.
  assert.match(client, /extractExpiryMs\(approvalObj, "expires_at"\)/);
  assert.match(client, /extractExpiryMs\(question, "expires_at"\)/);
  assert.match(service, /val promoted = promoteToForeground\(config\.locale\)/);
  assert.match(service, /if \(!promoted\)/);
  assert.match(service, /activeStreamConnection/);
  assert.match(service, /activePollConnection/);

  // Endpoints and no logging of tokens/headers.
  assert.match(service, /\/api\/v1\/events\/stream/);
  assert.match(client, /\/api\/v1\/questions\?\$query/);
  assert.match(client, /\/api\/v1\/auth\/tailscale-widget-token/);
  assert.doesNotMatch(service, /Log\.[a-z]\(/i);
  assert.doesNotMatch(service, /println\(/);
  assert.doesNotMatch(client, /Log\.[a-z]\(/i);
  assert.doesNotMatch(client, /println\(/);
});

test("mo-kzsau5: T3BgConfigStore enforces MODE_PRIVATE, Keystore encryption, origin binding (M6), and auth recovery (B1)", () => {
  const store = readFileSync(join(SRC_DIR, "T3BgConfigStore.kt"), "utf8");
  assert.match(store, /Context\.MODE_PRIVATE/);
  assert.match(store, /AndroidKeyStore/);
  assert.match(store, /AES\/GCM\/NoPadding/);
  assert.match(store, /validateMomentoOrigin/);
  assert.match(store, /fun clearAuth\(/);
  assert.match(store, /fun clearAuthPaused\(/);
  assert.match(store, /fun isAuthPausedActive\(/);
  assert.match(store, /KEY_AUTH_RETRY_AFTER_MS/);
  // M6: Changing origin clears stored token.
  assert.match(store, /if \(validated != previousBaseUrl\)[\s\S]*editor\.remove\(KEY_AUTH_TOKEN_ENC\)/);
  assert.doesNotMatch(store, /Log\.[a-z]\(/i);
  assert.doesNotMatch(store, /println\(/);
});

test("mo-kzsau5: T3BgNotificationHelper matches notifications.ts channel IDs, PR #244 Turns name (M2), and uses silent t3_bg_sync", () => {
  const helper = readFileSync(join(SRC_DIR, "T3BgNotificationHelper.kt"), "utf8");
  assert.match(helper, /CHANNEL_BG_SYNC = "t3_bg_sync"/);
  assert.match(helper, /NotificationManager\.IMPORTANCE_MIN/);
  assert.match(helper, new RegExp(`"${NOTIFICATION_CHANNELS.approvals.id}"`));
  assert.match(helper, new RegExp(`"${NOTIFICATION_CHANNELS.questions.id}"`));
  assert.match(helper, new RegExp(`"${NOTIFICATION_CHANNELS.alerts.id}"`));
  assert.match(helper, new RegExp(`"${NOTIFICATION_CHANNELS.prompts.id}"`));
  // M2: PR #244 renamed prompts channel to "Turns" / "เทิร์น".
  assert.match(helper, /if \(isThai\) "เทิร์น" else "Turns"/);
  assert.doesNotMatch(helper, /Prompts & completions/);
  assert.match(helper, /NotificationCompat\.VISIBILITY_PRIVATE/);
  assert.match(helper, /Intent\.FLAG_ACTIVITY_SINGLE_TOP/);
  assert.match(helper, /PendingIntent\.FLAG_IMMUTABLE/);
});

test("mo-kzsau5: JS URL validation accepts HTTPS and local/Tailscale HTTP only", async () => {
  const { validateBgMomentoOrigin } = await loadBgLogic();
  assert.equal(validateBgMomentoOrigin("https://momento.dynacom.dev/"), "https://momento.dynacom.dev");
  assert.equal(validateBgMomentoOrigin("https://example.com:8443/api"), "https://example.com:8443");
  assert.equal(validateBgMomentoOrigin("http://localhost:8080"), "http://localhost:8080");
  assert.equal(validateBgMomentoOrigin("http://127.0.0.1:9000/"), "http://127.0.0.1:9000");
  assert.equal(validateBgMomentoOrigin("http://10.0.0.5:3000"), "http://10.0.0.5:3000");
  assert.equal(validateBgMomentoOrigin("http://192.168.1.20"), "http://192.168.1.20");
  assert.equal(validateBgMomentoOrigin("http://172.16.4.1:8080"), "http://172.16.4.1:8080");
  assert.equal(validateBgMomentoOrigin("http://100.64.10.2:8080"), "http://100.64.10.2:8080");
  assert.equal(validateBgMomentoOrigin("http://momento.ts.net"), "http://momento.ts.net");
  assert.equal(validateBgMomentoOrigin("http://momento.local"), "http://momento.local");

  // Rejected origins.
  assert.equal(validateBgMomentoOrigin("http://momento.dynacom.dev"), null);
  assert.equal(validateBgMomentoOrigin("http://100.63.0.1"), null);
  assert.equal(validateBgMomentoOrigin("http://172.32.0.1"), null);
  assert.equal(validateBgMomentoOrigin("https://user:pass@momento.dynacom.dev"), null);
  assert.equal(validateBgMomentoOrigin("ftp://momento.dynacom.dev"), null);
  assert.equal(validateBgMomentoOrigin("javascript:alert(1)"), null);
  assert.equal(validateBgMomentoOrigin("https://momento.dynacom.dev\nX-Evil: 1"), null);
  assert.equal(validateBgMomentoOrigin(""), null);
  assert.equal(validateBgMomentoOrigin(null), null);
});

test("mo-kzsau5: background service gating respects platform, permission, origin, and category prefs", async () => {
  const { shouldRunBackgroundService, buildNativeBgConfig } = await loadBgLogic();
  assert.equal(
    shouldRunBackgroundService({
      platform: "android",
      enabled: true,
      permissionGranted: true,
      baseUrl: "https://momento.dynacom.dev",
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    }),
    true,
  );
  assert.equal(
    shouldRunBackgroundService({
      platform: "ios",
      enabled: true,
      permissionGranted: true,
      baseUrl: "https://momento.dynacom.dev",
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    }),
    false,
  );
  assert.equal(
    shouldRunBackgroundService({
      platform: "android",
      enabled: false,
      permissionGranted: true,
      baseUrl: "https://momento.dynacom.dev",
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    }),
    false,
  );
  assert.equal(
    shouldRunBackgroundService({
      platform: "android",
      enabled: true,
      permissionGranted: false,
      baseUrl: "https://momento.dynacom.dev",
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    }),
    false,
  );
  assert.equal(
    shouldRunBackgroundService({
      platform: "android",
      enabled: true,
      permissionGranted: true,
      baseUrl: "http://evil.example.com",
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    }),
    false,
  );
  assert.equal(
    shouldRunBackgroundService({
      platform: "android",
      enabled: true,
      permissionGranted: true,
      baseUrl: "https://momento.dynacom.dev",
      preferences: {
        enabled: true,
        questions: false,
        approvals: false,
        alerts: false,
        prompts: false,
      },
    }),
    false,
  );

  // buildNativeBgConfig trims token and passes empty string through to clear native token.
  const cfg = buildNativeBgConfig({
    baseUrl: "https://momento.dynacom.dev/",
    authToken: "  secret-tok  ",
    preferences: { questions: false },
    locale: "th-TH",
    hydrated: true,
  });
  assert.deepEqual(cfg, {
    baseUrl: "https://momento.dynacom.dev",
    authToken: "secret-tok",
    preferences: {
      enabled: true,
      questions: false,
      approvals: true,
      alerts: true,
      prompts: true,
      tapDestination: "inbox",
    },
    locale: "th",
    hydrated: true,
  });

  const cleared = buildNativeBgConfig({
    baseUrl: "https://momento.dynacom.dev",
    authToken: "",
    preferences: DEFAULT_NOTIFICATION_PREFERENCES,
  });
  assert.equal(cleared?.authToken, "");
  assert.equal(
    buildNativeBgConfig({
      baseUrl: "http://public.example.com",
      preferences: DEFAULT_NOTIFICATION_PREFERENCES,
    }),
    null,
  );
});

test("mo-kzsau5: two-way canonical seen-ID merge deduplicates and prevents foreground replay", async () => {
  const { mergeCanonicalSeenIds } = await loadBgLogic();
  const merged = mergeCanonicalSeenIds(
    ["question:q-1", "approval:a-1", " "],
    ["approval:a-1", "question:q-2"],
    3,
  );
  assert.deepEqual(merged, ["question:q-1", "approval:a-1", "question:q-2"]);

  const capped = mergeCanonicalSeenIds(["id-1", "id-2"], ["id-3", "id-4"], 2);
  assert.deepEqual(capped, ["id-3", "id-4"]);

  // Simulate background native delivery of question:q-bg followed by foreground resume.
  const engine = createNotificationEngine();
  engine.hydrate([], "momento");
  engine.importSeenIds(mergeCanonicalSeenIds(engine.exportSeenIds(), ["question:q-bg"]));
  const dispatches = engine.ingestSnapshot(
    [
      {
        category: "questions",
        questionId: "q-bg",
        status: "open",
        title: "Already notified in background",
        body: "Must not fire again.",
      },
      {
        category: "questions",
        questionId: "q-fg",
        status: "open",
        title: "New in foreground",
        body: "Should fire once.",
      },
    ],
    DEFAULT_NOTIFICATION_PREFERENCES,
    { sourceId: "momento", synced: true, preferencesReady: true },
  );
  assert.equal(dispatches.length, 1);
  assert.equal(dispatches[0].id, "question:q-fg");
});

test("mo-kzsau5: en-GB and th i18n strings cover all background sync keys", async () => {
  const { BG_SYNC_CHANNEL_ID, BG_SYNC_NOTIFICATION_STRINGS } = await loadBgLogic();
  assert.equal(BG_SYNC_CHANNEL_ID, "t3_bg_sync");
  const enKeys = Object.keys(BG_SYNC_NOTIFICATION_STRINGS["en-GB"]).sort();
  const thKeys = Object.keys(BG_SYNC_NOTIFICATION_STRINGS.th).sort();
  assert.deepEqual(thKeys, enKeys);
  for (const locale of ["en-GB", "th"]) {
    for (const [key, value] of Object.entries(BG_SYNC_NOTIFICATION_STRINGS[locale])) {
      assert.equal(typeof value, "string", `${locale}.${key} must be a string`);
      assert.ok(value.trim().length > 0, `${locale}.${key} must be non-empty`);
    }
  }
});

test("mo-kzsau5: useNotifications wires background start, foreground stop, auth recovery (B1), cold start refresh (B4), locale (M3), and seen-ID handoff", () => {
  const hook = readFileSync(join(INFINITY_DIR, "useNotifications.ts"), "utf8");
  const bg = readFileSync(join(INFINITY_DIR, "bgNotifications.ts"), "utf8");
  const settings = readFileSync(join(INFINITY_DIR, "InfinityNotificationsSettings.tsx"), "utf8");
  assert.match(hook, /stopBgNotifications\(\)/);
  assert.match(hook, /clearBgNotificationsAuthPaused\(\)/);
  assert.match(hook, /syncSeenIdsFromNative\(engine\)/);
  assert.match(hook, /startBgNotificationsIfAllowed\(/);
  assert.match(hook, /pushSeenIdsToNative\(engine\)/);
  assert.match(hook, /allowNativePermissionCheck/);
  assert.match(hook, /resolveActiveNotificationLocale\(\)/);
  assert.match(hook, /setNotificationLocale/);
  assert.match(settings, /setNotificationLocale\(activeLocale\)/);
  assert.match(hook, /state === "background" \|\| state === "inactive"/);
  // Cold start when active stops fallback worker immediately and does not reset native hydrated to false.
  assert.match(hook, /if \(AppState\.currentState === "active"\)[\s\S]*stopBgNotifications\(\)[\s\S]*clearBgNotificationsAuthPaused\(\)/);
  assert.match(hook, /\.\.\.\(engine\.isSourceHydrated\("momento"\) \? \{ hydrated: true \} : \{\}\)/);
  assert.match(bg, /\.\.\.\(input\.engine\.isSourceHydrated\("momento"\) \? \{ hydrated: true \} : \{\}\)/);
  const stopIdx = hook.indexOf("stopBgNotifications()", hook.indexOf('state === "active"'));
  const syncIdx = hook.indexOf("syncSeenIdsFromNative(engine)", hook.indexOf('state === "active"'));
  const snapshotIdx = hook.indexOf("handleMomentoSnapshot()", hook.indexOf('state === "active"'));
  assert.ok(stopIdx > -1 && syncIdx > stopIdx && snapshotIdx > syncIdx);
});

test("mo-kzsau5 R2: FGS startPending/pendingStop lifecycle (R2-B1), persisted intendedRunning (R2-B2), SSE kind filter (R2-B3), retry backoff, and strict truthy check", () => {
  const service = readFileSync(join(SRC_DIR, "T3BgSyncService.kt"), "utf8");
  const store = readFileSync(join(SRC_DIR, "T3BgConfigStore.kt"), "utf8");
  const client = readFileSync(join(SRC_DIR, "T3BgMomentoClient.kt"), "utf8");
  const worker = readFileSync(join(SRC_DIR, "T3BgRestartWorker.kt"), "utf8");

  // R2-B1: onStartCommand promotes to foreground BEFORE any early stopSelfCleanly return.
  const onStartBody = service.slice(
    service.indexOf("override fun onStartCommand("),
    service.indexOf("override fun onTimeout("),
  );
  const promoteIdx = onStartBody.indexOf("promoteToForeground(config.locale)");
  const firstStopIdx = onStartBody.indexOf("stopSelfCleanly(startId)");
  assert.ok(promoteIdx > -1 && firstStopIdx > promoteIdx, "promoteToForeground must precede any stopSelfCleanly");
  assert.match(service, /private val startPending = AtomicBoolean\(false\)/);
  assert.match(service, /if \(!shouldCallStopService\)[\s\S]*return/);

  // R2-B2: persisted intendedRunning replaces static shouldRun on START_STICKY restart.
  assert.match(store, /private const val KEY_INTENDED_RUNNING = "intended_running"/);
  assert.match(store, /fun setIntendedRunning\(/);
  assert.match(store, /fun isIntendedRunning\(/);
  assert.match(service, /T3BgConfigStore\.setIntendedRunning\(context, true\)/);
  assert.match(service, /T3BgConfigStore\.setIntendedRunning\(context, false\)/);
  assert.match(onStartBody, /val isIntended = config\.intendedRunning/);
  assert.match(worker, /!config\.intendedRunning/);

  // Periodic fallback scheduled up front on arm and on startForegroundService failure.
  const startIfAllowedBody = service.slice(service.indexOf("fun startIfAllowed("), service.indexOf("fun stop("));
  assert.match(startIfAllowedBody, /T3BgRestartWorker\.schedulePeriodicFallback\(context\)/);
  assert.match(startIfAllowedBody, /catch \(_: Exception\)[\s\S]*T3BgRestartWorker\.scheduleFallbackPoll/);

  // SSE-triggered poll retry uses bounded backoff instead of waiting for stream EOF.
  assert.match(service, /scheduleSsePollRetry\(baseUrl, 0\)/);
  assert.match(service, /MAX_SSE_POLL_RETRIES/);
  assert.match(service, /cancelPendingRetryPoll\(\)/);

  // R2-B3 / R3-B1: SSE server-side types query param uses only valid Momento EventKind values.
  const sseQueryMatch = client.match(/const val SSE_EVENT_TYPES_QUERY\s*=\s*"([^"]+)"/);
  assert.ok(sseQueryMatch, "SSE_EVENT_TYPES_QUERY must be defined as a constant string");
  const sseQueryTypes = sseQueryMatch[1].split(",");
  assert.deepEqual(sseQueryTypes, [
    "question.opened",
    "question.refreshed",
    "question.answered",
    "question.cancelled",
    "question.dismissed",
    "question.expired",
  ]);
  for (const invalidKind of ["question.created", "approval.created", "approval.resolved"]) {
    assert.ok(!sseQueryTypes.includes(invalidKind), `SSE_EVENT_TYPES_QUERY must NOT include invalid ${invalidKind}`);
  }
  assert.match(service, /\/api\/v1\/events\/stream\?types=\$\{T3BgMomentoClient\.SSE_EVENT_TYPES_QUERY\}/);
  assert.match(service, /if \(code == 400\)[\s\S]*return StreamResult\.INVALID_REQUEST/);
  assert.match(service, /SSE_INVALID_REQUEST_BACKOFF_MS/);
  assert.match(client, /json\.optString\("kind", ""\)/);

  // Simulate Momento SSE frame parsing matching T3BgMomentoClient.shouldIgnoreSseEvent semantics.
  const ignoredEvents = new Set([
    "lease.heartbeat",
    "question.draft_updated",
    "question_draft_updated",
    "approval.expired",
    "approval_expired",
  ]);
  const shouldIgnoreJsMirror = (eventType, dataPayload) => {
    const norm = typeof eventType === "string" ? eventType.trim().toLowerCase() : "";
    if (norm && ignoredEvents.has(norm)) return true;
    if (dataPayload) {
      try {
        const json = JSON.parse(dataPayload);
        const kind = String(json.kind ?? json.type ?? json.event ?? "").trim().toLowerCase();
        if (kind && ignoredEvents.has(kind)) return true;
      } catch {
        // Ignore non-JSON payloads.
      }
    }
    return false;
  };
  assert.equal(
    shouldIgnoreJsMirror(null, JSON.stringify({ kind: "question.draft_updated", question_id: "q-1" })),
    true,
  );
  assert.equal(
    shouldIgnoreJsMirror(null, JSON.stringify({ kind: "question.opened", question_id: "q-2" })),
    false,
  );

  // Parity with JS isTruthyFlagOrPayload and re-armed localised auth alert.
  const truthyBody = client.slice(
    client.indexOf("private fun isTruthyFlagOrPayload("),
    client.indexOf("private fun hasApprovalPromptSignal("),
  );
  assert.match(
    truthyBody,
    /is String -> value\.trim\(\)\.let \{ it\.isNotEmpty\(\) && !it\.equals\("false", ignoreCase = true\) \}/,
  );
  assert.doesNotMatch(truthyBody, /is JSONArray ->/);
  assert.doesNotMatch(truthyBody, /is Number ->/);
  assert.match(client, /Momento ไม่สามารถยืนยันสิทธิ์การแจ้งเตือนพื้นหลังได้/);
  assert.match(store, /removeSeenIdsWithPrefixLocked\(sp, editor, AUTH_ALERT_ID_PREFIX\)/);

  // R3 should-fix #1 / mo-064j5y B2: route background notification taps through JS handler
  // with full metadata (no competing plain ACTION_VIEW /threads/... URL) and v2 t3-thread:// regex.
  const helper = readFileSync(join(SRC_DIR, "T3BgNotificationHelper.kt"), "utf8");
  assert.match(helper, /ACTION_INFINITY_NOTIFICATION_TAP/);
  assert.match(helper, /EXTRA_FROM_BG_NOTIFICATION/);
  assert.match(helper, /intent\.data = null/);
  assert.match(helper, /isSafeThreadDeepLink/);
  assert.ok(
    client.includes('Regex("^t3-thread://v2/([^/?#]+)/([^/?#]+)$")'),
    "T3_THREAD_HREF_REGEX must parse t3-thread://v2/<env>/<thread>",
  );
});

test("mo-kzsau5 R3: setNotificationLocale never resets hydrated to false", () => {
  const hook = readFileSync(join(INFINITY_DIR, "useNotifications.ts"), "utf8");
  const setterBody = hook.slice(
    hook.indexOf("export function setNotificationLocale("),
    hook.indexOf("function dispatchAll("),
  );
  assert.doesNotMatch(setterBody, /hydrated:\s*engine\.isSourceHydrated/);
  assert.match(setterBody, /\.\.\.\(engine\.isSourceHydrated\("momento"\) \? \{ hydrated: true \} : \{\}\)/);
});

test("mo-2lajwd: Kotlin T3BgMomentoClient mirrors JS isReadyForTestQuestion precedence in isApprovalQuestion", () => {
  const client = readFileSync(join(SRC_DIR, "T3BgMomentoClient.kt"), "utf8");
  const jsClient = readFileSync(join(REPO_ROOT, "src/momento-api-client.mjs"), "utf8");

  // Every READY_FOR_TEST_KINDS entry in JS must also exist in Kotlin.
  for (const kind of [
    "ready_for_test",
    "ready-for-test",
    "sign_off",
    "sign-off",
    "signoff",
    "test_sign_off",
    "rft",
  ]) {
    assert.ok(jsClient.includes(`"${kind}"`), `JS READY_FOR_TEST_KINDS missing ${kind}`);
    assert.ok(client.includes(`"${kind}"`), `Kotlin READY_FOR_TEST_KINDS missing ${kind}`);
  }

  // isReadyForTestQuestion must inspect all 7 fields matching JS.
  const rftStart = client.indexOf("fun isReadyForTestQuestion(");
  const approvalStart = client.indexOf("fun isApprovalQuestion(");
  assert.ok(rftStart > 0 && approvalStart > rftStart, "isReadyForTestQuestion must be defined before isApprovalQuestion");
  const rftBody = client.slice(rftStart, approvalStart);
  assert.match(rftBody, /matches\(question,\s*"kind"\)/);
  assert.match(rftBody, /matches\(question,\s*"type"\)/);
  assert.match(rftBody, /matches\(question,\s*"question_kind"\)/);
  assert.match(rftBody, /matches\(hostCtx,\s*"kind"\)/);
  assert.match(rftBody, /matches\(hostCtx,\s*"type"\)/);
  assert.match(rftBody, /matches\(metadata,\s*"kind"\)/);
  assert.match(rftBody, /matches\(metadata,\s*"type"\)/);

  // isApprovalQuestion must check structured approval first, then exclude RFT/sign_off before heuristics.
  const approvalBody = client.slice(approvalStart, client.indexOf("private fun hasApprovalHostContext("));
  const approvalObjIdx = approvalBody.indexOf('question.isNull("approval")');
  const rftGuardIdx = approvalBody.indexOf("if (isReadyForTestQuestion(question))");
  const heuristicIdx = approvalBody.indexOf("val hasStructuredMark");
  assert.ok(approvalObjIdx >= 0, "Kotlin isApprovalQuestion must check structured approval object");
  assert.ok(rftGuardIdx > approvalObjIdx, "Kotlin isReadyForTestQuestion guard must come after structured approval check");
  assert.ok(heuristicIdx > rftGuardIdx, "Kotlin isReadyForTestQuestion guard must come before heuristic approval checks");
});

test("mo-yer7x7: AndroidManifest declares WAKE_LOCK, REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, RECEIVE_BOOT_COMPLETED, and non-exported T3BgWatchdogReceiver", () => {
  const manifest = readFileSync(
    join(MODULE_DIR, "android/src/main/AndroidManifest.xml"),
    "utf8",
  );
  assert.match(manifest, /android\.permission\.WAKE_LOCK"/);
  assert.match(manifest, /android\.permission\.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS"/);
  assert.match(manifest, /android\.permission\.RECEIVE_BOOT_COMPLETED"/);
  assert.match(manifest, /android:name="\.T3BgWatchdogReceiver"/);
  assert.match(manifest, /android:exported="false"/);
  assert.match(manifest, /android\.intent\.action\.BOOT_COMPLETED/);
  assert.match(manifest, /android\.intent\.action\.MY_PACKAGE_REPLACED/);
});

test("mo-yer7x7: T3BgWatchdogReceiver uses Doze-safe AlarmManager, bounded WakeLock, and never starts FGS from background", () => {
  const watchdog = readFileSync(join(SRC_DIR, "T3BgWatchdogReceiver.kt"), "utf8");
  assert.match(watchdog, /setAndAllowWhileIdle/);
  assert.match(watchdog, /setExactAndAllowWhileIdle/);
  assert.match(watchdog, /canScheduleExactAlarms\(\)/);
  assert.match(watchdog, /ELAPSED_REALTIME_WAKEUP/);
  assert.match(watchdog, /PARTIAL_WAKE_LOCK/);
  assert.match(watchdog, /setReferenceCounted\(false\)/);
  assert.match(watchdog, /acquire\(timeoutMs\.coerceIn/);
  assert.match(watchdog, /isIgnoringBatteryOptimizations/);
  assert.match(watchdog, /T3BgSyncService\.requestWakeAndReconnect/);
  assert.match(watchdog, /T3BgRestartWorker\.scheduleFallbackPoll/);
  assert.match(watchdog, /expedited = true/);
  // Must never start FGS from background or log secrets.
  assert.doesNotMatch(watchdog, /startForegroundService/);
  assert.doesNotMatch(watchdog, /startIfAllowed/);
  assert.doesNotMatch(watchdog, /Log\.[a-z]\(/i);
  assert.doesNotMatch(watchdog, /println\(/);
});

test("mo-yer7x7: T3BgSyncService listens for Doze exit, screen-on, power-save, and NetworkCallback recovery with bounded WakeLock", () => {
  const service = readFileSync(join(SRC_DIR, "T3BgSyncService.kt"), "utf8");
  assert.match(service, /ACTION_DEVICE_IDLE_MODE_CHANGED/);
  assert.match(service, /ACTION_SCREEN_ON/);
  assert.match(service, /ACTION_POWER_SAVE_MODE_CHANGED/);
  assert.match(service, /RECEIVER_NOT_EXPORTED/);
  assert.match(service, /ConnectivityManager\.NetworkCallback/);
  assert.match(service, /NET_CAPABILITY_VALIDATED/);
  assert.match(service, /override fun onAvailable\(/);
  assert.match(service, /override fun onCapabilitiesChanged\(/);
  assert.match(service, /override fun onLost\(/);
  assert.match(service, /override fun onTaskRemoved\(/);
  assert.match(service, /lastStreamActivityAtMs/);
  assert.match(service, /STALE_STREAM_THRESHOLD_MS/);
  assert.match(service, /acquireBoundedWakeLock/);
  assert.match(service, /releaseWakeLock/);
  assert.match(service, /T3BgWatchdogReceiver\.scheduleWatchdog/);
  assert.match(service, /T3BgWatchdogReceiver\.cancelWatchdog/);
  assert.match(service, /fun requestWakeAndReconnect\(/);
  assert.doesNotMatch(service, /Log\.[a-z]\(/i);
  assert.doesNotMatch(service, /println\(/);
});

test("mo-yer7x7: T3BgRestartWorker uses expedited WorkManager option, WakeLock, and re-arms watchdog", () => {
  const worker = readFileSync(join(SRC_DIR, "T3BgRestartWorker.kt"), "utf8");
  assert.match(worker, /OutOfQuotaPolicy\.RUN_AS_NON_EXPEDITED_WORK_REQUEST/);
  assert.match(worker, /acquireBoundedWakeLock/);
  assert.match(worker, /releaseWakeLock/);
  assert.match(worker, /T3BgWatchdogReceiver\.scheduleWatchdog/);
  assert.doesNotMatch(worker, /startForegroundService/);
  assert.doesNotMatch(worker, /startIfAllowed/);
});

test("mo-yer7x7: native module and settings expose battery-optimisation check with en-GB/th strings", async () => {
  const mod = readFileSync(join(SRC_DIR, "T3BgNotificationsModule.kt"), "utf8");
  const bg = readFileSync(join(INFINITY_DIR, "bgNotifications.ts"), "utf8");
  const settings = readFileSync(join(INFINITY_DIR, "InfinityNotificationsSettings.tsx"), "utf8");
  assert.match(mod, /Function\("isIgnoringBatteryOptimizations"\)/);
  assert.match(mod, /Function\("requestIgnoreBatteryOptimizations"\)/);
  assert.match(mod, /ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS/);
  assert.match(mod, /ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS/);
  assert.match(bg, /export function isIgnoringBatteryOptimizations\(/);
  assert.match(bg, /export function requestIgnoreBatteryOptimizations\(/);
  assert.match(settings, /isIgnoringBatteryOptimizations/);
  assert.match(settings, /requestIgnoreBatteryOptimizations/);
  assert.match(settings, /bgStrings\.batteryLabel/);
  assert.match(settings, /batteryTimerRef/);
  assert.match(settings, /clearTimeout\(batteryTimerRef\.current\)/);

  const { BG_SYNC_NOTIFICATION_STRINGS } = await loadBgLogic();
  for (const locale of ["en-GB", "th"]) {
    const strings = BG_SYNC_NOTIFICATION_STRINGS[locale];
    for (const key of ["batteryLabel", "batteryUnrestricted", "batteryRestricted", "batteryActionSubtitle"]) {
      assert.ok(typeof strings[key] === "string" && strings[key].trim().length > 0, `Missing ${locale}.${key}`);
    }
  }
});

test("mo-yer7x7 R1: WakeLock handoff, 0ms watchdog delay, goAsync, RETRY WorkManager fallback, stale poll disconnect, default network callback, API 31 expedited guard, and interruptible backoff", () => {
  const watchdog = readFileSync(join(SRC_DIR, "T3BgWatchdogReceiver.kt"), "utf8");
  const service = readFileSync(join(SRC_DIR, "T3BgSyncService.kt"), "utf8");
  const worker = readFileSync(join(SRC_DIR, "T3BgRestartWorker.kt"), "utf8");

  // 1. Synchronous WakeLock acquisition before scheduling watchdog poll, released on rejection/onDestroy/finally.
  const requestWakeBody = service.slice(
    service.indexOf("fun requestWakeAndReconnect("),
    service.indexOf("fun startIfAllowed("),
  );
  const acquireIdx = requestWakeBody.indexOf("acquireBoundedWakeLock(instance)");
  const wakeCallIdx = requestWakeBody.indexOf("instance.wakeAndReconnect(");
  assert.ok(acquireIdx > -1 && wakeCallIdx > acquireIdx, "requestWakeAndReconnect must acquire WakeLock before scheduling");
  assert.match(requestWakeBody, /if \(!scheduled\)[\s\S]*releaseWakeLock\(wakeLock\)/);
  assert.match(service, /pendingWakeLock/);
  assert.match(service, /releasePendingWakeLock\(\)/);
  const onDestroyBody = service.slice(
    service.indexOf("override fun onDestroy()"),
    service.indexOf("private fun registerDozeAndNetworkHooks()"),
  );
  assert.match(onDestroyBody, /releasePendingWakeLock\(\)/);
  const scheduleBody = service.slice(
    service.indexOf("private fun scheduleDebouncedPoll("),
    service.indexOf("private fun scheduleSsePollRetry("),
  );
  assert.match(scheduleBody, /finally\s*\{[\s\S]*releaseWakeLock\(taskWakeLock\)/);
  assert.match(scheduleBody, /catch \(_: Exception\)[\s\S]*releasePendingWakeLock\(\)[\s\S]*releaseWakeLock\(wakeLock\)/);

  // 2. Watchdog ticks use 0 ms delay (no 750 ms debounce).
  const wakeBody = service.slice(
    service.indexOf("private fun wakeAndReconnect("),
    service.indexOf("private fun promoteToForeground("),
  );
  assert.match(wakeBody, /if \(immediate\) 0L else SSE_POLL_DEBOUNCE_MS/);

  // 3. goAsync() wraps WorkManager enqueue when service is not alive.
  assert.match(watchdog, /val pendingResult = goAsync\(\)/);
  assert.match(watchdog, /operation\.result\.addListener/);
  assert.match(watchdog, /pendingResult\.finish\(\)/);

  // 4. Watchdog RETRY triggers expedited WorkManager fallback.
  assert.match(worker, /fun enqueueExpeditedPoll\(/);
  assert.match(scheduleBody, /if \(immediate\)[\s\S]*T3BgRestartWorker\.enqueueExpeditedPoll\(this\)/);

  // 5. disconnectPoll() restored on ACTION_REFRESH_CONFIG and per-poll stale tracking (>20s).
  assert.match(service, /activePollConnections = ConcurrentHashMap<HttpURLConnection, Long>\(\)/);
  assert.match(service, /STALE_POLL_THRESHOLD_MS = 20_000L/);
  assert.match(wakeBody, /disconnectStalePolls\(\)/);
  const staleBody = service.slice(
    service.indexOf("private fun disconnectStalePolls("),
    service.indexOf("private fun disconnectPoll()"),
  );
  assert.match(staleBody, /nowElapsedMs - entry\.value > STALE_POLL_THRESHOLD_MS/);
  assert.match(staleBody, /conn\.disconnect\(\)/);
  const onStartBody = service.slice(
    service.indexOf("override fun onStartCommand("),
    service.indexOf("override fun onTimeout("),
  );
  assert.match(onStartBody, /action == ACTION_REFRESH_CONFIG[\s\S]*disconnectPoll\(\)/);

  // 6. Default network callback used on API 24+ so VPN/Tailscale routes are followed.
  assert.match(service, /Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.N[\s\S]*cm\.registerDefaultNetworkCallback\(networkCallback\)/);

  // 7. setExpedited guarded by Build.VERSION.SDK_INT >= Build.VERSION_CODES.S (API 31+).
  assert.match(worker, /if \(Build\.VERSION\.SDK_INT >= Build\.VERSION_CODES\.S\)[\s\S]*setExpedited\(OutOfQuotaPolicy\.RUN_AS_NON_EXPEDITED_WORK_REQUEST\)/);

  // 8. Main loop backoff uses interruptible wait signalled by wake.
  assert.match(service, /private val backoffLock = Object\(\)/);
  assert.match(service, /private fun waitInterruptible\(/);
  assert.match(service, /backoffLock\.wait\(/);
  assert.match(service, /backoffLock\.notifyAll\(\)/);
  assert.match(wakeBody, /signalBackoffWake\(\)/);
  assert.doesNotMatch(service, /Thread\.sleep\(/);
});

test("mo-yer7x7 R2: immediate watchdog tick preempts pending debounced poll without WakeLock leak and per-poll connection map disconnects stale/all polls cleanly", () => {
  const service = readFileSync(join(SRC_DIR, "T3BgSyncService.kt"), "utf8");
  const client = readFileSync(join(SRC_DIR, "T3BgMomentoClient.kt"), "utf8");

  // R1-1: scheduleDebouncedPoll synchronizes pendingDebounceTask, ssePollPending, and pendingWakeLock
  // under debounceLock, and immediate == true preempts a pending debounced task instead of bailing out.
  assert.match(service, /private val debounceLock = Any\(\)/);
  assert.match(service, /private var debounceGeneration: Long = 0L/);
  const scheduleBody = service.slice(
    service.indexOf("private fun scheduleDebouncedPoll("),
    service.indexOf("private fun scheduleSsePollRetry("),
  );
  assert.match(scheduleBody, /if \(ssePollPending && !immediate\)/);
  assert.match(scheduleBody, /if \(ssePollPending && immediate\)[\s\S]*cancelledTask = pendingDebounceTask[\s\S]*pendingDebounceTask = null[\s\S]*prevWakeLock = pendingWakeLock[\s\S]*pendingWakeLock = null/);
  assert.match(scheduleBody, /val taskGeneration = \+\+debounceGeneration/);
  assert.match(scheduleBody, /if \(taskGeneration != debounceGeneration\)[\s\S]*return@schedule/);
  assert.match(scheduleBody, /val effectiveDelayMs = if \(immediate\) 0L else delayMs\.coerceAtLeast\(0L\)/);
  assert.match(scheduleBody, /cancelledTask\?\.cancel\(false\)/);
  assert.match(scheduleBody, /if \(prevWakeLock != null && prevWakeLock !== wakeLock\)[\s\S]*releaseWakeLock\(prevWakeLock\)/);
  assert.match(scheduleBody, /if \(immediate\)[\s\S]*T3BgRestartWorker\.enqueueExpeditedPoll\(this\)/);

  // R1-2: Per-poll connection tracking replaces shared activePollConnection/activePollStartedAtElapsedMs.
  assert.doesNotMatch(service, /activePollStartedAtElapsedMs/);
  assert.doesNotMatch(service, /activePollConnection\.getAndSet/);
  assert.match(service, /private val activePollConnections = ConcurrentHashMap<HttpURLConnection, Long>\(\)/);
  assert.match(service, /private fun registerPollConnection\(connection: HttpURLConnection\)/);
  assert.match(service, /private fun unregisterPollConnection\(connection: HttpURLConnection\)/);
  assert.match(client, /onConnectionOpened: \(\(HttpURLConnection\) -> Unit\)\? = null/);
  assert.match(client, /onConnectionClosed: \(\(HttpURLConnection\) -> Unit\)\? = null/);
  assert.match(client, /onConnectionOpened\?\.invoke\(connection\)/);
  assert.match(client, /onConnectionClosed\?\.invoke\(connection\)/);

  const wakeBody = service.slice(
    service.indexOf("private fun wakeAndReconnect("),
    service.indexOf("private fun promoteToForeground("),
  );
  assert.match(wakeBody, /disconnectStalePolls\(\)/);
  const onDestroyBody = service.slice(
    service.indexOf("override fun onDestroy()"),
    service.indexOf("private fun registerDozeAndNetworkHooks()"),
  );
  assert.match(onDestroyBody, /disconnectPoll\(\)/);
  const disconnectPollBody = service.slice(
    service.indexOf("private fun disconnectPoll()"),
    service.indexOf("private fun releasePendingWakeLock()"),
  );
  assert.match(disconnectPollBody, /activePollConnections\.entries\.iterator\(\)/);
  assert.match(disconnectPollBody, /activePollConnections\.remove\(entry\.key, entry\.value\)/);
  assert.match(disconnectPollBody, /toDisconnect\.add\(entry\.key\)/);
  assert.match(disconnectPollBody, /conn\.disconnect\(\)/);
});
