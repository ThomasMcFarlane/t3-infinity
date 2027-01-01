// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

type SharedValueStub<T> = {
  value: T;
  get: () => T;
  set: (next: T) => void;
};

type TouchEventStub = {
  handlerTag: number;
  allTouches: Array<{ id: number; x: number; y: number }>;
  changedTouches: Array<{ id: number; x: number; y: number }>;
};

type ManualConfigStub = {
  shouldCancelWhenOutside?: boolean;
  onTouchesDown?: (e: TouchEventStub) => void;
  onTouchesMove?: (e: TouchEventStub) => void;
  onTouchesUp?: (e: TouchEventStub) => void;
  onTouchesCancel?: (e: TouchEventStub) => void;
};

type ManualGestureStub = {
  readonly kind: "manual";
  readonly config: ManualConfigStub;
};

const recorded = vi.hoisted(() => ({
  manuals: [] as ManualGestureStub[],
  detectors: [] as ManualGestureStub[],
  animatedStyles: [] as Array<() => Record<string, unknown>>,
  stateCommands: [] as Array<{ cmd: string; tag: number }>,
}));

function makeSharedValue<T>(initial: T): SharedValueStub<T> {
  const shared: SharedValueStub<T> = {
    value: initial,
    get: () => shared.value,
    set: (next: T) => {
      shared.value = next;
    },
  };
  return shared;
}

vi.mock("expo-image", () => ({
  Image: () => null,
}));

vi.mock("react-native", () => ({
  ActivityIndicator: () => null,
  Image: Object.assign(() => null, {
    getSize: (_uri: string, onSuccess: (w: number, h: number) => void) => {
      onSuccess(1200, 800);
    },
  }),
  Text: ({ children }: { children?: ReactNode }) => <span>{children}</span>,
  View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
}));

vi.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({
    gesture,
    children,
  }: {
    gesture: ManualGestureStub;
    children?: ReactNode;
  }) => {
    recorded.detectors.push(gesture);
    return children ?? null;
  },
  GestureStateManager: {
    activate: (tag: number) => {
      recorded.stateCommands.push({ cmd: "activate", tag });
    },
    deactivate: (tag: number) => {
      recorded.stateCommands.push({ cmd: "deactivate", tag });
    },
    fail: (tag: number) => {
      recorded.stateCommands.push({ cmd: "fail", tag });
    },
  },
  useManualGesture: (config: ManualConfigStub) => {
    const stub: ManualGestureStub = { kind: "manual", config };
    recorded.manuals.push(stub);
    return stub;
  },
}));

vi.mock("react-native-reanimated", () => ({
  default: {
    View: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  },
  ReduceMotion: { System: "system" },
  cancelAnimation: vi.fn(),
  runOnJS: <Args extends unknown[]>(fn: (...args: Args) => void) => fn,
  useSharedValue: <T,>(initial: T) => makeSharedValue(initial),
  useAnimatedStyle: (updater: () => Record<string, unknown>) => {
    recorded.animatedStyles.push(updater);
    return updater();
  },
  withTiming: <T,>(toValue: T) => toValue,
}));

import {
  LightboxGalleryPager,
  ZoomableLightboxImage,
  clampPanOffsetWorklet,
  clampZoomScaleWorklet,
  resolveGalleryPagerSwipeWorklet,
  toggleZoomAtPointWorklet,
  zoomAtPointWorklet,
} from "./ZoomableLightboxImage";

afterEach(() => {
  recorded.manuals.length = 0;
  recorded.detectors.length = 0;
  recorded.animatedStyles.length = 0;
  recorded.stateCommands.length = 0;
  vi.restoreAllMocks();
  document.body.innerHTML = "";
});

