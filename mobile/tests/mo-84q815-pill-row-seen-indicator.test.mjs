import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const INFINITY_DIR = new URL("../overlay/apps/mobile/src/features/infinity/", import.meta.url);

test("mo-84q815: Android InfinityPill accentColor maps all 4 attention buckets to their exact colours", () => {
  const src = readFileSync(new URL("InfinityPill.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /tab === "ready_for_test"\s*\?\s*\(dark \? "#4ade80" : "#15803d"\)/);
  assert.match(src, /tab === "input"\s*\?\s*\(dark \? "#7ba7ff" : "#2563eb"\)/);
  assert.match(src, /tab === "approval"\s*\?\s*\(dark \? "#fbbf24" : "#a16207"\)/);
  assert.match(src, /tab === "adr"\s*\?\s*\(dark \? "#a78bfa" : "#7c3aed"\)/);
});

test("mo-84q815: Android InfinityPill renders fixed-width bucket-coloured seen/unseen dot in left gutter and RowProjectAvatar on second line for all 4 buckets (mo-b0a5n4)", () => {
  const src = readFileSync(new URL("InfinityPill.tsx", INFINITY_DIR), "utf8");
  // Title bar retains bucket icons for all 4 buckets
  assert.match(
    src,
    /current\.tab === "ready_for_test" \|\| current\.tab === "input" \|\| current\.tab === "approval" \|\| current\.tab === "adr"\s*\?\s*\(\s*<SymbolIcon tab=\{current\.tab\} \/>/,
  );
  // Rows cover all 4 buckets
  assert.match(
    src,
    /const isProjectIconRow =\s*row\.tab === "ready_for_test" \|\| row\.tab === "input" \|\| row\.tab === "approval" \|\| row\.tab === "adr";/,
  );
  // Rows render zero bucket/prompt-type icons
  assert.doesNotMatch(src, /<ReadyForTestIcon\b/);
  assert.doesNotMatch(src, /<AdrIcon\b/);
  // Left gutter renders ONLY the fixed-width seen/unseen dot slot
  assert.match(
    src,
    /isOwnLive \? \([\s\S]*?<ProviderIcon[\s\S]*?\) : \(\s*<View className="w-2\.5 shrink-0 items-center justify-center">\s*\{isUnread && <RowStatusDot color=\{accentColor\} \/>\}\s*<\/View>\s*\)/,
  );
  // Second line renders RowProjectAvatar inline immediately to the left of the project label
  assert.match(
    src,
    /<View className="min-w-0 flex-row items-center gap-1\.5">\s*\{isProjectIconRow && rowProjectKey \? \(\s*<RowProjectAvatar[\s\S]*?size=\{14\}\s*\/>\s*\) : null\}\s*<Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines=\{1\}>/,
  );
  // Seen state persists under infinity.attention.seen via shared store, tracks revision, updates on open and deep-link, and toggles bold/medium title weight
  assert.match(src, /const seenKey = "infinity\.attention\.seen";/);
  assert.match(src, /const seenStore = createSeenStore\(Storage, seenKey\);/);
  assert.match(src, /const isUnread = !isOwnLive && seen\[row\.id\] !== row\.revision;/);
  assert.match(src, /seenStore\.markSeen\(row\.id, row\.revision\);/);
  assert.match(src, /seenStore\.markSeen\(matched\.id, matched\.revision\);/);
  assert.match(src, /isOwnLive \|\| isUnread \? "font-t3-bold" : "font-t3-medium"/);
  const attentionSrc = readFileSync(new URL("attention.ts", INFINITY_DIR), "utf8");
  assert.match(attentionSrc, /storage\.setItemSync\(key, JSON\.stringify\(latest\)\);/);
});
