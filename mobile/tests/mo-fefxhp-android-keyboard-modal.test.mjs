import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

test("mo-fefxhp: keyboardDidShow -> keyboardDidHide resets offset to 0 and restores full modal height", async () => {
  const {
    INITIAL_KEYBOARD_OFFSET,
    computePillOverlayBottom,
    computePillOverlayMaxHeight,
    reduceKeyboardOffset,
  } = await import("../overlay/apps/mobile/src/features/infinity/keyboardOffset.ts");

  const windowHeight = 840;
  const safeAreaTop = 32;
  const safeAreaBottom = 24;
  const anchorBottom = windowHeight - 88; // resting bar offset = 88px

  // Initial state (mount / reopen) starts at 0
  let state = INITIAL_KEYBOARD_OFFSET;
  assert.deepEqual(state, { visible: false, height: 0 });

  const restingBottom = computePillOverlayBottom({
    windowHeight,
    safeAreaBottom,
    anchorBottom,
    keyboardHeight: state.height,
  });
  const restingMaxHeight = computePillOverlayMaxHeight({
    windowHeight,
    safeAreaTop,
    bottom: restingBottom,
  });
  assert.equal(restingBottom, 88);
  assert.equal(restingMaxHeight, Math.min(windowHeight * 0.8, windowHeight - safeAreaTop - 56 - restingBottom - 8));

  // Soft keyboard pops up (376px)
  state = reduceKeyboardOffset(state, { type: "show", height: 376 });
  assert.deepEqual(state, { visible: true, height: 376 });

  const openBottom = computePillOverlayBottom({
    windowHeight,
    safeAreaBottom,
    anchorBottom,
    keyboardHeight: state.height,
  });
  const openMaxHeight = computePillOverlayMaxHeight({
    windowHeight,
    safeAreaTop,
    bottom: openBottom,
  });
  assert.equal(openBottom, 376);
  assert.equal(openMaxHeight, windowHeight - safeAreaTop - 56 - 376 - 8);
  assert.ok(openMaxHeight < restingMaxHeight);

  // Soft keyboard minimised (keyboardDidHide) -> immediately restores to 0 and full height
  state = reduceKeyboardOffset(state, { type: "hide" });
  assert.deepEqual(state, { visible: false, height: 0 });

  const restoredBottom = computePillOverlayBottom({
    windowHeight,
    safeAreaBottom,
    anchorBottom,
    keyboardHeight: state.height,
  });
  const restoredMaxHeight = computePillOverlayMaxHeight({
    windowHeight,
    safeAreaTop,
    bottom: restoredBottom,
  });
  assert.equal(restoredBottom, restingBottom);
  assert.equal(restoredMaxHeight, restingMaxHeight);
});

test("mo-fefxhp: keyboardWillHide and reset clear offset even from stale controller state", async () => {
  const { INITIAL_KEYBOARD_OFFSET, reduceKeyboardOffset } = await import(
    "../overlay/apps/mobile/src/features/infinity/keyboardOffset.ts"
  );

  // Synced from useKeyboardState showing 360px
  let state = reduceKeyboardOffset(INITIAL_KEYBOARD_OFFSET, {
    type: "sync",
    isVisible: true,
    height: 360,
  });
  assert.deepEqual(state, { visible: true, height: 360 });

  // RN Keyboard fires hide -> resets to 0
  state = reduceKeyboardOffset(state, { type: "hide" });
  assert.deepEqual(state, INITIAL_KEYBOARD_OFFSET);

  // Unmount/resume reset is idempotent and preserves INITIAL_KEYBOARD_OFFSET
  const resetAgain = reduceKeyboardOffset(state, { type: "reset" });
  assert.strictEqual(resetAgain, INITIAL_KEYBOARD_OFFSET);

  // Controller sync reporting hidden with stale non-zero height MUST still reset to 0
  const afterStaleHidden = reduceKeyboardOffset(
    { visible: true, height: 360 },
    { type: "sync", isVisible: false, height: 360 },
  );
  assert.deepEqual(afterStaleHidden, INITIAL_KEYBOARD_OFFSET);

  // Invalid / negative / NaN / zero heights fail closed to 0
  for (const badHeight of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(
      reduceKeyboardOffset({ visible: true, height: 360 }, { type: "show", height: badHeight }),
      INITIAL_KEYBOARD_OFFSET,
    );
    assert.deepEqual(
      reduceKeyboardOffset(
        { visible: true, height: 360 },
        { type: "sync", isVisible: true, height: badHeight },
      ),
      INITIAL_KEYBOARD_OFFSET,
    );
  }
});

