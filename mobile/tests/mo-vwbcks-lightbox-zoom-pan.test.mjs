import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(here, "../..");
const infinityDir = join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity");

async function loadGestureMachine() {
  const tsPath = join(infinityDir, "lightboxGestureMachine.ts");
  const tsSource = readFileSync(tsPath, "utf8");
  const jsSource = stripTypeScriptTypes(tsSource, { mode: "strip" });
  const encoded = Buffer.from(jsSource, "utf8").toString("base64");
  return await import(`data:text/javascript;base64,${encoded}`);
}

function makeHarness(machine, initial = {}) {
  let state = machine.createInitialLightboxGestureState();
  const ctx = {
    viewportWidth: initial.viewportWidth ?? 390,
    viewportHeight: initial.viewportHeight ?? 600,
    scale: initial.scale ?? 1,
    offsetX: initial.offsetX ?? 0,
    offsetY: initial.offsetY ?? 0,
    enabled: initial.enabled ?? true,
    canSwipe: initial.canSwipe ?? true,
    activeIndex: initial.activeIndex ?? 0,
    count: initial.count ?? 3,
  };
  let trackIndex = ctx.activeIndex;
  let zoomedFlag = ctx.scale > 1;
  const commands = [];
  const committedIndices = [];

  const apply = (res) => {
    state = res.state;
    if (res.stateManagerCommand !== "none") {
      commands.push(res.stateManagerCommand);
    }
    if (res.setTransform) {
      ctx.scale = res.scale;
      ctx.offsetX = res.offsetX;
      ctx.offsetY = res.offsetY;
    } else if (res.animateTransform) {
      ctx.scale = res.targetScale;
      ctx.offsetX = res.targetOffsetX;
      ctx.offsetY = res.targetOffsetY;
    }
    if (res.commitIndex !== null) {
      ctx.activeIndex = res.commitIndex;
      ctx.scale = 1;
      ctx.offsetX = 0;
      ctx.offsetY = 0;
      trackIndex = res.commitIndex;
      zoomedFlag = false;
      committedIndices.push(res.commitIndex);
    } else if (res.setTrackIndex) {
      trackIndex = res.trackIndex;
    } else if (res.animateTrackIndex) {
      trackIndex = res.targetTrackIndex;
    }
    if (res.zoomedFlag !== null) {
      zoomedFlag = res.zoomedFlag;
    }
    return res;
  };

  return {
    get state() {
      return state;
    },
    get ctx() {
      return ctx;
    },
    get trackIndex() {
      return trackIndex;
    },
    get zoomedFlag() {
      return zoomedFlag;
    },
    commands,
    committedIndices,
    down(allTouches, nowMs) {
      return apply(machine.stepLightboxTouchesDown(state, allTouches, { ...ctx }, nowMs));
    },
    move(allTouches, nowMs) {
      return apply(machine.stepLightboxTouchesMove(state, allTouches, { ...ctx }, nowMs));
    },
    up(allTouches, changedTouches, nowMs) {
      return apply(
        machine.stepLightboxTouchesUp(state, allTouches, changedTouches, { ...ctx }, nowMs),
      );
    },
    cancel() {
      return apply(machine.stepLightboxTouchesCancel(state, { ...ctx }));
    },
  };
}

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

