import { useState } from "react";
import { Image, Pressable, ScrollView, TextInput, View } from "react-native";
import { Path, Rect, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import {
  INBOX_FILTER_LOCALE_OPTIONS,
  buildProjectMonogram,
  type InboxFilterLocale,
  type InboxProjectCatalogItem,
  type InboxProjectFilterStrings,
} from "./inbox-project-filter.mjs";

type PickerProps = {
  strings: InboxProjectFilterStrings;
  locale: InboxFilterLocale;
  selectedCount: number;
  searchQuery: string;
  onSearchChange: (value: string) => void;
  projects: ReadonlyArray<InboxProjectCatalogItem>;
  totalProjectCount: number;
  onToggleProject: (canonicalKey: string) => void;
  onClear: () => void;
  onSelectLanguage: (locale: InboxFilterLocale) => void;
  onClose: () => void;
};

function CheckboxGlyph({ checked, dark }: { checked: boolean; dark: boolean }) {
  const stroke = checked
    ? (dark ? "#6ea4f4" : "#2563eb")
    : (dark ? "#71717a" : "#a1a1aa");
  const fill = checked ? (dark ? "rgba(110, 164, 244, 0.2)" : "rgba(37, 99, 235, 0.14)") : "transparent";
  return (
    <Svg width={16} height={16} viewBox="0 0 18 18" fill="none">
      <Rect x={1.5} y={1.5} width={15} height={15} rx={4} fill={fill} stroke={stroke} strokeWidth={1.6} />
      {checked && (
        <Path
          d="M5 9.2l2.6 2.6L13 6.2"
          stroke={stroke}
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </Svg>
  );
}

function ProjectAvatar({ project, dark }: { project: InboxProjectCatalogItem; dark: boolean }) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (project.iconUrl && failedUrl !== project.iconUrl) {
    return (
      <Image
        source={{ uri: project.iconUrl }}
        style={{ width: 16, height: 16, borderRadius: 4, flexShrink: 0 }}
        accessibilityIgnoresInvertColors
        onError={() => setFailedUrl(project.iconUrl ?? null)}
      />
    );
  }
  return (
    <View
      className="size-4 shrink-0 items-center justify-center rounded border border-input-border"
      style={{ backgroundColor: dark ? "#27272a" : "#e4e4e7" }}
    >
      <Text numberOfLines={1} className="text-[9px] font-t3-bold text-foreground-muted">
        {buildProjectMonogram(project.displayKey)}
      </Text>
    </View>
  );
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
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ expanded: open, selected: active }}
      onPress={onPress}
      className="min-h-7 shrink-0 flex-row items-center gap-1 rounded-full border px-2.5 py-0.5 active:opacity-75"
      style={{
        borderColor: active
          ? (dark ? "rgba(110, 164, 244, 0.55)" : "rgba(37, 99, 235, 0.45)")
          : (dark ? "rgba(255, 255, 255, 0.16)" : "rgba(0, 0, 0, 0.14)"),
        backgroundColor: active
          ? (dark ? "rgba(110, 164, 244, 0.18)" : "rgba(37, 99, 235, 0.10)")
          : (dark ? "rgba(255, 255, 255, 0.05)" : "rgba(0, 0, 0, 0.04)"),
      }}
    >
      <Text numberOfLines={1} className="text-[11px] font-t3-medium text-foreground" style={{ flexShrink: 1 }}>
        {label}
      </Text>
      <Text className="text-[10px] text-foreground-muted">{open ? "▴" : "▾"}</Text>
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
  onToggleProject,
  onClear,
  onSelectLanguage,
  onClose,
}: PickerProps) {
  const { colors, colorScheme } = useControlTheme();
  const dark = colorScheme === "dark";
  const [langMenuOpen, setLangMenuOpen] = useState(false);
  const currentLang =
    INBOX_FILTER_LOCALE_OPTIONS.find((opt) => opt.code === locale) ??
    INBOX_FILTER_LOCALE_OPTIONS[0]!;
  const clearLabel = selectedCount > 0 ? strings.clearButtonCount(selectedCount) : strings.clearButton;
  return (
    <View
      className="min-w-0 gap-2 rounded-xl border border-input-border bg-grouped-card p-2"
      style={{ marginTop: 6, marginBottom: 4, overflow: "hidden" }}
    >
      <View className="min-w-0 flex-row items-center justify-between gap-2">
        <Text
          numberOfLines={2}
          className="min-w-0 flex-1 text-xs font-t3-bold text-foreground-muted"
          style={{ flexShrink: 1 }}
        >
          {strings.popoverTitle}
        </Text>
        <View className="shrink-0 flex-row items-center gap-1.5">
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={strings.languageSelectAria}
            accessibilityState={{ expanded: langMenuOpen }}
            onPress={() => setLangMenuOpen((prev) => !prev)}
            className="flex-row items-center gap-1 rounded-md border border-input-border px-1.5 py-0.5 active:bg-subtle"
            style={{ backgroundColor: dark ? "#18181b" : "#f4f4f5" }}
          >
            <Text numberOfLines={1} className="text-[11px] font-t3-medium text-foreground">
              {currentLang.flag} {currentLang.nativeLabel}
            </Text>
            <Text className="text-[9px] text-foreground-muted">{langMenuOpen ? "▴" : "▾"}</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={clearLabel}
            accessibilityState={{ disabled: selectedCount === 0 }}
            disabled={selectedCount === 0}
            onPress={onClear}
            className="rounded-md px-1.5 py-0.5 active:bg-subtle"
            style={{ opacity: selectedCount === 0 ? 0.4 : 1 }}
          >
            <Text numberOfLines={1} className="text-[11px] font-t3-medium text-foreground-muted">
              {clearLabel}
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={strings.closeLabel}
            onPress={onClose}
            className="rounded-md px-1.5 py-0.5 active:bg-subtle"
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
          className="min-w-0 gap-1 rounded-lg border border-input-border p-1"
          style={{ backgroundColor: dark ? "#18181b" : "#f4f4f5" }}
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
                className="flex-row items-center justify-between rounded-md px-2 py-1 active:bg-subtle"
                style={
                  active
                    ? {
                        backgroundColor: dark ? "rgba(110, 164, 244, 0.16)" : "rgba(37, 99, 235, 0.10)",
                      }
                    : undefined
                }
              >
                <Text numberOfLines={1} className="text-xs font-t3-medium text-foreground">
                  {opt.flag} {opt.nativeLabel}
                </Text>
                {active && (
                  <Text className="text-xs font-t3-bold" style={{ color: dark ? "#6ea4f4" : "#2563eb" }}>
                    ✓
                  </Text>
                )}
              </Pressable>
            );
          })}
        </View>
      )}
      <TextInput
        value={searchQuery}
        onChangeText={onSearchChange}
        placeholder={strings.searchPlaceholder}
        placeholderTextColor={colors["--color-foreground-muted"]}
        accessibilityLabel={strings.searchAriaLabel}
        autoCapitalize="none"
        autoCorrect={false}
        className="min-w-0 rounded-lg border border-input-border px-2.5 py-1.5 text-xs text-foreground"
        style={{ backgroundColor: dark ? "#18181b" : "#f4f4f5" }}
      />
      <ScrollView
        keyboardShouldPersistTaps="handled"
        style={{ maxHeight: 190, minWidth: 0 }}
        contentContainerStyle={{ gap: 2 }}
      >
        {projects.length === 0 ? (
          <Text className="py-3 text-center text-xs text-foreground-muted">
            {totalProjectCount === 0 ? strings.noProjects : strings.noMatches}
          </Text>
        ) : (
          projects.map((project) => (
            <Pressable
              key={project.canonicalKey}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: project.selected }}
              accessibilityLabel={`${project.displayKey} (${project.count})`}
              onPress={() => onToggleProject(project.canonicalKey)}
              className="min-w-0 flex-row items-center gap-2 rounded-lg px-2 py-1.5 active:bg-subtle"
              style={
                project.selected
                  ? {
                      backgroundColor: dark ? "rgba(110, 164, 244, 0.14)" : "rgba(37, 99, 235, 0.08)",
                    }
                  : undefined
              }
            >
              <CheckboxGlyph checked={project.selected} dark={dark} />
              <ProjectAvatar project={project} dark={dark} />
              <Text
                numberOfLines={2}
                className="min-w-0 flex-1 text-xs font-t3-medium text-foreground"
                style={{ flexShrink: 1 }}
              >
                {project.displayKey}
              </Text>
              <Text numberOfLines={1} className="shrink-0 text-[11px] text-foreground-muted">
                {project.count}
              </Text>
            </Pressable>
          ))
        )}
      </ScrollView>
    </View>
  );
}
