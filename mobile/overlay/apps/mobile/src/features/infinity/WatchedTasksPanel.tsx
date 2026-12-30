import { useEffect, useState } from "react";
import { Linking, Pressable, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { WATCHED_ISSUES_DEFAULT_LIMIT } from "./momento-api-client.mjs";
import { useWatchedTasks } from "./useWatchedTasks";
import {
  formatWatchedTaskBadge,
  getWatchedTaskBadgeTone,
  getWatchedTasksCopy,
  partitionWatchedIssues,
  resolveWatchedTasksLocale,
  safeWatchedTaskUrl,
  type WatchedIssue,
  type WatchedTaskBadgeTone,
} from "./watchedTasks";

function badgeColors(tone: WatchedTaskBadgeTone, dark: boolean) {
  switch (tone) {
    case "active":
      return {
        fg: dark ? "#38bdf8" : "#0284c7",
        bg: dark ? "rgba(56,189,248,0.14)" : "rgba(2,132,199,0.10)",
        border: dark ? "rgba(56,189,248,0.32)" : "rgba(2,132,199,0.28)",
      };
    case "ready":
      return {
        fg: dark ? "#a78bfa" : "#6d28d9",
        bg: dark ? "rgba(167,139,250,0.14)" : "rgba(109,40,217,0.10)",
        border: dark ? "rgba(167,139,250,0.32)" : "rgba(109,40,217,0.28)",
      };
    case "blocked":
      return {
        fg: dark ? "#f87171" : "#b91c1c",
        bg: dark ? "rgba(239,68,68,0.14)" : "rgba(185,28,28,0.10)",
        border: dark ? "rgba(239,68,68,0.32)" : "rgba(185,28,28,0.28)",
      };
    case "waiting":
      return {
        fg: dark ? "#fbbf24" : "#a16207",
        bg: dark ? "rgba(251,191,36,0.14)" : "rgba(161,98,7,0.10)",
        border: dark ? "rgba(251,191,36,0.32)" : "rgba(161,98,7,0.28)",
      };
    case "done":
      return {
        fg: dark ? "#34d399" : "#047857",
        bg: dark ? "rgba(52,211,153,0.12)" : "rgba(4,120,87,0.10)",
        border: dark ? "rgba(52,211,153,0.28)" : "rgba(4,120,87,0.24)",
      };
    default:
      return {
        fg: dark ? "#a1a1aa" : "#52525b",
        bg: dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.06)",
        border: dark ? "rgba(255,255,255,0.18)" : "rgba(0,0,0,0.14)",
      };
  }
}

