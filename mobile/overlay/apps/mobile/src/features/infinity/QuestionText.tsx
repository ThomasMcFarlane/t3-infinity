import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { Alert, Linking, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import { elapsed } from "./attention";
import { parseInlineMarkdown, parseMarkdownBlocks, type InlineNode } from "./markdown";

export const ThreadLink = createContext<
  (params: { environmentId: string; threadId: string }) => void
>(() => {});

function renderInlineNodes(
  nodes: InlineNode[],
  navigate: (params: { environmentId: string; threadId: string }) => void,
  keyPrefix: string,
): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.type) {
      case "text":
        return node.text;
      case "code":
        return (
          <Text
            key={key}
            className="rounded bg-subtle px-1 font-mono text-xs text-foreground"
          >
            {node.text}
          </Text>
        );
      case "bold":
        return (
          <Text key={key} className="font-t3-bold">
            {renderInlineNodes(node.children, navigate, `${key}-b`)}
          </Text>
        );
      case "italic":
        return (
          <Text key={key} style={{ fontStyle: "italic" }}>
            {renderInlineNodes(node.children, navigate, `${key}-i`)}
          </Text>
        );
      case "strike":
        return (
          <Text key={key} style={{ textDecorationLine: "line-through" }}>
            {renderInlineNodes(node.children, navigate, `${key}-s`)}
          </Text>
        );
      case "link": {
        const thread = node.href.toLowerCase().startsWith("t3-thread:")
          ? parseT3ThreadHref(node.href)
          : null;
        if (thread && !thread.ok) return node.text;
        return (
          <Text
            key={key}
            accessibilityRole="link"
            className="text-primary-text underline"
            onPress={(event) => {
              event.stopPropagation();
              if (thread?.ok) {
                navigate({ environmentId: thread.environmentId, threadId: thread.threadId });
              } else {
                void Linking.openURL(node.href).catch(() =>
                  Alert.alert("Could not open link", node.href),
                );
              }
            }}
          >
            {node.text}
          </Text>
        );
      }
    }
  });
}

import { canonicalizeMediaComparisonKey } from "./momento-api-client.mjs";

const MD_IMAGE_RE = /!\[[^\]]*\]\(([^)]+)\)/g;

function stripMarkdownImageTitle(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (!trimmed) return "";
  if (trimmed.startsWith("<")) {
    const closeAngle = trimmed.indexOf(">", 1);
    if (closeAngle !== -1) return trimmed.slice(1, closeAngle).trim();
  }
  const titleMatch = trimmed.match(/^(\S+)\s+(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:\\.|[^)\\])*\))$/);
  return titleMatch ? titleMatch[1] ?? trimmed : trimmed;
}

export function stripExcludedMarkdownImages(
  source: string,
  excludeImageKeys?: ReadonlySet<string> | null,
  allowedOrigin?: string | null,
): string {
  if (!source || !source.includes("![") || !excludeImageKeys || excludeImageKeys.size === 0) {
    return source;
  }
  return source
    .replace(MD_IMAGE_RE, (fullMatch, rawTarget: string) => {
      const target = stripMarkdownImageTitle(rawTarget);
      const key = canonicalizeMediaComparisonKey(target, allowedOrigin ?? null);
      return key && excludeImageKeys.has(key) ? "" : fullMatch;
    })
    .replace(/\n{3,}/g, "\n\n");
}

export function QuestionText({
  children,
  className,
  inline = false,
  excludeImageKeys = null,
  allowedOrigin = null,
}: {
  children?: string;
  className?: string;
  inline?: boolean;
  excludeImageKeys?: ReadonlySet<string> | null;
  allowedOrigin?: string | null;
}) {
  const navigate = useContext(ThreadLink);
  const rawInput = typeof children === "string" ? children : "";
  const raw = stripExcludedMarkdownImages(rawInput, excludeImageKeys, allowedOrigin);
  if (!raw.trim()) return null;

  if (inline) {
    return (
      <Text className={`min-w-0 shrink ${className ?? "text-sm leading-5 text-foreground"}`} selectable>
        {renderInlineNodes(parseInlineMarkdown(raw), navigate, "il")}
      </Text>
    );
  }

  const blocks = parseMarkdownBlocks(raw);
  if (blocks.length === 1 && blocks[0]?.type === "paragraph") {
    return (
      <Text className={`min-w-0 shrink ${className ?? "text-sm leading-5 text-foreground"}`} selectable>
        {renderInlineNodes(blocks[0].children, navigate, "p0")}
      </Text>
    );
  }

  return (
    <View className="min-w-0 gap-1.5">
      {blocks.map((block, bIdx) => {
        const key = `b-${bIdx}`;
        switch (block.type) {
          case "heading": {
            const sizeClass =
              block.level <= 2 ? "text-base font-t3-bold" : "text-sm font-t3-bold";
            return (
              <Text
                key={key}
                selectable
                className={`min-w-0 shrink ${sizeClass} text-foreground`}
              >
                {renderInlineNodes(block.children, navigate, key)}
              </Text>
            );
          }
          case "code_block":
            return (
              <View
                key={key}
                className="min-w-0 overflow-hidden rounded-xl border border-input-border bg-subtle/80"
              >
                {!!block.lang && (
                  <View className="border-b border-input-border/60 px-2.5 py-1">
                    <Text className="font-mono text-[11px] text-foreground-muted">
                      {block.lang}
                    </Text>
                  </View>
                )}
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={{ padding: 10 }}
                >
                  <Text selectable className="font-mono text-xs leading-4 text-foreground">
                    {block.code}
                  </Text>
                </ScrollView>
              </View>
            );
          case "blockquote":
            return (
              <View key={key} className="min-w-0 border-l-2 border-input-border pl-2.5">
                <Text selectable className="min-w-0 shrink text-sm leading-5 text-foreground-muted">
                  {renderInlineNodes(block.children, navigate, key)}
                </Text>
              </View>
            );
          case "list":
            return (
              <View key={key} className="min-w-0 gap-1 pl-1">
                {block.items.map((item, itemIdx) => (
                  <View key={`${key}-li-${itemIdx}`} className="min-w-0 flex-row items-start gap-1.5">
                    <Text className="shrink-0 text-sm leading-5 text-foreground-muted">
                      {item.marker}
                    </Text>
                    <Text
                      selectable
                      className={`min-w-0 flex-1 ${className ?? "text-sm leading-5 text-foreground"}`}
                    >
                      {renderInlineNodes(item.children, navigate, `${key}-li-${itemIdx}`)}
                    </Text>
                  </View>
                ))}
              </View>
            );
          case "hr":
            return <View key={key} className="my-1 h-px bg-input-border/60" />;
          case "paragraph":
            return (
              <Text
                key={key}
                selectable
                className={`min-w-0 shrink ${className ?? "text-sm leading-5 text-foreground"}`}
              >
                {renderInlineNodes(block.children, navigate, key)}
              </Text>
            );
        }
      })}
    </View>
  );
}

export function Asked({ at, exact = false }: { at?: string; exact?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(timer);
  }, []);
  if (!at || !Number.isFinite(Date.parse(at))) return null;
  const date = new Date(at);
  const label = date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "long" });
  const age = now - date.getTime() < 60_000 ? "just now" : elapsed(at, now).split(" ")[0] + " ago";
  return (
    <Text className="text-xs text-foreground-muted" accessibilityLabel={"Asked " + label}>
      Asked {age}
      {exact ? " · " + label : ""}
    </Text>
  );
}
