import { View } from "react-native";
import { Path, Svg } from "react-native-svg";
import {
  getRuntimeLogoPaths,
  resolveRuntimeBrand,
  type RuntimeBrandInfo,
} from "./runtimeLimits";

type RuntimeLogoProps = {
  brand?: RuntimeBrandInfo | null;
  provider?: string | null;
  cli?: { name?: string | null; version?: string | null } | null;
  size?: number;
  color?: string;
};

/**
 * Logo-only runtime/provider badge with accessible label (mo-a7rhhb).
 */
export function RuntimeLogo({
  brand,
  provider = null,
  cli = null,
  size = 15,
  color = "#e5e7eb",
}: RuntimeLogoProps) {
  const info = brand ?? resolveRuntimeBrand({ provider, cli });
  if (!info) return null;
  const paths = getRuntimeLogoPaths(info.brand);

  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={info.tooltip}
      className="items-center justify-center shrink-0"
    >
      <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
        {paths.map((attrs, idx) => (
          <Path
            key={`${info.brand}-${idx}`}
            d={attrs.d}
            fill={attrs.fill === "currentColor" ? color : (attrs.fill ?? "none")}
            fillOpacity={attrs.fillOpacity}
            stroke={attrs.stroke === "currentColor" ? color : attrs.stroke}
            strokeWidth={attrs.strokeWidth}
            strokeLinecap={attrs.strokeLinecap}
            strokeLinejoin={attrs.strokeLinejoin}
          />
        ))}
      </Svg>
    </View>
  );
}
