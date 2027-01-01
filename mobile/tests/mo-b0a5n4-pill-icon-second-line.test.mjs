import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const INFINITY_DIR = new URL("../overlay/apps/mobile/src/features/infinity/", import.meta.url);

test("mo-b0a5n4: Android ProjectAvatar accepts size prop defaulting to 16 for picker and 14 for pill second line", () => {
  const pickerSrc = readFileSync(new URL("InboxProjectsPicker.tsx", INFINITY_DIR), "utf8");
  assert.match(pickerSrc, /export function ProjectAvatar\(\{[\s\S]*?size = 16,[\s\S]*?\}: \{[\s\S]*?size\?: number;/);
  assert.match(pickerSrc, /<MatchedT3ProjectAvatar[\s\S]*?size=\{size\}/);
  assert.match(pickerSrc, /<ProjectFavicon[\s\S]*?size=\{size\}/);
});

test("mo-b0a5n4: Android InfinityPill left gutter contains only seen/unseen dot across all 4 attention buckets", () => {
  const src = readFileSync(new URL("InfinityPill.tsx", INFINITY_DIR), "utf8");
  // Left gutter must NOT contain RowProjectAvatar
  const gutterBlockMatch = src.match(/\{isOwnLive \? \([\s\S]*?\) : \(\s*(<View className="w-2\.5[\s\S]*?<\/View>)\s*\)\}/);
  assert.ok(gutterBlockMatch, "Expected fixed-width seen/unseen dot left gutter");
  assert.doesNotMatch(gutterBlockMatch[1], /<RowProjectAvatar/);
  assert.match(gutterBlockMatch[1], /<RowStatusDot color=\{accentColor\(row\.tab\)\} \/>/);
});

test("mo-b0a5n4: Android InfinityPill places compact RowProjectAvatar inline on second line before project label with overflow protection", () => {
  const src = readFileSync(new URL("InfinityPill.tsx", INFINITY_DIR), "utf8");
  assert.match(
    src,
    /const isProjectIconRow =\s*row\.tab === "ready_for_test" \|\| row\.tab === "input" \|\| row\.tab === "approval" \|\| row\.tab === "adr";/,
  );
  assert.match(
    src,
    /\{metaParts\.filter\(Boolean\)\.length > 0 \? \(\s*<View className="min-w-0 flex-row items-center gap-1\.5">\s*\{isProjectIconRow && rowProjectKey \? \(\s*<RowProjectAvatar[\s\S]*?size=\{14\}\s*\/>\s*\) : null\}\s*<Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines=\{1\}>\s*\{metaParts\.filter\(Boolean\)\.join\(" · "\)\}\s*<\/Text>\s*<\/View>\s*\) : null\}/,
  );
});
