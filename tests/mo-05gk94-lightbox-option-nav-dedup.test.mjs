import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  canonicalizeMediaComparisonKey,
  collectOptionImagePreviewCanonicalKeys,
  collectOptionImagePreviewEntries,
  collectOrderedPromptMediaItems,
} from "../src/momento-api-client.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");
const ORIGIN = "https://momento.dynacom.dev";

const UUID_1 = "11111111-1111-4111-8111-111111111111";
const UUID_2 = "22222222-2222-4222-8222-222222222222";
const UUID_3 = "33333333-3333-4333-8333-333333333333";
const UUID_4 = "44444444-4444-4444-8444-444444444444";
const UUID_5 = "55555555-5555-4555-8555-555555555555";

const attPath = (id) => `/api/v1/projects/DynacomSolutions/app/attachments/${id}`;
const attAbs = (id) => `${ORIGIN}${attPath(id)}`;

test("mo-05gk94: canonicalizeMediaComparisonKey matches relative and same-origin absolute attachment URLs and rejects unsafe schemes", () => {
  const relKey = canonicalizeMediaComparisonKey(attPath(UUID_1), ORIGIN);
  const absKey = canonicalizeMediaComparisonKey(attAbs(UUID_1), ORIGIN);
  const queryKey = canonicalizeMediaComparisonKey(`${attAbs(UUID_1)}?v=2#frag`, ORIGIN);
  const lowerKey = canonicalizeMediaComparisonKey(`/api/v1/projects/dynacomsolutions/app/attachments/${UUID_1}`, ORIGIN);

  assert.equal(relKey, `attachment:/api/v1/projects/dynacomsolutions/app/attachments/${UUID_1}`);
  assert.equal(absKey, relKey);
  assert.equal(queryKey, relKey);
  assert.equal(lowerKey, relKey);

  // Cross-origin attachment must NOT collapse to same-origin attachment key
  const crossOrigin = canonicalizeMediaComparisonKey(`https://evil.example${attPath(UUID_1)}`, ORIGIN);
  assert.notEqual(crossOrigin, relKey);

  // Unsafe schemes and traversal return null
  assert.equal(canonicalizeMediaComparisonKey("javascript:alert(1)", ORIGIN), null);
  assert.equal(canonicalizeMediaComparisonKey("data:text/html,<script>1</script>", ORIGIN), null);
  assert.equal(canonicalizeMediaComparisonKey("/api/v1/projects/a/b/attachments/../secret", ORIGIN), null);
  assert.equal(canonicalizeMediaComparisonKey("https://user:pass@example.com/a.png", ORIGIN), null);
  assert.equal(canonicalizeMediaComparisonKey("//cdn.example.com/a.png", ORIGIN), null);
});

test("mo-05gk94: collectOptionImagePreviewEntries preserves option order, skips non-image options, and keeps label/caption/alt", () => {
  const prompt = {
    id: "p1",
    options: [
      {
        id: "opt-1",
        label: "Layout A",
        preview: { image_url: attPath(UUID_1), caption: "Compact header", alt: "Alt A" },
      },
      {
        id: "opt-text",
        label: "Keep current layout",
      },
      {
        id: "opt-video",
        label: "Motion option",
        preview: { video_url: attPath(UUID_4), image_url: attPath(UUID_5) },
      },
      {
        id: "opt-2",
        label: "Layout B",
        preview: { image_url: attAbs(UUID_2), caption: "Expanded cards" },
      },
      {
        id: "opt-bad",
        label: "Unsafe option",
        preview: { image_url: "javascript:alert(1)" },
      },
      {
        id: "opt-3",
        label: "Layout C",
        preview: { image_url: attPath(UUID_3) },
      },
    ],
  };

  const entries = collectOptionImagePreviewEntries(prompt, ORIGIN);
  assert.equal(entries.length, 3);
  assert.deepEqual(
    entries.map((e) => ({ optionId: e.optionId, optionIndex: e.optionIndex, label: e.label, caption: e.caption, alt: e.alt })),
    [
      { optionId: "opt-1", optionIndex: 0, label: "Layout A", caption: "Compact header", alt: "Alt A" },
      { optionId: "opt-2", optionIndex: 3, label: "Layout B", caption: "Expanded cards", alt: "Layout B" },
      { optionId: "opt-3", optionIndex: 5, label: "Layout C", caption: "", alt: "Layout C" },
    ],
  );
  assert.equal(entries[0].url, attPath(UUID_1));
  assert.equal(entries[1].url, attAbs(UUID_2));
  assert.equal(entries[2].url, attPath(UUID_3));
});