describe("ZoomableLightboxImage worklet math", () => {
  it("clamps zoom scale and pan offsets cleanly", () => {
    expect(clampZoomScaleWorklet(0.5)).toBe(1);
    expect(clampZoomScaleWorklet(1.00001)).toBe(1);
    expect(clampZoomScaleWorklet(2.5)).toBe(2.5);
    expect(clampZoomScaleWorklet(9)).toBe(5);
    expect(clampPanOffsetWorklet(100, 100, 1, 400, 600)).toEqual({ offsetX: 0, offsetY: 0 });
    expect(clampPanOffsetWorklet(500, -900, 2, 400, 600)).toEqual({ offsetX: 200, offsetY: -300 });
  });

  it("anchors focal-point zoom and double-tap toggle cleanly", () => {
    const zoomed = zoomAtPointWorklet(1, 0, 0, 2, 50, -40, 400, 600);
    expect(zoomed).toEqual({ scale: 2, offsetX: -50, offsetY: 40 });
    const toggledIn = toggleZoomAtPointWorklet(1, 0, 0, 40, 20, 400, 600);
    expect(toggledIn.scale).toBe(2.5);
    expect(toggledIn.offsetX).toBeCloseTo(-60, 5);
    expect(toggledIn.offsetY).toBeCloseTo(-30, 5);
    const toggledOut = toggleZoomAtPointWorklet(2.5, -60, -30, 40, 20, 400, 600);
    expect(toggledOut).toEqual({ scale: 1, offsetX: 0, offsetY: 0 });
  });

  it("never flips gallery page on cancelled swipe when second finger lands", () => {
    expect(resolveGalleryPagerSwipeWorklet(1, 3, 390, -240, -900, true)).toBe(1);
    expect(resolveGalleryPagerSwipeWorklet(1, 3, 390, -140, -100, false)).toBe(2);
    expect(resolveGalleryPagerSwipeWorklet(1, 3, 390, 140, 100, false)).toBe(0);
    expect(resolveGalleryPagerSwipeWorklet(0, 3, 390, 200, 800, false)).toBe(0);
  });
});

