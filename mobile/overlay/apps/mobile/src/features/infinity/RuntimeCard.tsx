import { useEffect, useState } from "react";
import { ActivityIndicator, Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { resolvePillLocale } from "./pillI18n";
import { RuntimeLogo } from "./RuntimeLogo";
import {
  computeNextCpuLimit,
  computeNextMemoryLimit,
  fetchThreadRuntimeLimits,
  formatCpuCoresLabel,
  formatMemoryLimitLabel,
  getRuntimeCardCopy,
  resolveRuntimeBrand,
  resolveRuntimeLimitsBaseUrl,
  updateThreadRuntimeLimits,
  type RuntimeLimitBounds,
} from "./runtimeLimits";

export type RuntimeCardResources = {
  cpuUsedMillicores?: number | null;
  cpuLimitMillicores?: number | null;
  cpuPercent?: number | null;
  memoryUsedBytes?: number | null;
  memoryLimitBytes?: number | null;
  memoryPercent?: number | null;
};

type RuntimeCardProps = {
  threadId: string;
  environmentId?: string | null;
  node?: string | null;
  provider?: string | null;
  cli?: { name?: string | null; version?: string | null } | null;
  resources?: RuntimeCardResources | null;
  idle?: boolean;
  limitsBaseUrl?: string | null;
  limitsAuthToken?: string | null;
  onRefresh?: () => void;
};

function clampPct(value: number | null | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, value));
}

/**
 * Android Runtime card with logo-only provider mark and manual CPU/Memory
 * limit stepper controls (mo-a7rhhb). Zero horizontal overflow and zero
 * one-sided thick accent borders.
 */
