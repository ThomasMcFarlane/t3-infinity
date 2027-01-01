import { createContext, memo, useContext, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Alert, Linking, Pressable, ScrollView, View } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import { elapsed } from "./attention";
import {
  computeMobileTableColumnWidths,
  parseInlineMarkdown,
  parseMarkdownBlocks,
  stripMdxJsxComments,
  type InlineNode,
  type MarkdownBlock,
} from "./markdown";
import { getPillCopy, type PillCopy } from "./pillI18n";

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
      case "mdx_badge":
        return (
          <Text
            key={key}
            className="rounded-full bg-subtle px-1.5 py-0.5 text-[11px] font-t3-medium text-foreground"
          >
            {` ${node.label} `}
          </Text>
        );
      case "mdx_blocked":
        return (
          <Text
            key={key}
            className="rounded bg-subtle px-1 text-[11px] italic text-foreground-muted"
          >
            {"[Blocked HTML element]"}
          </Text>
        );
    }
  });
}

import { canonicalizeMediaComparisonKey } from "./momento-api-client.mjs";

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

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})/;

function isClosingFenceLine(line: string, fenceChar: string, fenceLen: number): boolean {
  let pos = 0;
  while (pos < line.length && pos < 3 && line[pos] === " ") pos += 1;
  let count = 0;
  while (pos + count < line.length && line[pos + count] === fenceChar) count += 1;
  if (count < fenceLen) return false;
  for (let i = pos + count; i < line.length; i += 1) {
    const ch = line[i];
    if (ch !== " " && ch !== "\t" && ch !== "\r") return false;
  }
  return true;
}

function stripInlineExcludedImages(
  line: string,
  excludeImageKeys: ReadonlySet<string>,
  allowedOrigin?: string | null,
): { text: string; stripped: boolean } {
  if (!line.includes("![")) return { text: line, stripped: false };
  const chunks: string[] = [];
  let cursor = 0;
  let i = 0;
  let stripped = false;
  let cachedCloseBracket = -1;
  let cachedCloseParen = -1;
  let cachedOpenImg = -1;

  while (i < line.length) {
    if (cachedOpenImg < i) {
      cachedOpenImg = line.indexOf("![", i);
      if (cachedOpenImg === -1) break;
    }
    const imgStart = cachedOpenImg;
    const altStart = imgStart + 2;

    if (cachedCloseBracket < altStart) {
      cachedCloseBracket = line.indexOf("]", altStart);
      if (cachedCloseBracket === -1) break;
    }
    const closeBracket = cachedCloseBracket;

    // Advance past earlier unclosed `![` if another `![` appears before `]` (strictly O(N)).
    const nextOpenBeforeClose = line.indexOf("![", altStart);
    if (nextOpenBeforeClose !== -1 && nextOpenBeforeClose < closeBracket) {
      cachedOpenImg = nextOpenBeforeClose;
      i = nextOpenBeforeClose;
      continue;
    }

    if (line[closeBracket + 1] !== "(") {
      i = closeBracket + 1;
      continue;
    }

    const targetStart = closeBracket + 2;
    if (cachedCloseParen < targetStart) {
      cachedCloseParen = line.indexOf(")", targetStart);
      if (cachedCloseParen === -1) break;
    }
    const closeParen = cachedCloseParen;
    const imgEnd = closeParen + 1;

    // Preserve linked images: `[![alt](img)](href)`.
    const isLinkedImage = imgStart > 0 && line[imgStart - 1] === "[" && line[imgEnd] === "]" && line[imgEnd + 1] === "(";
    if (isLinkedImage) {
      i = imgEnd;
      continue;
    }

    const rawTarget = line.slice(targetStart, closeParen);
    const target = stripMarkdownImageTitle(rawTarget);
    const key = canonicalizeMediaComparisonKey(target, allowedOrigin ?? null);
    if (key && excludeImageKeys.has(key)) {
      chunks.push(line.slice(cursor, imgStart));
      cursor = imgEnd;
      stripped = true;
    }
    i = imgEnd;
  }

  if (!stripped) return { text: line, stripped: false };
  chunks.push(line.slice(cursor));
  return { text: chunks.join(""), stripped: true };
}