describe("ZoomableLightboxImage single-detector multi-touch gestures", () => {
  it("handles simultaneous pinch, 2->1 pan handoff, clamped pan, and double-tap with zero React re-renders", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let now = 1000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    const container = document.createElement("div");
    const root = createRoot(container);
    const zoomedShared = makeSharedValue(false);

    await act(async () => {
      root.render(
        <ZoomableLightboxImage
          uri="file:///cache/sample.png"
          accessibilityLabel="Sample"
          width={400}
          height={600}
          contentPaddingHorizontal={12}
          active
          zoomedShared={zoomedShared as never}
        />,
      );
    });

    const initialManualCount = recorded.manuals.length;
    const manual = recorded.manuals.at(-1)!;
    const styleUpdater = recorded.animatedStyles.at(-1)!;
    expect(manual.config.shouldCancelWhenOutside).toBe(false);

    // 1. Simultaneous 2-finger pinch immediately scales from 1x -> 2x on frame 1 (no slop deadzone).
    const f1 = { id: 1, x: 150, y: 300 };
    const f2 = { id: 2, x: 250, y: 300 };
    manual.config.onTouchesDown?.({ handlerTag: 7, allTouches: [f1, f2], changedTouches: [f1, f2] });
    expect(zoomedShared.value).toBe(true);
    expect(recorded.stateCommands).toContainEqual({ cmd: "activate", tag: 7 });

    now += 16;
    manual.config.onTouchesMove?.({
      handlerTag: 7,
      allTouches: [
        { id: 1, x: 100, y: 300 },
        { id: 2, x: 300, y: 300 },
      ],
      changedTouches: [
        { id: 1, x: 100, y: 300 },
        { id: 2, x: 300, y: 300 },
      ],
    });
    expect(styleUpdater()).toEqual({
      transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 2 }],
    });
    expect(recorded.manuals.length).toBe(initialManualCount);

    // 2. Lift finger 2 (RNGH Android keeps lifted touch inside allTouches!).
    now += 16;
    manual.config.onTouchesUp?.({
      handlerTag: 7,
      allTouches: [
        { id: 1, x: 100, y: 300 },
        { id: 2, x: 300, y: 300 },
      ],
      changedTouches: [{ id: 2, x: 300, y: 300 }],
    });
    // Remaining finger 1 pans smoothly with zero jump and clamps to 2x bounds (+/-200, +/-300).
    now += 16;
    manual.config.onTouchesMove?.({
      handlerTag: 7,
      allTouches: [{ id: 1, x: 180, y: 210 }],
      changedTouches: [{ id: 1, x: 180, y: 210 }],
    });
    expect(styleUpdater()).toEqual({
      transform: [{ translateX: 80 }, { translateY: -90 }, { scale: 2 }],
    });
    now += 16;
    manual.config.onTouchesMove?.({
      handlerTag: 7,
      allTouches: [{ id: 1, x: 9999, y: -9999 }],
      changedTouches: [{ id: 1, x: 9999, y: -9999 }],
    });
    expect(styleUpdater()).toEqual({
      transform: [{ translateX: 200 }, { translateY: -300 }, { scale: 2 }],
    });

    // Lift last finger -> deactivates cleanly.
    now += 16;
    manual.config.onTouchesUp?.({
      handlerTag: 7,
      allTouches: [{ id: 1, x: 9999, y: -9999 }],
      changedTouches: [{ id: 1, x: 9999, y: -9999 }],
    });
    expect(recorded.stateCommands).toContainEqual({ cmd: "deactivate", tag: 7 });
    expect(zoomedShared.value).toBe(true);

    // 3. Double-tap resets cleanly back to 1x.
    now += 100;
    manual.config.onTouchesDown?.({
      handlerTag: 7,
      allTouches: [{ id: 3, x: 200, y: 300 }],
      changedTouches: [{ id: 3, x: 200, y: 300 }],
    });
    now += 40;
    manual.config.onTouchesUp?.({
      handlerTag: 7,
      allTouches: [{ id: 3, x: 200, y: 300 }],
      changedTouches: [{ id: 3, x: 200, y: 300 }],
    });
    now += 120;
    manual.config.onTouchesDown?.({
      handlerTag: 7,
      allTouches: [{ id: 4, x: 204, y: 298 }],
      changedTouches: [{ id: 4, x: 204, y: 298 }],
    });
    now += 40;
    manual.config.onTouchesUp?.({
      handlerTag: 7,
      allTouches: [{ id: 4, x: 204, y: 298 }],
      changedTouches: [{ id: 4, x: 204, y: 298 }],
    });
    expect(styleUpdater()).toEqual({
      transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }],
    });
    expect(zoomedShared.value).toBe(false);
    expect(recorded.manuals.length).toBe(initialManualCount);

    await act(async () => root.unmount());
  });

  it("mounts ONE GestureDetector in LightboxGalleryPager, converts staggered swipe-then-second-finger directly to pinch, and swipes cleanly with 1 finger", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    let now = 5000;
    vi.spyOn(Date, "now").mockImplementation(() => now);

    const container = document.createElement("div");
    const root = createRoot(container);
    const zoomedShared = makeSharedValue(false);
    const onIndexChange = vi.fn();

    await act(async () => {
      root.render(
        <LightboxGalleryPager
          count={3}
          activeIndex={1}
          width={390}
          height={600}
          enabled
          zoomedShared={zoomedShared as never}
          onIndexChange={onIndexChange}
          renderSlide={(idx, isActive) => (
            <ZoomableLightboxImage
              uri={`file:///cache/img-${idx}.png`}
              accessibilityLabel={`Img ${idx}`}
              width={390}
              height={600}
              contentPaddingHorizontal={12}
              active={isActive}
              zoomedShared={isActive ? (zoomedShared as never) : undefined}
            />
          )}
        />,
      );
    });

    // Zero nested detectors: only the outer LightboxGalleryPager mounts GestureDetector.
    expect(recorded.detectors.length).toBe(1);
    const pagerGesture = recorded.detectors[0]!;
    const trackStyleUpdater = recorded.animatedStyles[0]!;
    // Active slide is index 1 (slides rendered are 0, 1, 2 -> animatedStyles[1], [2], [3]).
    const activeSlideStyleUpdater = recorded.animatedStyles[2]!;

    // 1. Staggered pinch: finger 1 lands and drags 50px left (starts gallery swipe),
    //    then finger 2 lands 80ms later -> swipe cancels, track snaps back, pinch begins!
    pagerGesture.config.onTouchesDown?.({
      handlerTag: 9,
      allTouches: [{ id: 1, x: 240, y: 300 }],
      changedTouches: [{ id: 1, x: 240, y: 300 }],
    });
    now += 40;
    pagerGesture.config.onTouchesMove?.({
      handlerTag: 9,
      allTouches: [{ id: 1, x: 190, y: 300 }],
      changedTouches: [{ id: 1, x: 190, y: 300 }],
    });
    now += 40;
    pagerGesture.config.onTouchesDown?.({
      handlerTag: 9,
      allTouches: [
        { id: 1, x: 190, y: 300 },
        { id: 2, x: 290, y: 300 },
      ],
      changedTouches: [{ id: 2, x: 290, y: 300 }],
    });
    expect(trackStyleUpdater()).toEqual({ transform: [{ translateX: "-100%" }] });
    expect(zoomedShared.value).toBe(true);

    // Spread fingers from 100px -> 160px => scale = 1.6 immediately!
    now += 16;
    pagerGesture.config.onTouchesMove?.({
      handlerTag: 9,
      allTouches: [
        { id: 1, x: 160, y: 300 },
        { id: 2, x: 320, y: 300 },
      ],
      changedTouches: [
        { id: 1, x: 160, y: 300 },
        { id: 2, x: 320, y: 300 },
      ],
    });
    const activeTransform = activeSlideStyleUpdater().transform as Array<Record<string, number>>;
    expect(activeTransform[2]?.scale).toBeCloseTo(1.6, 5);
    expect(onIndexChange).not.toHaveBeenCalled();

    // Pinch back to 1x and lift both fingers.
    now += 16;
    pagerGesture.config.onTouchesMove?.({
      handlerTag: 9,
      allTouches: [
        { id: 1, x: 190, y: 300 },
        { id: 2, x: 290, y: 300 },
      ],
      changedTouches: [
        { id: 1, x: 190, y: 300 },
        { id: 2, x: 290, y: 300 },
      ],
    });
    now += 16;
    pagerGesture.config.onTouchesUp?.({
      handlerTag: 9,
      allTouches: [
        { id: 1, x: 190, y: 300 },
        { id: 2, x: 290, y: 300 },
      ],
      changedTouches: [
        { id: 1, x: 190, y: 300 },
        { id: 2, x: 290, y: 300 },
      ],
    });
    expect(zoomedShared.value).toBe(false);
    expect(onIndexChange).not.toHaveBeenCalled();

    // 2. Clean 1-finger horizontal swipe at 1x switches from slide 1 -> slide 2.
    now += 100;
    pagerGesture.config.onTouchesDown?.({
      handlerTag: 9,
      allTouches: [{ id: 5, x: 300, y: 300 }],
      changedTouches: [{ id: 5, x: 300, y: 300 }],
    });
    now += 20;
    pagerGesture.config.onTouchesMove?.({
      handlerTag: 9,
      allTouches: [{ id: 5, x: 280, y: 300 }],
      changedTouches: [{ id: 5, x: 280, y: 300 }],
    });
    now += 30;
    pagerGesture.config.onTouchesMove?.({
      handlerTag: 9,
      allTouches: [{ id: 5, x: 140, y: 300 }],
      changedTouches: [{ id: 5, x: 140, y: 300 }],
    });
    now += 20;
    pagerGesture.config.onTouchesUp?.({
      handlerTag: 9,
      allTouches: [{ id: 5, x: 140, y: 300 }],
      changedTouches: [{ id: 5, x: 140, y: 300 }],
    });
    expect(onIndexChange).toHaveBeenCalledWith(2);

    await act(async () => root.unmount());
  });
});
