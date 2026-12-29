import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { Circle, Path, Rect, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { ProviderIcon } from "../../components/ProviderIcon";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { elapsed, type Tab } from "./attention";
import { getPillCopy } from "./pillI18n";

export const titles = {
  own: "Running",
  waiting: "Waiting",
  input: "Questions",
  approval: "Approvals",
};
const segments = ["waiting", "input", "approval"] as const;

/**
 * Dedicated Ready-for-Test / sign-off icon (clipboard with check).
 * Distinct from Prompts (question circle) and Approvals (shield exclamation),
 * with no green segment fill per owner specification (mo-tp7pn0).
 */
export function ReadyForTestIcon({ size = 13, color }: { size?: number; color?: string }) {
  const dark = useControlTheme().colorScheme === "dark";
  const stroke = color ?? (dark ? "#d4d4d8" : "#52525b");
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
      <Rect x={5} y={4} width={14} height={17} rx={2} />
      <Path d="M9 4V2h6v2" />
      <Path d="M9 13l2 2 4-4" />
    </Svg>
  );
}

export function SymbolIcon({ tab }: { tab: (typeof segments)[number] }) {
  const dark = useControlTheme().colorScheme === "dark";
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

function ActivityLabel({ compact, running, provider, activity, startedAt }: ActivityProps & { compact: boolean }) {
  const dark = useControlTheme().colorScheme === "dark";
  if (running && compact) {
    return (
      <>
        <View className="size-5 items-center justify-center rounded-full border border-emerald-500">
          <ProviderIcon provider={provider} size={12} />
        </View>
        <Text numberOfLines={1} className="min-w-0 shrink text-sm">Working…</Text>
      </>
    );
  }
  return (
    <>
      <View className="size-6 items-center justify-center rounded-full border border-emerald-500">
        <ProviderIcon provider={provider} size={14} />
      </View>
      {running && (
        <>
          <ActivityIndicator size="small" color={dark ? "#39c678" : "#168042"} />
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

export function PillBar({
  counts,
  rftCount = 0,
  visibleCounts,
  current,
  select,
  running,
  provider,
  activity,
  startedAt,
  expanded,
  toggle,
  onPause,
  voiceDock,
  pauseVisible,
}: ActivityProps & {
  counts: Record<Tab, number>;
  rftCount?: number;
  visibleCounts?: Record<Tab, number>;
  current?: Tab;
  select: (tab: Tab) => void;
  expanded: boolean;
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
  const tabTitle = (tab: Tab) =>
    tab === "own"
      ? pillCopy.tabRunning
      : tab === "waiting"
        ? pillCopy.tabWaiting
        : tab === "input"
          ? pillCopy.tabQuestions
          : pillCopy.tabApprovals;
  return (
    <View className="max-w-full min-w-0 shrink-0 self-center flex-row items-center justify-center gap-0.5 overflow-hidden rounded-full border border-input-border bg-grouped-card px-1.5 py-1">
      {counts.own > 0 && (
        <Pressable
          accessibilityRole="tab"
          accessibilityLabel={running ? activity || pillCopy.tabRunning : "Fleet"}
          accessibilityState={{ selected: ownSelected }}
          onPress={() => select("own")}
          className={compact
            ? "min-h-9 min-w-0 shrink flex-row items-center rounded-full px-1.5"
            : "min-h-9 min-w-0 shrink flex-row items-center gap-1.5 rounded-full px-2.5"}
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
        const availability = visibleCounts ? visibleCounts[tab] : counts[tab];
        if (availability <= 0) return null;
        const selected = expanded && current === tab;
        const boundedRftCount = tab === "input" ? Math.max(0, Math.min(rftCount, counts.input)) : 0;
        const regularOnlyCount = tab === "input" ? Math.max(0, counts.input - boundedRftCount) : 0;
        const hasOnlyRft = tab === "input" && boundedRftCount > 0 && regularOnlyCount === 0;
        const hasMixedRft = tab === "input" && boundedRftCount > 0 && regularOnlyCount > 0;
        const label = hasOnlyRft
          ? `${boundedRftCount} ${pillCopy.readyForTestLabel}`
          : hasMixedRft
            ? `${boundedRftCount} ${pillCopy.readyForTestLabel}, ${regularOnlyCount} ${pillCopy.tabQuestions}`
            : `${counts[tab]} ${tabTitle(tab)}`;
        return (
          <Pressable
            key={tab}
            accessibilityRole="tab"
            accessibilityLabel={label}
            accessibilityState={{ selected }}
            onPress={() => select(tab)}
            className={`${button} flex-row items-center justify-center rounded-full ${compact ? "gap-0.5 px-1.5" : "gap-1 px-2.5"}`}
            style={selected ? activeSegmentStyle(tab, dark, highlight) : undefined}
          >
            {hasOnlyRft ? (
              <>
                <ReadyForTestIcon size={13} />
                <Text className="font-t3-bold text-sm">{boundedRftCount}</Text>
              </>
            ) : hasMixedRft ? (
              <>
                <ReadyForTestIcon size={13} />
                <Text className="font-t3-bold text-sm">{boundedRftCount}</Text>
                <SymbolIcon tab="input" />
                <Text className="font-t3-bold text-sm" style={selected ? { color: dark ? "#7ba7ff" : "#2563eb" } : undefined}>{regularOnlyCount}</Text>
              </>
            ) : (
              <>
                <SymbolIcon tab={tab} />
                <Text className="font-t3-bold text-sm" style={selected && tab === "approval" ? { color: dark ? "#fbbf24" : "#a16207" } : selected && tab === "input" ? { color: dark ? "#7ba7ff" : "#2563eb" } : undefined}>{counts[tab]}</Text>
              </>
            )}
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
      {toggle && (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={expanded ? "Collapse alerts" : "Expand alerts"}
          accessibilityState={{ expanded }}
          onPress={toggle}
          className={`${button} items-center justify-center`}
        >
          <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
            <Path
              d={expanded ? "M5 9l7 7 7-7" : "M5 15l7-7 7 7"}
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
}
