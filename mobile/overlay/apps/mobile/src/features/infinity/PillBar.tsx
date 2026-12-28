import { useEffect, useState, type ReactNode } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { Circle, Path, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { ProviderIcon } from "../../components/ProviderIcon";
import { elapsed, type Tab } from "./attention";

export const titles = {
  own: "Running",
  waiting: "Waiting",
  input: "Questions",
  approval: "Approvals",
};
const segments = ["waiting", "input", "approval"] as const;

function SymbolIcon({ tab }: { tab: (typeof segments)[number] }) {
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

export function PillBar({
  counts,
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
  current?: Tab;
  select: (tab: Tab) => void;
  expanded: boolean;
  toggle?: () => void;
  voiceDock?: ReactNode;
  pauseVisible: boolean;
  onPause?: () => void;
}) {
  const { colors, colorScheme } = useControlTheme();
  const dark = colorScheme === "dark";
  const highlight = colors["--color-thread-selected"];
  const compact = Boolean(voiceDock);
  const button = compact ? "min-h-11 min-w-8" : "min-h-11 min-w-11";
  const yellow = dark ? "#facc15" : "#855600";
  return (
    <View className="max-w-full min-w-0 shrink-0 self-center flex-row items-center justify-center overflow-hidden rounded-full border border-input-border bg-grouped-card px-1">
      {counts.own > 0 && (
        <Pressable
          accessibilityRole="tab"
          accessibilityLabel={running ? activity || "Running" : "Fleet"}
          accessibilityState={{ selected: current === "own" }}
          onPress={() => select("own")}
          className={compact
            ? "min-h-11 min-w-0 shrink flex-row items-center rounded-full px-1"
            : "min-h-11 min-w-0 shrink flex-row items-center gap-1.5 rounded-full px-2"}
          style={{ backgroundColor: current === "own" ? highlight : undefined }}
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
      {segments.map(
        (tab) =>
          counts[tab] > 0 && (
            <Pressable
              key={tab}
              accessibilityRole="tab"
              accessibilityLabel={counts[tab] + " " + titles[tab]}
              accessibilityState={{ selected: current === tab }}
              onPress={() => select(tab)}
              className={`${button} flex-row items-center justify-center rounded-full ${compact ? "gap-0.5 px-0.5" : "gap-1 px-1"}`}
              style={{ backgroundColor: current === tab ? highlight : undefined }}
            >
              <SymbolIcon tab={tab} />
              <Text className="font-t3-bold text-sm">{counts[tab]}</Text>
            </Pressable>
          ),
      )}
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
