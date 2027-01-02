import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  readUpstreamPin,
  applyPatches,
  git,
  applyOverlay,
  copyShared,
  replaceOnce,
  checkoutUpstream,
} from "../scripts/lib/workspace.mjs";
import {
  filterRows,
  retryDelay,
  syncDelay,
  elapsed,
} from "../overlay/apps/mobile/src/features/infinity/attention.ts";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "android-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

test("a moved branch, wrong origin and non-empty workspace fail closed", (t) => {
  const root = fixture(t);
  const pin = readUpstreamPin("mobile/upstream.json");
  assert.equal(pin.commit, "8f88ab7b7c497713360bb7b6cd888e9d49809b8a");
  const file = join(root, "pin.json");
  for (const change of [{ commit: "main" }, { repository: "file:///unknown" }]) {
    writeFileSync(file, JSON.stringify({ ...pin, ...change }));
    assert.throws(() => readUpstreamPin(file));
  }
  assert.throws(() => checkoutUpstream(pin, root), /not empty/);
  assert.ok(readFileSync(file).length);
});

test("patches reject drift, anchors reject ambiguity, overlays cannot overwrite", (t) => {
  const root = fixture(t);
  const out = join(root, "out");
  const overlay = join(root, "add");
  mkdirSync(out);
  mkdirSync(overlay);
  git(out, ["init", "-q"]);
  writeFileSync(join(out, "example"), "before\n");
  git(out, ["add", "example"]);
  writeFileSync(
    join(root, "test.patch"),
    "--- a/example\n+++ b/example\n@@ -1 +1 @@\n-before\n+after\n",
  );
  assert.deepEqual(applyPatches(out, root), ["test.patch"]);
  assert.throws(() => applyPatches(out, root), /no longer applies/);
  assert.throws(() => replaceOnce("abcabc", "abc", "x", "anchor"), /not unique/);
  assert.throws(() => replaceOnce("abc", "xyz", "x", "anchor"), /not found/);
  writeFileSync(join(overlay, "example"), "collision");
  assert.throws(() => applyOverlay(out, overlay), /would replace/);
  const files = [{ from: "example", to: "src/example" }];
  copyShared(overlay, out, files);
  assert.equal(readFileSync(join(out, "src/example"), "utf8"), "collision");
  assert.throws(() => copyShared(overlay, out, files), /would replace/);
});

test("all four alert filters intersect and a new revision is unread", () => {
  const row = { tab: "input", severity: "High", project: "A", id: "q", revision: "2" };
  const list = [
    row,
    { ...row, project: "B" },
    { ...row, severity: "Normal" },
    { ...row, tab: "approval" },
  ];
  const filters = { type: "input", project: "A", severity: "High", read: "Unread" };
  assert.deepEqual(filterRows(list, filters, { q: "1" }), [row]);
  assert.deepEqual(filterRows(list, filters, { q: "2" }), []);
  assert.deepEqual(filterRows(list, {}, {}), list);
});

test("reconnect grace is finite and jittered, and elapsed time handles clock skew", () => {
  const bases = [250, 500, 1000, 1500, 2000, 2500];
  for (const [i, delay] of bases.entries()) {
    assert.equal(
      retryDelay(i, () => 0),
      delay,
    );
    assert.equal(
      retryDelay(i, () => 1),
      delay + 250,
    );
  }
  assert.equal(retryDelay(bases.length), null);
  assert.equal(elapsed("1970-01-01T00:00:00Z", 61000), "1m 1s");
  assert.equal(elapsed("1970-01-01T00:00:01Z", 0), "0s");
});

test("a token retry deadline keeps sync silent without masking a denied login", () => {
  const backoff = { code: "auth_backoff", retryAfterMs: 1900 };
  assert.equal(syncDelay(backoff, false, 1), 1900);
  assert.equal(syncDelay(backoff, false, 6), null);
  assert.equal(syncDelay({ status: 403 }, false, 0), null);
  assert.ok(syncDelay({ status: 503 }, true, 0) >= 250);
});

