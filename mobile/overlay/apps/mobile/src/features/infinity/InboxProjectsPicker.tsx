import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/models";
import { isProjectFaviconFallbackUrl } from "@t3tools/shared/projectFavicon";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Image, Pressable, ScrollView, TextInput, View } from "react-native";
import { Path, Rect, Svg } from "react-native-svg";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { resolveProjectIconGlyph, resolveProjectIconSymbol } from "../../lib/projectIcon";
import { projectFaviconUrlAtom } from "../../state/assets";
import {
  INBOX_FILTER_LOCALE_OPTIONS,
  buildProjectMonogram,
  type InboxFilterLocale,
  type InboxProjectCatalogItem,
  type InboxProjectFilterStrings,
} from "./inbox-project-filter.mjs";
import { deriveProjectBadgeColors } from "./projectIconMatch";

const EMPTY_FAVICON_URL = Atom.make<string | null>(null);

type PickerProps = {
  strings: InboxProjectFilterStrings;
  locale: InboxFilterLocale;
  selectedCount: number;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  projects: ReadonlyArray<InboxProjectCatalogItem>;
  totalProjectCount: number;
  resolveEnvironmentProject?: (canonicalKey: string) => EnvironmentProject | null;
  resolveEnvironmentProjects?: (canonicalKey: string) => ReadonlyArray<EnvironmentProject>;
  onToggleProject: (canonicalKey: string) => void;
  onClear: () => void;
  onSelectLanguage: (locale: InboxFilterLocale) => void;
  onClose: () => void;
};