test("mo-vwbcks: Android ZoomableLightboxImage uses single-detector RNGH v3 useManualGesture + worklet state machine (no ScaleGestureDetector / nested detectors)", () => {
  const src = readFileSync(join(infinityDir, "ZoomableLightboxImage.tsx"), "utf8");
  assert.match(src, /from "expo-image"/);
  assert.match(src, /from "react-native-gesture-handler"/);
  assert.match(src, /from "react-native-reanimated"/);
  assert.match(src, /from "\.\/lightboxGestureMachine"/);
  // Single-detector RNGH v3 useManualGesture + GestureStateManager + Reanimated UI-thread worklets.
  assert.match(src, /\buseManualGesture\b/);
  assert.match(src, /\bGestureStateManager\b/);
  assert.match(src, /shouldCancelWhenOutside:\s*false/);
  assert.match(src, /onTouchesDown:/);
  assert.match(src, /onTouchesMove:/);
  assert.match(src, /onTouchesUp:/);
  assert.match(src, /onTouchesCancel:/);
  assert.match(src, /\buseSharedValue\b/);
  assert.match(src, /\buseAnimatedStyle\b/);
  assert.match(src, /<Animated\.View\b/);
  assert.match(src, /"worklet";/);
  // Must NOT use broken Android ScaleGestureDetector-backed pinch or competing nested detectors.
  assert.doesNotMatch(src, /\busePinchGesture\b/);
  assert.doesNotMatch(src, /\busePanGesture\b/);
  assert.doesNotMatch(src, /\buseTapGesture\b/);
  assert.doesNotMatch(src, /\buseSimultaneousGestures\b/);
  assert.doesNotMatch(src, /Gesture\.Pinch\(/);
  assert.doesNotMatch(src, /Gesture\.Pan\(/);
  assert.doesNotMatch(src, /Gesture\.Tap\(/);
  assert.doesNotMatch(src, /\.runOnJS\(true\)/);
  assert.doesNotMatch(src, /Gesture\.Native\(/);
  assert.doesNotMatch(src, /PanResponder/);
  assert.doesNotMatch(src, /useRef/);
  assert.doesNotMatch(src, /useEffectEvent/);
  // Pager context shares SharedValues directly to slides so only ONE GestureDetector mounts in multi-image galleries.
  assert.match(src, /LightboxPagerContext/);
  assert.match(src, /LightboxSlideIndexContext/);
  assert.match(src, /PagerManagedZoomableLightboxImage/);
  assert.match(src, /StandaloneZoomableLightboxImage/);
  assert.match(src, /contentPaddingHorizontal\?:/);
  assert.match(src, /collapsable=\{false\}/);
  // Virtualised pager window.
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

test("mo-vwbcks: Android QuestionMedia covers full stage width without dead side strips, wraps Modal in GestureHandlerRootView, wraps Prev/Next, and removes +/- zoom buttons", () => {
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
  // Full-width stage coverage: padding is inside ZoomableLightboxImage, never dead strips outside it.
  assert.match(src, /contentPaddingHorizontal=\{12\}/);
  assert.doesNotMatch(src, /overflow-hidden px-3/);
  assert.doesNotMatch(src, /const stageWidth/);
  // Gallery wrap on Prev/Next buttons.
  assert.match(src, /const wrapped = \(nextIdx \+ items\.length\) % items\.length;/);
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

test("mo-vwbcks: Android FilePreviewModal patch covers full stage width without dead side strips and removes +/- zoom buttons", () => {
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
  assert.match(patch, /contentPaddingHorizontal=\{8\}/);
  assert.doesNotMatch(patch, /overflow-hidden px-2/);
  assert.doesNotMatch(patch, /const stageWidth/);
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

test("mo-vwbcks: lightboxGestureMachine handles simultaneous 2-finger pinch on frame 1 with zero 72px slop deadzone", async () => {
  const machine = await loadGestureMachine();
  const h = makeHarness(machine, { viewportWidth: 400, viewportHeight: 600, count: 1, canSwipe: false });

  // Two fingers land simultaneously 100 DIPs apart at center (200, 300).
  h.down(
    [
      { id: 1, x: 150, y: 300 },
      { id: 2, x: 250, y: 300 },
    ],
    1000,
  );
  assert.equal(h.state.mode, "pinch");
  assert.deepEqual(h.commands, ["activate"]);
  assert.equal(h.zoomedFlag, true);

  // Even a tiny 10 DIP spread (far below Android ScaleGestureDetector's ~72px deadzone) zooms immediately!
  h.move(
    [
      { id: 1, x: 145, y: 300 },
      { id: 2, x: 255, y: 300 },
    ],
    1016,
  );
  assert.ok(Math.abs(h.ctx.scale - 1.1) < 1e-6, `expected immediate 1.1x scale, got ${h.ctx.scale}`);

  // Spread further to 250 DIPs => 2.5x.
  h.move(
    [
      { id: 1, x: 75, y: 300 },
      { id: 2, x: 325, y: 300 },
    ],
    1032,
  );
  assert.ok(Math.abs(h.ctx.scale - 2.5) < 1e-6);

  // Spread past max (5x) clamps cleanly at 5x.
  h.move(
    [
      { id: 1, x: -200, y: 300 },
      { id: 2, x: 600, y: 300 },
    ],
    1048,
  );
  assert.equal(h.ctx.scale, 5);

  // Pinch back below 1x clamps cleanly at 1x and snaps to fit on release.
  h.move(
    [
      { id: 1, x: 175, y: 300 },
      { id: 2, x: 225, y: 300 },
    ],
    1064,
  );
  assert.equal(h.ctx.scale, 1);
  assert.equal(h.ctx.offsetX, 0);
  assert.equal(h.ctx.offsetY, 0);

  h.up(
    [
      { id: 1, x: 175, y: 300 },
      { id: 2, x: 225, y: 300 },
    ],
    [
      { id: 1, x: 175, y: 300 },
      { id: 2, x: 225, y: 300 },
    ],
    1080,
  );
  assert.equal(h.state.mode, "idle");
  assert.equal(h.zoomedFlag, false);
  assert.deepEqual(h.commands, ["activate", "deactivate"]);
});

test("mo-vwbcks: lightboxGestureMachine handles staggered 2-finger pinch after small finger-1 drift AND after active horizontal gallery swipe", async () => {
  const machine = await loadGestureMachine();

  // Case A: finger 1 lands and drifts slightly (5px) for 90ms, then finger 2 lands.
  const hSmallDrift = makeHarness(machine, { activeIndex: 1, count: 3 });
  hSmallDrift.down([{ id: 1, x: 180, y: 300 }], 2000);
  assert.equal(hSmallDrift.state.mode, "pending-single");
  hSmallDrift.move([{ id: 1, x: 185, y: 302 }], 2040);
  assert.equal(hSmallDrift.state.mode, "pending-single");
  hSmallDrift.down(
    [
      { id: 1, x: 185, y: 302 },
      { id: 2, x: 285, y: 302 },
    ],
    2090,
  );
  assert.equal(hSmallDrift.state.mode, "pinch");
  hSmallDrift.move(
    [
      { id: 1, x: 135, y: 302 },
      { id: 2, x: 335, y: 302 },
    ],
    2110,
  );
  assert.ok(Math.abs(hSmallDrift.ctx.scale - 2) < 1e-6);
  assert.deepEqual(hSmallDrift.committedIndices, []);

  // Case B: finger 1 drags 60px horizontally (entering active gallery swipe!), then finger 2 lands.
  const hAfterSwipe = makeHarness(machine, { activeIndex: 1, count: 3, viewportWidth: 390 });
  hAfterSwipe.down([{ id: 1, x: 260, y: 300 }], 3000);
  hAfterSwipe.move([{ id: 1, x: 240, y: 300 }], 3030);
  assert.equal(hAfterSwipe.state.mode, "swipe");
  hAfterSwipe.move([{ id: 1, x: 180, y: 300 }], 3060);
  assert.ok(hAfterSwipe.trackIndex > 1.1, "pager track should have shifted during swipe");

  // Second finger lands mid-swipe -> MUST cancel swipe, snap trackIndex back to 1, and enter pinch!
  hAfterSwipe.down(
    [
      { id: 1, x: 180, y: 300 },
      { id: 2, x: 280, y: 300 },
    ],
    3090,
  );
  assert.equal(hAfterSwipe.state.mode, "pinch");
  assert.equal(hAfterSwipe.trackIndex, 1, "trackIndex must immediately snap back to active slide");
  assert.deepEqual(hAfterSwipe.committedIndices, []);

  // Spread fingers -> zooms immediately without changing gallery page.
  hAfterSwipe.move(
    [
      { id: 1, x: 130, y: 300 },
      { id: 2, x: 330, y: 300 },
    ],
    3110,
  );
  assert.ok(Math.abs(hAfterSwipe.ctx.scale - 2) < 1e-6);
  assert.equal(hAfterSwipe.ctx.activeIndex, 1);
  assert.deepEqual(hAfterSwipe.committedIndices, []);
});

test("mo-vwbcks: lightboxGestureMachine supports staggered pinch from active 1-finger pan, focal anchoring + 2-finger drag, and 2->1->2 / 3->2 transitions with zero jump", async () => {
  const machine = await loadGestureMachine();
  const h = makeHarness(machine, { viewportWidth: 400, viewportHeight: 600, scale: 2, offsetX: 50, offsetY: -40 });

  // Start 1-finger pan while already zoomed.
  h.down([{ id: 1, x: 200, y: 300 }], 4000);
  h.move([{ id: 1, x: 210, y: 300 }], 4016); // activates pan
  assert.equal(h.state.mode, "pan");
  h.move([{ id: 1, x: 230, y: 320 }], 4032);
  assert.equal(h.ctx.offsetX, 70);
  assert.equal(h.ctx.offsetY, -20);

  // Land finger 2 mid-pan -> transitions cleanly to pinch anchored at current (scale=2, offsetX=70, offsetY=-20).
  h.down(
    [
      { id: 1, x: 230, y: 320 },
      { id: 2, x: 330, y: 320 },
    ],
    4048,
  );
  assert.equal(h.state.mode, "pinch");
  assert.equal(h.ctx.scale, 2);
  assert.equal(h.ctx.offsetX, 70);
  assert.equal(h.ctx.offsetY, -20);

  // Drag both fingers 20px left while keeping span equal (100px) -> pure 2-finger drag with zero scale change.
  h.move(
    [
      { id: 1, x: 210, y: 320 },
      { id: 2, x: 310, y: 320 },
    ],
    4064,
  );
  assert.ok(Math.abs(h.ctx.scale - 2) < 1e-6);
  assert.ok(Math.abs(h.ctx.offsetX - 50) < 1e-6);
  assert.ok(Math.abs(h.ctx.offsetY - -20) < 1e-6);

  // Lift finger 2 (RNGH Android quirk: allTouches STILL contains lifted id=2!) -> seamless pan handoff.
  h.up(
    [
      { id: 1, x: 210, y: 320 },
      { id: 2, x: 310, y: 320 },
    ],
    [{ id: 2, x: 310, y: 320 }],
    4080,
  );
  assert.equal(h.state.mode, "pan");
  assert.equal(h.ctx.offsetX, 50);
  assert.equal(h.ctx.offsetY, -20);

  // Move remaining finger 1 by (+15, +10) -> offset updates cleanly with zero jump.
  h.move([{ id: 1, x: 225, y: 330 }], 4096);
  assert.ok(Math.abs(h.ctx.offsetX - 65) < 1e-6);
  assert.ok(Math.abs(h.ctx.offsetY - -10) < 1e-6);

  // Re-add finger 3 (2->1->2) and finger 4 (3 pointers), then lift finger 1 (3->2) -> zero jump.
  h.down(
    [
      { id: 1, x: 225, y: 330 },
      { id: 3, x: 325, y: 330 },
    ],
    4112,
  );
  assert.equal(h.state.mode, "pinch");
  h.down(
    [
      { id: 1, x: 225, y: 330 },
      { id: 3, x: 325, y: 330 },
      { id: 4, x: 125, y: 330 },
    ],
    4128,
  );
  h.up(
    [
      { id: 1, x: 225, y: 330 },
      { id: 3, x: 325, y: 330 },
      { id: 4, x: 125, y: 330 },
    ],
    [{ id: 1, x: 225, y: 330 }],
    4144,
  );
  assert.equal(h.state.mode, "pinch");
  assert.equal(h.ctx.scale, 2);
  assert.ok(Math.abs(h.ctx.offsetX - 65) < 1e-6);
});

test("mo-vwbcks: lightboxGestureMachine prevents accidental gallery swipe after uneven finger release from pinch-out", async () => {
  const machine = await loadGestureMachine();
  const h = makeHarness(machine, { activeIndex: 1, count: 3, viewportWidth: 390 });

  h.down(
    [
      { id: 1, x: 100, y: 300 },
      { id: 2, x: 300, y: 300 },
    ],
    5000,
  );
  // Pinch inward -> stays clamped at 1x.
  h.move(
    [
      { id: 1, x: 150, y: 300 },
      { id: 2, x: 250, y: 300 },
    ],
    5016,
  );
  assert.equal(h.ctx.scale, 1);

  // Lift finger 2 while finger 1 drags far left -> must stay in pinch-settling, NEVER swipe!
  h.up(
    [
      { id: 1, x: 150, y: 300 },
      { id: 2, x: 250, y: 300 },
    ],
    [{ id: 2, x: 250, y: 300 }],
    5032,
  );
  assert.equal(h.state.mode, "pinch-settling");
  h.move([{ id: 1, x: 20, y: 300 }], 5048);
  assert.equal(h.trackIndex, 1);

  h.up([{ id: 1, x: 20, y: 300 }], [{ id: 1, x: 20, y: 300 }], 5064);
  assert.equal(h.state.mode, "idle");
  assert.equal(h.ctx.activeIndex, 1);
  assert.deepEqual(h.committedIndices, []);
  assert.equal(h.zoomedFlag, false);
});

test("mo-vwbcks: lightboxGestureMachine handles 1-finger horizontal swipe, flick, pause-before-lift, edge resistance, and vertical drag rejection", async () => {
  const machine = await loadGestureMachine();

  // 1. Drag past 20% width switches slide 1 -> 2.
  const hDrag = makeHarness(machine, { activeIndex: 1, count: 3, viewportWidth: 400 });
  hDrag.down([{ id: 1, x: 300, y: 300 }], 6000);
  hDrag.move([{ id: 1, x: 285, y: 300 }], 6020);
  assert.equal(hDrag.state.mode, "swipe");
  hDrag.move([{ id: 1, x: 180, y: 300 }], 6100);
  hDrag.up([{ id: 1, x: 180, y: 300 }], [{ id: 1, x: 180, y: 300 }], 6120);
  assert.deepEqual(hDrag.committedIndices, [2]);

  // 2. Fast short flick switches slide 1 -> 0 even below 20% distance.
  const hFlick = makeHarness(machine, { activeIndex: 1, count: 3, viewportWidth: 400 });
  hFlick.down([{ id: 1, x: 100, y: 300 }], 7000);
  hFlick.move([{ id: 1, x: 115, y: 300 }], 7010);
  hFlick.move([{ id: 1, x: 155, y: 300 }], 7030); // +40px in 20ms = +2000 px/s
  hFlick.up([{ id: 1, x: 155, y: 300 }], [{ id: 1, x: 155, y: 300 }], 7040);
  assert.deepEqual(hFlick.committedIndices, [0]);

  // 3. Pause (>120ms) after short flick clears velocity so slide does NOT flip.
  const hPause = makeHarness(machine, { activeIndex: 1, count: 3, viewportWidth: 400 });
  hPause.down([{ id: 1, x: 100, y: 300 }], 8000);
  hPause.move([{ id: 1, x: 115, y: 300 }], 8010);
  hPause.move([{ id: 1, x: 155, y: 300 }], 8030);
  hPause.up([{ id: 1, x: 155, y: 300 }], [{ id: 1, x: 155, y: 300 }], 8250);
  assert.deepEqual(hPause.committedIndices, []);
  assert.equal(hPause.trackIndex, 1);

  // 4. Edge resistance at index 0 dragging right.
  const hEdge = makeHarness(machine, { activeIndex: 0, count: 3, viewportWidth: 400 });
  hEdge.down([{ id: 1, x: 100, y: 300 }], 9000);
  hEdge.move([{ id: 1, x: 120, y: 300 }], 9020);
  hEdge.move([{ id: 1, x: 220, y: 300 }], 9060); // +100px past swipeStartX=120 -> 0.25x = 25px / 400 = -0.0625
  assert.ok(Math.abs(hEdge.trackIndex - -0.0625) < 1e-6);
  hEdge.up([{ id: 1, x: 220, y: 300 }], [{ id: 1, x: 220, y: 300 }], 9080);
  assert.deepEqual(hEdge.committedIndices, []);
  assert.equal(hEdge.trackIndex, 0);

  // 5. Vertical drag at 1x does NOT activate horizontal swipe.
  const hVert = makeHarness(machine, { activeIndex: 1, count: 3, viewportWidth: 400 });
  hVert.down([{ id: 1, x: 200, y: 300 }], 9500);
  hVert.move([{ id: 1, x: 212, y: 360 }], 9530);
  assert.equal(hVert.state.mode, "pending-single");
  hVert.up([{ id: 1, x: 212, y: 360 }], [{ id: 1, x: 212, y: 360 }], 9560);
  assert.deepEqual(hVert.committedIndices, []);
  assert.deepEqual(hVert.commands, ["fail"]);
});

test("mo-vwbcks: lightboxGestureMachine handles double-tap zoom in/out anchored at tap point and rejects slow/distant/post-pinch taps", async () => {
  const machine = await loadGestureMachine();
  const h = makeHarness(machine, { viewportWidth: 400, viewportHeight: 600, count: 1, canSwipe: false });

  // Tap 1 at (240, 320) -> focal relative to center (200, 300) is (+40, +20).
  h.down([{ id: 1, x: 240, y: 320 }], 10000);
  h.up([{ id: 1, x: 240, y: 320 }], [{ id: 1, x: 240, y: 320 }], 10040);
  assert.equal(h.ctx.scale, 1);
  assert.equal(h.state.hasLastTap, true);

  // Tap 2 within 300ms and 32px -> zooms to 2.5x anchored at (+40, +20): offset = (-60, -30).
  h.down([{ id: 2, x: 240, y: 320 }], 10180);
  h.up([{ id: 2, x: 240, y: 320 }], [{ id: 2, x: 240, y: 320 }], 10220);
  assert.equal(h.ctx.scale, 2.5);
  assert.ok(Math.abs(h.ctx.offsetX - -60) < 1e-6);
  assert.ok(Math.abs(h.ctx.offsetY - -30) < 1e-6);
  assert.equal(h.zoomedFlag, true);
  assert.equal(h.state.hasLastTap, false);

  // Double-tap again -> resets back to 1x.
  h.down([{ id: 3, x: 200, y: 300 }], 10500);
  h.up([{ id: 3, x: 200, y: 300 }], [{ id: 3, x: 200, y: 300 }], 10530);
  h.down([{ id: 4, x: 205, y: 302 }], 10660);
  h.up([{ id: 4, x: 205, y: 302 }], [{ id: 4, x: 205, y: 302 }], 10690);
  assert.equal(h.ctx.scale, 1);
  assert.equal(h.ctx.offsetX, 0);
  assert.equal(h.ctx.offsetY, 0);
  assert.equal(h.zoomedFlag, false);

  // Slow second tap (>300ms) does NOT zoom.
  h.down([{ id: 5, x: 200, y: 300 }], 11000);
  h.up([{ id: 5, x: 200, y: 300 }], [{ id: 5, x: 200, y: 300 }], 11030);
  h.down([{ id: 6, x: 200, y: 300 }], 11400);
  h.up([{ id: 6, x: 200, y: 300 }], [{ id: 6, x: 200, y: 300 }], 11430);
  assert.equal(h.ctx.scale, 1);

  // Distant second tap (>32px) does NOT zoom.
  h.down([{ id: 7, x: 100, y: 300 }], 12000);
  h.up([{ id: 7, x: 100, y: 300 }], [{ id: 7, x: 100, y: 300 }], 12030);
  h.down([{ id: 8, x: 200, y: 300 }], 12150);
  h.up([{ id: 8, x: 200, y: 300 }], [{ id: 8, x: 200, y: 300 }], 12180);
  assert.equal(h.ctx.scale, 1);
});

test("mo-vwbcks: lightboxGestureMachine onTouchesCancel resets swipe track and snaps near-1x pinch cleanly", async () => {
  const machine = await loadGestureMachine();
  const h = makeHarness(machine, { activeIndex: 1, count: 3, viewportWidth: 400 });

  h.down([{ id: 1, x: 300, y: 300 }], 13000);
  h.move([{ id: 1, x: 280, y: 300 }], 13020);
  h.move([{ id: 1, x: 140, y: 300 }], 13050);
  assert.ok(h.trackIndex > 1.2);

  h.cancel();
  assert.equal(h.state.mode, "idle");
  assert.equal(h.trackIndex, 1);
  assert.deepEqual(h.committedIndices, []);
  assert.equal(h.commands.at(-1), "deactivate");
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