test("01-android-identity.patch disables expo-observe and removes eas.observe alongside eas.projectId", () => {
  const patch = readFileSync("mobile/patches/01-android-identity.patch", "utf8");
  assert.match(patch, /^-    eas: \{$/m);
  assert.match(patch, /^-      projectId:/m);
  assert.doesNotMatch(patch, /^\+.*eas:\s*\{.*observe/m);
  assert.doesNotMatch(patch, /^\+.*observeEndpointUrl/m);
  assert.match(patch, /^\+      "android": \{\n\+        "exclude": \[\n\+          "expo-observe"/m);
  assert.match(patch, /^--- a\/apps\/mobile\/src\/features\/observability\/observe\.ts$/m);
  assert.match(patch, /^\+export const crashReportingAvailable = false;$/m);
  assert.match(patch, /^--- a\/apps\/mobile\/src\/components\/RenderErrorBoundary\.tsx$/m);
  assert.match(patch, /^-import \{ Observe \} from "expo-observe";$/m);
});

test("the active voice dock follows every badge and pause, before the chevron", () => {
  const read = (file) => readFileSync("mobile/overlay/apps/mobile/src/features/infinity/" + file, "utf8");
  const bar = read("PillBar.tsx");
  assert.match(bar, /const segments = \["waiting", "ready_for_test", "adr", "input", "approval"\]/);
  const slots = ['select("own")', "{segments.map(", "onPress={onPause}", "{voiceDock}", "onPress={toggle}"];
  let previous = -1;
  for (const slot of slots) {
    const index = bar.indexOf(slot);
    assert.ok(index > previous, slot + " must exist in order");
    previous = index;
  }
  assert.ok(bar.includes("if (running && compact)") && bar.includes(">Working…<"));
  const pill = read("InfinityPill.tsx");
  assert.match(pill, /voiceDock = useInlineVoiceDock\(focused\)/);
  assert.match(pill, /!rows.length && !paused && !voiceDock/);
  assert.match(pill, /voiceDock=\{voiceDock\}/);
  const patch = readFileSync("mobile/patches/05-inline-voice.patch", "utf8");
  assert.match(patch, /useDockVisible\(\) && !dockCount \? <DictationPill/);
  assert.match(patch, /focused && visible \? <DictationPill inline/);
});

test("pause toggles a separate retry tooltip without replacing the current drawer or its selection", () => {
  const dir = "mobile/overlay/apps/mobile/src/features/infinity/";
  const pill = readFileSync(dir + "InfinityPill.tsx", "utf8");
  const handler = pill.match(/onPause=\{(.*)\}/)?.[1];
  assert.match(handler, /paused \? handlePressPause : undefined/);
  const pauseCallback = pill.match(/const handlePressPause = useCallback\(([\s\S]*?)\n  \}, \[withAnchor\]\);/)?.[1] ?? "";
  assert.match(pauseCallback, /setShowReason\(\(prev\) => !prev\)/);
  assert.doesNotMatch(pauseCallback, /\bshow\(|setDrawer|setFilters/);
  assert.match(pill, /close=\{pauseVisible \? hideReason : close\}/);
  assert.match(pill, /back=\{pauseVisible \? hideReason : back\}/);
  assert.match(pill, /tooltip=\{pauseVisible && [\s\S]*?\{paused\}[\s\S]*?"Retry"[\s\S]*?onPress=\{refresh\}/);
  assert.doesNotMatch(pill.slice(pill.indexOf("<ThreadLink.Provider")), /Momento sync paused/);
  const overlay = readFileSync(dir + "PillOverlay.tsx", "utf8");
  assert.match(overlay, /\{!children && tooltip\}\s*\{bar\}/);
  assert.match(overlay, /pointerEvents="box-none"[\s\S]*?\{tooltip\}/);
});

test("mo-bbms69: mobile working latch persists provider logo and compact mode keeps ProviderIcon", async () => {
  const dir = "mobile/overlay/apps/mobile/src/features/infinity/";
  const bar = readFileSync(dir + "PillBar.tsx", "utf8");
  const compactBlock = bar.match(/if \(running && compact\) \{[\s\S]*?\n  \}/)?.[0] ?? "";
  assert.ok(compactBlock.includes("<ProviderIcon"), "compact working pill must keep ProviderIcon");
  assert.ok(compactBlock.includes(">Working…<"), "compact working pill must keep Working… label");

  const pill = readFileSync(dir + "InfinityPill.tsx", "utf8");
  assert.match(pill, /latchWorkingIdentity/);
  assert.match(pill, /provider=\{activeProvider\}/);
  assert.match(pill, /border-b border-input-border\/40/, "drawer rows should use hairline dividers");
  assert.doesNotMatch(pill, /rounded-2xl bg-subtle px-4 py-3/, "drawer must not render raw stacked dark card boxes");

  const { latchWorkingIdentity, countActiveFilters } = await import(
    "../overlay/apps/mobile/src/features/infinity/attention.ts"
  );
  const start = "2026-12-29T00:00:00.000Z";
  const step1 = latchWorkingIdentity(
    { key: null },
    { key: "hq0:t1", provider: "antigravity", running: true, startedAt: start, nowIso: start },
  );
  assert.equal(step1.provider, "antigravity");
  assert.equal(step1.startedAt, start);

  // Transient provider/startedAt drop during active turn preserves the resolved logo & timer.
  const step2 = latchWorkingIdentity(step1, {
    key: "hq0:t1",
    provider: undefined,
    running: true,
    startedAt: null,
    nowIso: "2026-12-29T00:00:10.000Z",
  });
  assert.equal(step2.provider, "antigravity");
  assert.equal(step2.startedAt, start);

  // Stopping clears startedAt while preserving provider for the thread.
  const step3 = latchWorkingIdentity(step2, {
    key: "hq0:t1",
    provider: undefined,
    running: false,
    startedAt: null,
  });
  assert.equal(step3.provider, "antigravity");
  assert.equal(step3.startedAt, null);

  // Switching threads never leaks the previous thread's provider logo.
  const step4 = latchWorkingIdentity(step3, {
    key: "hq0:t2",
    provider: undefined,
    running: true,
    startedAt: null,
    nowIso: "2026-12-29T00:01:00.000Z",
  });
  assert.equal(step4.provider, undefined);
  assert.equal(step4.startedAt, "2026-12-29T00:01:00.000Z");

  assert.equal(countActiveFilters({}), 0);
  assert.equal(countActiveFilters({ severity: "High", read: "Unread" }), 2);
});
