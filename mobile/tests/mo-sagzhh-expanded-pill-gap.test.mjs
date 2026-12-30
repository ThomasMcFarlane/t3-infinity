import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const INFINITY_DIR = "mobile/overlay/apps/mobile/src/features/infinity/";

test("mo-sagzhh: PillOverlay enforces inline zero gap and flat bottom seam between panel and bar", () => {
  const overlay = fs.readFileSync(INFINITY_DIR + "PillOverlay.tsx", "utf8");

  // Outer Animated.View must set explicit inline rowGap/gap so Reanimated on Android
  // never retains a stale gap-1 when transitioning from tooltip-only to expanded panel.
  assert.match(overlay, /rowGap:\s*hasPanel \? 0 : 4/);
  assert.match(overlay, /\bgap:\s*hasPanel \? 0 : 4/);

  // Panel wrapper must have zero bottom margin and sit beneath PillBar's top border.
  assert.match(
    overlay,
    /<View pointerEvents="box-none" className="min-h-0 min-w-0 shrink" style=\{\{ marginBottom: 0, zIndex: 0 \}\}>/,
  );

  // Panel Animated.View must enforce zero bottom padding and inline flat borderless bottom
  // edge so Android Fabric/ViewBackgroundDrawable never draws a dead gap, double border,
  // or rounded-corner notch above the bottom pill bar.
  assert.match(overlay, /px-3 pt-3 pb-0/);
  assert.doesNotMatch(overlay, /\bpy-(?!0\b)\d+\b/);
  assert.doesNotMatch(overlay, /\bpb-(?!0\b)\d+\b/);
  assert.match(overlay, /transformOrigin:\s*"bottom center"/);
  assert.match(overlay, /paddingBottom:\s*0,\s*marginBottom:\s*0,\s*borderBottomWidth:\s*0,\s*borderBottomLeftRadius:\s*0,\s*borderBottomRightRadius:\s*0/);
});

test("mo-sagzhh: PillBar closes Android subpixel rounding gap with hairline negative margin when joined", () => {
  const bar = fs.readFileSync(INFINITY_DIR + "PillBar.tsx", "utf8");

  assert.match(bar, /import \{[^}]*\bStyleSheet\b[^}]*\} from "react-native";/);
  assert.match(
    bar,
    /style=\{\s*joined\s*\?\s*\{\s*marginTop:\s*-StyleSheet\.hairlineWidth,\s*borderTopLeftRadius:\s*0,\s*borderTopRightRadius:\s*0,\s*zIndex:\s*1,?\s*\}\s*:\s*undefined\s*\}/,
  );
});

test("mo-sagzhh: all expanded pill tabs and detail views share the joined PillOverlay seam", () => {
  const pill = fs.readFileSync(INFINITY_DIR + "InfinityPill.tsx", "utf8");
  const patch = fs.readFileSync("mobile/patches/08-watched-tasks.patch", "utf8");

  // Single PillOverlay/PillBar path handles Running, Waiting, Ready for test, Questions, Approvals, and detail views.
  assert.equal((pill.match(/<PillOverlay\b/g) ?? []).length, 1);
  assert.equal((pill.match(/<PillBar\b/g) ?? []).length, 1);
  assert.match(pill, /joined=\{Boolean\(current && closingStage !== "closing-x"\)\}/);

  // ScrollView sits flush against the bottom pill bar for lists while keeping breathing room for detail views.
  assert.match(pill, /contentContainerStyle=\{\{\s*gap:\s*2,\s*paddingTop:\s*4,\s*paddingBottom:\s*selected \? 12 : 0\s*\}\}/);

  // WatchedTasksPanel renders inside ThreadAgentsSheet rather than inside the bottom pill.
  assert.match(patch, /a\/apps\/mobile\/src\/features\/threads\/ThreadAgentsSheet\.tsx/);
  assert.match(patch, /<WatchedTasksPanel\b/);
  assert.doesNotMatch(pill, /WatchedTasksPanel/);
});

test("mo-sagzhh: Desktop .ast-shell keeps zero gap between .ast-panel and .ast-tabs-wrap", () => {
  const css = fs.readFileSync("src/native-bottom-pill.css", "utf8");

  const shellRule = css.match(/\.t3-native-bottom-pill \.ast-shell\s*\{([^}]*)\}/s);
  assert.ok(shellRule, "expected .ast-shell rule");
  assert.doesNotMatch(shellRule[1], /\bgap\s*:/);
  assert.match(shellRule[1], /overflow:\s*hidden;/);

  const tabsWrapRule = css.match(/\.t3-native-bottom-pill \.ast-tabs-wrap\s*\{([^}]*)\}/s);
  assert.ok(tabsWrapRule, "expected .ast-tabs-wrap rule");
  assert.doesNotMatch(tabsWrapRule[1], /\bmargin-top\s*:/);

  const panelRule = css.match(/\.t3-native-bottom-pill \.ast-panel\s*\{([^}]*)\}/s);
  assert.ok(panelRule, "expected .ast-panel rule");
  assert.match(panelRule[1], /padding:\s*10px 10px 0;/);
  assert.match(panelRule[1], /border-bottom:\s*1px solid var\(--hairline\);/);
  assert.doesNotMatch(panelRule[1], /\bmargin-bottom\s*:/);

  const mobileMediaRule = css.match(/@media \(max-width: 400px\)\s*\{([\s\S]*?)\n\}/);
  assert.ok(mobileMediaRule, "expected @media (max-width: 400px) block");
  const mobilePanelRule = mobileMediaRule[1].match(/\.t3-native-bottom-pill \.ast-panel\s*\{([^}]*)\}/s);
  assert.ok(mobilePanelRule, "expected mobile .ast-panel rule");
  assert.match(mobilePanelRule[1], /padding:\s*8px 8px 0;/);
});
