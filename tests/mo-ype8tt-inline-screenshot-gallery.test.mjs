import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  collectAuthorizedMediaEntries,
  sanitizeMediaUrl,
} from "../src/momento-api-client.mjs";
import { getPillCopy } from "../src/native-bottom-pill.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "..");

test("mo-ype8tt: collectAuthorizedMediaEntries includes question-level media and image attachments alongside prompts[].media[]", () => {
  const origin = "https://momento.example.ts.net";
  const q = {
    id: "q-gallery-1",
    media: [
      { kind: "image", url: "/api/v1/projects/org/repo/attachments/att-top-1", label: "Top 1" },
    ],
    attachments: [
      { content_type: "image/png", url: "/api/v1/projects/org/repo/attachments/att-top-2" },
      { content_type: "application/pdf", url: "/api/v1/projects/org/repo/attachments/att-doc-1" },
    ],
    prompts: [
      {
        id: "p1",
        prompt: "Review screenshots",
        media: [
          { kind: "image", url: "/api/v1/projects/org/repo/attachments/att-p1-1" },
          { kind: "audio", url: "/api/v1/projects/org/repo/attachments/att-aud-1" },
        ],
      },
    ],
  };

  const entries = collectAuthorizedMediaEntries(q, origin, { promptIndex: 0 });
  const urls = entries.map((e) => e.url);
  assert.ok(urls.includes("/api/v1/projects/org/repo/attachments/att-top-1"));
  assert.ok(urls.includes("/api/v1/projects/org/repo/attachments/att-top-2"));
  assert.ok(urls.includes("/api/v1/projects/org/repo/attachments/att-p1-1"));
  assert.ok(urls.includes("/api/v1/projects/org/repo/attachments/att-aud-1"));
  assert.ok(!urls.includes("/api/v1/projects/org/repo/attachments/att-doc-1"));
});

test("mo-ype8tt: sanitizeMediaUrl rejects unsafe schemes, traversal, and cross-origin URLs", () => {
  const origin = "https://momento.example.ts.net";
  assert.equal(sanitizeMediaUrl("javascript:alert(1)", { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl("file:///etc/passwd", { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl("data:text/html;base64,PHNjcmlwdD4=", { allowedOrigin: origin, allowDataImage: true }), null);
  assert.equal(sanitizeMediaUrl("/api/v1/projects/org/repo/attachments/../../secret", { allowedOrigin: origin }), null);
  assert.equal(sanitizeMediaUrl("https://evil.example.com/api/v1/projects/org/repo/attachments/abc", { allowedOrigin: origin }), null);
  assert.equal(
    sanitizeMediaUrl("/api/v1/projects/org/repo/attachments/abc-123", { allowedOrigin: origin }),
    "/api/v1/projects/org/repo/attachments/abc-123",
  );
  assert.equal(
    sanitizeMediaUrl(`${origin}/api/v1/projects/org/repo/attachments/abc-123`, { allowedOrigin: origin }),
    `${origin}/api/v1/projects/org/repo/attachments/abc-123`,
  );
});

test("mo-ype8tt: desktop pillCopy provides en-GB and th gallery and lightbox strings", () => {
  const en = getPillCopy("en-GB");
  assert.equal(en.galleryLabel, "Screenshots");
  assert.equal(en.galleryCount(1), "1 screenshot");
  assert.equal(en.galleryCount(4), "4 screenshots");
  assert.equal(en.galleryCounter(2, 4), "2 / 4");
  assert.equal(en.galleryPrev, "Previous image");
  assert.equal(en.galleryNext, "Next image");
  assert.equal(en.galleryClose, "Close preview");
  assert.equal(en.galleryRetry, "Retry");

  const th = getPillCopy("th");
  assert.equal(th.galleryLabel, "ภาพหน้าจอ");
  assert.equal(th.galleryCount(4), "4 ภาพหน้าจอ");
  assert.equal(th.galleryCounter(2, 4), "2 / 4");
  assert.equal(th.galleryPrev, "ภาพก่อนหน้า");
  assert.equal(th.galleryNext, "ภาพถัดไป");
  assert.equal(th.galleryClose, "ปิดภาพตัวอย่าง");
  assert.equal(th.galleryRetry, "ลองอีกครั้ง");
});

test("mo-ype8tt: desktop CSS defines horizontal thumbnail strip and lightbox navigation chrome", () => {
  const css = readFileSync(join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  assert.match(css, /\.ast-qmedia-strip\s*\{[^}]*overflow-x:\s*auto/);
  assert.match(css, /\.ast-qmedia-thumb-card\s*\{/);
  assert.match(css, /\.ast-qmedia-gallery-badge\s*\{/);
  assert.match(css, /\.mo-preview-lightbox-topbar/);
  assert.match(css, /\.mo-preview-lightbox-nav/);
  assert.match(css, /\.mo-preview-lightbox-counter/);
  assert.match(css, /\.mo-preview-lightbox-dots/);
});
