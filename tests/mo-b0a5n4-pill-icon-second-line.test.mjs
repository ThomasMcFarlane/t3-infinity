import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

test("mo-b0a5n4: Desktop/Web bottom pill keeps only seen/unseen dot in left gutter and project icon on second line for all 4 buckets", () => {
  const src = readFileSync(path.join(repoRoot, "src", "native-bottom-pill.mjs"), "utf8");

  // Questions / Ready for Test row: dot slot in gutter, renderMetaProjectLine on line 2
  assert.match(
    src,
    /renderUnreadDotSlot\(jsx, isUnread, renderTab, "seen-dot"\),\s*jsx\("span", \{\s*className: "ast-row-main",\s*children: \[\s*jsx\("b",[\s\S]*?renderMetaProjectLine\(/,
  );

  // Host approval row: dot slot in gutter, renderMetaProjectLine on line 2
  assert.match(
    src,
    /renderUnreadDotSlot\(jsx, isUnread, "approval", "seen-dot"\),\s*jsx\("span", \{\s*className: "ast-row-main",\s*children: \[\s*jsx\("b", \{[\s\S]*?scannedTextToPlainString\(titleScan\)[\s\S]*?renderMetaProjectLine\(/,
  );

  // Momento approval row: dot slot in gutter, renderMetaProjectLine on line 2
  assert.match(
    src,
    /renderUnreadDotSlot\(jsx, isUnread, "approval", "seen-dot"\),\s*jsx\("span", \{\s*className: "ast-row-main",\s*children: \[\s*jsx\("b", \{[\s\S]*?title: cardTitle[\s\S]*?renderMetaProjectLine\(/,
  );

  // ADR row: matches Questions / Ready for Test row structure (dot slot in gutter, renderMetaProjectLine on line 2)
  assert.match(
    src,
    /renderUnreadDotSlot\(jsx, isUnread, "adr", "seen-dot"\),\s*jsx\("span", \{\s*className: "ast-row-main",\s*children: \[\s*jsx\("b",[\s\S]*?renderMetaProjectLine\(/,
  );
  const adrRowStart = src.indexOf('"data-t3-pill-adr-row": adr.id');
  assert.ok(adrRowStart !== -1, "Expected ADR list row");
  const adrRowSnippet = src.slice(Math.max(0, adrRowStart - 200), adrRowStart + 1200);
  assert.doesNotMatch(adrRowSnippet, /mo-adr-row-title-line/, "ADR row must use standard ast-row-main layout without custom mo-adr-row-title-line");
  assert.doesNotMatch(adrRowSnippet, /mo-adr-chip/, "ADR list row must not render extra mo-adr-chip clutter");
});

test("mo-b0a5n4: Desktop/Web bottom pill CSS enforces compact icon sizing, overflow clipping, and no thick left accent borders", () => {
  const css = readFileSync(path.join(repoRoot, "src", "native-bottom-pill.css"), "utf8");

  // Shared meta project line overflow protection
  assert.match(css, /\.t3-native-bottom-pill \.ast-meta-project-name \{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);

  // ADR project icon overflow protection
  assert.match(css, /\.t3-native-bottom-pill \.mo-adr-proj-ico \{[^}]*flex-shrink:\s*0;/s);

  // No bottom border or custom row rules on ADR list rows (parity with Ready for Test & Questions)
  assert.doesNotMatch(css, /\.t3-native-bottom-pill \.mo-adr-row\s*\{/);
  assert.doesNotMatch(css, /\.t3-native-bottom-pill \.mo-adr-list\s*\{/);

  // No thick left accent borders on rows
  assert.doesNotMatch(css, /\.ast-row[^}]*border-left:\s*[34]px\s+solid/s);
  assert.doesNotMatch(css, /\.mo-adr-row[^}]*border-left:\s*[34]px\s+solid/s);
});
