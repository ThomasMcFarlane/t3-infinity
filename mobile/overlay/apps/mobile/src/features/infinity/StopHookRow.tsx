import { useState } from "react";
import { Pressable, View } from "react-native";
import { Circle, Path, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { buildStopHookRowViewModel } from "./stopHookRow";
import type { NormalizedStopHookEvent, StopHookLocale } from "./stop-hook-event.mjs";

export function StopHookRow({
  event,
  locale,
  defaultExpanded = false,
}: {
  readonly event: NormalizedStopHookEvent;
  readonly locale?: StopHookLocale | string;
  readonly defaultExpanded?: boolean;
}) {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const dark = useControlTheme().colorScheme === "dark";
  const viewModel = buildStopHookRowViewModel(event, { expanded, locale });

  const surfaceColor = dark ? "rgba(255,255,255,0.05)" : "rgba(24,24,27,0.04)";
  const borderColor = dark ? "rgba(255,255,255,0.12)" : "rgba(24,24,27,0.12)";
  const mutedInk = dark ? "#a1a1aa" : "#52525b";
  const primaryInk = dark ? "#e4e4e7" : "#18181b";

  return (
    <View
      className="my-0.5 w-full min-w-0"
      style={{
        borderRadius: 12,
        borderWidth: 1,
        borderColor,
        backgroundColor: surfaceColor,
        overflow: "hidden",
      }}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`${viewModel.label} — ${viewModel.toggleLabel}`}
        accessibilityState={{ expanded }}
        onPress={() => setExpanded((prev) => !prev)}
        className="w-full min-w-0 flex-row items-center gap-1.5 px-3 py-2"
      >
        <Svg
          width={14}
          height={14}
          viewBox="0 0 16 16"
          fill="none"
          stroke={mutedInk}
          strokeWidth={1.5}
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <Path d="M8 1.75l4.75 1.85v3.65c0 3.05-2.05 5.45-4.75 6.9-2.7-1.45-4.75-3.85-4.75-6.9V3.6L8 1.75z" />
          <Path d="M8 5.25v3.25" />
          <Circle cx={8} cy={10.75} r={0.45} fill={mutedInk} />
        </Svg>
        <Text
          numberOfLines={1}
          ellipsizeMode="tail"
          className="min-w-0 shrink font-t3-medium text-[13px]"
          style={{ color: mutedInk }}
        >
          {viewModel.label}
        </Text>
        {!expanded && viewModel.preview ? (
          <Text
            numberOfLines={1}
            ellipsizeMode="tail"
            className="min-w-0 flex-1 text-[13px]"
            style={{ color: mutedInk }}
          >
            {viewModel.preview}
          </Text>
        ) : (
          <View className="flex-1" />
        )}
        <Svg
          width={14}
          height={14}
          viewBox="0 0 16 16"
          fill="none"
          stroke={mutedInk}
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          style={expanded ? { transform: [{ rotate: "180deg" }] } : undefined}
        >
          <Path d="M4 6l4 4 4-4" />
        </Svg>
      </Pressable>
      {expanded ? (
        <View
          className="min-w-0 gap-2 px-3 pb-3 pt-2"
          style={{ borderTopWidth: 1, borderTopColor: borderColor }}
        >
          <Text
            selectable
            className="min-w-0 text-[13px] leading-5"
            style={{ color: primaryInk }}
          >
            {viewModel.reason}
          </Text>
          <View className="min-w-0 flex-row flex-wrap gap-x-4 gap-y-1">
            {viewModel.metaRows.map((row) => (
              <View key={row.key} className="min-w-0 flex-row items-baseline gap-1.5">
                <Text className="text-[12px]" style={{ color: mutedInk }}>
                  {row.label}
                </Text>
                <Text
                  selectable
                  className="min-w-0 shrink font-mono text-[12px]"
                  style={{ color: primaryInk }}
                >
                  {row.value}
                </Text>
              </View>
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}
