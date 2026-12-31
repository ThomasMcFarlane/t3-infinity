import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../..");
const infinityDir = join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity");

test("mo-ype8tt: mobile pillI18n provides en-GB and th inline gallery & lightbox strings", () => {
  const src = readFileSync(join(infinityDir, "pillI18n.ts"), "utf8");
  for (const needle of [
    'galleryLabel: "Screenshots"',
    'galleryPrev: "Previous image"',
    'galleryNext: "Next image"',
    'galleryClose: "Close preview"',
    'galleryLoading: "Loading image…"',
    'galleryUnavailable: "Image unavailable"',
    'galleryRetry: "Retry"',
    'previewLoading: "Loading preview…"',
    'previewUnavailable: "Preview unavailable"',
    'galleryLabel: "ภาพหน้าจอ"',
    'galleryPrev: "ภาพก่อนหน้า"',
    'galleryNext: "ภาพถัดไป"',
    'galleryClose: "ปิดภาพตัวอย่าง"',
    'galleryLoading: "กำลังโหลดภาพ…"',
    'galleryUnavailable: "ไม่สามารถโหลดภาพได้"',
    'galleryRetry: "ลองอีกครั้ง"',
    'previewLoading: "กำลังโหลดตัวอย่าง…"',
    'previewUnavailable: "ไม่สามารถโหลดตัวอย่างได้"',
  ]) {
    assert.ok(src.includes(needle), `pillI18n.ts missing ${needle}`);
  }
});

test("mo-ype8tt: Android QuestionMedia renders horizontal thumbnail strip, safe-area lightbox Modal, and preserves audio/video", () => {
  const src = readFileSync(join(infinityDir, "QuestionMedia.tsx"), "utf8");
  assert.match(src, /useSafeAreaInsets/);
  assert.match(src, /StatusBar\.currentHeight/);
  assert.match(src, /<LightboxGalleryPager\b/);
  assert.match(src, /onRequestClose=\{(?:onClose|handleClose)\}/);
  const zoomSrc = readFileSync(
    join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/ZoomableLightboxImage.tsx"),
    "utf8",
  );
  assert.match(src, /<ZoomableLightboxImage/);
  assert.match(zoomSrc, /resizeMode="contain"/);
  assert.match(src, /galleryCount/);
  assert.match(src, /galleryCounter/);
  assert.match(src, /galleryPrev/);
  assert.match(src, /galleryNext/);
  assert.match(src, /galleryClose/);
  assert.match(src, /pillCopy\.previewUnavailable/);
  assert.match(src, /pillCopy\.previewLoading/);
  assert.match(src, /pillCopy\.galleryRetry/);
  assert.doesNotMatch(src, /"Preview unavailable"/);
  assert.doesNotMatch(src, /"Loading preview…"/);
  assert.doesNotMatch(src, /accessibilityLabel="Retry"/);
  assert.match(src, /collectOrderedPromptMediaItems/);
  assert.match(src, /initialUrl=\{lightboxUrl\}/);
  assert.match(src, /const \[activeKey,\s*setActiveKey\] = useState\(resolvedInitialKey\)/);
  assert.match(src, /<InlineAudioPlayer\b/);
  assert.match(src, /extractPromptAudioMedia/);
  assert.match(src, /fetchAttachmentBlob\(url,\s*\{\s*kind,\s*signal:\s*controller\.signal\s*\}\)/);
});
