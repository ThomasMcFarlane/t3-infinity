import Storage from "expo-sqlite/kv-store";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import brand from "./brand.json";

const key = "infinity.notice.seen";

export function UnofficialNotice({ dismissible = false }: { dismissible?: boolean }) {
  const [hidden, setHidden] = useState(() => dismissible && Storage.getItemSync(key) === "yes");
  if (hidden) return null;
  return (
    <View className="mx-4 my-2 flex-row items-center gap-3 rounded-2xl bg-subtle p-3">
      <Text className="min-w-0 flex-1 text-sm text-foreground">
        <Text className="font-t3-bold">{brand.name} · </Text>
        {brand.notice}
      </Text>
      {dismissible ? (
        <Pressable
          accessibilityRole="button"
          hitSlop={8}
          onPress={() => {
            Storage.setItemSync(key, "yes");
            setHidden(true);
          }}
        >
          <Text className="font-t3-bold text-foreground">OK</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
