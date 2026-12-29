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
  assert.equal(restingMaxHeight, windowHeight * 0.8);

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
  assert.equal(openMaxHeight, windowHeight - safeAreaTop - 376 - 8);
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
  assert.equal(restoredMaxHeight, windowHeight * 0.8);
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

  // Keyboard listeners handle both will and did events and clean up on unmount
  assert.match(overlay, /Keyboard\.addListener\("keyboardWillShow"/);
  assert.match(overlay, /Keyboard\.addListener\("keyboardDidShow"/);
  assert.match(overlay, /Keyboard\.addListener\("keyboardWillHide"/);
  assert.match(overlay, /Keyboard\.addListener\("keyboardDidHide"/);
  assert.match(overlay, /willShowSub\.remove\(\)/);
  assert.match(overlay, /didShowSub\.remove\(\)/);
  assert.match(overlay, /willHideSub\.remove\(\)/);
  assert.match(overlay, /didHideSub\.remove\(\)/);
  assert.match(overlay, /INITIAL_KEYBOARD_OFFSET/);
  assert.match(overlay, /reduceKeyboardOffset/);
  assert.match(overlay, /computePillOverlayBottom/);

  // Android must not hold stale bottom/maxHeight via Reanimated LinearTransition
  assert.match(overlay, /Platform\.OS === "android" \|\| reduceMotion\s*\?\s*undefined\s*:\s*LinearTransition/);

  // Android AppState resume resets stale offset when keyboard is no longer visible
  assert.match(overlay, /AppState\.addEventListener\("change"/);
  assert.match(overlay, /Keyboard\.isVisible\(\)/);

  // Preserve PR #233 choreography and clipping guard
  assert.match(overlay, /closingStage === "closing-y"/);
  assert.match(overlay, /closingStage === "closing-x"/);
  assert.match(overlay, /height - insets\.top - bottom - 8/);

  // InfinityPill re-measures anchor after keyboardDidHide so an overlay opened above the keyboard restores
  assert.match(pill, /Keyboard\.addListener\("keyboardDidHide", remeasureAnchor\)/);
  assert.match(pill, /root\.current\?\.measureInWindow/);
});
