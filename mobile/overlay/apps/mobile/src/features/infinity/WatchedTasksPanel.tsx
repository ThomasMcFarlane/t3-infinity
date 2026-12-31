import { useEffect, useState } from "react";
import { Linking, Modal, Pressable, View } from "react-native";
import { Circle, Path, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { WATCHED_ISSUES_DEFAULT_LIMIT } from "./momento-api-client.mjs";
import { useWatchedTasks } from "./useWatchedTasks";
import {
  buildWatchedIssuesTree,
  formatWatchedTaskEta,
  formatWatchedTaskEtaDetail,
  formatWatchedTaskIconTooltip,
  formatWatchedTaskPriority,
  formatWatchedTaskStatus,
  getWatchedIssueLeaseSummary,
  getWatchedTaskBadgeTone,
  getWatchedTaskPriorityTone,
  getWatchedTaskProgressRing,
  getWatchedTasksCopy,
  resolveWatchedTasksLocale,
  safeWatchedTaskUrl,
  type WatchedIssue,
  type WatchedIssueTreeNode,
  type WatchedTaskBadgeTone,
  type WatchedTaskPriorityTone,
  type WatchedTaskRingTone,
} from "./watchedTasks";

const RING_RADIUS = 9;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;

function badgeColors(tone: WatchedTaskBadgeTone | "expired", dark: boolean) {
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
    case "expired":
      return {
        fg: dark ? "#fdba74" : "#c2410c",
        bg: dark ? "rgba(249,115,22,0.18)" : "rgba(234,88,12,0.12)",
        border: dark ? "rgba(251,146,60,0.42)" : "rgba(234,88,12,0.36)",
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

function priorityColors(tone: WatchedTaskPriorityTone, dark: boolean) {
  switch (tone) {
    case "p0":
      return {
        fg: dark ? "#fca5a5" : "#b91c1c",
        bg: dark ? "rgba(239,68,68,0.16)" : "rgba(185,28,28,0.10)",
        border: dark ? "rgba(248,113,113,0.36)" : "rgba(185,28,28,0.30)",
      };
    case "p1":
      return {
        fg: dark ? "#fdba74" : "#c2410c",
        bg: dark ? "rgba(249,115,22,0.14)" : "rgba(234,88,12,0.10)",
        border: dark ? "rgba(251,146,60,0.34)" : "rgba(234,88,12,0.28)",
      };
    case "p2":
      return {
        fg: dark ? "#7dd3fc" : "#0369a1",
        bg: dark ? "rgba(56,189,248,0.12)" : "rgba(2,132,199,0.10)",
        border: dark ? "rgba(56,189,248,0.30)" : "rgba(2,132,199,0.26)",
      };
    default:
      return badgeColors("neutral", dark);
  }
}

function ProgressRing({
  percent,
  tone,
  dark,
  accessibilityLabel,
}: {
  readonly percent: number;
  readonly tone: WatchedTaskRingTone;
  readonly dark: boolean;
  readonly accessibilityLabel?: string;
}) {
  const colors = badgeColors(tone, dark);
  const trackColor = dark ? "rgba(255,255,255,0.16)" : "rgba(0,0,0,0.14)";
  const dashOffset = RING_CIRCUMFERENCE * (1 - percent / 100);

  return (
    <View
      accessibilityRole={accessibilityLabel ? "image" : undefined}
      accessibilityLabel={accessibilityLabel}
      style={{ width: 20, height: 20, flexShrink: 0, marginTop: 1 }}
    >
      <Svg width={20} height={20} viewBox="0 0 24 24">
        <Circle cx={12} cy={12} r={RING_RADIUS} fill="none" stroke={trackColor} strokeWidth={2.2} />
        {percent > 0 ? (
          <Circle
            cx={12}
            cy={12}
            r={RING_RADIUS}
            fill="none"
            stroke={colors.fg}
            strokeWidth={2.2}
            strokeLinecap="round"
            strokeDasharray={`${RING_CIRCUMFERENCE.toFixed(2)} ${RING_CIRCUMFERENCE.toFixed(2)}`}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 12 12)"
          />
        ) : null}
        {tone === "expired" ? (
          <Path d="M12 8v5M12 16.5v.01" stroke={colors.fg} strokeWidth={2.2} strokeLinecap="round" />
        ) : tone === "blocked" ? (
          <Path d="M9 9l6 6M15 9l-6 6" stroke={colors.fg} strokeWidth={2} strokeLinecap="round" />
        ) : tone === "done" || tone === "ready" ? (
          <Path
            d="M8.5 12.2l2.4 2.4 4.8-5"
            fill="none"
            stroke={colors.fg}
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : tone === "active" ? (
          <Circle cx={12} cy={12} r={3.2} fill={colors.fg} />
        ) : tone === "waiting" ? (
          <Path
            d="M12 8.2V12l2.5 1.8"
            fill="none"
            stroke={colors.fg}
            strokeWidth={1.9}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ) : (
          <Circle cx={12} cy={12} r={2.5} fill="none" stroke={colors.fg} strokeWidth={1.6} />
        )}
      </Svg>
    </View>
  );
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
  const [expandedParentIds, setExpandedParentIds] = useState<ReadonlySet<string>>(() => new Set());
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    setCompletedExpanded(false);
    setExpandedParentIds(new Set());
    setSelectedTaskId(null);
  }, [cleanThreadId]);

  useEffect(() => {
    setNowMs(Date.now());
  }, [items]);

  if (!cleanThreadId) return null;

  const { active, completed } = buildWatchedIssuesTree(items);
  const cardBorder = dark ? "rgba(255,255,255,0.10)" : "rgba(0,0,0,0.10)";
  const dividerColor = dark ? "rgba(255,255,255,0.08)" : "rgba(0,0,0,0.08)";
  const hoverBg = dark ? "rgba(255,255,255,0.06)" : "rgba(0,0,0,0.04)";
  const mutedFg = dark ? "#a1a1aa" : "#52525b";
  const primaryFg = dark ? "#f4f4f5" : "#18181b";
  const sheetBg = dark ? "#18181b" : "#ffffff";

  const toggleParentExpanded = (parentId: string) => {
    if (!parentId) return;
    setExpandedParentIds((prev) => {
      const next = new Set(prev);
      if (next.has(parentId)) next.delete(parentId);
      else next.add(parentId);
      return next;
    });
  };

  const renderBadge = (label: string, colors: { fg: string; bg: string; border: string }, mono = false) => (
    <View
      style={{
        paddingHorizontal: 5,
        paddingVertical: 1,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: colors.border,
        backgroundColor: colors.bg,
      }}
    >
      <Text
        style={{
          fontSize: 9.5,
          fontWeight: "600",
          color: colors.fg,
          fontVariant: mono ? ["tabular-nums"] : undefined,
        }}
      >
        {label}
      </Text>
    </View>
  );

  const renderRow = (node: WatchedIssueTreeNode<WatchedIssue>, keyPrefix: string, depth = 0, showDivider = false) => {
    const item = node.item;
    const hasChildren = node.children.length > 0;
    const itemId = item.issue_id || item.id || "";
    const refText = item.ref || itemId;
    const titleText = item.title || refText;
    const priorityLabel = formatWatchedTaskPriority(item.priority);
    const pColors = priorityColors(getWatchedTaskPriorityTone(item.priority), dark);
    const expiredColors = badgeColors("expired", dark);
    const waitingColors = badgeColors("waiting", dark);
    const ring = getWatchedTaskProgressRing(item, nowMs, hasChildren ? node : null);
    const iconTooltip = formatWatchedTaskIconTooltip(item, ring, locale);
    const etaText = formatWatchedTaskEta(item.eta, locale, nowMs);
    const openQuestions = Number(item.open_question_count) > 0 ? Math.floor(item.open_question_count) : 0;
    const isExpanded = hasChildren && expandedParentIds.has(itemId);
    const hasMetaLeft = Boolean(etaText || ring.leaseExpired || openQuestions > 0);
    const hasRow2 = Boolean(hasMetaLeft || refText);
    const indentPx = depth > 0 ? Math.min(depth, 4) * 18 + 6 : 6;

    return (
      <View
        key={`${keyPrefix}:${itemId}`}
        style={{
          minWidth: 0,
          borderTopWidth: showDivider ? 1 : 0,
          borderTopColor: dividerColor,
        }}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${refText} ${titleText} ${iconTooltip}${priorityLabel ? ` ${priorityLabel}` : ""}`}
          onPress={() => setSelectedTaskId(itemId)}
          style={({ pressed }) => ({
            flexDirection: "row",
            alignItems: "flex-start",
            gap: 8,
            minWidth: 0,
            flexShrink: 1,
            paddingLeft: indentPx,
            paddingRight: 6,
            paddingVertical: 7,
            backgroundColor: pressed ? hoverBg : "transparent",
            opacity: keyPrefix === "done" ? 0.8 : 1,
          })}
        >
          <ProgressRing percent={ring.percent} tone={ring.tone} dark={dark} accessibilityLabel={iconTooltip} />
          <View style={{ flex: 1, minWidth: 0, flexShrink: 1, gap: 3 }}>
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
                ellipsizeMode="tail"
                style={{
                  flex: 1,
                  minWidth: 0,
                  flexShrink: 1,
                  fontSize: 12,
                  fontWeight: "500",
                  color: primaryFg,
                }}
              >
                {titleText}
              </Text>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4, flexShrink: 0 }}>
                {priorityLabel ? renderBadge(priorityLabel, pColors, true) : null}
                {hasChildren ? (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityState={{ expanded: isExpanded }}
                    accessibilityLabel={isExpanded ? copy.collapseSubtasks(titleText) : copy.expandSubtasks(titleText)}
                    onPress={(evt) => {
                      evt.stopPropagation?.();
                      toggleParentExpanded(itemId);
                    }}
                    hitSlop={6}
                    style={({ pressed }) => ({
                      flexDirection: "row",
                      alignItems: "center",
                      gap: 2,
                      paddingHorizontal: 4,
                      paddingVertical: 1,
                      borderRadius: 4,
                      backgroundColor: pressed ? hoverBg : "transparent",
                    })}
                  >
                    <Text style={{ fontSize: 10, color: mutedFg, fontVariant: ["tabular-nums"] }}>
                      {copy.subtaskCount(node.doneChildCount, node.childCount)}
                    </Text>
                    <Text style={{ fontSize: 12, color: mutedFg, lineHeight: 13 }}>
                      {isExpanded ? "⌄" : "›"}
                    </Text>
                  </Pressable>
                ) : null}
              </View>
            </View>
            {hasRow2 ? (
              <View
                style={{
                  flexDirection: "row",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                  minWidth: 0,
                }}
              >
                <View style={{ flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, flex: 1 }}>
                  {etaText ? (
                    <Text
                      numberOfLines={1}
                      style={{ fontSize: 10, color: mutedFg, fontVariant: ["tabular-nums"], flexShrink: 1 }}
                    >
                      {etaText}
                    </Text>
                  ) : null}
                  {ring.leaseExpired ? (
                    <Text style={{ fontSize: 10, fontWeight: "500", color: expiredColors.fg, flexShrink: 0 }}>
                      {copy.leaseExpired}
                    </Text>
                  ) : null}
                  {openQuestions > 0 ? (
                    <Text style={{ fontSize: 10, color: waitingColors.fg, fontVariant: ["tabular-nums"], flexShrink: 0 }}>
                      {copy.openQuestions(openQuestions)}
                    </Text>
                  ) : null}
                </View>
                {refText ? (
                  <Text
                    numberOfLines={1}
                    ellipsizeMode="tail"
                    style={{
                      minWidth: 0,
                      flexShrink: 1,
                      textAlign: "right",
                      fontSize: 10,
                      fontWeight: "500",
                      color: mutedFg,
                      fontVariant: ["tabular-nums"],
                    }}
                  >
                    {refText}
                  </Text>
                ) : null}
              </View>
            ) : null}
          </View>
        </Pressable>
        {hasChildren && isExpanded ? (
          <View style={{ minWidth: 0 }}>
            {node.children.map((childNode) => renderRow(childNode, keyPrefix, depth + 1, true))}
          </View>
        ) : null}
      </View>
    );
  };

  const findTreeNode = (
    nodes: ReadonlyArray<WatchedIssueTreeNode<WatchedIssue>>,
    targetId: string,
  ): WatchedIssueTreeNode<WatchedIssue> | null => {
    for (const entry of nodes) {
      if ((entry.item.issue_id || entry.item.id || "") === targetId) return entry;
      if (entry.children.length > 0) {
        const nested = findTreeNode(entry.children, targetId);
        if (nested) return nested;
      }
    }
    return null;
  };

  const renderDetailModal = () => {
    const selectedNode = selectedTaskId
      ? findTreeNode(active, selectedTaskId) ?? findTreeNode(completed, selectedTaskId)
      : null;
    const selectedItem = selectedNode
      ? selectedNode.item
      : (selectedTaskId
        ? items.find((entry) => (entry.issue_id || entry.id || "") === selectedTaskId) ?? null
        : null);
    if (!selectedItem) return null;
    const itemId = selectedItem.issue_id || selectedItem.id || "";
    const refText = selectedItem.ref || itemId;
    const titleText = selectedItem.title || refText;
    const statusLabel = formatWatchedTaskStatus(selectedItem.status, locale);
    const statusColors = badgeColors(getWatchedTaskBadgeTone(selectedItem.status), dark);
    const priorityLabel = formatWatchedTaskPriority(selectedItem.priority);
    const pColors = priorityColors(getWatchedTaskPriorityTone(selectedItem.priority), dark);
    const expiredColors = badgeColors("expired", dark);
    const ring = getWatchedTaskProgressRing(
      selectedItem,
      nowMs,
      selectedNode && selectedNode.childCount > 0 ? selectedNode : null,
    );
    const leaseSummary = getWatchedIssueLeaseSummary(selectedItem, locale, nowMs);
    const etaDetail = formatWatchedTaskEtaDetail(selectedItem.eta, locale, nowMs);
    const openQuestions = Number(selectedItem.open_question_count) > 0 ? Math.floor(selectedItem.open_question_count) : 0;
    const safeUrl = safeWatchedTaskUrl(selectedItem.url, origin);

    return (
      <Modal
        transparent
        visible
        animationType="fade"
        onRequestClose={() => setSelectedTaskId(null)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copy.close}
          onPress={() => setSelectedTaskId(null)}
          style={{
            flex: 1,
            justifyContent: "flex-end",
            backgroundColor: "rgba(0,0,0,0.48)",
            padding: 16,
          }}
        >
          <Pressable
            onPress={(e) => e.stopPropagation?.()}
            style={{
              gap: 10,
              padding: 16,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: cardBorder,
              backgroundColor: sheetBg,
            }}
          >
            <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
              <Text style={{ fontSize: 11, fontWeight: "600", color: mutedFg, fontVariant: ["tabular-nums"] }}>
                {refText}
              </Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={copy.close}
                onPress={() => setSelectedTaskId(null)}
                style={{ paddingHorizontal: 8, paddingVertical: 4 }}
              >
                <Text style={{ fontSize: 16, color: mutedFg }}>×</Text>
              </Pressable>
            </View>
            <Text style={{ fontSize: 14, fontWeight: "600", color: primaryFg, lineHeight: 20 }}>
              {titleText}
            </Text>
            <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
              {renderBadge(statusLabel, statusColors)}
              {leaseSummary.expired ? renderBadge(copy.leaseExpired, expiredColors) : null}
              {priorityLabel ? renderBadge(priorityLabel, pColors, true) : null}
            </View>
            <View style={{ gap: 6 }}>
              {ring.explicit || ring.fromChildren ? (
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                  <Text style={{ fontSize: 12, color: mutedFg }}>{copy.progressLabel}</Text>
                  <Text style={{ fontSize: 12, fontWeight: "500", color: primaryFg, fontVariant: ["tabular-nums"] }}>
                    {`${ring.percent}%`}
                  </Text>
                </View>
              ) : null}
              {etaDetail ? (
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                  <Text style={{ fontSize: 12, color: mutedFg }}>{copy.etaLabel}</Text>
                  <Text style={{ flex: 1, textAlign: "right", fontSize: 12, color: primaryFg }}>
                    {etaDetail}
                  </Text>
                </View>
              ) : null}
              {leaseSummary.hasInfo ? (
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                  <Text style={{ fontSize: 12, color: mutedFg }}>{copy.leaseLabel}</Text>
                  <Text
                    style={{
                      flex: 1,
                      textAlign: "right",
                      fontSize: 12,
                      fontWeight: leaseSummary.expired ? "600" : "400",
                      color: leaseSummary.expired ? expiredColors.fg : primaryFg,
                    }}
                  >
                    {leaseSummary.detailText}
                  </Text>
                </View>
              ) : null}
              {openQuestions > 0 ? (
                <View style={{ flexDirection: "row", justifyContent: "space-between", gap: 12 }}>
                  <Text style={{ fontSize: 12, color: mutedFg }}>{copy.questionsLabel}</Text>
                  <Text style={{ fontSize: 12, color: primaryFg, fontVariant: ["tabular-nums"] }}>
                    {String(openQuestions)}
                  </Text>
                </View>
              ) : null}
            </View>
            {safeUrl ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={copy.openInMomento}
                onPress={() => {
                  setSelectedTaskId(null);
                  void Linking.openURL(safeUrl);
                }}
                style={{
                  alignItems: "center",
                  justifyContent: "center",
                  paddingVertical: 10,
                  borderRadius: 10,
                  borderWidth: 1,
                  borderColor: cardBorder,
                  backgroundColor: hoverBg,
                }}
              >
                <Text style={{ fontSize: 13, fontWeight: "600", color: primaryFg }}>
                  {copy.openInMomento}
                </Text>
              </Pressable>
            ) : null}
          </Pressable>
        </Pressable>
      </Modal>
    );
  };

  const blockedColors = badgeColors("blocked", dark);

  return (
    <View
      accessibilityLabel={copy.title}
      style={{
        minWidth: 0,
        flexShrink: 1,
        gap: 4,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: dividerColor,
        backgroundColor: "transparent",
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
        <View style={{ minWidth: 0 }}>
          {active.map((node, index) => renderRow(node, "active", 0, index > 0))}
        </View>
      ) : null}

      {completed.length > 0 ? (
        <View
          style={{
            gap: 2,
            minWidth: 0,
            paddingTop: 4,
            borderTopWidth: 1,
            borderTopColor: dividerColor,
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
            <View style={{ minWidth: 0 }}>
              {completed.map((node, index) => renderRow(node, "done", 0, index > 0))}
            </View>
          ) : null}
        </View>
      ) : null}

      {truncated ? (
        <Text style={{ paddingHorizontal: 6, paddingTop: 2, fontSize: 11, color: mutedFg }}>
          {copy.truncated(WATCHED_ISSUES_DEFAULT_LIMIT)}
        </Text>
      ) : null}

      {renderDetailModal()}
    </View>
  );
}
