import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const REPO_ROOT = join(import.meta.dirname, "../..");
const PATCH_PATH = join(REPO_ROOT, "mobile/patches/10-voice-activation-latency.patch");

test("mo-qmixj4: mobile patch publishes optimistic preparing state synchronously on tap", () => {
  const patch = readFileSync(PATCH_PATH, "utf8");
  assert.match(patch, /a\/apps\/mobile\/src\/features\/voice-input\/voiceInputSession\.ts/);
  assert.match(patch, /\+      state: \{ phase: "preparing", error: null, errorAction: null \},/);
  assert.match(patch, /\+      ownerKey: target\.ownerKey,/);
});

test("mo-qmixj4: mobile patch runs transcriber.prepare in parallel with recorder setup and handles late errors", () => {
  const patch = readFileSync(PATCH_PATH, "utf8");
  assert.match(patch, /a\/packages\/client-runtime\/src\/voice-input\/controller\.ts/);
  assert.match(patch, /private pendingPrepare: Promise<PreparedVoiceTranscription \| null> \| null = null;/);
  assert.match(patch, /private pendingPrepareError: unknown = null;/);
  assert.match(patch, /Start transcriber preparation in parallel with audio session setup/);
  assert.match(patch, /if \(!this\.transcription && this\.pendingPrepare && !this\.recordingHandler\)/);
  assert.match(patch, /if \(!this\.transcription && this\.pendingPrepareError !== null\)/);
  assert.match(patch, /this\.pendingPrepare = null;/);
  assert.match(patch, /this\.pendingPrepareError = null;/);
});

test("mo-qmixj4: mobile patch removes blocking preferences await and redundant single-mic setInput", () => {
  const patch = readFileSync(PATCH_PATH, "utf8");
  assert.match(patch, /a\/apps\/mobile\/src\/features\/voice-input\/VoiceInputProvider\.tsx/);
  assert.match(patch, /Never block tap activation waiting on disk\/AsyncStorage preferences/);
  assert.match(patch, /a\/apps\/mobile\/src\/features\/voice-input\/lazyVoiceRecorder\.ts/);
  assert.match(patch, /if \(inputs\.length <= 1\) return;/);
});
