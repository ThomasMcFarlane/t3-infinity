import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const INFINITY_DIR = "mobile/overlay/apps/mobile/src/features/infinity/";

test("mo-qhq51f: PillBar expands full-width with flat top seam when joined and returns to compact pill when collapsed", () => {
  const bar = fs.readFileSync(INFINITY_DIR + "PillBar.tsx", "utf8");

  // joined prop defaults to false so collapsed/tooltip-only callers remain compact
  assert.match(bar, /joined\s*=\s*false/);
  assert.match(bar, /joined\?:\s*boolean;/);

  // Joined state: full width, flat top corners, matching rounded bottom corners, single 1px border (top acts as divider)
  assert.match(
    bar,
    /const containerClassName = joined\s*\?\s*"([^"]+)"\s*:\s*"([^"]+)";/,
  );
  const match = bar.match(/const containerClassName = joined\s*\?\s*"([^"]+)"\s*:\s*"([^"]+)";/);
  assert.ok(match, "expected containerClassName ternary for joined vs collapsed");
  const [, joinedClasses, collapsedClasses] = match;

  // Joined classes
  assert.match(joinedClasses, /\bw-full\b/);
  assert.match(joinedClasses, /\bself-stretch\b/);
  assert.match(joinedClasses, /\bjustify-center\b/);
  assert.match(joinedClasses, /\brounded-t-none\b/);
  assert.match(joinedClasses, /\brounded-b-2xl\b/);
  assert.match(joinedClasses, /\bborder\b/);
  assert.match(joinedClasses, /\bborder-input-border\b/);
  assert.match(joinedClasses, /\bbg-grouped-card\b/);
  assert.match(joinedClasses, /\bmin-w-0\b/);
  assert.match(joinedClasses, /\bmax-w-full\b/);
  assert.match(joinedClasses, /\boverflow-hidden\b/);
  assert.doesNotMatch(joinedClasses, /\brounded-full\b/);
  assert.doesNotMatch(joinedClasses, /\bself-center\b/);

  // Collapsed classes
  assert.match(collapsedClasses, /\bself-center\b/);
  assert.match(collapsedClasses, /\brounded-full\b/);
  assert.match(collapsedClasses, /\bborder\b/);
  assert.match(collapsedClasses, /\bborder-input-border\b/);
  assert.match(collapsedClasses, /\bbg-grouped-card\b/);
  assert.match(collapsedClasses, /\bmin-w-0\b/);
  assert.match(collapsedClasses, /\bmax-w-full\b/);
  assert.match(collapsedClasses, /\boverflow-hidden\b/);
  assert.doesNotMatch(collapsedClasses, /(?:^|\s)w-full(?:\s|$)/);
  assert.doesNotMatch(collapsedClasses, /\bself-stretch\b/);
  assert.doesNotMatch(collapsedClasses, /\brounded-t-none\b/);

  // Segment corner radius transitions to rounded-lg when joined (matching Desktop)
  assert.match(bar, /const segmentRadius = joined \? "rounded-lg" : "rounded-full";/);
  assert.match(bar, /<View\s+pointerEvents="auto"\s+className=\{containerClassName\}/);
  assert.match(bar, /\$\{segmentRadius\} px-1\.5/);
  assert.match(bar, /\$\{segmentRadius\} px-2\.5/);
  assert.match(bar, /\$\{button\} flex-row items-center justify-center \$\{segmentRadius\}/);
});

