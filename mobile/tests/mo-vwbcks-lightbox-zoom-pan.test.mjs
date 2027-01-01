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

test("mo-vwbcks: Android ZoomableLightboxImage uses RNGH v3 hooks and Reanimated UI-thread worklets without mid-gesture rebuilds", () => {
  const src = readFileSync(join(infinityDir, "ZoomableLightboxImage.tsx"), "utf8");
  assert.match(src, /from "expo-image"/);
  assert.match(src, /from "react-native-gesture-handler"/);
  assert.match(src, /from "react-native-reanimated"/);
  assert.match(src, /from "\.\/lightbox-zoom\.mjs"/);
  // RNGH v3 hook API + Reanimated UI-thread worklets (no deprecated v2 Gesture.* or JS-thread runOnJS zoom state).
  assert.match(src, /\busePinchGesture\b/);
  assert.match(src, /\busePanGesture\b/);
  assert.match(src, /\buseTapGesture\b/);
  assert.match(src, /\buseSimultaneousGestures\b/);
  assert.match(src, /\buseSharedValue\b/);
  assert.match(src, /\buseAnimatedStyle\b/);
  assert.match(src, /\buseDerivedValue\b/);
  assert.match(src, /<Animated\.View\b/);
  assert.match(src, /"worklet";/);
  assert.doesNotMatch(src, /Gesture\.Pinch\(/);
  assert.doesNotMatch(src, /Gesture\.Pan\(/);
  assert.doesNotMatch(src, /Gesture\.Tap\(/);
  assert.doesNotMatch(src, /\.runOnJS\(true\)/);
  assert.doesNotMatch(src, /Gesture\.Native\(/);
  assert.doesNotMatch(src, /PanResponder/);
  assert.doesNotMatch(src, /useRef/);
  assert.doesNotMatch(src, /useEffectEvent/);
  // Simultaneous relation with outer gallery pager prevents staggered 2-finger pinch cancellation.
  assert.match(src, /LightboxPagerGestureContext/);
  assert.match(src, /simultaneousWith:\s*pagerGesture/);
  // 1-finger pan/pager constraints & double-tap config.
  assert.match(src, /numberOfTaps:\s*2/);
  assert.match(src, /maxDistance:\s*LIGHTBOX_DOUBLE_TAP_DISTANCE/);
  assert.match(src, /maxDuration:\s*LIGHTBOX_DOUBLE_TAP_MS/);
  assert.match(src, /minPointers:\s*1/);
  assert.match(src, /maxPointers:\s*1/);
  assert.match(src, /activeOffsetX:\s*\[-12,\s*12\]/);
  assert.match(src, /failOffsetY:\s*\[-20,\s*20\]/);
  assert.match(src, /enabled:\s*panEnabled/);
  assert.match(src, /enabled:\s*pagerEnabled/);
  assert.match(src, /<GestureDetector gesture=\{gesture\}>/);
  assert.match(src, /<GestureDetector gesture=\{pagerPan\}>/);
  assert.match(src, /collapsable=\{false\}/);
  // Worklet math helpers + virtualised pager.
  assert.match(src, /export function zoomAtPointWorklet\(/);
  assert.match(src, /export function clampPanOffsetWorklet\(/);
  assert.match(src, /export function toggleZoomAtPointWorklet\(/);
  assert.match(src, /export function resolveGalleryPagerSwipeWorklet\(/);
  assert.match(src, /event\.canceled/);
  assert.match(src, /Math\.abs\(idx - safeIndex\) <= 1/);
  // SVG / mimeType / Image.getSize failure / RN Image onError fallback via expo-image.
  assert.match(src, /export function isSvgImageUri\(uri: string, mimeType\?: string\)/);
  assert.match(src, /<ExpoImage\b/);
  assert.match(src, /Image\.getSize\(/);
  assert.match(src, /handleRnImageError/);
  assert.match(src, /setFallbackUri\(uri\)/);
  assert.match(src, /onError=\{handleRnImageError\}/);
  // 100 MB decoded bitmap cap on resizeMethod="none".
  assert.match(src, /MAX_DECODED_BITMAP_BYTES = 100 \* 1024 \* 1024/);
  assert.match(src, /naturalSize\.width \* naturalSize\.height \* 4 <= MAX_DECODED_BITMAP_BYTES/);
  assert.match(src, /const resizeMethod = fitsBitmapCap \? "none" : "resize"/);
  assert.match(src, /resizeMethod=\{resizeMethod\}/);
  // Loading spinner and error fallback.
  assert.match(src, /<ActivityIndicator\b/);
  assert.match(src, /onLoadStart=\{handleLoadStart\}/);
  assert.match(src, /onLoadEnd=\{handleLoadEnd\}/);
  assert.match(src, /onError=\{handleError\}/);
});

test("mo-vwbcks: Android QuestionMedia wraps Modal in GestureHandlerRootView, uses SharedValue zoom state, and removes +/- zoom buttons", () => {
  const src = readFileSync(join(infinityDir, "QuestionMedia.tsx"), "utf8");
  assert.match(src, /import \{[^}]*\buseMemo\b[^}]*\} from "react";/);
  assert.match(src, /GestureHandlerRootView/);
  assert.match(src, /import \{ useSharedValue \} from "react-native-reanimated";/);
  assert.match(src, /import \{ LightboxGalleryPager, ZoomableLightboxImage, isSvgImageUri \} from "\.\/ZoomableLightboxImage";/);
  assert.match(src, /<GestureHandlerRootView style=\{\{ flex: 1 \}\}>/);
  assert.match(src, /<LightboxGalleryPager/);
  assert.match(src, /<ZoomableLightboxImage/);
  assert.match(src, /const isZoomedShared = useSharedValue\(false\);/);
  assert.match(src, /zoomedShared=\{isZoomedShared\}/);
  assert.match(src, /resetKey=\{safeIndex\}/);
  assert.match(src, /onRequestClose=\{handleClose\}/);
  // No legacy zoom state or +/-/Fit zoom buttons on Android.
  assert.doesNotMatch(src, /PanResponder/);
  assert.doesNotMatch(src, /GestureHandlerScrollView/);
  assert.doesNotMatch(src, /Gesture\.Native\(/);
  assert.doesNotMatch(src, /pillCopy\.galleryZoomOut/);
  assert.doesNotMatch(src, /pillCopy\.galleryZoomIn/);
  assert.doesNotMatch(src, /pillCopy\.galleryZoomReset/);
  assert.doesNotMatch(src, /pillCopy\.galleryZoomFit/);
  assert.doesNotMatch(src, /handleZoomStep/);
  assert.doesNotMatch(src, /formatZoomPercent/);
  assert.match(src, /const handleClose = useCallback\(\(\) => \{\s*isZoomedShared\.set\(false\);\s*onClose\(\);/);
  assert.match(src, /if \(page !== safeIndex\) isZoomedShared\.set\(false\);/);
});

test("mo-vwbcks: Android FilePreviewModal patch replaces ImageViewing with UI-thread ZoomableLightboxImage and removes +/- zoom buttons", () => {
  const patch = readFileSync(join(repoRoot, "mobile/patches/19-android-lightbox-zoom.patch"), "utf8");
  assert.match(patch, /diff --git a\/apps\/mobile\/src\/components\/ui\/FilePreviewModal\.android\.tsx/);
  assert.match(patch, /\+import \{ GestureHandlerRootView \} from "react-native-gesture-handler";/);
  assert.match(patch, /\+import \{ useSharedValue \} from "react-native-reanimated";/);
  assert.match(patch, /\+  LightboxGalleryPager,/);
  assert.match(patch, /\+  ZoomableLightboxImage,/);
  assert.match(patch, /\+  isSvgImageUri,/);
  assert.match(patch, /\+\} from "\.\.\/\.\.\/features\/infinity\/ZoomableLightboxImage";/);
  assert.match(patch, /\+      <GestureHandlerRootView style=\{\{ flex: 1 \}\}>/);
  assert.match(patch, /\+              <LightboxGalleryPager/);
  assert.match(patch, /\+                        <ZoomableLightboxImage/);
  assert.match(patch, /\+  const isZoomedShared = useSharedValue\(false\);/);
  assert.match(patch, /\+                zoomedShared=\{isZoomedShared\}/);
  assert.match(patch, /\+                          resetKey=\{safeIndex\}/);
  assert.match(patch, /isSvg=\{isSvgImageUri\(uri\)\}/);
  assert.match(patch, /-import ImageViewing from "react-native-image-viewing";/);
  // No +/-/Fit zoom buttons on Android.
  assert.doesNotMatch(patch, /Zoom out/);
  assert.doesNotMatch(patch, /Zoom in/);
  assert.doesNotMatch(patch, /Reset zoom to fit/);
  assert.doesNotMatch(patch, /handleZoomStep/);
  assert.doesNotMatch(patch, /formatZoomPercent/);
  assert.doesNotMatch(patch, /Gesture\.Native\(/);
  assert.doesNotMatch(patch, /scrollGesture/);
});

test("mo-vwbcks: Desktop/Web pill and right-panel lightboxes keep zoom controls, wheel, double-click, drag pan, and keyboard shortcuts", () => {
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

test("mo-vwbcks: resolveGalleryPagerSwipe ignores cancelled drags when a second finger lands", async () => {
  const { resolveGalleryPagerSwipe } = await import(join(repoRoot, "src/lightbox-zoom.mjs"));
  assert.equal(
    resolveGalleryPagerSwipe({
      activeIndex: 1,
      count: 3,
      width: 390,
      translationX: -200,
      velocityX: -900,
      success: false,
    }),
    1,
  );
  assert.equal(
    resolveGalleryPagerSwipe({
      activeIndex: 1,
      count: 3,
      width: 390,
      translationX: 200,
      velocityX: 900,
      success: false,
    }),
    1,
  );
  assert.equal(
    resolveGalleryPagerSwipe({
      activeIndex: 1,
      count: 3,
      width: 390,
      translationX: -120,
      velocityX: -100,
      success: true,
    }),
    2,
  );
  assert.equal(
    resolveGalleryPagerSwipe({
      activeIndex: 1,
      count: 3,
      width: 390,
      translationX: 120,
      velocityX: 100,
      success: true,
    }),
    0,
  );
  assert.equal(
    resolveGalleryPagerSwipe({
      activeIndex: 0,
      count: 3,
      width: 390,
      translationX: 200,
      velocityX: 900,
      success: true,
    }),
    0,
  );
});
