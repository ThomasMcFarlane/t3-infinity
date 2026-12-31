import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../..");
const infinityDir = join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity");

test("mo-vwbcks: shared lightbox-zoom.mjs is registered in mobile/shared.json, chat_splits.py, and select-apk.sh", () => {
  const sharedJson = JSON.parse(readFileSync(join(repoRoot, "mobile/shared.json"), "utf8"));
  const entry = sharedJson.shared.find((item) => item.from === "src/lightbox-zoom.mjs");
  assert.ok(entry, "mobile/shared.json must include src/lightbox-zoom.mjs");
  assert.equal(entry.to, "apps/mobile/src/features/infinity/lightbox-zoom.mjs");

  const chatSplits = readFileSync(join(repoRoot, "src/chat_splits.py"), "utf8");
  assert.ok(chatSplits.includes('"lightbox-zoom.mjs"'), "src/chat_splits.py must copy lightbox-zoom.mjs");

  const selectApk = readFileSync(join(repoRoot, "mobile/scripts/select-apk.sh"), "utf8");
  assert.ok(selectApk.includes("src/lightbox-zoom.mjs"), "mobile/scripts/select-apk.sh must trigger on src/lightbox-zoom.mjs");

  const dts = readFileSync(join(infinityDir, "lightbox-zoom.d.mts"), "utf8");
  assert.match(dts, /export declare function zoomAtPoint\b/);
  assert.match(dts, /export declare function clampPanOffset\b/);
  assert.match(dts, /export declare function toggleZoomAtPoint\b/);
});

test("mo-vwbcks: mobile pillI18n provides en-GB and th zoom control strings", () => {
  const src = readFileSync(join(infinityDir, "pillI18n.ts"), "utf8");
  for (const needle of [
    'galleryZoomIn: "Zoom in"',
    'galleryZoomOut: "Zoom out"',
    'galleryZoomReset: "Reset zoom to fit"',
    'galleryZoomFit: "Fit"',
    'galleryZoomIn: "ขยายภาพ"',
    'galleryZoomOut: "ย่อภาพ"',
    'galleryZoomReset: "รีเซ็ตขนาดภาพ"',
    'galleryZoomFit: "พอดี"',
  ]) {
    assert.ok(src.includes(needle), `pillI18n.ts missing ${needle}`);
  }
});