function CheckboxGlyph({ checked, dark }: { checked: boolean; dark: boolean }) {
  const accent = dark ? "#6ea4f4" : "#2563eb";
  const stroke = checked ? accent : (dark ? "rgba(244, 244, 245, 0.34)" : "rgba(24, 24, 27, 0.30)");
  const fill = checked ? (dark ? "rgba(110, 164, 244, 0.22)" : "rgba(37, 99, 235, 0.14)") : "transparent";
  return (
    <Svg width={15} height={15} viewBox="0 0 18 18" fill="none" style={{ flexShrink: 0 }}>
      <Rect x={1.5} y={1.5} width={15} height={15} rx={4} fill={fill} stroke={stroke} strokeWidth={1.6} />
      {checked && (
        <Path
          d="M5 9.2l2.6 2.6L13 6.2"
          stroke={accent}
          strokeWidth={2}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </Svg>
  );
}

function hasExplicitProjectIcon(
  candidate: EnvironmentProject,
  fallbackTitle: string,
): boolean {
  const title = candidate.title || fallbackTitle;
  return (
    resolveProjectIconSymbol(candidate.projectIcon) !== null ||
    resolveProjectIconGlyph(candidate.projectIcon, title) !== null
  );
}

function MatchedT3ProjectAvatar({
  project,
  candidates,
  fallback,
  size = 16,
}: {
  project: Pick<InboxProjectCatalogItem, "displayKey" | "iconUrl">;
  candidates: ReadonlyArray<EnvironmentProject>;
  fallback: ReactNode;
  size?: number;
}) {
  const [current, ...rest] = candidates;
  const hasExplicit = current ? hasExplicitProjectIcon(current, project.displayKey) : false;
  const faviconUrl = useAtomValue(
    !current || current.workspaceRoot == null || hasExplicit
      ? EMPTY_FAVICON_URL
      : projectFaviconUrlAtom({
          environmentId: current.environmentId,
          cwd: current.workspaceRoot,
          faviconPath: current.faviconPath,
        }),
  );
  if (!current) {
    return <>{fallback}</>;
  }
  const renderableFaviconUrl = isProjectFaviconFallbackUrl(faviconUrl) ? null : faviconUrl;
  if (hasExplicit || renderableFaviconUrl !== null) {
    return (
      <View
        style={{
          width: size,
          height: size,
          borderRadius: 4,
          overflow: "hidden",
          flexShrink: 0,
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <ProjectFavicon
          environmentId={current.environmentId}
          size={size}
          projectTitle={current.title || project.displayKey}
          workspaceRoot={current.workspaceRoot}
          faviconPath={current.faviconPath}
          projectIcon={current.projectIcon}
          fallbackProjects={rest}
        />
      </View>
    );
  }
  if (rest.length > 0) {
    return (
      <MatchedT3ProjectAvatar
        project={project}
        candidates={rest}
        fallback={fallback}
        size={size}
      />
    );
  }
  return <>{fallback}</>;
}

export function ProjectAvatar({
  project,
  envProjects,
  dark,
  size = 16,
}: {
  project: Pick<InboxProjectCatalogItem, "displayKey" | "iconUrl">;
  envProjects: ReadonlyArray<EnvironmentProject>;
  dark: boolean;
  size?: number;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  let fallback: ReactNode;
  if (project.iconUrl && failedUrl !== project.iconUrl) {
    fallback = (
      <Image
        source={{ uri: project.iconUrl }}
        style={{ width: size, height: size, borderRadius: 4, flexShrink: 0 }}
        accessibilityIgnoresInvertColors
        onError={() => setFailedUrl(project.iconUrl ?? null)}
      />
    );
  } else {
    const badge = deriveProjectBadgeColors(project.displayKey, dark);
    fallback = (
      <View
        className="shrink-0 items-center justify-center rounded-[4px]"
        style={{ width: size, height: size, backgroundColor: badge.bg }}
      >
        <Text
          numberOfLines={1}
          className="font-t3-bold"
          style={{ color: badge.fg, fontSize: size <= 14 ? 7 : 8, letterSpacing: -0.2 }}
        >
          {buildProjectMonogram(project.displayKey)}
        </Text>
      </View>
    );
  }
  // Use T3's native ProjectFavicon only when an explicit projectIcon is set or a
  // real favicon URL resolves across the matched environments; otherwise fall back
  // to Momento's project.iconUrl, then the Desktop-palette monogram badge.
  if (envProjects.length > 0) {
    return (
      <MatchedT3ProjectAvatar
        project={project}
        candidates={envProjects}
        fallback={fallback}
        size={size}
      />
    );
  }
  return <>{fallback}</>;
}

export function InboxProjectsButton({
  label,
  active,
  open,
  onPress,
}: {
  label: string;
  active: boolean;
  open: boolean;
  onPress: () => void;
}) {
  const { colorScheme } = useControlTheme();
  const dark = colorScheme === "dark";
  const borderColor = active
    ? (dark ? "rgba(110, 164, 244, 0.55)" : "rgba(37, 99, 235, 0.55)")
    : (dark ? "rgba(244, 244, 245, 0.22)" : "rgba(24, 24, 27, 0.20)");
  const backgroundColor = active
    ? (dark ? "rgba(110, 164, 244, 0.16)" : "rgba(37, 99, 235, 0.12)")
    : open
      ? (dark ? "rgba(244, 244, 245, 0.10)" : "rgba(24, 24, 27, 0.08)")
      : (dark ? "rgba(255, 255, 255, 0.06)" : "rgba(0, 0, 0, 0.04)");
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open, selected: active }}
      onPress={onPress}
      className="min-h-6 shrink-0 flex-row items-center rounded-full border active:opacity-75"
      style={{
        gap: 5,
        paddingHorizontal: 8,
        paddingVertical: 3,
        maxWidth: 168,
        borderColor,
        backgroundColor,
      }}
    >
      <Text
        numberOfLines={1}
        className="text-[11px] font-t3-medium"
        style={{
          flexShrink: 1,
          color: active || open
            ? (dark ? "#f4f4f5" : "#18181b")
            : (dark ? "rgba(244, 244, 245, 0.80)" : "rgba(24, 24, 27, 0.78)"),
        }}
      >
        {label}
      </Text>
      <Text
        className="text-[9px] text-foreground-muted"
        style={{ opacity: 0.75, flexShrink: 0 }}
      >
        {open ? "▴" : "▾"}
      </Text>
    </Pressable>
  );
}

export function InboxProjectsPicker({
  strings,
  locale,
  selectedCount,
  searchQuery,
  onSearchChange,
  projects,
  totalProjectCount,
  resolveEnvironmentProject,
  resolveEnvironmentProjects,
  onToggleProject,
  onClear,
  onSelectLanguage,
  onClose,
}: PickerProps) {
  const { colors, colorScheme } = useControlTheme();
  const dark = colorScheme === "dark";
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const [searchFocused, setSearchFocused] = useState(false);
  const searchInputRef = useRef<ComponentRef<typeof TextInput> | null>(null);
  useEffect(() => {
    const focusSearch = () => {
      searchInputRef.current?.focus?.();
    };
    focusSearch();
    let cancelled = false;
    let rafId: number | null = null;
    if (typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(() => {
        rafId = null;
        if (cancelled) return;
        focusSearch();
      });
    }
    return () => {
      cancelled = true;
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
  }, []);
  const currentLang =
    INBOX_FILTER_LOCALE_OPTIONS.find((opt) => opt.code === locale) ??
    INBOX_FILTER_LOCALE_OPTIONS[0]!;
  const clearLabel = selectedCount > 0 ? strings.clearButtonCount(selectedCount) : strings.clearButton;
  const surfaceBg = dark ? "#18181b" : "#ffffff";
  const softBg = dark ? "rgba(0, 0, 0, 0.24)" : "#f4f4f5";
  const hairBorder = dark ? "#27272a" : "#e4e4e7";
  const strongBorder = dark ? "rgba(244, 244, 245, 0.22)" : "rgba(24, 24, 27, 0.20)";
  const accentColor = dark ? "#6ea4f4" : "#2563eb";
  return (
    <View
      className="min-w-0 rounded-[12px] border"
      style={{
        marginTop: 6,
        marginBottom: 4,
        padding: 8,
        gap: 6,
        overflow: "hidden",
        backgroundColor: surfaceBg,
        borderColor: strongBorder,
        shadowColor: "#000",
        shadowOpacity: dark ? 0.4 : 0.14,
        shadowRadius: 12,
        shadowOffset: { width: 0, height: 6 },
        elevation: 6,
      }}
    >
      <View className="min-w-0 flex-row items-center justify-between" style={{ gap: 6 }}>
        <Text
          numberOfLines={2}
          className="min-w-0 flex-1 text-[11px] font-t3-bold text-foreground-muted"
          style={{ flexShrink: 1 }}
        >
          {strings.popoverTitle}
        </Text>
        <View className="shrink-0 flex-row items-center" style={{ gap: 4 }}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={strings.languageSelectAria}
            accessibilityState={{ expanded: langMenuOpen }}
            onPress={() => setLangMenuOpen((prev) => !prev)}
            className="min-h-[22px] flex-row items-center rounded-[6px] border active:opacity-80"
            style={{
              gap: 3,
              paddingHorizontal: 5,
              paddingVertical: 1,
              backgroundColor: softBg,
              borderColor: langMenuOpen
                ? (dark ? "rgba(110, 164, 244, 0.55)" : "rgba(37, 99, 235, 0.55)")
                : hairBorder,
            }}
          >
            <Text numberOfLines={1} className="text-[11px] font-t3-medium text-foreground">
              {currentLang.flag} {currentLang.nativeLabel}
            </Text>
            <Text className="text-[8px] text-foreground-muted" style={{ opacity: 0.75 }}>
              {langMenuOpen ? "▴" : "▾"}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={clearLabel}
            accessibilityState={{ disabled: selectedCount === 0 }}
            disabled={selectedCount === 0}
            onPress={onClear}
            className="rounded-[6px] active:bg-subtle"
            style={{
              paddingHorizontal: 6,
              paddingVertical: 2,
              opacity: selectedCount === 0 ? 0.4 : 1,
            }}
          >
            <Text numberOfLines={1} className="text-[11px] font-t3-medium text-foreground-muted">
              {clearLabel}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={strings.closeLabel}
            onPress={onClose}
            className="rounded-[6px] active:bg-subtle"
            style={{ paddingHorizontal: 5, paddingVertical: 2 }}
          >
            <Text numberOfLines={1} className="text-[11px] font-t3-bold text-foreground-muted">
              ✕
            </Text>
          </Pressable>
        </View>
      </View>
      {langMenuOpen && (
        <View
          accessibilityRole="menu"
          className="min-w-0 rounded-[7px] border"
          style={{
            gap: 2,
            padding: 4,
            backgroundColor: softBg,
            borderColor: hairBorder,
          }}
        >
          {INBOX_FILTER_LOCALE_OPTIONS.map((opt) => {
            const active = opt.code === locale;
            return (
              <Pressable
                key={opt.code}
                accessibilityRole="menuitem"
                accessibilityState={{ selected: active }}
                onPress={() => {
                  setLangMenuOpen(false);
                  onSelectLanguage(opt.code);
                }}
                className="flex-row items-center justify-between rounded-[6px] px-2 py-1 active:bg-subtle"
                style={
                  active
                    ? {
                        backgroundColor: dark
                          ? "rgba(110, 164, 244, 0.14)"
                          : "rgba(37, 99, 235, 0.10)",
                      }
                    : undefined
                }
              >
                <Text numberOfLines={1} className="text-xs font-t3-medium text-foreground">
                  {opt.flag} {opt.nativeLabel}
                </Text>
                {active && (
                  <Text className="text-xs font-t3-bold" style={{ color: accentColor }}>
                    ✓
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      )}
      <TextInput
        ref={searchInputRef}
        autoFocus
        value={searchQuery}
        onChangeText={onSearchChange}
        onFocus={() => setSearchFocused(true)}
        onBlur={() => setSearchFocused(false)}
        placeholder={strings.searchPlaceholder}
        placeholderTextColor={colors["--color-foreground-muted"]}
        accessibilityLabel={strings.searchAriaLabel}
        autoCapitalize="none"
        autoCorrect={false}
        className="min-w-0 rounded-[7px] border text-xs text-foreground"
        style={{
          minHeight: 30,
          paddingHorizontal: 9,
          paddingVertical: 4,
          backgroundColor: softBg,
          borderColor: searchFocused
            ? (dark ? "rgba(110, 164, 244, 0.60)" : "rgba(37, 99, 235, 0.60)")
            : hairBorder,
        }}
      />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={{ maxHeight: 200, minWidth: 0 }}
        contentContainerStyle={{ gap: 2 }}
      >
        {projects.length === 0 ? (
          <Text
            className="text-center text-xs text-foreground-muted"
            style={{ paddingVertical: 10, paddingHorizontal: 6 }}
          >
            {totalProjectCount === 0 ? strings.noProjects : strings.noMatches}
          </Text>
        ) : (
          projects.map((project) => {
            const envProjects = resolveEnvironmentProjects
              ? resolveEnvironmentProjects(project.canonicalKey)
              : resolveEnvironmentProject
                ? (() => {
                    const matched = resolveEnvironmentProject(project.canonicalKey);
                    return matched ? [matched] : [];
                  })()
                : [];
            return (
              <Pressable
                key={project.canonicalKey}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: project.selected }}
                accessibilityLabel={`${project.displayKey} (${project.count})`}
                onPress={() => onToggleProject(project.canonicalKey)}
                className="min-w-0 flex-row items-center rounded-[7px] active:bg-subtle"
                style={{
                  gap: 7,
                  paddingHorizontal: 6,
                  paddingVertical: 5,
                  backgroundColor: project.selected
                    ? (dark ? "rgba(110, 164, 244, 0.14)" : "rgba(37, 99, 235, 0.10)")
                    : undefined,
                }}
              >
                <CheckboxGlyph checked={project.selected} dark={dark} />
                <ProjectAvatar project={project} envProjects={envProjects} dark={dark} />
                <Text
                  numberOfLines={2}
                  className="min-w-0 flex-1 text-xs font-t3-medium"
                  style={{
                    flexShrink: 1,
                    color: project.selected
                      ? (dark ? "#f4f4f5" : "#18181b")
                      : (dark ? "rgba(244, 244, 245, 0.80)" : "rgba(24, 24, 27, 0.78)"),
                  }}
                >
                  {project.displayKey}
                </Text>
                <Text
                  numberOfLines={1}
                  className="shrink-0 text-[11px] text-foreground-muted"
                  style={{ fontVariant: ["tabular-nums"], paddingHorizontal: 4 }}
                >
                  {project.count}
                </Text>
              </Pressable>
            );
          })
        )}
      </ScrollView>
    </View>
  );
}