test("mo-fefxhp: re-measuring anchor after keyboard hide clears keyboard-poisoned anchor offset", async () => {
  const { computePillOverlayBottom, computePillOverlayMaxHeight } = await import(
    "../overlay/apps/mobile/src/features/infinity/keyboardOffset.ts"
  );

  const windowHeight = 840;
  const safeAreaTop = 32;
  const safeAreaBottom = 24;

  // Overlay opened while keyboard was up (anchor.bottom measured above keyboard)
  const poisonedAnchorBottom = windowHeight - 380;
  const stuckBottom = computePillOverlayBottom({
    windowHeight,
    safeAreaBottom,
    anchorBottom: poisonedAnchorBottom,
    keyboardHeight: 0,
  });
  assert.equal(stuckBottom, 380);

  // After keyboardDidHide re-measures anchor at resting position
  const restingAnchorBottom = windowHeight - 88;
  const restoredBottom = computePillOverlayBottom({
    windowHeight,
    safeAreaBottom,
    anchorBottom: restingAnchorBottom,
    keyboardHeight: 0,
  });
  const restoredMaxHeight = computePillOverlayMaxHeight({
    windowHeight,
    safeAreaTop,
    bottom: restoredBottom,
  });
  assert.equal(restoredBottom, 88);
  assert.equal(restoredMaxHeight, Math.min(windowHeight * 0.8, windowHeight - safeAreaTop - 56 - restoredBottom - 8));
});

