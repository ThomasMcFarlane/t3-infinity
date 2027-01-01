import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const INFINITY_DIR = new URL("../overlay/apps/mobile/src/features/infinity/", import.meta.url);

test("mo-vd5dy6: Android InboxProjectsPicker exports ProjectAvatar for shared list row usage", () => {
  const src = readFileSync(new URL("InboxProjectsPicker.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /export function ProjectAvatar\(/);
});

test("mo-vd5dy6: Android InfinityPill renders bucket type icons in title bar for RFT, Questions, Approvals, and ADRs", () => {
  const src = readFileSync(new URL("InfinityPill.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /import\s*\{\s*PillBar,\s*SymbolIcon\s*\}\s*from\s*"\.\/PillBar"/);
  assert.match(
    src,
    /current\.tab === "ready_for_test" \|\| current\.tab === "input" \|\| current\.tab === "approval" \|\| current\.tab === "adr"\s*\?\s*\(\s*<SymbolIcon tab=\{current\.tab\} \/>/,
  );
});

test("mo-vd5dy6: Android InfinityPill list rows render ProjectAvatar only and omit RFT/question/approval/ADR type icons", () => {
  const src = readFileSync(new URL("InfinityPill.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /function RowProjectAvatar\(/);
  assert.match(src, /<ProjectAvatar\s+project=\{\{ displayKey: projectKey, iconUrl \}\}/);
  assert.match(src, /const isProjectIconRow =\s*row\.tab === "ready_for_test" \|\| row\.tab === "input" \|\| row\.tab === "approval" \|\| row\.tab === "adr";/);
  assert.doesNotMatch(src, /<ReadyForTestIcon\b/);
  assert.doesNotMatch(src, /<AdrIcon\b/);
  assert.match(
    src,
    /isOwnLive \? \([\s\S]*?<ProviderIcon[\s\S]*?\) : \(\s*<View className="w-2\.5 shrink-0 items-center justify-center">\s*\{isUnread && <RowStatusDot color=\{accentColor\(row\.tab\)\} \/>\}\s*<\/View>\s*\)/,
  );
  assert.match(
    src,
    /<View className="min-w-0 flex-row items-center gap-1\.5">\s*\{isProjectIconRow && rowProjectKey \? \(\s*<RowProjectAvatar[\s\S]*?size=\{14\}\s*\/>\s*\) : null\}\s*<Text className="min-w-0 flex-1 text-xs text-foreground-muted" numberOfLines=\{1\}>/,
  );
});
