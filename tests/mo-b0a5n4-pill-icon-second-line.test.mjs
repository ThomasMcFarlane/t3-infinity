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

  // ADR row: title line has NO project icon; second meta line places mo-adr-proj-ico directly before mo-adr-proj-name
  const adrRowStart = src.indexOf("className: `ast-row mo-adr-row");
  assert.ok(adrRowStart !== -1, "Expected ADR list row");
  const adrRowSnippet = src.slice(adrRowStart, adrRowStart + 2600);
  const titleLineMatch = adrRowSnippet.match(/className: "mo-adr-row-title-line",[\s\S]*?\}, "tline"\)/);
  assert.ok(titleLineMatch, "Expected mo-adr-row-title-line");
  assert.doesNotMatch(titleLineMatch[0], /mo-adr-proj-ico/, "ADR title line must not contain project icon");

  const metaLineMatch = adrRowSnippet.match(/className: "mo-adr-row-meta",[\s\S]*?"proj"\)/);
  assert.ok(metaLineMatch, "Expected mo-adr-row-meta project chip");
  assert.match(metaLineMatch[0], /className: "mo-adr-chip mo-adr-chip-project"/);
  assert.match(metaLineMatch[0], /className: "mo-adr-proj-ico"/);
  assert.match(metaLineMatch[0], /className: "mo-adr-proj-name"/);
});

test("mo-b0a5n4: Desktop/Web bottom pill CSS enforces compact icon sizing, overflow clipping, and no thick left accent borders", () => {
  const css = readFileSync(path.join(repoRoot, "src", "native-bottom-pill.css"), "utf8");

  // Shared meta project line overflow protection
  assert.match(css, /\.t3-native-bottom-pill \.ast-meta-project-name \{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);

  // ADR project icon and name overflow protection
  assert.match(css, /\.t3-native-bottom-pill \.mo-adr-proj-ico \{[^}]*flex-shrink:\s*0;/s);
  assert.match(css, /\.t3-native-bottom-pill \.mo-adr-proj-name \{[^}]*min-width:\s*0;[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;[^}]*white-space:\s*nowrap;/s);

  // No thick left accent borders on rows
  assert.doesNotMatch(css, /\.ast-row[^}]*border-left:\s*[34]px\s+solid/s);
  assert.doesNotMatch(css, /\.mo-adr-row[^}]*border-left:\s*[34]px\s+solid/s);
});
