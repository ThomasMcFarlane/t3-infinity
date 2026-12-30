import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

const REPO_ROOT = join(import.meta.dirname, "../..");
const PATCH_PATH = join(REPO_ROOT, "mobile/patches/10-voice-activation-latency.patch");

test("mo-qmixj4: mobile patch does not add redundant preparing publish in voiceInputSession.ts", () => {
  const patch = readFileSync(PATCH_PATH, "utf8");
  assert.doesNotMatch(patch, /a\/apps\/mobile\/src\/features\/voice-input\/voiceInputSession\.ts/);
  assert.doesNotMatch(patch, /Publish optimistic preparing state synchronously on tap/);
});

test("mo-qmixj4: mobile patch checks permission and awaits unready prepare() before capture to preserve actionable errors", () => {
  const patch = readFileSync(PATCH_PATH, "utf8");
  assert.match(patch, /a\/packages\/client-runtime\/src\/voice-input\/controller\.ts/);
  assert.match(patch, /const transcriberIsWarm =/);
  assert.match(patch, /if \(transcriber && transcriberIsWarm\)/);
  assert.match(patch, /await runTranscriptionOperation\(\(\) =>\s*\+\s*transcriber\.prepare\(\{ signal: abortController\.signal \}\),?\s*\+\s*\)/);
  // configureRecording must stay AFTER the else-branch prepare() await.
  const elseIdx = patch.indexOf("Model is unready or transcriber gates capture on consent/preparation");
  const configureIdx = patch.indexOf("await this.dependencies.configureRecording();");
  assert.ok(elseIdx !== -1 && configureIdx > elseIdx, "configureRecording must follow unready prepare() await");
  // requestPermission stays before prepare/configureRecording (not removed or moved after).
  assert.doesNotMatch(patch, /-\s*const permission = await this\.dependencies\.requestPermission\(\)/);
});

test("mo-qmixj4: mobile patch overlaps prepare() only when transcriber reports warm/prepared state", () => {
  const patch = readFileSync(PATCH_PATH, "utf8");
  assert.match(patch, /private pendingPrepare: Promise<PreparedVoiceTranscription \| null> \| null = null;/);
  assert.match(patch, /private pendingPrepareError: unknown = null;/);
  assert.match(patch, /private liveTranscriptionStarted = false;/);
  assert.match(patch, /if \(!this\.transcription && this\.pendingPrepare && !this\.recordingHandler\)/);
  assert.match(patch, /if \(!this\.transcription && this\.pendingPrepareError !== null\)/);
});

test("mo-qmixj4 B2: finishRecording calls prepared.start(recordingUri) before falling back to transcribe(uri)", () => {
  const patch = readFileSync(PATCH_PATH, "utf8");
  assert.match(patch, /!this\.liveTranscriptionStarted &&\s*\+\s*!this\.liveTranscription &&\s*\+\s*transcription\.start &&\s*\+\s*recordingUri/);
  assert.match(patch, /start\(recordingUri, \{ signal \}\)/);
});

test("mo-qmixj4 B3: releaseResources awaits pendingPrepare before releasing session lock", () => {
  const patch = readFileSync(PATCH_PATH, "utf8");
  assert.match(patch, /const pendingPrepare = this\.pendingPrepare;/);
  assert.match(patch, /await pendingPrepare\.catch\(\(\) => null\);/);
  assert.match(patch, /this\.liveTranscriptionStarted = false;/);
  assert.match(patch, /if \(this\.isCurrent\(operationToken\)\) \{\s*\+\s*this\.transcription = prepared;/);
});

test("mo-qmixj4: mobile patch removes blocking preferences await and redundant single-mic setInput", () => {
  const patch = readFileSync(PATCH_PATH, "utf8");
  assert.match(patch, /a\/apps\/mobile\/src\/features\/voice-input\/VoiceInputProvider\.tsx/);
  assert.match(patch, /Never block tap activation waiting on disk\/AsyncStorage preferences/);
  assert.match(patch, /a\/apps\/mobile\/src\/features\/voice-input\/lazyVoiceRecorder\.ts/);
  assert.match(patch, /if \(inputs\.length <= 1\) return;/);
});
