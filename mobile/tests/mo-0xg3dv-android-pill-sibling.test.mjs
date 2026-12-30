import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = fileURLToPath(new URL("../../", import.meta.url));
const read = (relPath) => readFileSync(join(REPO_ROOT, relPath), "utf8");

test("mo-0xg3dv: patch 16 mounts InfinityPill in a box-none sibling outside ComposerPanels", () => {
  const patch = read("mobile/patches/16-pill-pointer-passthrough.patch");

  // Full-width outer wrappers keep pointerEvents="box-none".
  assert.match(patch, /ref=\{composerOverlayRef\}[\s\S]*?\+                pointerEvents="box-none"/);
  assert.match(patch, /className="w-full self-center"\s*\n\+                  pointerEvents="box-none"/);

  // ComposerPanels ScrollView keeps default pointerEvents="auto" so Android scrolling works.
  assert.doesNotMatch(patch, /<ComposerPanels[\s\S]*?pointerEvents="box-none"/);

  // Closing </ComposerPanels> appears before the box-none sibling View wrapping <InfinityPill>.
  const closeIdx = patch.indexOf("+                  </ComposerPanels>");
  const siblingIdx = patch.indexOf("+                    <View\n+                      pointerEvents=\"box-none\"");
  const pillIdx = patch.indexOf("                      <InfinityPill");
  assert.ok(closeIdx !== -1, "Expected patch to close </ComposerPanels> before InfinityPill");
  assert.ok(siblingIdx > closeIdx, "Expected box-none wrapper View after </ComposerPanels>");
  assert.ok(pillIdx > siblingIdx, "Expected <InfinityPill> inside the box-none sibling View");

  // Closing wrapper View appears before the w-full self-center closing </View> and composer slot View.
  const endSiblingIdx = patch.indexOf("+                    </View>", pillIdx);
  const composerSlotIdx = patch.indexOf("+                  pointerEvents=\"auto\"", endSiblingIdx);
  assert.ok(endSiblingIdx > pillIdx, "Expected closing </View> for InfinityPill sibling wrapper");
  assert.ok(composerSlotIdx > endSiblingIdx, "Expected composer slot pointerEvents=\"auto\" after pill wrapper");
});

test("mo-0xg3dv: patch 16 subtracts measured InfinityPill height from ComposerPanels maxHeight", () => {
  const patch = read("mobile/patches/16-pill-pointer-passthrough.patch");

  assert.match(patch, /\+\s*const hasInfinityPill = !props\.draftMode;/);
  assert.match(patch, /\+\s*const infinityPillHeight = useSharedValue\(0\);/);
  assert.match(patch, /\+\s*infinityPillHeight\.set\(event\.nativeEvent\.layout\.height\);/);
  assert.match(
    patch,
    /\+\s*maxHeight: Math\.max\(\s*\n\+\s*0,\s*\n\+\s*pendingUserInputMaxHeight\.value \+\s*\n\+\s*questionBottomInset -\s*\n\+\s*\(hasInfinityPill \? infinityPillHeight\.value : 0\),/,
  );

  // Verify the formula keeps ComposerPanels + InfinityPill inside the available viewport budget.
  const computeMaxHeight = ({ available, bottomInset, hasPill, pillHeight }) =>
    Math.max(0, available + bottomInset - (hasPill ? pillHeight : 0));

  assert.equal(computeMaxHeight({ available: 600, bottomInset: 24, hasPill: true, pillHeight: 56 }), 568);
  assert.equal(computeMaxHeight({ available: 600, bottomInset: 24, hasPill: false, pillHeight: 56 }), 624);
  assert.equal(computeMaxHeight({ available: 30, bottomInset: 0, hasPill: true, pillHeight: 56 }), 0);
});
