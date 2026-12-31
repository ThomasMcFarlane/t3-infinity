import assert from "node:assert/strict";
import test from "node:test";

import {
  LIGHTBOX_ZOOM_MAX,
  LIGHTBOX_ZOOM_MIN,
  LIGHTBOX_ZOOM_TOGGLE,
  buildZoomTransformStyle,
  clampPanOffset,
  clampZoomScale,
  createInitialZoomState,
  formatZoomPercent,
  getPanBounds,
  getTouchDistance,
  getTouchMidpoint,
  isDoubleTap,
  isZoomed,
  stepZoomScale,
  toggleZoomAtPoint,
  wheelZoomScale,
  zoomAtPoint,
} from "../src/lightbox-zoom.mjs";

test("mo-vwbcks: createInitialZoomState returns fit scale at origin", () => {
  assert.deepEqual(createInitialZoomState(), { scale: 1, offsetX: 0, offsetY: 0 });
  assert.equal(isZoomed(1), false);
  assert.equal(isZoomed(1.00001), false);
  assert.equal(isZoomed(1.25), true);
});

test("mo-vwbcks: clampZoomScale clamps to bounds and handles non-finite input", () => {
  assert.equal(clampZoomScale(0.2), LIGHTBOX_ZOOM_MIN);
  assert.equal(clampZoomScale(10), LIGHTBOX_ZOOM_MAX);
  assert.equal(clampZoomScale(2.5), 2.5);
  assert.equal(clampZoomScale(NaN), LIGHTBOX_ZOOM_MIN);
  assert.equal(clampZoomScale(Infinity), LIGHTBOX_ZOOM_MIN);
  assert.equal(clampZoomScale(-Infinity), LIGHTBOX_ZOOM_MIN);
  assert.equal(clampZoomScale(1.00001), LIGHTBOX_ZOOM_MIN);
  assert.equal(clampZoomScale(4.99999), LIGHTBOX_ZOOM_MAX);
});

test("mo-vwbcks: getPanBounds and clampPanOffset keep zoomed image within viewport", () => {
  assert.deepEqual(getPanBounds(1, 800, 600), { maxOffsetX: 0, maxOffsetY: 0 });
  assert.deepEqual(clampPanOffset(120, -90, 1, 800, 600), { offsetX: 0, offsetY: 0 });
  assert.deepEqual(getPanBounds(2, 800, 600), { maxOffsetX: 400, maxOffsetY: 300 });
  assert.deepEqual(clampPanOffset(999, -999, 2, 800, 600), { offsetX: 400, offsetY: -300 });
  assert.deepEqual(clampPanOffset(NaN, Infinity, 2, 800, 600), { offsetX: 0, offsetY: 0 });
});

test("mo-vwbcks: zoomAtPoint anchors focal point and resets offsets at fit scale", () => {
  const initial = createInitialZoomState();
  const zoomed = zoomAtPoint(initial, 2, {
    focalX: 100,
    focalY: -50,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.equal(zoomed.scale, 2);
  assert.equal(zoomed.offsetX, -100);
  assert.equal(zoomed.offsetY, 50);

  const clamped = zoomAtPoint(initial, 2, {
    focalX: 600,
    focalY: -500,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.equal(clamped.offsetX, -400);
  assert.equal(clamped.offsetY, 300);

  const reset = zoomAtPoint(zoomed, 1, {
    focalX: 100,
    focalY: -50,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.deepEqual(reset, { scale: 1, offsetX: 0, offsetY: 0 });
});

test("mo-vwbcks: stepZoomScale and wheelZoomScale respect direction, smoothness, and bounds", () => {
  assert.equal(stepZoomScale(1, 1), 1.5);
  assert.equal(stepZoomScale(1, -1), 1);
  assert.equal(stepZoomScale(4.8, 1), LIGHTBOX_ZOOM_MAX);
  assert.equal(stepZoomScale(2, 0), 2);
  assert.ok(wheelZoomScale(1, -100) > 1);
  assert.equal(wheelZoomScale(1, 100), 1);
  assert.ok(wheelZoomScale(2, 100) < 2);
  assert.equal(wheelZoomScale(2, 0), 2);
  assert.equal(wheelZoomScale(2, NaN), 2);

  // Micro trackpad pinch events zoom smoothly instead of jumping straight to max.
  let micro = 1;
  for (let i = 0; i < 12; i += 1) {
    micro = wheelZoomScale(micro, -4);
  }
  assert.ok(micro > 1.05 && micro < 1.35, `expected smooth micro zoom, got ${micro}`);

  // Huge delta spikes are clamped per event.
  assert.equal(wheelZoomScale(1, -10000), wheelZoomScale(1, -120));
  assert.equal(wheelZoomScale(3, 10000), wheelZoomScale(3, 120));
});

test("mo-vwbcks: toggleZoomAtPoint toggles between fit and zoomed scale", () => {
  const initial = createInitialZoomState();
  const zoomed = toggleZoomAtPoint(initial, {
    focalX: 40,
    focalY: -20,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.equal(zoomed.scale, LIGHTBOX_ZOOM_TOGGLE);
  assert.equal(zoomed.offsetX, -60);
  assert.equal(zoomed.offsetY, 30);

  const back = toggleZoomAtPoint(zoomed, {
    focalX: 40,
    focalY: -20,
    viewportWidth: 800,
    viewportHeight: 600,
  });
  assert.deepEqual(back, { scale: 1, offsetX: 0, offsetY: 0 });
});

test("mo-vwbcks: formatZoomPercent, touch geometry, double-tap, and transform string", () => {
  assert.equal(formatZoomPercent(1), "100%");
  assert.equal(formatZoomPercent(2.5), "250%");
  assert.equal(formatZoomPercent(NaN), "100%");

  assert.equal(getTouchDistance({ pageX: 0, pageY: 0 }, { pageX: 3, pageY: 4 }), 5);
  assert.deepEqual(getTouchMidpoint({ pageX: 10, pageY: 20 }, { pageX: 30, pageY: 40 }), { x: 20, y: 30 });

  assert.equal(isDoubleTap({ time: 1000, x: 50, y: 50 }, { time: 1200, x: 55, y: 52 }), true);
  assert.equal(isDoubleTap({ time: 1000, x: 50, y: 50 }, { time: 1500, x: 55, y: 52 }), false);
  assert.equal(isDoubleTap({ time: 1000, x: 50, y: 50 }, { time: 1100, x: 200, y: 52 }), false);
  assert.equal(isDoubleTap(null, { time: 1100, x: 50, y: 50 }), false);

  assert.equal(buildZoomTransformStyle({ scale: 1, offsetX: 10, offsetY: -5 }), "translate3d(0px, 0px, 0px) scale(1)");
  assert.equal(
    buildZoomTransformStyle({ scale: 2.5, offsetX: 12.345, offsetY: -8.5 }),
    "translate3d(12.35px, -8.50px, 0px) scale(2.5000)",
  );
});