export function WatchedTasksPanel({
  threadId,
  locale: explicitLocale,
}: {
  readonly threadId?: string | null;
  readonly locale?: string | null;
}) {
  const dark = useControlTheme().colorScheme === "dark";
  const formattingLocale = useFormattingLocale();
  const locale = resolveWatchedTasksLocale(explicitLocale ?? formattingLocale);
  const copy = getWatchedTasksCopy(locale);
  const cleanThreadId = typeof threadId === "string" ? threadId.trim() : "";
  const { items, loading, syncPaused, origin, truncated } = useWatchedTasks(cleanThreadId);
  const [completedExpanded, setCompletedExpanded] = useState(false);

  useEffect(() => {
    setCompletedExpanded(false);
  }, [cleanThreadId]);

  if (!cleanThreadId) return null;

  const { active, completed } = partitionWatchedIssues(items);
  const cardBg = dark ? "rgba(24,24,27,0.92)" : "rgba(255,255,255,0.96)";
  const cardBorder = dark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.10)";
  const rowBg = dark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.03)";
  const mutedFg = dark ? "#a1a1aa" : "#52525b";
  const primaryFg = dark ? "#f4f4f5" : "#18181b";

  const renderRow = (item: WatchedIssue, keyPrefix: string) => {
    const itemId = item.issue_id || item.id || "";
    const refText = item.ref || itemId;
    const titleText = item.title || refText;
    const badgeText = formatWatchedTaskBadge(item.status, item.priority, locale);
    const tone = getWatchedTaskBadgeTone(item.status);
    const colors = badgeColors(tone, dark);
    const safeUrl = safeWatchedTaskUrl(item.url, origin);
    const openQuestions = Number(item.open_question_count) > 0 ? Math.floor(item.open_question_count) : 0;
    const waitingColors = badgeColors("waiting", dark);

    const content = (
      <View
        style={{
          minWidth: 0,
          flexShrink: 1,
          gap: 3,
          paddingHorizontal: 8,
          paddingVertical: 6,
          borderRadius: 8,
          backgroundColor: rowBg,
          opacity: keyPrefix === "done" ? 0.8 : 1,
        }}
      >
        <View
          style={{
            flexDirection: "row",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 6,
            minWidth: 0,
          }}
        >
          <Text
            numberOfLines={1}
            style={{
              minWidth: 0,
              flexShrink: 1,
              fontSize: 11,
              fontWeight: "500",
              color: mutedFg,
            }}
          >
            {refText}
          </Text>
          <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
            {openQuestions > 0 ? (
              <View
                style={{
                  paddingHorizontal: 6,
                  paddingVertical: 1,
                  borderRadius: 999,
                  borderWidth: 1,
                  borderColor: waitingColors.border,
                  backgroundColor: waitingColors.bg,
                }}
              >
                <Text style={{ fontSize: 10, fontWeight: "600", color: waitingColors.fg }}>
                  {copy.openQuestions(openQuestions)}
                </Text>
              </View>
            ) : null}
            <View
              style={{
                paddingHorizontal: 6,
                paddingVertical: 1,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: colors.bg,
              }}
            >
              <Text style={{ fontSize: 10, fontWeight: "600", color: colors.fg }}>
                {badgeText}
              </Text>
            </View>
          </View>
        </View>
        <Text
          style={{
            minWidth: 0,
            flexShrink: 1,
            fontSize: 12,
            fontWeight: "500",
            color: primaryFg,
          }}
        >
          {titleText}
        </Text>
      </View>
    );

    if (safeUrl) {
      return (
        <Pressable
          key={`${keyPrefix}:${itemId}`}
          accessibilityRole="link"
          accessibilityLabel={`${refText} ${titleText} ${badgeText}`}
          onPress={() => {
            void Linking.openURL(safeUrl);
          }}
          style={{ minWidth: 0, flexShrink: 1 }}
        >
          {content}
        </Pressable>
      );
    }

    return (
      <View key={`${keyPrefix}:${itemId}`} style={{ minWidth: 0, flexShrink: 1 }}>
        {content}
      </View>
    );
  };

  const blockedColors = badgeColors("blocked", dark);

  return (
    <View
      accessibilityLabel={copy.title}
      style={{
        minWidth: 0,
        flexShrink: 1,
        gap: 6,
        padding: 8,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: cardBorder,
        backgroundColor: cardBg,
      }}
    >
      <View
        style={{
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          minWidth: 0,
          paddingHorizontal: 4,
        }}
      >
        <Text
          numberOfLines={1}
          style={{ minWidth: 0, flexShrink: 1, fontSize: 12, fontWeight: "600", color: mutedFg }}
        >
          {copy.title}
        </Text>
        <View style={{ flexDirection: "row", alignItems: "center", gap: 6, flexShrink: 0 }}>
          {syncPaused ? (
            <View
              style={{
                paddingHorizontal: 6,
                paddingVertical: 1,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: blockedColors.border,
                backgroundColor: blockedColors.bg,
              }}
            >
              <Text style={{ fontSize: 10, fontWeight: "600", color: blockedColors.fg }}>
                {copy.syncPaused}
              </Text>
            </View>
          ) : null}
          <Text style={{ fontSize: 11, fontWeight: "500", color: mutedFg }}>
            {String(active.length)}
          </Text>
        </View>
      </View>

      {loading && items.length === 0 ? (
        <Text style={{ paddingHorizontal: 6, paddingVertical: 2, fontSize: 12, color: mutedFg }}>
          {copy.loading}
        </Text>
      ) : null}

      {!loading && !syncPaused && active.length === 0 && completed.length === 0 ? (
        <Text style={{ paddingHorizontal: 6, paddingVertical: 2, fontSize: 12, color: mutedFg }}>
          {copy.empty}
        </Text>
      ) : null}

      {active.length > 0 ? (
        <View style={{ gap: 4, minWidth: 0 }}>
          {active.map((item) => renderRow(item, "active"))}
        </View>
      ) : null}

      {completed.length > 0 ? (
        <View
          style={{
            gap: 4,
            minWidth: 0,
            paddingTop: 4,
            borderTopWidth: 1,
            borderTopColor: dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.08)",
          }}
        >
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: completedExpanded }}
            onPress={() => setCompletedExpanded((open) => !open)}
            style={{
              flexDirection: "row",
              alignItems: "center",
              justifyContent: "space-between",
              paddingHorizontal: 6,
              minHeight: 24,
              borderRadius: 6,
            }}
          >
            <Text style={{ fontSize: 11, fontWeight: "500", color: mutedFg }}>
              {copy.completedToggle(completed.length)}
            </Text>
            <Text style={{ fontSize: 13, color: mutedFg }}>
              {completedExpanded ? "⌄" : "›"}
            </Text>
          </Pressable>
          {completedExpanded ? (
            <View style={{ gap: 4, minWidth: 0 }}>
              {completed.map((item) => renderRow(item, "done"))}
            </View>
          ) : null}
        </View>
      ) : null}

      {truncated ? (
        <Text style={{ paddingHorizontal: 6, paddingTop: 2, fontSize: 11, color: mutedFg }}>
          {copy.truncated(WATCHED_ISSUES_DEFAULT_LIMIT)}
        </Text>
      ) : null}
    </View>
  );
}
