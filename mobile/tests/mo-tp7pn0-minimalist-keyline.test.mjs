import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { formatBytes, formatDurationShort, parseDurationString } from "../overlay/apps/mobile/src/features/infinity/approvalCard.ts";
import { getPillCopy, resolvePillLocale } from "../overlay/apps/mobile/src/features/infinity/pillI18n.ts";

const INFINITY_DIR = new URL("../overlay/apps/mobile/src/features/infinity/", import.meta.url);

test("Android approvalCard exports single-field duration string parser with en-GB and th errors", () => {
  assert.equal(formatDurationShort(900), "15m");
  assert.equal(formatDurationShort(3600), "1h");
  assert.equal(formatDurationShort(86400), "1d");
  assert.deepEqual(parseDurationString("1h30m", { minSecs: 60, maxSecs: 86400 }), { ok: true, secs: 5400 });

  const enEmpty = parseDurationString("", { locale: "en-GB" });
  const thEmpty = parseDurationString("", { locale: "th" });
  assert.equal(enEmpty.ok, false);
  assert.equal(thEmpty.ok, false);
  assert.match(enEmpty.error, /30s, 15m, 2h, 1h30m/);
  assert.match(thEmpty.error, /กรุณาระบุระยะเวลา/);

  const thMin = parseDurationString("10s", { minSecs: 60, locale: "th" });
  assert.equal(thMin.ok, false);
  assert.match(thMin.error, /ระยะเวลาขั้นต่ำคือ 1m/);

  const thMax = parseDurationString("5h", { maxSecs: 3600, locale: "th" });
  assert.equal(thMax.ok, false);
  assert.match(thMax.error, /ระยะเวลาสูงสุดคือ 1h/);
});

test("Android PillBar defines dedicated ReadyForTestIcon beaker without green fill and uses pillI18n", () => {
  const src = readFileSync(new URL("PillBar.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /export function ReadyForTestIcon\(/);
  assert.match(src, /getPillCopy\(/);
  assert.match(src, /const segments = \["waiting", "ready_for_test", "input", "approval", "adr"\]/);
  const start = src.indexOf("export function ReadyForTestIcon(");
  const nextFn = src.indexOf("\nexport function AdrIcon(", start + 1);
  const fnBody = nextFn === -1 ? src.slice(start) : src.slice(start, nextFn);
  assert.match(fnBody, /M9 3h6M10 3v5\.5/);
  assert.match(fnBody, /M7\.5 15h9/);
  assert.match(fnBody, /#4ade80/);
  assert.match(fnBody, /#15803d/);
  assert.doesNotMatch(fnBody, /#39c678/);
});

test("Android QuestionDetail implements Option C keyline controls, inline duration input, grant scope, CPU/RAM steppers, and pillI18n", () => {
  const src = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /parseDurationString/);
  assert.match(src, /formatDurationShort/);
  assert.match(src, /getPillCopy\(/);
  assert.match(src, /accessibilityLabel=\{pillCopy\.customDurationLabel\}/);
  assert.match(src, /placeholder=\{pillCopy\.customDurationPlaceholder\}/);
  assert.match(src, /resolveGrantScopeControlSpec/);
  assert.match(src, /grantedOverrides\.grant_scope = selectedGrantScope/);
  assert.match(src, /accessibilityRole="adjustable"/);
  assert.doesNotMatch(src, /spec\.stops\.slice\(0,\s*6\)/);
  assert.match(src, /groupReadyForTestPrompts\(q\)/);
  assert.match(src, /isReadyForTestQuestion\(q\)/);
  assert.match(src, /ReadyForTestIcon/);
  assert.match(src, /min-w-0/);
  assert.match(src, /shrink/);
  assert.doesNotMatch(src, /accessibilityLabel="Duration in seconds"/);
});

test("Android InfinityPill renders SymbolIcon in popup headers, ProjectAvatar on list rows, and passes unfiltered counts to PillBar (mo-2lajwd, mo-vd5dy6)", () => {
  const src = readFileSync(new URL("InfinityPill.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /isReadyForTestQuestion/);
  assert.match(src, /SymbolIcon/);
  assert.match(src, /ProjectAvatar/);
  assert.match(src, /getPillCopy\(/);
  assert.match(src, /pillCopy\.readyForTestLabel/);
  assert.match(src, /counts=\{unfilteredCounts\}/);
  assert.doesNotMatch(src, /rftCount=\{rftCount\}/);
});

test("Android formatBytes formats fractional GiB accurately without rounding 4.25 GiB to 4.3 GiB", () => {
  assert.equal(formatBytes(4 * 1024 ** 3), "4 GiB");
  assert.equal(formatBytes(4.25 * 1024 ** 3), "4.25 GiB");
  assert.equal(formatBytes(4.5 * 1024 ** 3), "4.5 GiB");
  assert.equal(formatBytes(4.125 * 1024 ** 3), "4.125 GiB");
  assert.equal(formatBytes(512 * 1024 ** 2), "512 MiB");
});

test("Android QuestionDetail uses compact sliders (no per-stop chip dump), bg-card, and localised RFT/pagination labels", () => {
  const src = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");
  assert.doesNotMatch(src, /memSpec\.stops\.map\(/);
  assert.doesNotMatch(src, /cpuSpec\.stops\.map\(/);
  assert.match(src, /pillCopy\.requestedPrefix/);
  assert.doesNotMatch(src, /bg-surface-raised/);
  assert.match(src, /bg-card/);
  assert.doesNotMatch(src, />\s*Ready for test\s*</);
  assert.match(src, /\{pillCopy\.readyForTestLabel\}/);
  assert.match(src, /pillCopy\.questionOf\(/);
  assert.match(src, /pillCopy\.questionNumber\(/);
});

test("Android pillI18n provides en-GB and th locales", () => {
  assert.equal(resolvePillLocale("th-TH"), "th");
  assert.equal(resolvePillLocale("en-US"), "en-GB");
  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  assert.equal(en.readyForTestLabel, "Ready for test");
  assert.equal(th.readyForTestLabel, "พร้อมทดสอบ");
  assert.equal(en.requestedPrefix, "Requested");
  assert.equal(th.requestedPrefix, "ที่ขอ");
  assert.equal(en.questionOf(2, 5), "Question 2 of 5");
  assert.equal(th.questionOf(2, 5), "คำถามที่ 2 จาก 5");
  assert.equal(en.questionNumber(2), "Question 2");
  assert.equal(th.questionNumber(2), "คำถามที่ 2");
  assert.equal(th.customDurationLabel, "กำหนดระยะเวลาเอง");
  assert.equal(th.grantScopeLabel, "ขอบเขตสิทธิ์");
  assert.equal(th.all(3), "ทั้งหมด (3)");
});
