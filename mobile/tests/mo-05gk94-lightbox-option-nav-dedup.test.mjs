import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  canonicalizeMediaComparisonKey,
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

function loadStripExcludedMarkdownImages() {
  const tsx = readFileSync(join(infinityDir, "QuestionText.tsx"), "utf8");
  const start = tsx.indexOf("function stripMarkdownImageTitle(");
  const end = tsx.indexOf("\nexport function QuestionText(");
  assert.ok(start !== -1 && end > start, "Expected stripExcludedMarkdownImages block in QuestionText.tsx");
  const snippet = tsx.slice(start, end);
  const js = stripTypeScriptTypes(snippet).replace(/^export /m, "");
  return new Function("canonicalizeMediaComparisonKey", `${js}\nreturn stripExcludedMarkdownImages;`)(
    canonicalizeMediaComparisonKey,
  );
}

test("mo-05gk94: Android QuestionMedia exports OptionImagePreviewThumb and ImageGalleryLightbox with itemKey and data URI support", () => {
  const src = readFileSync(join(infinityDir, "QuestionMedia.tsx"), "utf8");
  assert.match(src, /export function OptionImagePreviewThumb\b/);
  assert.match(src, /export function ImageGalleryLightbox\b/);
  assert.match(src, /export type ImageMeta\b/);
  assert.match(src, /export type ResolvedImageItem\b/);
  assert.match(src, /itemKey\?:\s*string/);
  assert.match(src, /const isDirectDataImage = kind === "image" && \/\^data:image\\\/\/i\.test\(url\)/);
  assert.match(src, /dedupOptionPreviews = true/);
  // Tapping option preview thumbnail stops propagation to avoid toggling option
  assert.match(src, /onPress=\{\(event\) => \{\s*event\.stopPropagation\(\);\s*onOpenLightbox\(itemKey\);/);
  // Retry inside failed option preview thumbnail also stops propagation
  assert.match(src, /event\.stopPropagation\(\);\s*retry\(\);/);
  // Lightbox keeps swipe paging, Prev/Next buttons, counter, and safe-area insets
  assert.match(src, /<LightboxGalleryPager\b/);
  assert.match(src, /pillCopy\.galleryPrev/);
  assert.match(src, /pillCopy\.galleryNext/);
  assert.match(src, /pillCopy\.galleryCounter/);
});

test("mo-05gk94: Android QuestionDetail keys option previews by index:id, disables dedup on approval cards, and wires lightbox initialKey", () => {
  const src = readFileSync(join(infinityDir, "QuestionDetail.tsx"), "utf8");
  assert.match(src, /collectOptionImagePreviewEntries/);
  assert.match(src, /collectOptionImagePreviewCanonicalKeys/);
  assert.match(src, /const itemKey = `\$\{entry\.optionIndex\}:\$\{entry\.optionId\}`/);
  assert.match(src, /<OptionImagePreviewThumb\b/);
  assert.match(src, /<ImageGalleryLightbox\b/);
  assert.match(src, /items=\{readyOptionLightboxItems\}/);
  assert.match(src, /initialKey=\{optionLightboxKey\}/);
  assert.match(src, /excludeImageKeys=\{optionImageKeys\}/);
  assert.match(src, /dedupOptionPreviews=\{false\}/);
});

test("mo-05gk94: Android option preview dedup preserves external https images and approval card media", () => {
  const extUrl = "https://cdn.example.com/mock.png";
  const question = {
    id: "mo-approval",
    prompts: [
      {
        id: "p1",
        media: [
          { kind: "image", url: attPath(UUID_1) },
          { kind: "image", url: attPath(UUID_2) },
        ],
        options: [
          { id: "o1", label: "A", preview: { image_url: attAbs(UUID_1) } },
          { id: "o2", label: "External", preview: { image_url: extUrl } },
        ],
      },
    ],
  };

  // Android option preview entries exclude external https URLs
  const optEntries = collectOptionImagePreviewEntries(question.prompts[0], ORIGIN);
  assert.equal(optEntries.length, 1);
  assert.equal(optEntries[0].optionId, "o1");

  // Android canonical key set matches only rendered entries (no external https URL)
  const optKeys = collectOptionImagePreviewCanonicalKeys(question.prompts[0], ORIGIN);
  assert.equal(optKeys.size, 1);
  assert.equal(optKeys.has(`url:${extUrl}`), false);

  // Approval cards disable dedup so prompt media is never stripped when PromptEditor is absent
  const approvalMedia = collectOrderedPromptMediaItems(question, ORIGIN, {
    promptIndex: 0,
    dedupOptionPreviews: false,
  });
  assert.deepEqual(approvalMedia.map((m) => m.url), [attPath(UUID_1), attPath(UUID_2)]);
});

test("mo-05gk94: Android two options sharing the same image URL resolve distinct keys and advance lightbox index cleanly", () => {
  const sharedUrl = attPath(UUID_1);
  const prompt = {
    id: "p-dup",
    options: [
      { id: "opt-a", label: "Option A", preview: { image_url: sharedUrl, caption: "First" } },
      { id: "opt-b", label: "Option B", preview: { image_url: sharedUrl, caption: "Second" } },
      { id: "opt-c", label: "Option C", preview: { image_url: attPath(UUID_2), caption: "Third" } },
    ],
  };

  const entries = collectOptionImagePreviewEntries(prompt, ORIGIN);
  const resolved = {};
  for (const entry of entries) {
    const itemKey = `${entry.optionIndex}:${entry.optionId}`;
    resolved[itemKey] = {
      itemKey,
      url: entry.url,
      label: entry.label,
      caption: entry.caption,
      uri: `file://cache/${entry.optionId}.png`,
    };
  }
  const items = entries.map((entry) => resolved[`${entry.optionIndex}:${entry.optionId}`]);
  assert.equal(items.length, 3);
  assert.deepEqual(
    items.map((it) => it.label),
    ["Option A", "Option B", "Option C"],
  );
  // Stepping Next by itemKey advances 0 -> 1 -> 2 even when URLs match
  const idx0 = items.findIndex((it) => it.itemKey === items[0].itemKey);
  const idx1 = items.findIndex((it) => it.itemKey === items[1].itemKey);
  const idx2 = items.findIndex((it) => it.itemKey === items[2].itemKey);
  assert.deepEqual([idx0, idx1, idx2], [0, 1, 2]);
});

test("mo-05gk94: stripExcludedMarkdownImages handles empty exclusions, linked images, fenced code blocks, and linear-time input", () => {
  const stripExcludedMarkdownImages = loadStripExcludedMarkdownImages();
  const dupRel = attPath(UUID_1);
  const dupAbs = attAbs(UUID_1);
  const keepUrl = attPath(UUID_3);
  const extUrl = "https://cdn.example.com/external.png";
  const excluded = new Set([canonicalizeMediaComparisonKey(dupRel, ORIGIN)]);

  // Empty exclusions fast-path returns exact input untouched
  const rawWithBlanks = `Hello\n\n\n\n![dup](${dupRel})`;
  assert.equal(stripExcludedMarkdownImages(rawWithBlanks, new Set(), ORIGIN), rawWithBlanks);
  assert.equal(stripExcludedMarkdownImages(rawWithBlanks, null, ORIGIN), rawWithBlanks);

  // Strips duplicate inline image (relative & absolute) while preserving external/other images
  const stripped = stripExcludedMarkdownImages(
    `Before ![dup](${dupAbs})\n\n\n![keep](${keepUrl}) ![ext](${extUrl})`,
    excluded,
    ORIGIN,
  );
  assert.equal(stripped, `Before \n\n![keep](${keepUrl}) ![ext](${extUrl})`);

  // Preserves linked images intact (never turns `[![x](dup)](link)` into `[](link)`)
  const linked = `Check [![x](${dupRel})](https://example.com/full) here`;
  assert.equal(stripExcludedMarkdownImages(linked, excluded, ORIGIN), linked);

  // Preserves fenced code blocks (both backtick and tilde) and blank lines inside them untouched
  const withFences = [
    "Intro",
    "```markdown",
    `![dup](${dupRel})`,
    "",
    "",
    "",
    "after blanks",
    "```",
    `![dup](${dupAbs})`,
    "~~~md",
    `![dup](${dupRel})`,
    "",
    "",
    "~~~",
    "Outro",
  ].join("\n");
  const fencedOut = stripExcludedMarkdownImages(withFences, excluded, ORIGIN);
  assert.match(fencedOut, /```markdown\n!\[dup\]\([^\n]+\)\n\n\n\nafter blanks\n```/);
  assert.match(fencedOut, /~~~md\n!\[dup\]\([^\n]+\)\n\n\n~~~/);
  assert.ok(!fencedOut.includes(`![dup](${dupAbs})`), "image outside fences should be stripped");

  // Linear-time O(N) performance on 80,000 chars of repeated `![`
  const hostile1 = "![".repeat(40000);
  const t0 = performance.now();
  assert.equal(stripExcludedMarkdownImages(hostile1, excluded, ORIGIN), hostile1);
  const elapsed1 = performance.now() - t0;
  assert.ok(elapsed1 < 200, `hostile1 took ${elapsed1.toFixed(1)}ms, expected linear time`);

  const hostile2 = "![".repeat(40000) + "]";
  const t1 = performance.now();
  assert.equal(stripExcludedMarkdownImages(hostile2, excluded, ORIGIN), hostile2);
  const elapsed2 = performance.now() - t1;
  assert.ok(elapsed2 < 200, `hostile2 took ${elapsed2.toFixed(1)}ms, expected linear time`);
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
