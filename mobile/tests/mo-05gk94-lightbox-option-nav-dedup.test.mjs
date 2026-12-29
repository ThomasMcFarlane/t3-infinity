import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  collectOptionImagePreviewCanonicalKeys,
  collectOptionImagePreviewEntries,
  collectOrderedPromptMediaItems,
} from "../../src/momento-api-client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../..");
const infinityDir = join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity");
const ORIGIN = "https://momento.dynacom.dev";

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";

const attPath = (id) => `/api/v1/projects/DynacomSolutions/app/attachments/${id}`;
const attAbs = (id) => `${ORIGIN}${attPath(id)}`;

test("mo-05gk94: Android QuestionMedia exports OptionImagePreviewThumb and ImageGalleryLightbox with stopPropagation", () => {
  const src = readFileSync(join(infinityDir, "QuestionMedia.tsx"), "utf8");
  assert.match(src, /export function OptionImagePreviewThumb\b/);
  assert.match(src, /export function ImageGalleryLightbox\b/);
  assert.match(src, /export type ImageMeta\b/);
  assert.match(src, /export type ResolvedImageItem\b/);
  // Tapping option preview thumbnail stops propagation to avoid toggling option
  assert.match(src, /onPress=\{\(event\) => \{\s*event\.stopPropagation\(\);\s*onOpenLightbox\(meta\.url\);/);
  // Retry inside failed option preview thumbnail also stops propagation
  assert.match(src, /event\.stopPropagation\(\);\s*retry\(\);/);
  // Lightbox keeps swipe paging, Prev/Next buttons, counter, and safe-area insets
  assert.match(src, /pagingEnabled/);
  assert.match(src, /pillCopy\.galleryPrev/);
  assert.match(src, /pillCopy\.galleryNext/);
  assert.match(src, /pillCopy\.galleryCounter/);
});

test("mo-05gk94: Android QuestionDetail wires option image previews, full-array lightbox navigation, and markdown image dedup", () => {
  const src = readFileSync(join(infinityDir, "QuestionDetail.tsx"), "utf8");
  assert.match(src, /collectOptionImagePreviewEntries/);
  assert.match(src, /collectOptionImagePreviewCanonicalKeys/);
  assert.match(src, /<OptionImagePreviewThumb\b/);
  assert.match(src, /<ImageGalleryLightbox\b/);
  assert.match(src, /items=\{readyOptionLightboxItems\}/);
  assert.match(src, /initialUrl=\{optionLightboxUrl\}/);
  assert.match(src, /excludeImageKeys=\{optionImageKeys\}/);
});

test("mo-05gk94: Android QuestionText strips excluded inline markdown images without breaking surrounding text", () => {
  const src = readFileSync(join(infinityDir, "QuestionText.tsx"), "utf8");
  assert.match(src, /export function stripExcludedMarkdownImages\b/);
  assert.match(src, /canonicalizeMediaComparisonKey/);
  assert.match(src, /excludeImageKeys/);
});

test("mo-05gk94: Android shared media pipeline deduplicates option preview images from prompt gallery", () => {
  const question = {
    id: "mo-r1n92e",
    prompts: [
      {
        id: "p1",
        media: [
          { kind: "image", url: attPath(UUID_1) },
          { kind: "image", url: attAbs(UUID_2) },
          { kind: "image", url: attPath(UUID_3) },
        ],
        options: [
          { id: "o1", label: "A", preview: { image_url: attAbs(UUID_1) } },
          { id: "o2", label: "B", preview: { image_url: attPath(UUID_2) } },
        ],
      },
    ],
  };

  const optEntries = collectOptionImagePreviewEntries(question.prompts[0], ORIGIN);
  assert.equal(optEntries.length, 2);
  const optKeys = collectOptionImagePreviewCanonicalKeys(question.prompts[0], ORIGIN);
  assert.equal(optKeys.size, 2);

  const gallery = collectOrderedPromptMediaItems(question, ORIGIN, { promptIndex: 0 });
  assert.deepEqual(gallery.map((g) => g.url), [attPath(UUID_3)]);
});

test("mo-05gk94: Android pillI18n retains both en-GB and th lightbox localization", () => {
  const src = readFileSync(join(infinityDir, "pillI18n.ts"), "utf8");
  assert.match(src, /galleryCounter:\s*\(index,\s*total\)\s*=>\s*`\$\{index\} \/ \$\{total\}`/);
  assert.match(src, /galleryPrev:\s*"Previous image"/);
  assert.match(src, /galleryNext:\s*"Next image"/);
  assert.match(src, /galleryPrev:\s*"ภาพก่อนหน้า"/);
  assert.match(src, /galleryNext:\s*"ภาพถัดไป"/);
});