test("mo-05gk94: collectOrderedPromptMediaItems suppresses prompt/question media matching option previews (relative & absolute) and deduplicates duplicates", () => {
  const question = {
    id: "mo-r1n92e",
    media: [
      { kind: "image", url: attAbs(UUID_2), caption: "Dup question media" },
      { kind: "image", url: attPath(UUID_4), caption: "Context screenshot" },
      { kind: "image", url: attAbs(UUID_4), caption: "Duplicate context screenshot" },
    ],
    attachments: [
      { url: attPath(UUID_3), content_type: "image/png", caption: "Dup attachment" },
      { url: attPath(UUID_5), content_type: "image/png", caption: "Unique attachment" },
    ],
    prompts: [
      {
        id: "p1",
        media: [
          { kind: "image", url: attPath(UUID_1), caption: "Dup prompt media" },
        ],
        options: [
          { id: "o1", label: "Opt 1", preview: { image_url: attAbs(UUID_1) } },
          { id: "o2", label: "Opt 2", preview: { image_url: attPath(UUID_2) } },
          { id: "o3", label: "Opt 3", preview: { image_url: attAbs(UUID_3) } },
        ],
      },
    ],
  };

  const items = collectOrderedPromptMediaItems(question, ORIGIN, { promptIndex: 0 });
  assert.deepEqual(
    items.map((it) => it.url),
    [attPath(UUID_4), attPath(UUID_5)],
    "only non-option screenshots should remain, deduplicated across relative/absolute URLs",
  );

  // When dedupOptionPreviews is explicitly disabled, all unique images remain
  const allItems = collectOrderedPromptMediaItems(question, ORIGIN, {
    promptIndex: 0,
    dedupOptionPreviews: false,
  });
  assert.equal(allItems.length, 5);
});

test("mo-05gk94: prompt with NO option previews keeps all 5 screenshots in inline gallery strip", () => {
  const question = {
    id: "mo-signoff",
    prompts: [
      {
        id: "p1",
        media: [
          { kind: "image", url: attPath(UUID_1), caption: "Step 1" },
          { kind: "image", url: attPath(UUID_2), caption: "Step 2" },
          { kind: "image", url: attPath(UUID_3), caption: "Step 3" },
          { kind: "image", url: attPath(UUID_4), caption: "Step 4" },
          { kind: "image", url: attPath(UUID_5), caption: "Step 5" },
        ],
        options: [
          { id: "approve", label: "Approve" },
          { id: "changes", label: "Request changes" },
        ],
      },
    ],
  };

  const keys = collectOptionImagePreviewCanonicalKeys(question.prompts[0], ORIGIN);
  assert.equal(keys.size, 0);
  const items = collectOrderedPromptMediaItems(question, ORIGIN, { promptIndex: 0 });
  assert.equal(items.length, 5);
});

test("mo-05gk94: Desktop native-bottom-pill wires option lightbox array navigation, stopPropagation, and markdown image dedup", () => {
  const src = readFileSync(join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  assert.match(src, /collectOptionImagePreviewEntries/);
  assert.match(src, /collectOptionImagePreviewCanonicalKeys/);
  assert.match(src, /shouldSuppressExcludedMarkdownImage/);
  assert.match(src, /excludeImageKeys:\s*activeOptionImageKeys/);
  assert.match(src, /dedupOptionPreviews:\s*true/);
  assert.match(src, /items:\s*optionLightboxItems\.length > 1 \? optionLightboxItems : undefined/);
  assert.match(src, /index:\s*optionLightboxItems\.length > 1 \? optionImageIdx : undefined/);
  // Clicking thumbnail image stops propagation so it does not toggle radio/checkbox
  assert.match(src, /className:\s*"ast-qopt-preview-img"[\s\S]*?event\?\.stopPropagation\?\.\(\);[\s\S]*?setLightbox\(optionZoomPayload\)/);
  // Lightbox keyboard and button navigation remain wired
  assert.match(src, /ArrowLeft/);
  assert.match(src, /ArrowRight/);
  assert.match(src, /galleryCounter/);
});
