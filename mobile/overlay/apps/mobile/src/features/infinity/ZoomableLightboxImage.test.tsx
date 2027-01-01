// @vitest-environment jsdom
import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

type SharedValueStub<T> = {
  value: T;
  get: () => T;
  set: (next: T) => void;
};

type GestureStub = {
  readonly kind: string;
  readonly config: Record<string, unknown>;
};

const recorded = vi.hoisted(() => ({
  pinches: [] as GestureStub[],
  pans: [] as GestureStub[],
  taps: [] as GestureStub[],
  simultaneous: [] as GestureStub[][],
  animatedStyles: [] as Array<() => Record<string, unknown>>,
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
  GestureDetector: ({ children }: { children?: ReactNode }) => children ?? null,
  usePinchGesture: (config: Record<string, unknown>) => {
    const stub: GestureStub = { kind: "pinch", config };
    recorded.pinches.push(stub);
    return stub;
  },
  usePanGesture: (config: Record<string, unknown>) => {
    const stub: GestureStub = { kind: "pan", config };
    recorded.pans.push(stub);
    return stub;
  },
  useTapGesture: (config: Record<string, unknown>) => {
    const stub: GestureStub = { kind: "tap", config };
    recorded.taps.push(stub);
    return stub;
  },
  useSimultaneousGestures: (...gestures: GestureStub[]) => {
    recorded.simultaneous.push(gestures);
    return { kind: "simultaneous", gestures };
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
  useDerivedValue: <T,>(updater: () => T) => ({
    get value() {
      return updater();
    },
    get() {
      return updater();
    },
    set() {},
  }),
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
  recorded.pinches.length = 0;
  recorded.pans.length = 0;
  recorded.taps.length = 0;
  recorded.simultaneous.length = 0;
  recorded.animatedStyles.length = 0;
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

describe("ZoomableLightboxImage UI-thread gestures", () => {
  it("scales on pinch, pans on 1-finger drag when zoomed, and toggles on double-tap with zero React re-renders", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
          active
          zoomedShared={zoomedShared as never}
        />,
      );
    });

    const initialRenderCount = recorded.pinches.length;
    const pinch = recorded.pinches.at(-1)!;
    const pan = recorded.pans.at(-1)!;
    const doubleTap = recorded.taps.at(-1)!;
    const styleUpdater = recorded.animatedStyles.at(-1)!;

    // Pan starts disabled via SharedValue, and uses maxPointers: 1.
    expect((pan.config.enabled as SharedValueStub<boolean>).value).toBe(false);
    expect(pan.config.minPointers).toBe(1);
    expect(pan.config.maxPointers).toBe(1);
    expect(doubleTap.config.numberOfTaps).toBe(2);

    // 1. Pinch zoom in from 1x -> 2.4x without triggering a React re-render.
    const onPinchActivate = pinch.config.onActivate as (e: Record<string, number>) => void;
    const onPinchUpdate = pinch.config.onUpdate as (e: Record<string, number>) => void;
    const onPinchFinalize = pinch.config.onFinalize as () => void;

    onPinchActivate({ scale: 1, focalX: 200, focalY: 300, numberOfPointers: 2 });
    expect(zoomedShared.value).toBe(true);
    // Pan stays disabled mid-pinch so no mid-gesture handler churn occurs.
    expect((pan.config.enabled as SharedValueStub<boolean>).value).toBe(false);

    onPinchUpdate({ scale: 2.4, focalX: 200, focalY: 300, numberOfPointers: 2 });
    expect(styleUpdater()).toEqual({
      transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 2.4 }],
    });
    // Zero React re-renders during active pinch!
    expect(recorded.pinches.length).toBe(initialRenderCount);

    onPinchFinalize();
    expect(zoomedShared.value).toBe(true);
    expect((pan.config.enabled as SharedValueStub<boolean>).value).toBe(true);

    // 2. One-finger pan while zoomed moves smoothly and clamps to image bounds.
    const onPanActivate = pan.config.onActivate as () => void;
    const onPanUpdate = pan.config.onUpdate as (e: Record<string, number>) => void;
    onPanActivate();
    onPanUpdate({ translationX: 90, translationY: -120 });
    expect(styleUpdater()).toEqual({
      transform: [{ translateX: 90 }, { translateY: -120 }, { scale: 2.4 }],
    });
    onPanUpdate({ translationX: 9999, translationY: -9999 });
    // Max offset at scale 2.4 on 400x600: ((2.4 - 1) * 400)/2 = 280, ((2.4 - 1) * 600)/2 = 420.
    const clampedTransform = (styleUpdater().transform as Array<Record<string, number>>);
    expect(clampedTransform[0]?.translateX).toBeCloseTo(280, 5);
    expect(clampedTransform[1]?.translateY).toBeCloseTo(-420, 5);

    // 3. Double-tap resets back to 1x and re-enables gallery pager.
    const onDoubleTap = doubleTap.config.onDeactivate as (e: Record<string, unknown>) => void;
    onDoubleTap({ canceled: false, x: 200, y: 300 });
    expect(styleUpdater()).toEqual({
      transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 1 }],
    });
    expect(zoomedShared.value).toBe(false);
    expect((pan.config.enabled as SharedValueStub<boolean>).value).toBe(false);

    // Still zero React re-renders across the entire pinch -> pan -> double-tap lifecycle!
    expect(recorded.pinches.length).toBe(initialRenderCount);

    await act(async () => root.unmount());
  });

  it("wires pinch simultaneousWith LightboxGalleryPager and ignores cancelled pager drags", async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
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
              width={366}
              height={600}
              active={isActive}
              zoomedShared={isActive ? (zoomedShared as never) : undefined}
            />
          )}
        />,
      );
    });

    // First pan registered is the outer LightboxGalleryPager pan handler.
    const pagerPan = recorded.pans[0]!;
    expect(pagerPan.config.minPointers).toBe(1);
    expect(pagerPan.config.maxPointers).toBe(1);
    expect(pagerPan.config.activeOffsetX).toEqual([-12, 12]);
    expect(pagerPan.config.failOffsetY).toEqual([-20, 20]);

    // Every child pinch handler declares simultaneousWith: pagerPan so staggered
    // 2-finger pinch is never cancelled when pagerPan activates on finger 1.
    expect(recorded.pinches.length).toBeGreaterThan(0);
    for (const pinch of recorded.pinches) {
      expect(pinch.config.simultaneousWith).toBe(pagerPan);
    }

    // Cancelled pager swipe (second finger landed) must not switch slides.
    const onPagerDeactivate = pagerPan.config.onDeactivate as (e: Record<string, unknown>) => void;
    onPagerDeactivate({ canceled: true, translationX: -220, velocityX: -900 });
    expect(onIndexChange).not.toHaveBeenCalled();

    // Uncancelled 1-finger swipe switches to slide 2.
    onPagerDeactivate({ canceled: false, translationX: -160, velocityX: -300 });
    expect(onIndexChange).toHaveBeenCalledWith(2);

    // When zoomedShared flips true, pagerEnabled derives false without re-rendering.
    zoomedShared.set(true);
    expect((pagerPan.config.enabled as SharedValueStub<boolean>).value).toBe(false);

    await act(async () => root.unmount());
  });
});