test("mo-vwbcks: Android ZoomableLightboxImage uses native react-native-gesture-handler gestures", () => {
  const src = readFileSync(join(infinityDir, "ZoomableLightboxImage.tsx"), "utf8");
  assert.match(src, /from "expo-image"/);
  assert.match(src, /from "react-native-gesture-handler"/);
  assert.match(src, /from "\.\/lightbox-zoom\.mjs"/);
  // B3: module-level controller avoids useEffectEvent and React refs inside gesture builders.
  assert.doesNotMatch(src, /useEffectEvent/);
  assert.doesNotMatch(src, /useRef/);
  assert.match(src, /function createZoomableGestureController\(/);
  assert.match(src, /useLayoutEffect\(\(\) => \{\s*controller\.sync\(/);
  assert.match(src, /Gesture\.Pinch\(\)/);
  assert.match(src, /Gesture\.Pan\(\)/);
  assert.match(src, /Gesture\.Tap\(\)/);
  assert.match(src, /\.numberOfTaps\(2\)/);
  assert.match(src, /\.maxDistance\(LIGHTBOX_DOUBLE_TAP_DISTANCE\)/);
  assert.match(src, /\.minPointers\(1\)/);
  assert.match(src, /\.maxPointers\(1\)/);
  assert.match(src, /\.enabled\(active && zoomed\)/);
  assert.match(src, /\.runOnJS\(true\)/);
  assert.match(src, /\.blocksExternalGesture\(scrollGesture\)/);
  assert.match(src, /Gesture\.Simultaneous\(/);
  assert.match(src, /<GestureDetector gesture=\{gesture\}>/);
  assert.match(src, /collapsable=\{false\}/);
  assert.match(src, /zoomAtPoint\(/);
  assert.match(src, /clampPanOffset\(/);
  assert.match(src, /toggleZoomAtPoint\(/);
  assert.match(src, /LIGHTBOX_DOUBLE_TAP_MS/);
  // B4: SVG fallback via expo-image.
  assert.match(src, /export function isSvgImageUri\(/);
  assert.match(src, /<ExpoImage\b/);
  // S1: crisp zoom on RN Image.
  assert.match(src, /resizeMethod="none"/);
  // S5: loading spinner and error fallback resetting on uri change.
  assert.match(src, /<ActivityIndicator\b/);
  assert.match(src, /onLoadStart=\{handleLoadStart\}/);
  assert.match(src, /onLoadEnd=\{handleLoadEnd\}/);
  assert.match(src, /onError=\{handleError\}/);
  assert.doesNotMatch(src, /PanResponder/);
});

test("mo-vwbcks: Android QuestionMedia wraps Modal in GestureHandlerRootView and uses ZoomableLightboxImage", () => {
  const src = readFileSync(join(infinityDir, "QuestionMedia.tsx"), "utf8");
  // B1: useMemo must be imported in React import.
  assert.match(src, /import \{[^}]*\buseMemo\b[^}]*\} from "react";/);
  assert.match(src, /from "\.\/lightbox-zoom\.mjs"/);
  assert.match(src, /ScrollView as GestureHandlerScrollView/);
  assert.match(src, /GestureDetector/);
  assert.match(src, /GestureHandlerRootView/);
  assert.match(src, /import \{ ZoomableLightboxImage, isSvgImageUri \} from "\.\/ZoomableLightboxImage";/);
  assert.match(src, /<GestureHandlerRootView style=\{\{ flex: 1 \}\}>/);
  assert.match(src, /<ZoomableLightboxImage/);
  assert.doesNotMatch(src, /PanResponder/);
  assert.doesNotMatch(src, /useLightboxPan/);
  assert.doesNotMatch(src, /handleStageTap/);
  // B2: single-image skips ScrollView; multi-image coordinates RNGH ScrollView.
  assert.match(src, /scrollEnabled=\{hasMultiple && !zoomed\}/);
  assert.match(src, /scrollGesture=\{scrollGesture\}/);
  assert.match(src, /Gesture\.Native\(\)/);
  // S2: slide virtualisation.
  assert.match(src, /Math\.abs\(idx - safeIndex\) <= 1/);
  // S4: resize realignment and zoom clamp.
  assert.match(src, /lastScrolledWidthRef/);
  assert.match(src, /clampPanOffset\(/);
  assert.match(src, /pillCopy\.galleryZoomOut/);
  assert.match(src, /pillCopy\.galleryZoomReset/);
  assert.match(src, /pillCopy\.galleryZoomIn/);
  assert.match(src, /pillCopy\.galleryZoomFit/);
  assert.match(src, /formatZoomPercent\(zoom\.scale\)/);
  assert.match(src, /onRequestClose=\{handleClose\}/);
  // Resets zoom when stepping images or closing.
  assert.match(src, /const handleClose = useCallback\(\(\) => \{\s*resetZoom\(\);\s*onClose\(\);/);
  assert.match(src, /if \(page !== safeIndex\) resetZoom\(\);/);
});

test("mo-vwbcks: Android upstream FilePreviewModal patch replaces ImageViewing with GestureHandlerRootView and ZoomableLightboxImage", () => {
  const patch = readFileSync(join(repoRoot, "mobile/patches/19-android-lightbox-zoom.patch"), "utf8");
  assert.match(patch, /diff --git a\/apps\/mobile\/src\/components\/ui\/FilePreviewModal\.android\.tsx/);
  assert.match(patch, /\+  GestureHandlerRootView,/);
  assert.match(patch, /\+  ScrollView,/);
  assert.match(patch, /\+\} from "react-native-gesture-handler";/);
  assert.match(patch, /\+  ZoomableLightboxImage,/);
  assert.match(patch, /\+  isSvgImageUri,/);
  assert.match(patch, /\+\} from "\.\.\/\.\.\/features\/infinity\/ZoomableLightboxImage";/);
  assert.match(patch, /\+      <GestureHandlerRootView style=\{\{ flex: 1 \}\}>/);
  assert.match(patch, /\+                            <ZoomableLightboxImage/);
  assert.match(patch, /\+                  scrollEnabled=\{hasMultiple && !zoomed\}/);
  assert.match(patch, /scrollGesture=\{scrollGesture\}/);
  assert.match(patch, /Math\.abs\(idx - safeIndex\) <= 1/);
  assert.match(patch, /lastScrolledWidthRef/);
  assert.match(patch, /clampPanOffset\(/);
  assert.match(patch, /isSvg=\{isSvgImageUri\(uri\)\}/);
  assert.match(patch, /Zoom out/);
  assert.match(patch, /Reset zoom to fit/);
  assert.match(patch, /Zoom in/);
  assert.match(patch, /formatZoomPercent\(zoom\.scale\)/);
  assert.match(patch, /-import ImageViewing from "react-native-image-viewing";/);
});

test("mo-vwbcks: Desktop/Web pill and right-panel lightboxes wire zoom controls, wheel, double-click, drag pan, and keyboard shortcuts", () => {
  const pill = readFileSync(join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  const css = readFileSync(join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  const rp = readFileSync(join(repoRoot, "src/right-panel-slot.mjs"), "utf8");

  for (const [label, src] of [["native-bottom-pill.mjs", pill], ["right-panel-slot.mjs", rp]]) {
    assert.ok(src.includes('from "./lightbox-zoom.mjs"'), `${label} must import lightbox-zoom.mjs`);
    assert.ok(src.includes("data-t3-pill-lightbox-zoom-out"), `${label} must render zoom out button`);
    assert.ok(src.includes("data-t3-pill-lightbox-zoom-reset"), `${label} must render zoom reset button`);
    assert.ok(src.includes("data-t3-pill-lightbox-zoom-in"), `${label} must render zoom in button`);
    assert.ok(src.includes('addEventListener("wheel", onWheel, { passive: false })'), `${label} must attach non-passive native wheel listener`);
    assert.ok(!src.includes("onWheel:"), `${label} must not use passive React onWheel handler`);
    assert.ok(src.includes("hasZoomModifier"), `${label} must guard zoom keyboard shortcuts against Ctrl/Meta/Alt`);
    assert.ok(src.includes("lightboxViewportRef"), `${label} must track untransformed viewport ref for bounds and wheel`);
    assert.ok(src.includes("onDoubleClick"), `${label} must handle double-click zoom`);
    assert.ok(src.includes("onPointerDown"), `${label} must handle pointer pan start`);
    assert.ok(src.includes("setPointerCapture"), `${label} must capture pointer while panning`);
    assert.ok(src.includes("lightboxSuppressBackdropClickRef"), `${label} must suppress backdrop close after drag pan`);
    assert.ok(src.includes('key === "+" || key === "="'), `${label} must handle +/= keyboard zoom in`);
    assert.ok(src.includes('key === "-" || key === "_"'), `${label} must handle - keyboard zoom out`);
    assert.ok(src.includes('key === "0"'), `${label} must handle 0 keyboard reset`);
  }

  assert.match(css, /\.mo-preview-lightbox-img\.is-zoomed/);
  assert.match(css, /cursor:\s*grab;/);
  assert.match(css, /\.mo-preview-lightbox-img\.is-panning/);
  assert.match(css, /cursor:\s*grabbing;/);
  assert.match(css, /\.mo-preview-lightbox-zoom-controls/);
  assert.match(css, /\.mo-preview-lightbox-img[\s\S]*?max-height:\s*calc\(92vh - 116px\)/);
  assert.doesNotMatch(css, /border-left:\s*[34]px\s+solid/);
});
