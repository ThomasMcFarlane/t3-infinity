import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const infinityDir = path.resolve(__dirname, "../overlay/apps/mobile/src/features/infinity");

test("UnifiedCardComposer.tsx exports shared mobile composer with voice and attachments support", () => {
  const src = fs.readFileSync(path.join(infinityDir, "UnifiedCardComposer.tsx"), "utf8");
  assert.match(src, /export function UnifiedCardComposer/);
  assert.match(src, /useGlobalVoiceInput/);
  assert.match(src, /testID="unified-composer-mic"/);
  assert.match(src, /testID="unified-composer-attach"/);
  assert.match(src, /accessibilityRole="progressbar"/);
  assert.match(src, /Retry upload/);
  assert.doesNotMatch(src, /borderLeftWidth:\s*[34]/);
});

test("AdrDetail.tsx uses UnifiedCardComposer for ADR decision and inline comment inputs", () => {
  const src = fs.readFileSync(path.join(infinityDir, "AdrDetail.tsx"), "utf8");
  assert.match(src, /import \{ UnifiedCardComposer \} from "\.\/UnifiedCardComposer"/);
  assert.match(src, /surface="adr"/);
  assert.match(src, /surface="markdown_review"/);
  assert.match(src, /voiceTargetId=\{`adr-decision:\$\{active\.id\}`\}/);
  assert.match(src, /voiceTargetId=\{`adr-inline:\$\{active\.id\}`\}/);
});

test("QuestionDetail.tsx uses UnifiedCardComposer for question replies, approval reasons, and MDR comments", () => {
  const src = fs.readFileSync(path.join(infinityDir, "QuestionDetail.tsx"), "utf8");
  assert.match(src, /import \{ UnifiedCardComposer \} from "\.\/UnifiedCardComposer"/);
  assert.match(src, /surface="question"/);
  assert.match(src, /surface="approval"/);
  assert.match(src, /surface="markdown_review"/);
  assert.match(src, /voiceTargetId=\{`question-prompt:\$\{prompt\.id\}`\}/);
  assert.match(src, /voiceTargetId=\{`approval-reason:\$\{q\.id\}`\}/);
});
