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

test("mo-84q815: Android InfinityPill renders fixed-width bucket-coloured seen/unseen dot alongside RowProjectAvatar for all 4 buckets", () => {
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
  // Rows render fixed-width seen/unseen dot slot alongside RowProjectAvatar
  assert.match(
    src,
    /isProjectIconRow \? \(\s*<View className="shrink-0 flex-row items-center gap-1\.5">\s*<View className="w-2\.5 shrink-0 items-center justify-center">\s*\{isUnread && <RowStatusDot color=\{accentColor\(row\.tab\)\} \/>\}\s*<\/View>\s*\{rowProjectKey \? \(\s*<RowProjectAvatar/,
  );
  // Seen state persists under infinity.attention.seen, tracks revision, updates on open and deep-link, and toggles bold/medium title weight
  assert.match(src, /const seenKey = "infinity\.attention\.seen";/);
  assert.match(src, /const isUnread = !isOwnLive && seen\[row\.id\] !== row\.revision;/);
  assert.match(src, /Storage\.setItemSync\(seenKey, JSON\.stringify\(latest\)\);/);
  assert.match(src, /isOwnLive \|\| isUnread \? "font-t3-bold" : "font-t3-medium"/);
  assert.match(src, /const open = \(row: Item\) => \{\s*const latest = \{ \.\.\.JSON\.parse\(Storage\.getItemSync\(seenKey\) \?\? "\{\}"\), \[row\.id\]: row\.revision \};/);
});
