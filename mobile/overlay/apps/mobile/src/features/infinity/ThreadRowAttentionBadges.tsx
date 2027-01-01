import { memo, type ReactNode } from "react";
import { View } from "react-native";
import { Circle, Path, Svg } from "react-native-svg";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { formatRowAttentionLabel, type RowAttentionSummary } from "./rowAttention";

/**
 * Compact per-row stacked circular attention badges matching the Desktop left sidebar.
 * Back-to-front / left-to-right order:
 * - Green (Ready for Test, z=1)
 * - Purple (ADRs, z=2)
 * - Blue (Questions / Input, z=3)
 * - Yellow (Approvals, z=4 on top / rightmost)
 */
export const ThreadRowAttentionBadges = memo(function ThreadRowAttentionBadges({
  attention,
  selected = false,
}: {
  readonly attention?: RowAttentionSummary | null;
  readonly selected?: boolean;
}) {
  const dark = useControlTheme().colorScheme === "dark";
  if (!attention || attention.kind === "none") return null;

  const cutoutBorder = selected ? "rgba(255,255,255,0.28)" : dark ? "#18181b" : "#f4f4f5";
  const badges: Array<{ key: string; zIndex: number; color: string; bg: string; icon: ReactNode }> = [];

  if (attention.totalReadyForTest > 0) {
    const color = selected ? "#ffffff" : dark ? "#4ade80" : "#15803d";
    const bg = selected ? "rgba(255,255,255,0.22)" : dark ? "#14532d" : "#dcfce7";
    badges.push({
      key: "ready_for_test",
      zIndex: 1,
      color,
      bg,
      icon: (
        <Svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
          <Path d="M9 3h6M10 3v5.5L4.5 19a2 2 0 0 0 1.8 2.9h11.4a2 2 0 0 0 1.8-2.9L14 8.5V3" />
          <Path d="M7.5 15h9" />
        </Svg>
      ),
    });
  }
  if (attention.totalAdr > 0) {
    const color = selected ? "#ffffff" : dark ? "#c4b5fd" : "#6d28d9";
    const bg = selected ? "rgba(255,255,255,0.22)" : dark ? "#3b0764" : "#ede9fe";
    badges.push({
      key: "adr",
      zIndex: 2,
      color,
      bg,
      icon: (
        <Svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
          <Path d="M15 11V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5" />
          <Circle cx={17} cy={17} r={3.5} />
          <Path d="M15.6 17l1 1 2-2" />
        </Svg>
      ),
    });
  }
  if (attention.totalInput > 0) {
    const color = selected ? "#ffffff" : dark ? "#93c5fd" : "#1d4ed8";
    const bg = selected ? "rgba(255,255,255,0.22)" : dark ? "#1e3a8a" : "#dbeafe";
    badges.push({
      key: "input",
      zIndex: 3,
      color,
      bg,
      icon: (
        <Svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
          <Circle cx={12} cy={12} r={9} />
          <Path d="M9.5 9.2a2.5 2.5 0 0 1 4.8.8c0 1.6-2.3 2-2.3 3.2" />
          <Circle cx={12} cy={17} r={0.6} fill={color} />
        </Svg>
      ),
    });
  }
  if (attention.totalApproval > 0) {
    const color = selected ? "#ffffff" : dark ? "#fde047" : "#92400e";
    const bg = selected ? "rgba(255,255,255,0.22)" : dark ? "#713f12" : "#fef3c7";
    badges.push({
      key: "approval",
      zIndex: 4,
      color,
      bg,
      icon: (
        <Svg width={10} height={10} viewBox="0 0 24 24" fill="none" stroke={color} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round">
          <Path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
          <Path d="M12 8.5v4" />
          <Circle cx={12} cy={15.5} r={0.6} fill={color} />
        </Svg>
      ),
    });
  }

  return (
    <View
      className="min-w-0 shrink-0 flex-row items-center"
      style={attention.fromChild ? { opacity: 0.85 } : undefined}
      accessibilityRole="text"
      accessibilityLabel={formatRowAttentionLabel(attention)}
    >
      {badges.map((badge, index) => (
        <View
          key={badge.key}
          className="h-4 w-4 items-center justify-center rounded-full"
          style={{
            backgroundColor: badge.bg,
            borderColor: cutoutBorder,
            borderWidth: 1.5,
            marginLeft: index > 0 ? -6 : 0,
            zIndex: badge.zIndex,
          }}
        >
          {badge.icon}
        </View>
      ))}
    </View>
  );
});
