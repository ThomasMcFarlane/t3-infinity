import { NavigationContext } from "@react-navigation/native";
import { useContext, useEffect, useState, type ReactNode } from "react";
import {
  AccessibilityInfo,
  AppState,
  BackHandler,
  Keyboard,
  Platform,
  Pressable,
  View,
  useWindowDimensions,
} from "react-native";
import { KeyboardEvents, useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  Easing,
  FadeIn,
  FadeOut,
  LinearTransition,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import { OverlayPortal } from "../../components/ui/OverlayPortal";
import { PILL_STAGE_DURATION_MS } from "./attention";
import {
  INITIAL_KEYBOARD_OFFSET,
  computePillOverlayBottom,
  computePillOverlayMaxHeight,
  reduceKeyboardOffset,
  type KeyboardOffsetState,
} from "./keyboardOffset";

export type Anchor = {
  windowWidth: number;
  windowHeight: number;
  bottom: number;
  barHeight: number;
  left: number;
  width: number;
};

let cachedReduceMotion: boolean | null = null;
const reduceMotionListeners = new Set<(enabled: boolean) => void>();
let reduceMotionSubscribed = false;

function ensureReduceMotionSubscription() {
  if (reduceMotionSubscribed) return;
  reduceMotionSubscribed = true;
  AccessibilityInfo.isReduceMotionEnabled()
    .then((enabled) => {
      cachedReduceMotion = Boolean(enabled);
      for (const listener of reduceMotionListeners) listener(cachedReduceMotion);
    })
    .catch(() => {
      if (cachedReduceMotion === null) {
        cachedReduceMotion = false;
        for (const listener of reduceMotionListeners) listener(false);
      }
    });
  AccessibilityInfo.addEventListener("reduceMotionChanged", (enabled) => {
    cachedReduceMotion = Boolean(enabled);
    for (const listener of reduceMotionListeners) listener(cachedReduceMotion);
  });
}

export function useReduceMotion(): boolean | null {
  const [enabled, setEnabled] = useState<boolean | null>(() => cachedReduceMotion);
  useEffect(() => {
    ensureReduceMotionSubscription();
    if (cachedReduceMotion !== null) {
      setEnabled(cachedReduceMotion);
    }
    reduceMotionListeners.add(setEnabled);
    return () => {
      reduceMotionListeners.delete(setEnabled);
    };
  }, []);
  return enabled;
}

export function PillOverlay({
  anchor,
  children,
  bar,
  tooltip,
  closingStage,
  headerHeight,
  back,
  close,
}: {
  anchor: Anchor;
  children: ReactNode;
  bar: ReactNode;
  tooltip?: ReactNode;
  closingStage?: "closing-y" | "closing-x" | null;
  headerHeight?: number;
  back: () => void;
  close: () => void;
}) {
  const navigation = useContext(NavigationContext);
  const { height, width, fontScale } = useWindowDimensions();
  const controllerKeyboardVisible = useKeyboardState((state) => state.isVisible);
  const controllerKeyboardHeight = useKeyboardState((state) => (state.isVisible ? state.height : 0));
  const [keyboardOffset, setKeyboardOffset] = useState<KeyboardOffsetState>(() =>
    reduceKeyboardOffset(INITIAL_KEYBOARD_OFFSET, {
      type: "sync",
      isVisible: controllerKeyboardVisible,
      height: controllerKeyboardHeight,
    }),
  );

  useEffect(() => {
    setKeyboardOffset((prev) =>
      reduceKeyboardOffset(prev, {
        type: "sync",
        isVisible: controllerKeyboardVisible,
        height: controllerKeyboardHeight,
      }),
    );
  }, [controllerKeyboardVisible, controllerKeyboardHeight]);

  useEffect(() => {
    const showListener = (event: { height?: number }) => {
      const nextHeight = event?.height ?? 0;
      setKeyboardOffset((prev) => reduceKeyboardOffset(prev, { type: "show", height: nextHeight }));
    };
    const hideListener = () => {
      setKeyboardOffset((prev) => reduceKeyboardOffset(prev, { type: "hide" }));
    };
    const willShowSub = KeyboardEvents.addListener("keyboardWillShow", showListener);
    const didShowSub = KeyboardEvents.addListener("keyboardDidShow", showListener);
    const willHideSub = Keyboard.addListener("keyboardWillHide", hideListener);
    const didHideSub = Keyboard.addListener("keyboardDidHide", hideListener);
    return () => {
      willShowSub.remove();
      didShowSub.remove();
      willHideSub.remove();
      didHideSub.remove();
    };
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active" && typeof Keyboard.isVisible === "function" && !Keyboard.isVisible()) {
        setKeyboardOffset((prev) => reduceKeyboardOffset(prev, { type: "reset" }));
      }
    });
    return () => subscription.remove();
  }, []);

  const insets = useSafeAreaInsets();
  const keyboard = keyboardOffset.visible ? keyboardOffset.height : 0;
  const bottom = computePillOverlayBottom({
    windowHeight: height,
    safeAreaBottom: insets.bottom,
    anchorBottom: anchor.bottom,
    keyboardHeight: keyboard,
  });
  const maxHeight = computePillOverlayMaxHeight({
    windowHeight: height,
    safeAreaTop: insets.top,
    headerHeight,
    fontScale,
    bottom,
  });
  const left = Math.max(insets.left, anchor.left);
  const right = Math.max(insets.right, width - anchor.left - anchor.width);
  const hasPanel = Boolean(children);
  const reduceMotionPref = useReduceMotion();
  // Treat unknown preference (null) as reduced motion so we never animate
  // before AccessibilityInfo.isReduceMotionEnabled() resolves (mo-3k8x96).
  const reduceMotion = reduceMotionPref !== false;
  const panelScaleX = useSharedValue(hasPanel ? (reduceMotion ? 1 : 0.45) : 1);
  const panelScaleY = useSharedValue(hasPanel ? (reduceMotion ? 1 : 0.01) : 1);
  const panelOpacity = useSharedValue(hasPanel ? (reduceMotion ? 1 : 0) : 1);

  useEffect(() => {
    if (!hasPanel) return;
    if (reduceMotion) {
      panelScaleX.set(closingStage ? 0.45 : 1);
      panelScaleY.set(closingStage ? 0.01 : 1);
      panelOpacity.set(closingStage ? 0 : 1);
      return;
    }
    const openEasing = Easing.bezier(0.22, 1, 0.36, 1);
    const closeEasing = Easing.bezier(0.4, 0, 1, 1);
    if (closingStage === "closing-y") {
      // Stage 1 (close): collapse downward to the bar while staying wide
      panelScaleY.set(withTiming(0.01, { duration: PILL_STAGE_DURATION_MS, easing: closeEasing }));
      panelOpacity.set(withTiming(0, { duration: PILL_STAGE_DURATION_MS, easing: closeEasing }));
      return;
    }
    if (closingStage === "closing-x") {
      // Stage 2 (close): collapse horizontally back into the centre
      panelScaleX.set(withTiming(0.45, { duration: PILL_STAGE_DURATION_MS, easing: closeEasing }));
      return;
    }
    // Stage 1 (open): expand sideways outward from centre
    panelScaleX.set(0.45);
    panelScaleY.set(0.01);
    panelOpacity.set(0);
    panelScaleX.set(withTiming(1, { duration: PILL_STAGE_DURATION_MS, easing: openEasing }));
    // Stage 2 (open): expand upward once horizontal expansion completes
    panelScaleY.set(
      withDelay(
        PILL_STAGE_DURATION_MS,
        withTiming(1, { duration: PILL_STAGE_DURATION_MS, easing: openEasing }),
      ),
    );
    panelOpacity.set(
      withDelay(
        PILL_STAGE_DURATION_MS,
        withTiming(1, { duration: PILL_STAGE_DURATION_MS, easing: openEasing }),
      ),
    );
  }, [hasPanel, closingStage, reduceMotion, panelOpacity, panelScaleX, panelScaleY]);

  const panelAnimatedStyle = useAnimatedStyle(() => ({
    opacity: panelOpacity.value,
    transform: [{ scaleX: panelScaleX.value }, { scaleY: panelScaleY.value }],
  }));

  useEffect(() => {
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      back();
      return true;
    });
    return () => subscription.remove();
  }, [back]);

  const content = (
    <Animated.View
      className="absolute inset-0"
      accessibilityViewIsModal
      onAccessibilityEscape={back}
      entering={reduceMotion ? undefined : FadeIn.duration(PILL_STAGE_DURATION_MS)}
      exiting={reduceMotion ? undefined : FadeOut.duration(PILL_STAGE_DURATION_MS)}
    >
      <Pressable
        className={children ? "absolute inset-0 bg-black/40" : "absolute inset-0"}
        accessibilityRole="button"
        accessibilityLabel={tooltip ? "Dismiss pause reason" : "Close alerts"}
        onPress={close}
      />
      <Animated.View
        pointerEvents="box-none"
        layout={
          Platform.OS === "android" || reduceMotion
            ? undefined
            : LinearTransition.duration(PILL_STAGE_DURATION_MS)
        }
        className={hasPanel ? "absolute min-w-0 gap-0 px-2" : "absolute min-w-0 gap-1 px-2"}
        style={{
          bottom,
          left,
          right,
          maxHeight,
          rowGap: hasPanel ? 0 : 4,
          gap: hasPanel ? 0 : 4,
        }}
      >
        {children && (
          <View pointerEvents="box-none" className="min-h-0 min-w-0 shrink" style={{ marginBottom: 0, zIndex: 0 }}>
            <Animated.View
              pointerEvents="auto"
              className="min-h-0 min-w-0 shrink gap-2 overflow-hidden rounded-t-2xl rounded-b-none border border-b-0 border-input-border bg-grouped-card px-3 pt-3 pb-0"
              style={[
                {
                  transformOrigin: "bottom center",
                  paddingBottom: 0,
                  marginBottom: 0,
                  borderBottomWidth: 0,
                  borderBottomLeftRadius: 0,
                  borderBottomRightRadius: 0,
                },
                panelAnimatedStyle,
              ]}
            >
              {children}
            </Animated.View>
            {tooltip && (
              <>
                <Pressable
                  className="absolute inset-0"
                  accessibilityRole="button"
                  accessibilityLabel="Dismiss pause reason"
                  onPress={close}
                />
                <View
                  pointerEvents="box-none"
                  className="absolute inset-x-2 bottom-2 z-10"
                >
                  {tooltip}
                </View>
              </>
            )}
          </View>
        )}
        {!children && tooltip}
        {bar}
      </Animated.View>
    </Animated.View>
  );
  if (Platform.OS === "ios") {
    return (
      <FullWindowOverlay unstable_accessibilityContainerViewIsModal>{content}</FullWindowOverlay>
    );
  }
  return (
    <OverlayPortal>
      <NavigationContext.Provider value={navigation}>{content}</NavigationContext.Provider>
    </OverlayPortal>
  );
}
