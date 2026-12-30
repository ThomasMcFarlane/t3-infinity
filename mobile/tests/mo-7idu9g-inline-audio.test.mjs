import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../..");
const infinityDir = join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity");

test("mo-7idu9g: mobile pillI18n provides en-GB and th inline audio strings", () => {
  const src = readFileSync(join(infinityDir, "pillI18n.ts"), "utf8");
  for (const needle of [
    'playAudio: "Play audio"',
    'pauseAudio: "Pause audio"',
    'loadingAudio: "Loading audio…"',
    'audioUnavailable: "Audio unavailable"',
    'retryAudio: "Retry"',
    'playAudio: "เล่นเสียง"',
    'pauseAudio: "หยุดเสียงชั่วคราว"',
    'loadingAudio: "กำลังโหลดเสียง…"',
    'audioUnavailable: "ไม่สามารถเล่นเสียงได้"',
    'retryAudio: "ลองอีกครั้ง"',
  ]) {
    assert.ok(src.includes(needle), `pillI18n.ts missing ${needle}`);
  }
});

test("mo-7idu9g: InlineAudioPlayer uses expo-audio, exclusive coordinator, stopPropagation, audio session, sticky error, keyed remount, and React-Compiler-safe try blocks", () => {
  const src = readFileSync(join(infinityDir, "InlineAudioPlayer.tsx"), "utf8");
  assert.match(src, /from "expo-audio"/);
  assert.match(src, /createAudioPlaybackSession/);
  assert.match(src, /createAudioPlaybackCoordinator/);
  assert.match(src, /androidAudioCoordinator\.requestPlay/);
  assert.match(src, /androidAudioCoordinator\.notifyStopped/);
  assert.match(src, /key=\{retryCount\}/);
  assert.match(src, /const \[playbackError, setPlaybackError\] = useState\(false\)/);
  assert.match(src, /event\?\.stopPropagation\?\.\(\)/);
  assert.match(src, /fetchAttachmentBlob\(audio\.url,\s*\{\s*kind:\s*"audio"/);
  assert.match(src, /min-w-0/);
  assert.doesNotMatch(src, /try\s*\{[^}]*\bthrow\b/, "no throw inside try (react-hooks-js/todo)");
});

test("mo-7idu9g: QuestionMedia and QuestionDetail render inline audio for prompt media and option previews", () => {
  const qm = readFileSync(join(infinityDir, "QuestionMedia.tsx"), "utf8");
  assert.match(qm, /extractPromptAudioMedia/);
  assert.match(qm, /<InlineAudioPlayer\b/);
  assert.ok(
    /\.filter\(\(\w+\)\s*=>\s*\w+\.kind\s*!==\s*"audio"\)/.test(qm) ||
      (/\.filter\(\(\w+\)\s*=>\s*\w+\.kind\s*===\s*"image"(?:\s|&&|\))/.test(qm) &&
        /\.filter\(\(\w+\)\s*=>\s*\w+\.kind\s*===\s*"video"(?:\s|&&|\))/.test(qm)),
    "QuestionMedia.tsx must exclude audio entries from image/video rendering",
  );
  assert.match(qm, /videoEntries\.map\(\(entry\)\s*=>\s*\(\s*<Attachment\b/);

  const qd = readFileSync(join(infinityDir, "QuestionDetail.tsx"), "utf8");
  assert.match(qd, /extractOptionAudioPreview/);
  assert.match(qd, /<InlineAudioPlayer\b/);
  assert.match(qd, /locale=\{uiLocale\}/);
});
