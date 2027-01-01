import { memo, useEffect, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import Animated, {
  Easing,
  cancelAnimation,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withTiming,
} from "react-native-reanimated";
import { Circle, Path, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { ProviderIcon } from "../../components/ProviderIcon";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { elapsed, type Tab } from "./attention";
import { getPillCopy } from "./pillI18n";
import { useReduceMotion } from "./PillOverlay";

export const titles = {
  own: "Running",
  waiting: "Waiting",
  ready_for_test: "Ready for test",
  input: "Questions",
  approval: "Approvals",
  adr: "ADRs",
};
const segments = ["waiting", "ready_for_test", "adr", "input", "approval"] as const;

/**
 * Dedicated Ready-for-Test / sign-off icon (Beaker / Erlenmeyer Flask).
 * Distinct from Prompts (question circle), Approvals (shield exclamation),
 * and ADRs (decision scroll & seal). Green accent with no green segment fill.
 */
export function ReadyForTestIcon({ size = 13, color }: { size?: number; color?: string }) {
  const dark = useControlTheme().colorScheme === "dark";
  const stroke = color ?? (dark ? "#4ade80" : "#15803d");
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={stroke}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessibilityElementsHidden
      importantForAccessibility="no"
    >
      <Path d="M9 3h6M10 3v5.5L4.5 19a2 2 0 0 0 1.8 2.9h11.4a2 2 0 0 0 1.8-2.9L14 8.5V3" />
      <Path d="M7.5 15h9" />
    </Svg>
  );
}

/**
 * Dedicated ADR icon — Option B: Decision Scroll & Seal (purple/violet accent).
 * Distinct from Ready for Test (beaker), Prompts (question circle), and Approvals (shield).
 */
export function AdrIcon({ size = 13, color }: { size?: number; color?: string }) {
  const dark = useControlTheme().colorScheme === "dark";
  const stroke = color ?? (dark ? "#a78bfa" : "#7c3aed");
  return (
    <Svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke={stroke}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      accessibilityElementsHidden
      importantForAccessibility="no"
    >
      <Path d="M15 11V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5" />
      <Path d="M8 9h4" />
      <Path d="M8 13h2.5" />
      <Circle cx={17} cy={17} r={3.5} />
      <Path d="M15.6 17l1 1 2-2" />
    </Svg>
  );
}

export function SymbolIcon({ tab }: { tab: (typeof segments)[number] }) {
  const dark = useControlTheme().colorScheme === "dark";
  if (tab === "ready_for_test") {
    return <ReadyForTestIcon size={13} />;
  }
  if (tab === "adr") {
    return <AdrIcon size={13} />;
  }
  const color =
    tab === "waiting"
      ? dark
        ? "#a1a1aa"
        : "#737373"
      : tab === "input"
        ? dark
          ? "#7ba7ff"
          : "#2563eb"
        : dark
          ? "#fbbf24"
          : "#a16207";
  return (
    <Svg
      width={13}
      height={13}
      viewBox="0 0 24 24"
      fill="none"
      stroke={color}
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {tab === "waiting" ? (
        <>
          <Circle cx={12} cy={12} r={8} />
          <Path d="M12 8v4l2.5 2" />
        </>
      ) : tab === "input" ? (
        <>
          <Circle cx={12} cy={12} r={9} />
          <Path d="M9.5 9.2a2.5 2.5 0 0 1 4.8.8c0 1.6-2.3 2-2.3 3.2" />
          <Circle cx={12} cy={17} r={0.6} fill={color} />
        </>
      ) : (
        <>
          <Path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
          <Path d="M12 8.5v4" />
          <Circle cx={12} cy={15.5} r={0.6} fill={color} />
        </>
      )}
    </Svg>
  );
}

function Timer({ start }: { start: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  return <Text className="text-xs text-foreground-muted">{elapsed(start, now)}</Text>;
}

type ActivityProps = {
  running?: boolean;
  provider?: string;
  activity?: string | null;
  startedAt?: string | null;
};

const RING_STROKE_WIDTH = 1.5;
const RING_SPIN_DURATION_MS = 1400;

function ActiveAgentRing({
  size,
  running,
  reduceMotion,
  children,
}: {
  size: number;
  running?: boolean;
  reduceMotion: boolean;
  children: ReactNode;
}) {
  const dark = useControlTheme().colorScheme === "dark";
  const green = dark ? "#39c678" : "#168042";
  const trackColor = running
    ? (dark ? "rgba(57, 198, 120, 0.36)" : "rgba(22, 128, 66, 0.36)")
    : (dark ? "rgba(255, 255, 255, 0.22)" : "rgba(0, 0, 0, 0.20)");
  const center = size / 2;
  const radius = center - RING_STROKE_WIDTH / 2 - 0.25;
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * 0.25;
  const gapLength = Math.max(1, circumference - arcLength);
  const spin = useSharedValue(0);

  useEffect(() => {
    if (!running || reduceMotion) {
      cancelAnimation(spin);
      spin.set(0);
      return;
    }
    spin.set(0);
    spin.set(
      withRepeat(
        withTiming(360, {
          duration: RING_SPIN_DURATION_MS,
          easing: Easing.linear,
        }),
        -1,
        false,
      ),
    );
    return () => {
      cancelAnimation(spin);
    };
  }, [running, reduceMotion, spin]);

  const arcStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${spin.value}deg` }],
  }));

  return (
    <View
      testID="pill-active-agent-ring"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        position: "relative",
        flexShrink: 0,
        alignItems: "center",
        justifyContent: "center",
        overflow: "visible",
      }}
    >
      <Svg
        width={size}
        height={size}
        viewBox={`0 0 ${size} ${size}`}
        style={StyleSheet.absoluteFill}
        pointerEvents="none"
      >
        <Circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={trackColor}
          strokeWidth={RING_STROKE_WIDTH}
        />
      </Svg>
      {running && (
        <Animated.View
          testID="pill-active-agent-ring-arc"
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            {
              width: size,
              height: size,
              alignItems: "center",
              justifyContent: "center",
            },
            arcStyle,
          ]}
        >
          <Svg
            width={size}
            height={size}
            viewBox={`0 0 ${size} ${size}`}
            pointerEvents="none"
          >
            <Circle
              cx={center}
              cy={center}
              r={radius}
              fill="none"
              stroke={green}
              strokeWidth={RING_STROKE_WIDTH}
              strokeLinecap="round"
              strokeDasharray={`${arcLength.toFixed(2)} ${gapLength.toFixed(2)}`}
            />
          </Svg>
        </Animated.View>
      )}
      <View
        testID="pill-active-agent-ring-mark"
        style={{
          position: "relative",
          zIndex: 1,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        {children}
      </View>
    </View>
  );
}

function ActivityLabel({ compact, running, provider, activity, startedAt }: ActivityProps & { compact: boolean }) {
  const reduceMotion = useReduceMotion() === true;
  if (running && compact) {
    return (
      <>
        <ActiveAgentRing size={22} running reduceMotion={reduceMotion}>
          <ProviderIcon provider={provider} size={12} />
        </ActiveAgentRing>
        <Text numberOfLines={1} className="min-w-0 shrink text-sm">Working…</Text>
      </>
    );
  }
  return (
    <>
      <ActiveAgentRing size={24} running={running} reduceMotion={reduceMotion}>
        <ProviderIcon provider={provider} size={14} />
      </ActiveAgentRing>
      {running && (
        <>
          <Text numberOfLines={1} className="min-w-0 shrink text-sm">
            {activity || "Working"}
          </Text>
          {startedAt && <Timer start={startedAt} />}
        </>
      )}
    </>
  );
}

function activeSegmentStyle(tab: Tab, dark: boolean, neutralHighlight: string) {
  if (tab === "approval") {
    return {
      backgroundColor: dark ? "rgba(251, 191, 36, 0.2)" : "rgba(217, 119, 6, 0.14)",
      borderColor: dark ? "rgba(251, 191, 36, 0.45)" : "rgba(217, 119, 6, 0.38)",
      borderWidth: 1,
    };
  }
  if (tab === "input") {
    return {
      backgroundColor: dark ? "rgba(123, 167, 255, 0.2)" : "rgba(37, 99, 235, 0.12)",
      borderColor: dark ? "rgba(123, 167, 255, 0.45)" : "rgba(37, 99, 235, 0.35)",
      borderWidth: 1,
    };
  }
  if (tab === "adr") {
    return {
      backgroundColor: dark ? "rgba(167, 139, 250, 0.2)" : "rgba(124, 58, 237, 0.12)",
      borderColor: dark ? "rgba(167, 139, 250, 0.45)" : "rgba(124, 58, 237, 0.35)",
      borderWidth: 1,
    };
  }
  if (tab === "own") {
    return {
      backgroundColor: dark ? "rgba(57, 198, 120, 0.18)" : "rgba(22, 128, 66, 0.12)",
      borderColor: dark ? "rgba(57, 198, 120, 0.42)" : "rgba(22, 128, 66, 0.35)",
      borderWidth: 1,
    };
  }
  return {
    backgroundColor: neutralHighlight,
    borderColor: dark ? "rgba(255, 255, 255, 0.18)" : "rgba(0, 0, 0, 0.14)",
    borderWidth: 1,
  };
}

export const PillBar = memo(function PillBar({
  counts,
  current,
  select,
  running,
  provider,
  activity,
  startedAt,
  expanded,
  joined = false,
  toggle,
  onPause,
  voiceDock,
  pauseVisible,
}: ActivityProps & {
  counts: Record<Tab, number>;
  current?: Tab;
  select: (tab: Tab) => void;
  expanded: boolean;
  joined?: boolean;
  toggle?: () => void;
  voiceDock?: ReactNode;
  pauseVisible: boolean;
  onPause?: () => void;
}) {
  const { colors, colorScheme } = useControlTheme();
  const formattingLocale = useFormattingLocale();
  const pillCopy = getPillCopy(formattingLocale);
  const dark = colorScheme === "dark";
  const highlight = colors["--color-thread-selected"];
  const compact = Boolean(voiceDock);
  const button = compact ? "min-h-9 min-w-8" : "min-h-9 min-w-10";
  const yellow = dark ? "#facc15" : "#855600";
  const ownSelected = expanded && current === "own";
  const segmentRadius = joined ? "rounded-lg" : "rounded-full";
  const containerClassName = joined
    ? "w-full max-w-full min-w-0 shrink-0 self-stretch flex-row items-center justify-center gap-0.5 overflow-hidden rounded-t-none rounded-b-2xl border border-input-border bg-grouped-card px-1.5 py-1"
    : "max-w-full min-w-0 shrink-0 self-center flex-row items-center justify-center gap-0.5 overflow-hidden rounded-full border border-input-border bg-grouped-card px-1.5 py-1";
  const tabTitle = (tab: Tab) =>
    tab === "own"
      ? pillCopy.tabRunning
      : tab === "waiting"
        ? pillCopy.tabWaiting
        : tab === "ready_for_test"
          ? pillCopy.tabReadyForTest
          : tab === "input"
            ? pillCopy.tabQuestions
            : tab === "adr"
              ? pillCopy.tabAdrs
              : pillCopy.tabApprovals;
  return (
    <View
      pointerEvents="auto"
      className={containerClassName}
      style={
        joined
          ? {
              marginTop: -StyleSheet.hairlineWidth,
              borderTopLeftRadius: 0,
              borderTopRightRadius: 0,
              zIndex: 1,
            }
          : undefined
      }
    >
      {counts.own > 0 && (
        <Pressable
          accessibilityRole="tab"
          accessibilityLabel={running ? activity || pillCopy.tabRunning : "Fleet"}
          accessibilityState={{ selected: ownSelected }}
          onPress={() => select("own")}
          className={compact
            ? `min-h-9 min-w-0 shrink flex-row items-center ${segmentRadius} px-1.5`
            : `min-h-9 min-w-0 shrink flex-row items-center gap-1.5 ${segmentRadius} px-2.5`}
          style={ownSelected ? activeSegmentStyle("own", dark, highlight) : undefined}
        >
          <ActivityLabel
            compact={compact}
            running={running}
            provider={provider}
            activity={activity}
            startedAt={startedAt}
          />
        </Pressable>
      )}
      {segments.map((tab) => {
        if (counts[tab] <= 0) return null;
        const selected = expanded && current === tab;
        const displayCount = counts[tab];
        const label = `${displayCount} ${tabTitle(tab)}`;
        return (
          <Pressable
            key={tab}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            onPress={() => select(tab)}
            className={`${button} flex-row items-center justify-center ${segmentRadius} ${compact ? "gap-0.5 px-1.5" : "gap-1 px-2.5"}`}
            style={selected ? activeSegmentStyle(tab, dark, highlight) : undefined}
          >
            <SymbolIcon tab={tab} />
            <Text
              className="font-t3-bold text-sm"
              style={
                selected && tab === "approval"
                  ? { color: dark ? "#fbbf24" : "#a16207" }
                  : selected && tab === "input"
                    ? { color: dark ? "#7ba7ff" : "#2563eb" }
                    : undefined
              }
            >
              {displayCount}
            </Text>
          </Pressable>
        );
      })}
      {onPause && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Momento sync paused. Show reason and retry"
          accessibilityState={{ expanded: pauseVisible }}
          onPress={onPause}
          className={`${button} items-center justify-center`}
        >
          <Svg width={20} height={20} viewBox="0 0 24 24" stroke={yellow}>
            <Circle cx={12} cy={12} r={11} fill={yellow} fillOpacity={0.14} strokeWidth={1.5} />
            <Path d="M9 7v10M15 7v10" strokeWidth={2.6} strokeLinecap="round" />
          </Svg>
        </Pressable>
      )}
      {voiceDock}
      {expanded && toggle && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Collapse alerts"
          accessibilityState={{ expanded: true }}
          onPress={toggle}
          className={`${button} items-center justify-center`}
        >
          <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
            <Path
              d="M5 9l7 7 7-7"
              stroke={colors["--color-foreground-muted"]}
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </Svg>
        </Pressable>
      )}
    </View>
  );
});
