import { View } from "react-native";
import { Circle, Path, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { formatRowAttentionLabel, type RowAttentionSummary } from "./rowAttention";

/**
 * Compact per-row attention badges matching the Desktop left sidebar:
 * - amber shield badge for pending approvals
 * - blue/indigo question-circle badge for pending input / questions
 */
export function ThreadRowAttentionBadges({
  attention,
  selected = false,
}: {
  readonly attention?: RowAttentionSummary | null;
  readonly selected?: boolean;
}) {
  const dark = useControlTheme().colorScheme === "dark";
  if (!attention || attention.kind === "none") return null;

  const approvalColor = selected ? "#ffffff" : dark ? "#fbbf24" : "#a16207";
  const inputColor = selected ? "#ffffff" : dark ? "#7ba7ff" : "#2563eb";
  const approvalBg = selected
    ? "rgba(255,255,255,0.18)"
    : dark
      ? "rgba(251,191,36,0.16)"
      : "rgba(161,98,7,0.12)";
  const inputBg = selected
    ? "rgba(255,255,255,0.18)"
    : dark
      ? "rgba(123,167,255,0.16)"
      : "rgba(37,99,235,0.10)";

  return (
    <View
      className="min-w-0 shrink-0 flex-row items-center gap-1"
      style={attention.fromChild ? { opacity: 0.85 } : undefined}
      accessibilityRole="text"
      accessibilityLabel={formatRowAttentionLabel(attention)}
    >
      {attention.totalApproval > 0 ? (
        <View
          className="flex-row items-center gap-0.5 rounded-full px-1.5 py-0.5"
          style={{ backgroundColor: approvalBg }}
        >
          <Svg
            width={11}
            height={11}
            viewBox="0 0 24 24"
            fill="none"
            stroke={approvalColor}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <Path d="M12 3l7 3v5c0 4.5-3 8.2-7 10-4-1.8-7-5.5-7-10V6l7-3z" />
            <Path d="M12 8.5v4" />
            <Circle cx={12} cy={15.5} r={0.6} fill={approvalColor} />
          </Svg>
          {attention.totalApproval > 1 ? (
            <Text
              numberOfLines={1}
              className="font-t3-bold text-[10px]"
              style={{ color: approvalColor, lineHeight: 12 }}
            >
              {attention.totalApproval}
            </Text>
          ) : null}
        </View>
      ) : null}
      {attention.totalInput > 0 ? (
        <View
          className="flex-row items-center gap-0.5 rounded-full px-1.5 py-0.5"
          style={{ backgroundColor: inputBg }}
        >
          <Svg
            width={11}
            height={11}
            viewBox="0 0 24 24"
            fill="none"
            stroke={inputColor}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <Circle cx={12} cy={12} r={9} />
            <Path d="M9.5 9.2a2.5 2.5 0 0 1 4.8.8c0 1.6-2.3 2-2.3 3.2" />
            <Circle cx={12} cy={17} r={0.6} fill={inputColor} />
          </Svg>
          {attention.totalInput > 1 ? (
            <Text
              numberOfLines={1}
              className="font-t3-bold text-[10px]"
              style={{ color: inputColor, lineHeight: 12 }}
            >
              {attention.totalInput}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
