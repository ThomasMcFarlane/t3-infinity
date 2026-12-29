import { Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { useSelfUpdate } from "./selfUpdate";
import { getSelfUpdateStrings } from "./selfUpdateLogic";

export function SelfUpdateBanner(props: { readonly onPressView: () => void }) {
  const update = useSelfUpdate({ autoCheck: true });
  if (!update.showBanner || !update.candidate) return null;

  const strings = getSelfUpdateStrings(update.locale);

  return (
    <View className="mx-4 my-1.5 min-w-0 flex-row items-center gap-2.5 rounded-2xl border border-input-border bg-subtle px-3 py-2.5">
      <SymbolView
        name="arrow.down.circle"
        size={18}
        tintColorClassName="accent-icon"
        type="monochrome"
        weight="regular"
      />
      <Text
        className="min-w-0 flex-1 text-sm text-foreground"
        style={{ flexShrink: 1, minWidth: 0 }}
      >
        {strings.bannerTitle(update.candidate.tagName)}
      </Text>
      <Pressable
        accessibilityRole="button"
        hitSlop={8}
        onPress={props.onPressView}
        className="rounded-lg bg-foreground px-2.5 py-1"
      >
        <Text className="font-t3-bold text-xs text-screen">{strings.bannerAction}</Text>
      </Pressable>
      <Pressable
        accessibilityLabel={strings.bannerDismiss}
        accessibilityRole="button"
        hitSlop={8}
        onPress={update.dismissBanner}
        className="px-1 py-0.5"
      >
        <Text className="font-t3-bold text-sm text-foreground-muted">×</Text>
      </Pressable>
    </View>
  );
}