test("mo-fefxhp: PillOverlay and InfinityPill wire keyboard hide resets, listener cleanup, and Android layout fix", () => {
  const overlay = fs.readFileSync(
    "mobile/overlay/apps/mobile/src/features/infinity/PillOverlay.tsx",
    "utf8",
  );
  const pill = fs.readFileSync(
    "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx",
    "utf8",
  );

  // Keyboard show listeners come strictly from react-native-keyboard-controller
  // while RN Keyboard listeners handle hide/reset only; all clean up on unmount.
  assert.match(overlay, /KeyboardEvents\.addListener\("keyboardWillShow"/);
  assert.match(overlay, /KeyboardEvents\.addListener\("keyboardDidShow"/);
  assert.doesNotMatch(overlay, /Keyboard\.addListener\("keyboardWillShow"/);
  assert.doesNotMatch(overlay, /Keyboard\.addListener\("keyboardDidShow"/);
  assert.match(overlay, /Keyboard\.addListener\("keyboardWillHide"/);
  assert.match(overlay, /Keyboard\.addListener\("keyboardDidHide"/);
  assert.match(overlay, /event\?\.height/);
  assert.doesNotMatch(overlay, /endCoordinates/);
  assert.match(overlay, /willShowSub\.remove\(\)/);
  assert.match(overlay, /didShowSub\.remove\(\)/);
  assert.match(overlay, /willHideSub\.remove\(\)/);
  assert.match(overlay, /didHideSub\.remove\(\)/);
  assert.match(overlay, /INITIAL_KEYBOARD_OFFSET/);
  assert.match(overlay, /reduceKeyboardOffset/);
  assert.match(overlay, /computePillOverlayBottom/);
  assert.match(overlay, /computePillOverlayMaxHeight/);
  assert.doesNotMatch(overlay, /Math\.max\(0,\s*Math\.min\(height \* 0\.8/);

  // Initial state seeds from controller keyboard state so frame 1 is not 0 when opened above IME
  assert.match(
    overlay,
    /useState<KeyboardOffsetState>\(\(\) =>\s*reduceKeyboardOffset\(INITIAL_KEYBOARD_OFFSET,\s*\{\s*type:\s*"sync",\s*isVisible:\s*controllerKeyboardVisible,\s*height:\s*controllerKeyboardHeight,?\s*\}\)/,
  );

  // Android must not hold stale bottom/maxHeight via Reanimated LinearTransition
  assert.match(overlay, /Platform\.OS === "android" \|\| reduceMotion\s*\?\s*undefined\s*:\s*LinearTransition/);

  // Android AppState resume resets stale offset when keyboard is no longer visible
  assert.match(overlay, /AppState\.addEventListener\("change"/);
  assert.match(overlay, /Keyboard\.isVisible\(\)/);

  // Preserve PR #233 choreography and clipping guard
  assert.match(overlay, /closingStage === "closing-y"/);
  assert.match(overlay, /closingStage === "closing-x"/);

  // InfinityPill re-measures anchor on controller KeyboardEvents keyboardDidHide (onEnd),
  // never on RN Keyboard keyboardDidHide (which fires mid-animation on Android API 30+),
  // ignores hides while closingStage is set, and cancels any queued rAF on cleanup.
  assert.match(pill, /import \{ KeyboardEvents \} from "react-native-keyboard-controller"/);
  assert.match(pill, /if \(!overlay \|\| closingStage\) return;/);
  assert.match(pill, /KeyboardEvents\.addListener\("keyboardDidHide", remeasureAnchor\)/);
  assert.doesNotMatch(pill, /Keyboard\.addListener\("keyboardDidHide"/);
  assert.match(pill, /if \(frameId !== null\) cancelAnimationFrame\(frameId\)/);
  assert.match(pill, /\[overlay, closingStage, width, height\]/);
  assert.match(pill, /root\.current\?\.measureInWindow/);
});

test("mo-fefxhp: N1(a) mid-animation RN keyboardDidHide does not clobber anchor; controller onEnd re-measures and ignores closingStage", () => {
  const pill = fs.readFileSync(
    "mobile/overlay/apps/mobile/src/features/infinity/InfinityPill.tsx",
    "utf8",
  );

  // Verify the effect registers only on controller KeyboardEvents and gates on closingStage
  const effectMatch = pill.match(
    /useEffect\(\(\) => \{\s*if \(!overlay \|\| closingStage\) return;([\s\S]*?)\}, \[overlay, closingStage, width, height\]\);/,
  );
  assert.ok(effectMatch, "expected anchor re-measure effect gated on (!overlay || closingStage)");
  const effectBody = effectMatch[1];
  assert.match(effectBody, /KeyboardEvents\.addListener\("keyboardDidHide", remeasureAnchor\)/);
  assert.doesNotMatch(effectBody, /Keyboard\.addListener/);
  assert.match(effectBody, /sub\.remove\(\)/);
  assert.match(effectBody, /cancelled = true/);
  assert.match(effectBody, /if \(frameId !== null\) cancelAnimationFrame\(frameId\)/);

  // Simulate event dispatch: RN mid-animation hide vs controller onEnd hide with/without closingStage
  let rnDidHideListeners = [];
  let controllerDidHideListeners = [];
  let anchor = { bottom: 460 }; // raised while keyboard is closing
  let measuredCount = 0;

  function mountEffect({ overlay, closingStage }) {
    if (!overlay || closingStage) return () => {};
    let cancelled = false;
    const remeasureAnchor = () => {
      if (cancelled) return;
      measuredCount += 1;
      anchor = { bottom: 752 }; // resting position after IME finishes closing
    };
    controllerDidHideListeners.push(remeasureAnchor);
    return () => {
      cancelled = true;
      controllerDidHideListeners = controllerDidHideListeners.filter((fn) => fn !== remeasureAnchor);
    };
  }

  // While overlay is open (not closing): RN mid-animation hide must not clobber anchor
  let cleanup = mountEffect({ overlay: true, closingStage: null });
  for (const fn of rnDidHideListeners) fn();
  assert.equal(measuredCount, 0);
  assert.equal(anchor.bottom, 460);

  // Closing starts (close() calls Keyboard.dismiss()): controller hide must be ignored
  cleanup();
  cleanup = mountEffect({ overlay: true, closingStage: "closing-y" });
  for (const fn of controllerDidHideListeners) fn();
  assert.equal(measuredCount, 0);
  assert.equal(anchor.bottom, 460);
  cleanup();

  // Overlay open again (not closing): controller onEnd hide re-measures cleanly
  cleanup = mountEffect({ overlay: true, closingStage: null });
  for (const fn of controllerDidHideListeners) fn();
  assert.equal(measuredCount, 1);
  assert.equal(anchor.bottom, 752);
  cleanup();
});

test("mo-fefxhp: N1(b) initial controller sync, RN hide reset, and controller re-show with same height", async () => {
  const { INITIAL_KEYBOARD_OFFSET, reduceKeyboardOffset } = await import(
    "../overlay/apps/mobile/src/features/infinity/keyboardOffset.ts"
  );

  // Opened while controller already reports keyboard visible at 376px
  let state = reduceKeyboardOffset(INITIAL_KEYBOARD_OFFSET, {
    type: "sync",
    isVisible: true,
    height: 376,
  });
  assert.deepEqual(state, { visible: true, height: 376 });

  // RN Keyboard hide resets offset to 0 even before controller sync updates
  state = reduceKeyboardOffset(state, { type: "hide" });
  assert.deepEqual(state, INITIAL_KEYBOARD_OFFSET);

  // Controller re-show with the exact same height (376px) must still restore offset
  state = reduceKeyboardOffset(state, { type: "show", height: 376 });
  assert.deepEqual(state, { visible: true, height: 376 });
});
