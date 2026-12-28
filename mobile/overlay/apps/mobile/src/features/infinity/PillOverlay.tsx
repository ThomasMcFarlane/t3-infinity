import { NavigationContext } from "@react-navigation/native";
import { useContext, useEffect, type ReactNode } from "react";
import { BackHandler, Platform, Pressable, View, useWindowDimensions } from "react-native";
import { useKeyboardState } from "react-native-keyboard-controller";
import Animated, {
  FadeIn,
  FadeOut,
  LinearTransition,
  ZoomIn,
  ZoomOut,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { FullWindowOverlay } from "react-native-screens";
import { OverlayPortal } from "../../components/ui/OverlayPortal";

export type Anchor = {
  windowWidth: number;
  windowHeight: number;
  bottom: number;
  barHeight: number;
  left: number;
  width: number;
};

export function PillOverlay({
  anchor,
  children,
  bar,
  tooltip,
  back,
  close,
}: {
  anchor: Anchor;
  children: ReactNode;
  bar: ReactNode;
  tooltip?: ReactNode;
  back: () => void;
  close: () => void;
}) {
  const navigation = useContext(NavigationContext);
  const { height, width } = useWindowDimensions();
  const keyboard = useKeyboardState((state) => (state.isVisible ? state.height : 0));
  const insets = useSafeAreaInsets();
  const bottom = Math.max(insets.bottom, keyboard, height - anchor.bottom);
  const left = Math.max(insets.left, anchor.left);
  const right = Math.max(insets.right, width - anchor.left - anchor.width);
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
      entering={FadeIn}
      exiting={FadeOut}
    >
      <Pressable
        className={children ? "absolute inset-0 bg-black/40" : "absolute inset-0"}
        accessibilityRole="button"
        accessibilityLabel={tooltip ? "Dismiss pause reason" : "Close alerts"}
        onPress={close}
      />
      <Animated.View
        layout={LinearTransition}
        className="absolute min-w-0 gap-1 px-2"
        style={{
          bottom,
          left,
          right,
          maxHeight: Math.min(height * 0.8, height - insets.top - bottom),
        }}
      >
        {children && (
          <Animated.View
            entering={ZoomIn}
            exiting={ZoomOut}
            className="min-h-0 min-w-0 shrink gap-2 overflow-hidden rounded-3xl border border-input-border bg-grouped-card px-3 py-3"
            style={{ transformOrigin: "bottom center" }}
          >
            {children}
          </Animated.View>
        )}
        {tooltip && children && (
          <Pressable
            className="absolute inset-0"
            accessibilityRole="button"
            accessibilityLabel="Dismiss pause reason"
            onPress={close}
          />
        )}
        {tooltip}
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
