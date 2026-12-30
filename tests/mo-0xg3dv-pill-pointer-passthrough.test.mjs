import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (relPath) => fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");

function extractCssBlock(css, selector) {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `Expected CSS rule block for ${selector}`);
  return match[1];
}

test("mo-0xg3dv: desktop composer widget slot wrappers pass pointer events through", () => {
  const css = read("src/composer-widget-slot.css");

  const slotBlock = extractCssBlock(css, ".t3-composer-widget-slot");
  assert.match(slotBlock, /pointer-events:\s*none\s*;/, ".t3-composer-widget-slot must be pointer-events: none");

  const pillWidgetsBlock = extractCssBlock(css, ".t3-composer-pill-widgets");
  assert.match(pillWidgetsBlock, /pointer-events:\s*none\s*;/, ".t3-composer-pill-widgets must be pointer-events: none");

  const embedItemBlock = extractCssBlock(css, ".t3-composer-embed-item");
  assert.match(embedItemBlock, /pointer-events:\s*none\s*;/, ".t3-composer-embed-item must default to pointer-events: none");

  // Interactive surfaces inside the slot must re-enable pointer-events: auto.
  assert.match(
    css,
    /\.t3-composer-embed-item\[data-visible="true"\]\[data-pinned="true"\][\s\S]*?\.t3-composer-embed-item\[data-visible="true"\]\s*>\s*\.t3-composer-embed-frame[\s\S]*?pointer-events:\s*auto\s*;/,
  );
  const pinnedCardBlock = extractCssBlock(css, ".t3-composer-pinned-card");
  assert.match(pinnedCardBlock, /pointer-events:\s*auto\s*;/, ".t3-composer-pinned-card must be pointer-events: auto");

  const voiceDockBlock = extractCssBlock(css, ".t3-composer-voice-dock");
  assert.match(voiceDockBlock, /pointer-events:\s*auto\s*;/, ".t3-composer-voice-dock must be pointer-events: auto");

  const transcriptPopoverBlock = extractCssBlock(css, ".t3-voice-transcript-popover");
  assert.match(transcriptPopoverBlock, /pointer-events:\s*auto\s*;/, ".t3-voice-transcript-popover must be pointer-events: auto");
});

test("mo-0xg3dv: desktop native bottom pill root passes pointer events through while shell and overlays capture", () => {
  const css = read("src/native-bottom-pill.css");

  const rootBlock = extractCssBlock(css, ".t3-native-bottom-pill");
  assert.match(rootBlock, /pointer-events:\s*none\s*;/, ".t3-native-bottom-pill must be pointer-events: none");

  const shellBlock = extractCssBlock(css, ".t3-native-bottom-pill .ast-shell");
  assert.match(shellBlock, /pointer-events:\s*auto\s*;/, ".ast-shell must be pointer-events: auto");

  // Panels stay non-interactive during opening-x and closing choreography.
  const openingXPanelBlock = extractCssBlock(css, ".t3-native-bottom-pill .ast-shell.is-opening-x > .ast-panel");
  assert.match(openingXPanelBlock, /pointer-events:\s*none\s*;/);
  const collapsingPanelBlock = extractCssBlock(css, ".t3-native-bottom-pill .ast-shell.is-collapsing > .ast-panel");
  assert.match(collapsingPanelBlock, /pointer-events:\s*none\s*;/);

  // Floating tooltip, popover, lightbox, and modal inside/portal from the pill stay interactive.
  const tooltipBlock = extractCssBlock(css, ".t3-native-bottom-pill .t3-np-paused-tooltip");
  assert.match(tooltipBlock, /pointer-events:\s*auto\s*;/, ".t3-np-paused-tooltip must be pointer-events: auto");

  const lightboxBlock = css.match(/\.mo-preview-lightbox,\s*\.t3-native-bottom-pill\s+\.mo-preview-lightbox\s*\{([^}]*)\}/);
  assert.ok(lightboxBlock, "Expected CSS rule for .mo-preview-lightbox");
  assert.match(lightboxBlock[1], /pointer-events:\s*auto\s*;/, ".mo-preview-lightbox must be pointer-events: auto");

  const projPopoverBlock = extractCssBlock(css, ".t3-np-proj-popover");
  assert.match(projPopoverBlock, /pointer-events:\s*auto\s*;/, ".t3-np-proj-popover must be pointer-events: auto");

  const mdrBackdropBlock = css.match(/\.mo-mdr-modal-backdrop,\s*\.t3-native-bottom-pill\s+\.mo-mdr-modal-backdrop\s*\{([^}]*)\}/);
  assert.ok(mdrBackdropBlock, "Expected CSS rule for .mo-mdr-modal-backdrop");
  assert.match(mdrBackdropBlock[1], /pointer-events:\s*auto\s*;/, ".mo-mdr-modal-backdrop must be pointer-events: auto");
});

test("mo-0xg3dv: desktop pill JS does not intercept wheel or pointer events on wrapper containers", () => {
  for (const relPath of ["src/native-bottom-pill.mjs", "src/composer-widget-slot.mjs", "src/voice-dock.mjs"]) {
    const src = read(relPath);
    assert.doesNotMatch(
      src,
      /addEventListener\(\s*["'](?:wheel|pointerdown|mousedown|touchstart)["']/,
      `${relPath} should not attach wheel/pointer blocking listeners`,
    );
  }
});

test("mo-0xg3dv: android InfinityPill, PillOverlay, and PillBar configure pointerEvents correctly", () => {
  const infinityPill = read("mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx");
  assert.match(
    infinityPill,
    /<View\s+pointerEvents="box-none"[\s\S]*?<View\s+ref=\{root\}\s+collapsable=\{false\}\s+pointerEvents="box-none"/,
    "InfinityPill outer and root wrapper Views must use pointerEvents=\"box-none\"",
  );
  assert.match(
    infinityPill,
    /overlay\s*\?\s*<View\s+pointerEvents="none"\s+style=\{\{\s*height:\s*anchor\?\.barHeight\s*\}\}\s*\/>/,
    "InfinityPill overlay placeholder View must use pointerEvents=\"none\"",
  );

  const pillOverlay = read("mobile/overlay/apps/mobile/src/features/infinity/PillOverlay.tsx");
  assert.match(
    pillOverlay,
    /<Animated\.View\s+pointerEvents="box-none"\s+layout=/,
    "PillOverlay positioning wrapper Animated.View must use pointerEvents=\"box-none\"",
  );
  assert.match(
    pillOverlay,
    /<View\s+pointerEvents="box-none"\s+className="min-h-0 min-w-0 shrink"/,
    "PillOverlay panel+tooltip wrapper View must use pointerEvents=\"box-none\"",
  );
  assert.match(
    pillOverlay,
    /<Animated\.View\s+pointerEvents="auto"\s+className="min-h-0 min-w-0 shrink gap-2/,
    "PillOverlay expanded panel Animated.View must use pointerEvents=\"auto\"",
  );

  const pillBar = read("mobile/overlay/apps/mobile/src/features/infinity/PillBar.tsx");
  assert.match(
    pillBar,
    /return\s*\(\s*<View\s+pointerEvents="auto"\s+className=\{containerClassName\}/,
    "PillBar interactive pill container View must use pointerEvents=\"auto\"",
  );
});