export function stripExcludedMarkdownImages(
  source: string,
  excludeImageKeys?: ReadonlySet<string> | null,
  allowedOrigin?: string | null,
): string {
  if (!source || !excludeImageKeys || excludeImageKeys.size === 0 || !source.includes("![")) {
    return source;
  }

  const lines = source.split("\n");
  const out: string[] = [];
  let fenceChar: string | null = null;
  let fenceLen = 0;
  let strippedAny = false;
  let consecutiveBlankOutside = 0;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? "";
    if (fenceChar !== null) {
      out.push(line);
      if (isClosingFenceLine(line, fenceChar, fenceLen)) {
        fenceChar = null;
        fenceLen = 0;
        consecutiveBlankOutside = 0;
      }
      continue;
    }

    const openMatch = FENCE_OPEN_RE.exec(line);
    if (openMatch && openMatch[1]) {
      fenceChar = openMatch[1][0] ?? null;
      fenceLen = openMatch[1].length;
      consecutiveBlankOutside = 0;
      out.push(line);
      continue;
    }

    const result = stripInlineExcludedImages(line, excludeImageKeys, allowedOrigin);
    if (result.stripped) strippedAny = true;

    const isBlank = result.text.trim() === "";
    if (strippedAny && isBlank) {
      consecutiveBlankOutside += 1;
      if (consecutiveBlankOutside > 1) continue;
    } else {
      consecutiveBlankOutside = isBlank ? consecutiveBlankOutside + 1 : 0;
    }
    out.push(result.text);
  }

  return strippedAny ? out.join("\n") : source;
}

export const QuestionText = memo(QuestionTextInner);

function MdxFoldBlock({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <View className="min-w-0 overflow-hidden rounded-xl border border-input-border/60 bg-subtle/40">
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        onPress={() => setOpen((prev) => !prev)}
        className="flex-row items-center justify-between gap-2 px-2.5 py-1.5 active:opacity-75"
      >
        <Text className="text-[11px] font-t3-medium text-foreground-muted">
          {open ? "▾ " : "▸ "}
          {label}
        </Text>
      </Pressable>
      {open && <View className="border-t border-input-border/50 px-2.5 py-2">{children}</View>}
    </View>
  );
}

