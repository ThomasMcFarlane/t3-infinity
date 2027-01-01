import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { getPillCopy } from "../overlay/apps/mobile/src/features/infinity/pillI18n.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..", "..");
const infinityDir = path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity");

test("mo-al85rc Mobile: pillI18n includes ADR Q&A copy in en-GB and th", () => {
  const en = getPillCopy("en-GB");
  const th = getPillCopy("th");
  for (const key of [
    "adrCommentsTitle",
    "adrCommentsEmpty",
    "adrCommentKindQuestion",
    "adrCommentKindReply",
    "adrCommentKindComment",
    "adrCommentHumanRole",
    "adrCommentAgentRole",
    "adrAskPlaceholder",
    "adrAskSubmit",
    "adrAskSubmitting",
    "adrAskError",
    "adrCommentsRefresh",
  ]) {
    assert.ok(typeof en[key] === "string" && en[key].length > 0, `en-GB missing ${key}`);
    assert.ok(typeof th[key] === "string" && th[key].length > 0, `th missing ${key}`);
  }
});

test("mo-al85rc Mobile: AdrDetail renders enriched conflicts, Q&A thread, composer, and live SSE refresh without thick left borders", () => {
  const src = fs.readFileSync(path.join(infinityDir, "AdrDetail.tsx"), "utf8");
  assert.match(src, /normalizeAdrConflicts\(active\)/);
  assert.match(src, /cf\.cross_project && cf\.project/);
  assert.match(src, /onSelectAdr\(cf\.adr_id\)/);
  assert.match(src, /submitAdrQuestionRequest/);
  assert.match(src, /client\.addAdrComment\(adrId, \{ body, kind: "question" \}\)/);
  assert.match(src, /subscribeMomentoAdrRefresh\(/);
  assert.match(src, /copy\.adrCommentsTitle/);
  assert.match(src, /copy\.adrAskSubmit/);
  assert.doesNotMatch(src, /borderLeftWidth\s*:\s*[34]/);
  assert.doesNotMatch(src, /border-left\s*:\s*[34]px/);
});

test("mo-al85rc Mobile: momento-api-client.d.mts declares enriched conflict and comment types", () => {
  const dts = fs.readFileSync(path.join(infinityDir, "momento-api-client.d.mts"), "utf8");
  assert.match(dts, /export interface AdrConflictDetail/);
  assert.match(dts, /export interface NormalizedAdrConflict/);
  assert.match(dts, /export interface AdrComment/);
  assert.match(dts, /export function normalizeAdrConflicts/);
  assert.match(dts, /export function normalizeAdrComment/);
  assert.match(dts, /listAdrComments\(/);
  assert.match(dts, /addAdrComment\(/);
});
