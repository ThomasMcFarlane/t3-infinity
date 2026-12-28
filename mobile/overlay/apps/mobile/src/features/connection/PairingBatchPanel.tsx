import { useGT } from "gt-react-native";
import { Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import type { PairingItem } from "./multi-qr-pairing";

export function PairingBatchPanel(props: {
  readonly items: readonly PairingItem[];
  readonly disabled: boolean;
  readonly onRemove: (item: PairingItem) => void;
  readonly onPair: () => void;
  readonly onDone: () => void;
}) {
  const gt = useGT();
  if (!props.items.length) return null;
  const pairing = props.items.some((item) => item.status === "pairing");
  const pending = props.items.filter(
    (item) => item.status !== "paired" && item.failure !== "storage",
  );
  const retry = pending.every((item) => item.status === "failed");
  const reasons = {
    connection: gt`Check the connection`,
    code: gt`Check the pairing code`,
    unsupported: gt`Client not supported`,
    storage: gt`Remove and scan again`,
    unknown: gt`Could not pair`,
  };
  const label = pairing
    ? gt`Pairing…`
    : !pending.length
      ? gt`Done`
      : pending.length === 1
        ? retry
          ? gt`Retry ${{ name: pending[0]!.label }}`
          : gt`Pair ${{ name: pending[0]!.label }}`
        : retry
          ? gt`Retry ${{ count: pending.length }} environments`
          : gt`Pair ${{ count: pending.length }} environments`;

  return (
    <View className="min-w-0 gap-2">
      <View className="overflow-hidden rounded-[22px] bg-grouped-card px-4 py-1">
        {props.items.map((item, index) => (
          <View key={`${item.origin}-${index}`} className="min-h-[48px] min-w-0 flex-row items-center gap-2 py-1">
            <View className="min-w-0 flex-1">
              <Text className="font-t3-medium text-foreground">{item.label}</Text>
              {item.failure ? (
                <Text accessibilityLiveRegion="polite" className="text-sm text-danger-foreground">
                  {gt`Failed: ${{ reason: reasons[item.failure] }}`}
                </Text>
              ) : null}
            </View>
            {item.status === "paired" || item.status === "pairing" ? (
              <Text
                accessibilityLiveRegion="polite"
                className="shrink text-sm text-foreground-muted"
              >
                {item.status === "paired" ? gt`Paired` : gt`Pairing…`}
              </Text>
            ) : pairing ? null : (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={gt`Remove ${{ name: item.label }}`}
                className="min-h-11 min-w-11 items-center justify-center rounded-full bg-secondary"
                onPress={() => props.onRemove(item)}
              >
                <Text className="text-xl text-secondary-foreground">×</Text>
              </Pressable>
            )}
          </View>
        ))}
      </View>
      <Button
        fullWidth
        tone="primary"
        label={label}
        loading={pairing}
        disabled={props.disabled}
        onPress={pending.length ? props.onPair : props.onDone}
      />
    </View>
  );
}
