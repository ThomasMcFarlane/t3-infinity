import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

test("mo-3k8x96: mobile choreography sequences open (X->Y) and close (Y->X) with snappy duration", async () => {
  const { nextPillChoreographyStage, PILL_STAGE_DURATION_MS } = await import(
    "../overlay/apps/mobile/src/features/infinity/attention.ts"
  );
  assert.ok(PILL_STAGE_DURATION_MS >= 100 && PILL_STAGE_DURATION_MS <= 150);

  // Open: horizontal first, then vertical
  assert.equal(nextPillChoreographyStage("closed", "open"), "opening-x");
  assert.equal(nextPillChoreographyStage("opening-x", "open"), "opening-y");
  assert.equal(nextPillChoreographyStage("opening-y", "open"), "open");

  // Close: vertical first, then horizontal
  assert.equal(nextPillChoreographyStage("open", "close"), "closing-y");
  assert.equal(nextPillChoreographyStage("closing-y", "close"), "closing-x");
  assert.equal(nextPillChoreographyStage("closing-x", "close"), "closed");

  // Rapid toggle reversals (opening-x skips closing-y directly to closing-x)
  assert.equal(nextPillChoreographyStage("opening-x", "close"), "closing-x");
  assert.equal(nextPillChoreographyStage("closing-y", "open"), "opening-x");
  assert.equal(nextPillChoreographyStage("closing-x", "open"), "opening-x");
});

test("mo-3k8x96: PillOverlay and InfinityPill wire two-stage animation, rapid cancel, and reduced motion", () => {
  const overlay = fs.readFileSync(
    "mobile/overlay/apps/mobile/src/features/infinity/PillOverlay.tsx",
    "utf8",
  );
  const pill = fs.readFileSync(
    "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx",
    "utf8",
  );

  assert.match(overlay, /AccessibilityInfo\.isReduceMotionEnabled/);
  assert.match(overlay, /closingStage === "closing-y"/);
  assert.match(overlay, /closingStage === "closing-x"/);
  assert.match(overlay, /panelScaleX\.set\(withTiming\(1/);
  assert.match(overlay, /panelScaleY\.set\(\s*withDelay/);
  assert.match(overlay, /computePillOverlayMaxHeight\(/);
  assert.doesNotMatch(overlay, /\bZoomIn\b|\bZoomOut\b/);

  assert.match(pill, /closingStage=\{closingStage\}/);
  assert.match(pill, /clearClosing\(\)/);
  assert.match(pill, /setClosingStage\("closing-x"\)/);
});

test("mo-3k8x96: Android tap during close reopens, hardware back stays closed, and reduced motion closes immediately", () => {
  const overlay = fs.readFileSync(
    "mobile/overlay/apps/mobile/src/features/infinity/PillOverlay.tsx",
    "utf8",
  );
  const pill = fs.readFileSync(
    "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx",
    "utf8",
  );

  // Shared cached reduce motion preference treats unknown (null) as reduced motion (no pre-resolve animation)
  assert.match(overlay, /export function useReduceMotion\(\): boolean \| null/);
  assert.match(overlay, /const reduceMotion = reduceMotionPref !== false;/);

  // InfinityPill uses activeDrawer (not current) so tap during close reopens instead of snapping shut
  assert.match(pill, /expanded=\{Boolean\(activeDrawer\)\}/);
  assert.match(pill, /show\(activeDrawer \? null : \{ tab: defaultTab \}\)/);
  assert.match(pill, /select=\{handleSelectTab\}/);
  assert.match(
    pill,
    /const handleSelectTab = useCallback\([\s\S]*?show\(selectTab\(activeDrawer, tab\)\)/,
  );

  // Hardware Back during close (when activeDrawer is null) finishes closing instead of reopening detail tab
  assert.match(
    pill,
    /const back = \(\) => \{\s*if \(!activeDrawer\) \{\s*clearClosing\(\);\s*return;\s*\}/,
  );

  // Reduced motion closes immediately without waiting 240ms
  assert.match(
    pill,
    /if \(reduceMotionPref !== false\) \{\s*clearClosing\(\);\s*setDrawer\(null\);\s*return;\s*\}/,
  );
});