export function RuntimeCard({
  threadId,
  provider = null,
  cli = null,
  resources = null,
  idle = false,
  limitsBaseUrl = null,
  limitsAuthToken = null,
  onRefresh,
}: RuntimeCardProps) {
  const formattingLocale = useFormattingLocale();
  const locale = resolvePillLocale(formattingLocale);
  const copy = getRuntimeCardCopy(locale);
  const [pendingKind, setPendingKind] = useState<"cpu" | "memory" | null>(null);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [bounds, setBounds] = useState<RuntimeLimitBounds | null>(null);
  const [appliedCpuLimit, setAppliedCpuLimit] = useState<number | null>(null);
  const [appliedMemLimit, setAppliedMemLimit] = useState<number | null>(null);
  const [fetchedProvider, setFetchedProvider] = useState<string | null>(null);
  const [limitsWritable, setLimitsWritable] = useState<boolean | null>(null);

  const effectiveLimitsBaseUrl = resolveRuntimeLimitsBaseUrl({
    explicitBaseUrl: limitsBaseUrl,
  });

  useEffect(() => {
    setPendingKind(null);
    setErrorText(null);
    setBounds(null);
    setAppliedCpuLimit(null);
    setAppliedMemLimit(null);
    setFetchedProvider(null);
    setLimitsWritable(null);
    if (idle || !effectiveLimitsBaseUrl || !threadId) return undefined;
    let cancelled = false;
    void fetchThreadRuntimeLimits({
      baseUrl: effectiveLimitsBaseUrl,
      threadId,
      authToken: limitsAuthToken,
      locale,
    }).then((res) => {
      if (cancelled) return;
      if (!res.ok) {
        if (res.status === 503) setLimitsWritable(false);
        return;
      }
      if (!res.data) return;
      if (typeof res.data.writable === "boolean") {
        setLimitsWritable(res.data.writable);
      }
      if (res.data.bounds && typeof res.data.bounds === "object") {
        setBounds(res.data.bounds as RuntimeLimitBounds);
      }
      if (typeof res.data.cpuLimitMilli === "number" && res.data.cpuLimitMilli > 0) {
        setAppliedCpuLimit(res.data.cpuLimitMilli);
      }
      if (typeof res.data.memoryLimitBytes === "number" && res.data.memoryLimitBytes > 0) {
        setAppliedMemLimit(res.data.memoryLimitBytes);
      }
      if (typeof res.data.provider === "string" && res.data.provider.trim()) {
        setFetchedProvider(res.data.provider.trim());
      }
    });
    return () => {
      cancelled = true;
    };
  }, [idle, effectiveLimitsBaseUrl, limitsAuthToken, locale, threadId]);

  const brand = resolveRuntimeBrand({ provider: provider ?? fetchedProvider, cli });
  const cpuLimit = appliedCpuLimit ?? resources?.cpuLimitMillicores ?? null;
  const memLimit = appliedMemLimit ?? resources?.memoryLimitBytes ?? null;
  const canAdjust = !idle
    && Boolean(effectiveLimitsBaseUrl)
    && limitsWritable !== false
    && (Boolean(cpuLimit && cpuLimit > 0) || Boolean(memLimit && memLimit > 0));

  if (!brand && !cpuLimit && !memLimit) {
    return null;
  }

  const applyUpdate = async (kind: "cpu" | "memory", nextValue: number | null) => {
    if (!effectiveLimitsBaseUrl || pendingKind || nextValue === null) return;
    setErrorText(null);
    setPendingKind(kind);
    try {
      const result = await updateThreadRuntimeLimits({
        baseUrl: effectiveLimitsBaseUrl,
        threadId,
        authToken: limitsAuthToken,
        locale,
        reason: "Manual limit adjustment from T3 Infinity Android",
        ...(kind === "cpu" ? { cpuMilli: nextValue } : { memoryBytes: nextValue }),
      });
      if (!result.ok) {
        setErrorText(result.error);
      } else {
        const data = result.data;
        if (data?.bounds && typeof data.bounds === "object") {
          setBounds(data.bounds as RuntimeLimitBounds);
        }
        const applied = data?.applied as Record<string, unknown> | undefined;
        if (typeof applied?.cpuLimitMilli === "number" && applied.cpuLimitMilli > 0) {
          setAppliedCpuLimit(applied.cpuLimitMilli);
        }
        if (typeof applied?.memoryLimitBytes === "number" && applied.memoryLimitBytes > 0) {
          setAppliedMemLimit(applied.memoryLimitBytes);
        }
        onRefresh?.();
      }
    } finally {
      setPendingKind(null);
    }
  };

  const nextCpuDown = cpuLimit ? computeNextCpuLimit(cpuLimit, -1, bounds) : null;
  const nextCpuUp = cpuLimit ? computeNextCpuLimit(cpuLimit, 1, bounds) : null;
  const nextMemDown = memLimit ? computeNextMemoryLimit(memLimit, -1, bounds) : null;
  const nextMemUp = memLimit ? computeNextMemoryLimit(memLimit, 1, bounds) : null;

  const cpuPct = clampPct(resources?.cpuPercent ?? (resources?.cpuUsedMillicores && cpuLimit ? (resources.cpuUsedMillicores / cpuLimit) * 100 : null));
  const memPct = clampPct(resources?.memoryPercent ?? (resources?.memoryUsedBytes && memLimit ? (resources.memoryUsedBytes / memLimit) * 100 : null));

  return (
    <View className="min-w-0 w-full gap-2 rounded-2xl border border-input-border/60 bg-card/80 p-3">
      <View className="min-w-0 flex-row items-center justify-between gap-2">
        <Text className="text-xs font-medium text-muted-foreground">{copy.runtimeTitle}</Text>
        {brand ? <RuntimeLogo brand={brand} size={15} /> : null}
      </View>

      {cpuLimit && cpuLimit > 0 ? (
        <View className="min-w-0 gap-1">
          <View className="min-w-0 flex-row items-center justify-between gap-2">
            <Text className="text-xs text-muted-foreground shrink-0">{copy.cpuLabel}</Text>
            <View className="min-w-0 flex-1 flex-row items-center justify-end gap-1.5">
              <Text numberOfLines={1} className="min-w-0 shrink text-xs text-foreground">
                {resources?.cpuUsedMillicores != null
                  ? `${Number((resources.cpuUsedMillicores / 1000).toFixed(2))} / ${formatCpuCoresLabel(cpuLimit)}`
                  : `— / ${formatCpuCoresLabel(cpuLimit)}`}
              </Text>
              {canAdjust ? (
                <View className="flex-row items-center gap-1 shrink-0">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      nextCpuDown !== null && nextCpuDown < cpuLimit
                        ? copy.decreaseLimitTo(copy.cpuLabel, formatCpuCoresLabel(nextCpuDown))
                        : copy.atMinimum(copy.cpuLabel)
                    }
                    disabled={Boolean(pendingKind) || nextCpuDown === null || nextCpuDown >= cpuLimit}
                    onPress={() => void applyUpdate("cpu", nextCpuDown)}
                    className={`size-6 items-center justify-center rounded-full border border-input-border/70 ${
                      pendingKind || nextCpuDown === null || nextCpuDown >= cpuLimit ? "opacity-35" : "active:opacity-70"
                    }`}
                  >
                    <Text className="text-xs font-medium text-foreground">−</Text>
                  </Pressable>
                  {pendingKind === "cpu" ? <ActivityIndicator size="small" /> : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      nextCpuUp !== null && nextCpuUp > cpuLimit
                        ? copy.increaseLimitTo(copy.cpuLabel, formatCpuCoresLabel(nextCpuUp))
                        : copy.atMaximum(copy.cpuLabel)
                    }
                    disabled={Boolean(pendingKind) || nextCpuUp === null || nextCpuUp <= cpuLimit}
                    onPress={() => void applyUpdate("cpu", nextCpuUp)}
                    className={`size-6 items-center justify-center rounded-full border border-input-border/70 ${
                      pendingKind || nextCpuUp === null || nextCpuUp <= cpuLimit ? "opacity-35" : "active:opacity-70"
                    }`}
                  >
                    <Text className="text-xs font-medium text-foreground">+</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          </View>
          <View className="h-1 w-full overflow-hidden rounded-full bg-muted/40">
            <View
              className="h-full rounded-full bg-foreground/70"
              style={{ width: `${cpuPct}%` }}
            />
          </View>
        </View>
      ) : null}

      {memLimit && memLimit > 0 ? (
        <View className="min-w-0 gap-1">
          <View className="min-w-0 flex-row items-center justify-between gap-2">
            <Text className="text-xs text-muted-foreground shrink-0">{copy.memoryLabel}</Text>
            <View className="min-w-0 flex-1 flex-row items-center justify-end gap-1.5">
              <Text numberOfLines={1} className="min-w-0 shrink text-xs text-foreground">
                {resources?.memoryUsedBytes != null
                  ? `${formatMemoryLimitLabel(resources.memoryUsedBytes)} / ${formatMemoryLimitLabel(memLimit)}`
                  : `— / ${formatMemoryLimitLabel(memLimit)}`}
              </Text>
              {canAdjust ? (
                <View className="flex-row items-center gap-1 shrink-0">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      nextMemDown !== null && nextMemDown < memLimit
                        ? copy.decreaseLimitTo(copy.memoryLabel, formatMemoryLimitLabel(nextMemDown))
                        : copy.atMinimum(copy.memoryLabel)
                    }
                    disabled={Boolean(pendingKind) || nextMemDown === null || nextMemDown >= memLimit}
                    onPress={() => void applyUpdate("memory", nextMemDown)}
                    className={`size-6 items-center justify-center rounded-full border border-input-border/70 ${
                      pendingKind || nextMemDown === null || nextMemDown >= memLimit ? "opacity-35" : "active:opacity-70"
                    }`}
                  >
                    <Text className="text-xs font-medium text-foreground">−</Text>
                  </Pressable>
                  {pendingKind === "memory" ? <ActivityIndicator size="small" /> : null}
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={
                      nextMemUp !== null && nextMemUp > memLimit
                        ? copy.increaseLimitTo(copy.memoryLabel, formatMemoryLimitLabel(nextMemUp))
                        : copy.atMaximum(copy.memoryLabel)
                    }
                    disabled={Boolean(pendingKind) || nextMemUp === null || nextMemUp <= memLimit}
                    onPress={() => void applyUpdate("memory", nextMemUp)}
                    className={`size-6 items-center justify-center rounded-full border border-input-border/70 ${
                      pendingKind || nextMemUp === null || nextMemUp <= memLimit ? "opacity-35" : "active:opacity-70"
                    }`}
                  >
                    <Text className="text-xs font-medium text-foreground">+</Text>
                  </Pressable>
                </View>
              ) : null}
            </View>
          </View>
          <View className="h-1 w-full overflow-hidden rounded-full bg-muted/40">
            <View
              className="h-full rounded-full bg-foreground/70"
              style={{ width: `${memPct}%` }}
            />
          </View>
        </View>
      ) : null}

      {errorText ? (
        <View
          accessibilityRole="alert"
          className="min-w-0 flex-row items-center justify-between gap-2 rounded-lg border border-red-500/40 bg-red-500/10 px-2.5 py-1.5"
        >
          <Text numberOfLines={2} className="min-w-0 flex-1 text-xs text-red-400">
            {errorText}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copy.dismissError}
            onPress={() => setErrorText(null)}
            className="shrink-0 px-1"
          >
            <Text className="text-sm text-red-400">×</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
