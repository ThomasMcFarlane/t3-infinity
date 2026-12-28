import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, View } from "react-native";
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

export function PillBar({
  counts,
  current,
  select,
  paused = false,
  refresh,
  running,
  provider,
  activity,
  startedAt,
}: {
  counts: Record<Tab, number>;
  current?: Tab;
  select: (tab: Tab) => void;
  paused?: boolean;
  refresh?: () => void;
  running?: boolean;
  provider?: string;
  activity?: string | null;
  startedAt?: string | null;
}) {
  const dark = useControlTheme().colorScheme === "dark";
  const highlight = dark ? "#34343a" : "#e5e5eb";
  return (
    <View
      className="max-w-full self-center rounded-full border border-input-border bg-subtle px-1"
      style={{
        flexGrow: 0,
        flexShrink: 1,
        alignSelf: "center",
        maxHeight: 44,
        backgroundColor: dark && running ? "#000000" : undefined,
      }}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="handled"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={{ alignItems: "center" }}
        style={{ flexGrow: 0, flexShrink: 1, height: 44, maxHeight: 44 }}
      >
        {counts.own > 0 && (
          <Pressable
            accessibilityRole="tab"
            accessibilityLabel={running ? activity || "Running" : "Fleet"}
            accessibilityState={{ selected: current === "own" }}
            onPress={() => select("own")}
            className="min-h-11 flex-row items-center gap-1.5 rounded-full px-2"
            style={{ backgroundColor: current === "own" ? highlight : undefined }}
          >
            <View className="size-6 items-center justify-center rounded-full border border-emerald-500">
              <ProviderIcon provider={provider} size={14} />
            </View>
            {running && (
              <>
                <ActivityIndicator size="small" color={dark ? "#39c678" : "#168042"} />
                <Text numberOfLines={1} className="max-w-24 text-sm">
                  {activity || "Working"}
                </Text>
                {startedAt && <Timer start={startedAt} />}
              </>
            )}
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
                className="min-h-11 min-w-11 flex-row items-center justify-center gap-1 rounded-full px-2"
                style={{ backgroundColor: current === tab ? highlight : undefined }}
              >
                <SymbolIcon tab={tab} />
                <Text className="font-t3-bold text-sm">{counts[tab]}</Text>
              </Pressable>
            ),
        )}
        {paused && refresh ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry Momento sync"
            accessibilityHint="Momento sync is paused"
            onPress={refresh}
            className="mx-1 size-7 items-center justify-center rounded-full border"
            style={{
              backgroundColor: dark ? "rgba(234, 179, 8, 0.16)" : "rgba(202, 138, 4, 0.14)",
              borderColor: dark ? "#facc15" : "#ca8a04",
            }}
          >
            <View className="flex-row gap-1">
              <View className="h-3 w-0.5 rounded-full" style={{ backgroundColor: dark ? "#facc15" : "#ca8a04" }} />
              <View className="h-3 w-0.5 rounded-full" style={{ backgroundColor: dark ? "#facc15" : "#ca8a04" }} />
            </View>
          </Pressable>
        ) : null}
      </ScrollView>
    </View>
  );
}
