import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const INFINITY_DIR = new URL("../overlay/apps/mobile/src/features/infinity/", import.meta.url);

test("Android approvalCard exports single-field duration string parser", () => {
  const src = readFileSync(new URL("approvalCard.ts", INFINITY_DIR), "utf8");
  assert.match(src, /export function formatDurationShort\(/);
  assert.match(src, /export function parseDurationString\(/);
  assert.match(src, /DURATION_COMPOUND_RE/);
  assert.match(src, /30s, 15m, 2h, 1h30m/);
});

test("Android PillBar defines dedicated ReadyForTestIcon without green fill", () => {
  const src = readFileSync(new URL("PillBar.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /export function ReadyForTestIcon\(/);
  const start = src.indexOf("export function ReadyForTestIcon(");
  const nextFn = src.indexOf("\nfunction ", start + 1);
  const fnBody = nextFn === -1 ? src.slice(start) : src.slice(start, nextFn);
  assert.match(fnBody, /<Rect x=\{5\} y=\{4\} width=\{14\} height=\{17\} rx=\{2\} \/>/);
  assert.match(fnBody, /M9 13l2 2 4-4/);
  assert.doesNotMatch(fnBody, /#39c678/);
});

test("Android QuestionDetail implements Option C keyline controls, inline duration input, grant scope, and grouped RFT pager", () => {
  const src = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /parseDurationString/);
  assert.match(src, /formatDurationShort/);
  assert.match(src, /accessibilityLabel="Custom duration"/);
  assert.match(src, /placeholder="e\.g\. 45m"/);
  assert.match(src, /resolveGrantScopeControlSpec/);
  assert.match(src, /grantedOverrides\.grant_scope = grantScope/);
  assert.match(src, /groupReadyForTestPrompts\(q\)/);
  assert.match(src, /isReadyForTestQuestion\(q\)/);
  assert.match(src, /ReadyForTestIcon/);
  assert.match(src, /min-w-0/);
  assert.match(src, /shrink/);
  assert.doesNotMatch(src, /accessibilityLabel="Duration in seconds"/);
});

test("Android InfinityPill renders dedicated ReadyForTestIcon on RFT list rows", () => {
  const src = readFileSync(new URL("InfinityPill.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /isReadyForTestQuestion/);
  assert.match(src, /ReadyForTestIcon/);
  assert.match(src, /"Ready for test"/);
});

test("Android pillI18n provides en-GB and th locales", () => {
  const src = readFileSync(new URL("pillI18n.ts", INFINITY_DIR), "utf8");
  assert.match(src, /"en-GB":/);
  assert.match(src, /th:/);
  assert.match(src, /พร้อมทดสอบ/);
  assert.match(src, /กำหนดระยะเวลาเอง/);
  assert.match(src, /ขอบเขตสิทธิ์/);
});