test("mo-qhq51f: PillOverlay removes panel-to-bar gap and uses flat bottom borderless seam", () => {
  const overlay = fs.readFileSync(INFINITY_DIR + "PillOverlay.tsx", "utf8");

  // No gap between expanded panel and pill bar; preserve gap-1 for tooltip-only overlay
  assert.match(
    overlay,
    /className=\{hasPanel \? "absolute min-w-0 gap-0 px-2" : "absolute min-w-0 gap-1 px-2"\}/,
  );

  // Expanded panel: rounded top corners matching PillBar rounded-b-2xl, flat bottom corners, no bottom border (single divider lives on PillBar top border)
  const panelMatch = overlay.match(
    /<Animated\.View\s+pointerEvents="auto"\s+className="([^"]+)"\s+style=\{\[\s*\{\s*transformOrigin:\s*"bottom center"[^}]*\},\s*panelAnimatedStyle,?\s*\]\}/,
  );
  assert.ok(panelMatch, "expected expanded panel Animated.View className");
  const panelClasses = panelMatch[1];
  assert.match(panelClasses, /\brounded-t-2xl\b/);
  assert.match(panelClasses, /\brounded-b-none\b/);
  assert.match(panelClasses, /\bborder\b/);
  assert.match(panelClasses, /\bborder-b-0\b/);
  assert.match(panelClasses, /\bborder-input-border\b/);
  assert.match(panelClasses, /\bbg-grouped-card\b/);
  assert.match(panelClasses, /\bmin-w-0\b/);
  assert.match(panelClasses, /\boverflow-hidden\b/);
  assert.doesNotMatch(panelClasses, /\brounded-3xl\b/);
});

test("mo-qhq51f: InfinityPill joins pill during open and closing-y, unjoins on closing-x, and preserves expanded prop for choreography", () => {
  const pill = fs.readFileSync(INFINITY_DIR + "InfinityPill.tsx", "utf8");

  assert.match(pill, /expanded=\{Boolean\(activeDrawer\)\}/);
  assert.match(pill, /joined=\{Boolean\(current && closingStage !== "closing-x"\)\}/);
});

test("mo-qhq51f: Android joined geometry matches Desktop Option C Minimalist Keyline CSS contract", () => {
  const css = fs.readFileSync("src/native-bottom-pill.css", "utf8");

  // Desktop panel has single bottom hairline divider
  assert.match(css, /\.t3-native-bottom-pill \.ast-panel\s*\{[^}]*border-bottom:\s*1px solid var\(--hairline\);/s);
  // Desktop tab strip wrapper spans full shell width and centers content
  assert.match(css, /\.t3-native-bottom-pill \.ast-tabs-wrap\s*\{[^}]*width:\s*100%;[^}]*justify-content:\s*center;/s);
  // Desktop open tabs use 8px border-radius (Tailwind rounded-lg)
  assert.match(css, /\.t3-native-bottom-pill \.ast-shell:not\(\.is-closed\) \.ast-tab\s*\{[^}]*border-radius:\s*8px;/s);
});

test("mo-qhq51f: PillOverlay floats sync-paused tooltip over expanded panel without breaking the seam", () => {
  const overlay = fs.readFileSync(INFINITY_DIR + "PillOverlay.tsx", "utf8");

  // Panel wrapper is non-clipping so the floating tooltip can overlay above the bar seam
  assert.match(
    overlay,
    /\{children && \(\s*<View pointerEvents="box-none" className="min-h-0 min-w-0 shrink" style=\{\{ marginBottom: 0, zIndex: 0 \}\}>/,
  );

  // Dismiss Pressable sits before the floating tooltip so Retry remains clickable above it
  const dismissIdx = overlay.indexOf('accessibilityLabel="Dismiss pause reason"');
  const floatingTooltipMatch = overlay.match(
    /<View\s+pointerEvents="box-none"\s+className="absolute inset-x-2 bottom-2 z-10"\s*>\s*\{tooltip\}\s*<\/View>/,
  );
  assert.ok(dismissIdx !== -1, "expected dismiss Pressable inside expanded panel");
  assert.ok(floatingTooltipMatch, "expected absolutely positioned floating tooltip wrapper");
  assert.ok(
    floatingTooltipMatch.index > dismissIdx,
    "floating tooltip must render AFTER the dismiss Pressable so Retry remains clickable",
  );

  // Tooltip-only (!children) path stays in normal flow above the compact bar
  assert.match(overlay, /\{!children && tooltip\}\s*\{bar\}/);
  // Panel and bar must not have an in-flow tooltip between them
  assert.doesNotMatch(overlay, /<\/Animated\.View>\s*\{tooltip\}\s*\{bar\}/);
});