function renderMarkdownBlockList(
  blocks: MarkdownBlock[],
  navigate: (params: { environmentId: string; threadId: string }) => void,
  className: string | undefined,
  copy: PillCopy,
  keyPrefix: string,
): ReactNode[] {
  return blocks.map((block, bIdx) => {
    const key = `${keyPrefix}-b-${bIdx}`;
    switch (block.type) {
      case "frontmatter":
        return (
          <MdxFoldBlock key={key} label={`${copy.mdxMetadata} (${block.entries.length})`}>
            <View className="min-w-0 gap-1">
              {block.entries.map((entry, idx) => (
                <View key={`${key}-fm-${idx}`} className="min-w-0 flex-row flex-wrap gap-1.5">
                  <Text className="text-xs font-t3-bold text-foreground-muted">{entry.key}:</Text>
                  <Text selectable className="min-w-0 shrink text-xs text-foreground">
                    {entry.value}
                  </Text>
                </View>
              ))}
            </View>
          </MdxFoldBlock>
        );
      case "mdx_imports":
        return (
          <MdxFoldBlock key={key} label={`${copy.mdxImportsExports} (${block.lines.length})`}>
            <Text selectable className="font-mono text-[11px] leading-4 text-foreground-muted">
              {block.lines.join("\n")}
            </Text>
          </MdxFoldBlock>
        );
      case "mdx_component": {
        const lower = block.tagName.toLowerCase();
        if (lower === "badge" || lower === "pill" || lower === "tag") {
          return (
            <View
              key={key}
              className="self-start rounded-full border border-input-border/70 bg-subtle px-2 py-0.5"
            >
              <Text className="text-[11px] font-t3-medium text-foreground">
                {block.title ?? block.tagName}
              </Text>
            </View>
          );
        }
        if (lower === "accordion" || lower === "details") {
          return (
            <MdxFoldBlock key={key} label={block.title ?? block.tagName}>
              <View className="min-w-0 gap-1.5">
                {renderMarkdownBlockList(block.children, navigate, className, copy, `${key}-acc`)}
              </View>
            </MdxFoldBlock>
          );
        }
        const isWarning = block.variant === "warning" || block.variant === "caution" || lower === "warning" || lower === "caution";
        const isTip = block.variant === "tip" || lower === "tip";
        const isInfo = block.variant === "info" || block.variant === "note" || lower === "info" || lower === "note" || lower === "callout";
        const boxClass = isWarning
          ? "border-amber-500/45 bg-amber-500/10"
          : isTip
            ? "border-emerald-500/40 bg-emerald-500/10"
            : isInfo
              ? "border-blue-500/35 bg-blue-500/10"
              : "border-input-border/70 bg-subtle/40";
        const headerLabel = block.title ?? (isWarning ? copy.mdxWarning : isTip ? copy.mdxTip : isInfo ? copy.mdxNote : block.tagName);
        return (
          <View key={key} className={`min-w-0 gap-1.5 rounded-xl border px-3 py-2 ${boxClass}`}>
            {block.href ? (
              <Text
                accessibilityRole="link"
                className="text-xs font-t3-bold text-primary-text underline"
                onPress={(event) => {
                  event.stopPropagation();
                  void Linking.openURL(block.href!).catch(() =>
                    Alert.alert("Could not open link", block.href!),
                  );
                }}
              >
                {headerLabel}
              </Text>
            ) : (
              <Text className="text-xs font-t3-bold text-foreground">{headerLabel}</Text>
            )}
            {block.children.length > 0 && (
              <View className="min-w-0 gap-1.5">
                {renderMarkdownBlockList(block.children, navigate, className, copy, `${key}-c`)}
              </View>
            )}
          </View>
        );
      }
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
          <View
            key={key}
            className="min-w-0 rounded-lg border border-input-border/60 bg-subtle/40 px-3 py-2"
          >
            <Text selectable className="min-w-0 shrink text-sm leading-5 text-foreground-muted">
              {renderInlineNodes(block.children, navigate, key)}
            </Text>
          </View>
        );
      case "table": {
        const colCount = block.alignments.length;
        const colWidths = computeMobileTableColumnWidths(block.headers, block.rows);
        const cellWidthStyle = (ci: number) => ({
          width: colWidths[ci] ?? 88,
          flexShrink: 0,
        });
        const textAlignStyle = (ci: number) => ({
          textAlign: block.alignments[ci] ?? "left",
        } as const);
        return (
          <View
            key={key}
            className="min-w-0 overflow-hidden rounded-xl border border-input-border/70 bg-subtle/40"
          >
            <ScrollView
              horizontal
              nestedScrollEnabled
              showsHorizontalScrollIndicator
              contentContainerStyle={{ minWidth: "100%" }}
            >
              <View className="min-w-0 flex-col">
                <View className="flex-row border-b border-input-border/70 bg-subtle/90">
                  {block.headers.map((headerCells, ci) => (
                    <View
                      key={`${key}-th-${ci}`}
                      className={`min-w-0 justify-center px-2.5 py-1.5 ${
                        ci < colCount - 1 ? "border-r border-input-border/50" : ""
                      }`}
                      style={cellWidthStyle(ci)}
                    >
                      <Text
                        selectable
                        className="min-w-0 font-t3-bold text-xs leading-4 text-foreground"
                        style={textAlignStyle(ci)}
                      >
                        {renderInlineNodes(headerCells, navigate, `${key}-th-${ci}`)}
                      </Text>
                    </View>
                  ))}
                </View>
                {block.rows.map((row, ri) => (
                  <View
                    key={`${key}-tr-${ri}`}
                    className={`flex-row ${
                      ri < block.rows.length - 1 ? "border-b border-input-border/50" : ""
                    }`}
                  >
                    {block.alignments.map((_, ci) => (
                      <View
                        key={`${key}-td-${ri}-${ci}`}
                        className={`min-w-0 justify-center px-2.5 py-1.5 ${
                          ci < colCount - 1 ? "border-r border-input-border/40" : ""
                        }`}
                        style={cellWidthStyle(ci)}
                      >
                        <Text
                          selectable
                          className="min-w-0 text-xs leading-4 text-foreground"
                          style={textAlignStyle(ci)}
                        >
                          {renderInlineNodes(row[ci] ?? [], navigate, `${key}-td-${ri}-${ci}`)}
                        </Text>
                      </View>
                    ))}
                  </View>
                ))}
              </View>
            </ScrollView>
          </View>
        );
      }
      case "list":
        return (
          <View key={key} className="min-w-0 gap-1 pl-1">
            {block.items.map((item, itemIdx) => (
              <View key={`${key}-li-${itemIdx}`} className="min-w-0 flex-row items-start gap-1.5">
                {item.checked !== undefined ? (
                  <View
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: item.checked }}
                    className={`mt-0.5 size-4 shrink-0 items-center justify-center rounded border ${
                      item.checked
                        ? "border-primary bg-primary"
                        : "border-input-border bg-card"
                    }`}
                  >
                    {item.checked && (
                      <Text className="text-[10px] font-t3-bold leading-none text-primary-foreground">
                        ✓
                      </Text>
                    )}
                  </View>
                ) : (
                  <Text className="shrink-0 text-sm leading-5 text-foreground-muted">
                    {item.marker}
                  </Text>
                )}
                <Text
                  selectable
                  className={`min-w-0 flex-1 ${className ?? "text-sm leading-5 text-foreground"} ${
                    item.checked ? "text-foreground-muted line-through" : ""
                  }`}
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
  });
}

function QuestionTextInner({
  children,
  className,
  inline = false,
  mdx = false,
  locale = null,
  excludeImageKeys = null,
  allowedOrigin = null,
}: {
  children?: string;
  className?: string;
  inline?: boolean;
  mdx?: boolean;
  locale?: string | null;
  excludeImageKeys?: ReadonlySet<string> | null;
  allowedOrigin?: string | null;
}) {
  const navigate = useContext(ThreadLink);
  const copy = useMemo(() => getPillCopy(locale), [locale]);
  const rawInput = typeof children === "string" ? children : "";
  const raw = useMemo(
    () => stripExcludedMarkdownImages(rawInput, excludeImageKeys, allowedOrigin),
    [rawInput, excludeImageKeys, allowedOrigin],
  );
  const inlineNodes = useMemo(
    () => (inline && raw.trim() ? parseInlineMarkdown(mdx ? stripMdxJsxComments(raw) : raw) : null),
    [inline, mdx, raw],
  );
  const blocks = useMemo(
    () => (!inline && raw.trim() ? parseMarkdownBlocks(raw, { mdx }) : null),
    [inline, mdx, raw],
  );
  if (!raw.trim()) return null;

  if (inline) {
    return (
      <Text className={`min-w-0 shrink ${className ?? "text-sm leading-5 text-foreground"}`} selectable>
        {renderInlineNodes(inlineNodes ?? [], navigate, "il")}
      </Text>
    );
  }

  if (!blocks) return null;
  if (blocks.length === 1 && blocks[0]?.type === "paragraph") {
    return (
      <Text className={`min-w-0 shrink ${className ?? "text-sm leading-5 text-foreground"}`} selectable>
        {renderInlineNodes(blocks[0].children, navigate, "p0")}
      </Text>
    );
  }

  return (
    <View className="min-w-0 gap-1.5">
      {renderMarkdownBlockList(blocks, navigate, className, copy, "qt")}
    </View>
  );
}

let sharedMinuteNow = Date.now();
let sharedMinuteTimer: ReturnType<typeof setInterval> | null = null;
const sharedMinuteListeners = new Set<() => void>();

function subscribeMinuteClock(listener: () => void): () => void {
  sharedMinuteListeners.add(listener);
  if (sharedMinuteTimer === null) {
    sharedMinuteNow = Date.now();
    sharedMinuteTimer = setInterval(() => {
      sharedMinuteNow = Date.now();
      for (const l of sharedMinuteListeners) l();
    }, 60_000);
  }
  return () => {
    sharedMinuteListeners.delete(listener);
    if (sharedMinuteListeners.size === 0 && sharedMinuteTimer !== null) {
      clearInterval(sharedMinuteTimer);
      sharedMinuteTimer = null;
    }
  };
}

function getMinuteClockSnapshot(): number {
  return sharedMinuteNow;
}

export const Asked = memo(function Asked({ at, exact = false }: { at?: string; exact?: boolean }) {
  const now = useSyncExternalStore(subscribeMinuteClock, getMinuteClockSnapshot, getMinuteClockSnapshot);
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
});
