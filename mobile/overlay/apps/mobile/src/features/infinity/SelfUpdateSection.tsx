import { useState } from "react";
import { ActivityIndicator, Modal, Pressable, View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { SettingsSection } from "../settings/components/SettingsSection";
import { useSelfUpdate } from "./selfUpdate";
import {
  SELF_UPDATE_LANGUAGE_OPTIONS,
  formatBytes,
  formatSelfUpdateErrorDetail,
  formatVersionLabel,
  getSelfUpdateErrorMessage,
  getSelfUpdateStrings,
  shouldRetryDownload,
  type SelfUpdateLocale,
} from "./selfUpdateLogic";

function formatLastChecked(timestamp: number | null, locale: SelfUpdateLocale): string | null {
  if (timestamp === null || !Number.isFinite(timestamp)) return null;
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "short",
      timeStyle: "short",
    }).format(new Date(timestamp));
  } catch {
    return new Date(timestamp).toISOString();
  }
}

export function SelfUpdateSection() {
  const update = useSelfUpdate({ autoCheck: false });
  const strings = getSelfUpdateStrings(update.locale);
  const [languageMenuOpen, setLanguageMenuOpen] = useState(false);

  const selectedLanguage =
    SELF_UPDATE_LANGUAGE_OPTIONS.find((opt) => opt.locale === update.locale) ??
    SELF_UPDATE_LANGUAGE_OPTIONS[0]!;

  const versionText = formatVersionLabel(
    update.installedVersionName,
    update.installedVersionCode,
    update.locale,
  );
  const lastCheckedFormatted = formatLastChecked(update.lastCheckedAt, update.locale);
  const lastCheckedText = lastCheckedFormatted
    ? strings.lastCheckedAt(lastCheckedFormatted)
    : strings.lastCheckedNever;

  const busy =
    update.status === "checking" ||
    update.status === "downloading" ||
    update.status === "verifying";

  const candidateSizeText = update.candidate
    ? formatBytes(update.candidate.apkSizeBytes, update.locale)
    : "";

  const progressBytesText =
    update.progress && update.progress.totalBytes > 0
      ? `${formatBytes(update.progress.bytesWritten, update.locale)} / ${formatBytes(update.progress.totalBytes, update.locale)}`
      : update.progress
        ? formatBytes(update.progress.bytesWritten, update.locale)
        : "";

  // F6: Always map error codes to localised strings so raw English messages never shadow Thai.
  const errorText = getSelfUpdateErrorMessage(update.errorCode, update.locale);
  const errorDetailText = formatSelfUpdateErrorDetail(update.errorDetail, update.locale);
  const retryDownloads =
    update.status === "error" && shouldRetryDownload(update.errorCode, update.candidate !== null);

  const languageSwitcher = (
    <View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={strings.languageToggleLabel}
        accessibilityState={{ expanded: languageMenuOpen }}
        onPress={() => setLanguageMenuOpen(true)}
        className="flex-row items-center gap-1.5 rounded-full border border-input-border bg-subtle px-2.5 py-1"
      >
        <Text className="text-xs">{selectedLanguage.flag}</Text>
        <Text className="font-t3-medium text-xs text-foreground">{selectedLanguage.label}</Text>
        <SymbolView
          name="chevron.down"
          size={12}
          tintColorClassName="accent-icon"
          type="monochrome"
          weight="regular"
        />
      </Pressable>
      <Modal
        transparent
        animationType="fade"
        visible={languageMenuOpen}
        onRequestClose={() => setLanguageMenuOpen(false)}
      >
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={strings.languageToggleLabel}
          onPress={() => setLanguageMenuOpen(false)}
          className="flex-1 items-center justify-center bg-black/40 p-6"
        >
          <View className="w-full max-w-xs overflow-hidden rounded-2xl border border-input-border bg-card">
            {SELF_UPDATE_LANGUAGE_OPTIONS.map((option) => {
              const active = update.locale === option.locale;
              return (
                <Pressable
                  key={option.locale}
                  accessibilityRole="menuitem"
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    update.setLocale(option.locale);
                    setLanguageMenuOpen(false);
                  }}
                  className={`flex-row items-center justify-between px-4 py-3 ${active ? "bg-subtle" : ""}`}
                >
                  <View className="min-w-0 flex-row items-center gap-2.5">
                    <Text className="text-base">{option.flag}</Text>
                    <Text
                      className={`text-sm ${active ? "font-t3-bold text-foreground" : "text-foreground"}`}
                      style={{ flexShrink: 1, minWidth: 0 }}
                    >
                      {option.label}
                    </Text>
                  </View>
                  {active ? (
                    <SymbolView
                      name="checkmark"
                      size={16}
                      tintColorClassName="accent-icon"
                      type="monochrome"
                      weight="semibold"
                    />
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        </Pressable>
      </Modal>
    </View>
  );

  return (
    <SettingsSection title={strings.sectionTitle} trailing={languageSwitcher}>
      <View className="gap-3 p-4">
        <View className="min-w-0 flex-row items-start gap-3">
          <SymbolView
            name="info.circle"
            size={20}
            tintColorClassName="accent-icon"
            type="monochrome"
            weight="regular"
          />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-base text-foreground" style={{ flexShrink: 1, minWidth: 0 }}>
              {strings.currentVersionLabel}
            </Text>
            <Text className="text-sm text-foreground-muted" style={{ flexShrink: 1, minWidth: 0 }}>
              {versionText}
            </Text>
            <Text
              className="text-xs text-foreground-muted/80"
              style={{ flexShrink: 1, minWidth: 0 }}
            >
              {lastCheckedText}
            </Text>
          </View>
        </View>

        {!update.supported ? (
          <Text className="text-sm text-foreground-muted" style={{ flexShrink: 1, minWidth: 0 }}>
            {strings.errorUnavailable}
          </Text>
        ) : null}

        {update.status === "up_to_date" ? (
          <View className="min-w-0 flex-row items-center gap-2 rounded-xl bg-subtle px-3 py-2.5">
            <SymbolView
              name="checkmark.circle"
              size={18}
              tintColorClassName="accent-icon"
              type="monochrome"
              weight="regular"
            />
            <Text
              className="min-w-0 flex-1 text-sm text-foreground"
              style={{ flexShrink: 1, minWidth: 0 }}
            >
              {strings.upToDateLabel}
            </Text>
          </View>
        ) : null}

        {update.status === "unsigned_release" ? (
          <View className="min-w-0 flex-row items-start gap-2 rounded-xl border border-input-border bg-subtle px-3 py-2.5">
            <SymbolView
              name="exclamationmark.triangle"
              size={18}
              tintColorClassName="accent-icon"
              type="monochrome"
              weight="regular"
            />
            <View className="min-w-0 flex-1 gap-0.5">
              <Text
                className="text-sm text-foreground"
                style={{ flexShrink: 1, minWidth: 0 }}
              >
                {strings.unsignedReleaseLabel}
              </Text>
              {update.unsignedRelease ? (
                <Text
                  className="text-xs text-foreground-muted"
                  style={{ flexShrink: 1, minWidth: 0 }}
                >
                  {strings.unsignedReleaseSubtitle(update.unsignedRelease.tagName)}
                </Text>
              ) : null}
            </View>
          </View>
        ) : null}

        {update.candidate ? (
          <View className="min-w-0 gap-2 rounded-xl border border-input-border bg-subtle p-3">
            <View className="min-w-0 flex-row items-start gap-2.5">
              <SymbolView
                name="arrow.down.circle"
                size={20}
                tintColorClassName="accent-icon"
                type="monochrome"
                weight="regular"
              />
              <View className="min-w-0 flex-1 gap-0.5">
                <Text
                  className="font-t3-medium text-sm text-foreground"
                  style={{ flexShrink: 1, minWidth: 0 }}
                >
                  {strings.updateAvailableTitle(update.candidate.tagName)}
                </Text>
                <Text
                  className="text-xs text-foreground-muted"
                  style={{ flexShrink: 1, minWidth: 0 }}
                >
                  {strings.updateAvailableSubtitle(update.candidate.versionCode, candidateSizeText)}
                </Text>
              </View>
            </View>

            {update.status === "downloading" ? (
              <View className="gap-2">
                <View className="h-2 w-full overflow-hidden rounded-full bg-input-border/60">
                  <View
                    className="h-full rounded-full bg-foreground"
                    style={{
                      width: `${update.progress?.percent ?? 15}%`,
                    }}
                  />
                </View>
                <View className="min-w-0 flex-row items-center justify-between gap-2">
                  <Text
                    className="min-w-0 flex-1 text-xs text-foreground-muted"
                    style={{ flexShrink: 1, minWidth: 0 }}
                  >
                    {strings.downloadingLabel(update.progress?.percent ?? null)}
                  </Text>
                  {progressBytesText ? (
                    <Text className="text-xs text-foreground-muted">{progressBytesText}</Text>
                  ) : null}
                </View>
                <Pressable
                  accessibilityRole="button"
                  onPress={update.cancelDownload}
                  className="items-center rounded-xl border border-input-border bg-card px-4 py-2"
                >
                  <Text
                    className="text-center font-t3-medium text-xs text-foreground"
                    style={{ flexShrink: 1, minWidth: 0 }}
                  >
                    {strings.cancelButton}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {update.status === "verifying" ? (
              <View className="min-w-0 flex-row items-center gap-2">
                <ActivityIndicator size="small" />
                <Text
                  className="min-w-0 flex-1 text-xs text-foreground-muted"
                  style={{ flexShrink: 1, minWidth: 0 }}
                >
                  {strings.verifyingLabel}
                </Text>
              </View>
            ) : null}

            {update.status === "permission_required" ? (
              <View className="gap-2">
                <View className="min-w-0 flex-row items-start gap-2">
                  <SymbolView
                    name="exclamationmark.triangle"
                    size={18}
                    tintColorClassName="accent-icon"
                    type="monochrome"
                    weight="regular"
                  />
                  <View className="min-w-0 flex-1 gap-0.5">
                    <Text
                      className="font-t3-medium text-sm text-foreground"
                      style={{ flexShrink: 1, minWidth: 0 }}
                    >
                      {strings.permissionTitle}
                    </Text>
                    <Text
                      className="text-xs text-foreground-muted"
                      style={{ flexShrink: 1, minWidth: 0 }}
                    >
                      {strings.permissionDescription}
                    </Text>
                  </View>
                </View>
                <Pressable
                  accessibilityRole="button"
                  onPress={update.openPermissionSettings}
                  className="items-center rounded-xl bg-foreground px-4 py-2.5"
                >
                  <Text
                    className="text-center font-t3-medium text-sm text-screen"
                    style={{ flexShrink: 1, minWidth: 0 }}
                  >
                    {strings.openSettingsButton}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {update.status === "ready_to_install" ? (
              <View className="gap-2">
                <Text
                  className="text-xs text-foreground-muted"
                  style={{ flexShrink: 1, minWidth: 0 }}
                >
                  {strings.readyToInstallLabel}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  onPress={() => void update.downloadAndInstall()}
                  className="items-center rounded-xl bg-foreground px-4 py-2.5"
                >
                  <Text
                    className="text-center font-t3-medium text-sm text-screen"
                    style={{ flexShrink: 1, minWidth: 0 }}
                  >
                    {strings.installNowButton}
                  </Text>
                </Pressable>
              </View>
            ) : null}

            {update.status === "update_available" ? (
              <Pressable
                accessibilityRole="button"
                onPress={() => void update.downloadAndInstall()}
                className="items-center rounded-xl bg-foreground px-4 py-2.5"
              >
                <Text
                  className="text-center font-t3-medium text-sm text-screen"
                  style={{ flexShrink: 1, minWidth: 0 }}
                >
                  {strings.downloadAndInstallButton}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}

        {update.status === "error" ? (
          <View className="min-w-0 gap-2 rounded-xl border border-input-border bg-subtle p-3">
            <View className="min-w-0 flex-row items-start gap-2">
              <SymbolView
                name="exclamationmark.triangle"
                size={18}
                tintColorClassName="accent-icon"
                type="monochrome"
                weight="regular"
              />
              <View className="min-w-0 flex-1 gap-1">
                <Text
                  className="min-w-0 text-xs text-foreground"
                  style={{ flexShrink: 1, minWidth: 0 }}
                >
                  {errorText}
                </Text>
                {errorDetailText ? (
                  <Text
                    className="min-w-0 rounded-lg border border-input-border bg-card px-2 py-1 text-xs text-foreground-muted"
                    style={{ flexShrink: 1, minWidth: 0 }}
                  >
                    {errorDetailText}
                  </Text>
                ) : null}
              </View>
            </View>
          </View>
        ) : null}

        {update.supported ? (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={() =>
              void (retryDownloads ? update.downloadAndInstall() : update.checkForUpdate())
            }
            className={`min-w-0 flex-row items-center justify-center gap-2 rounded-xl border border-input-border bg-subtle px-4 py-2.5 ${busy ? "opacity-60" : ""}`}
          >
            {update.status === "checking" ? (
              <ActivityIndicator size="small" />
            ) : (
              <SymbolView
                name="arrow.clockwise"
                size={16}
                tintColorClassName="accent-icon"
                type="monochrome"
                weight="regular"
              />
            )}
            <Text
              className="font-t3-medium text-sm text-foreground"
              style={{ flexShrink: 1, minWidth: 0 }}
            >
              {update.status === "checking"
                ? strings.checkingLabel
                : update.status === "error"
                  ? strings.retryButton
                  : strings.checkButton}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </SettingsSection>
  );
}
