import { useEffect, useRef, useState } from "react";
import { AppState, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import {
  isIgnoringBatteryOptimizations,
  requestIgnoreBatteryOptimizations,
} from "./bgNotifications";
import {
  BG_SYNC_NOTIFICATION_STRINGS,
} from "./bgNotificationsLogic";
import {
  NOTIFICATION_SETTINGS_STRINGS,
  resolveNotificationLocale,
  type NotificationLocale,
  type NotificationSettingsStrings,
  type NotificationTapDestination,
} from "./notifications";
import {
  openNotificationSystemSettings,
  requestInfinityNotificationPermission,
  sendTestInfinityNotification,
  setNotificationLocale,
  useNotificationPermission,
  useNotificationPreferences,
} from "./useNotifications";

function permissionLabel(
  state: string,
  canAskAgain: boolean,
  strings: NotificationSettingsStrings,
): string {
  switch (state) {
    case "granted":
      return strings.statusAllowed;
    case "checking":
      return strings.statusChecking;
    case "unsupported":
      return strings.statusUnsupported;
    case "denied":
      return canAskAgain ? strings.statusNeeded : strings.statusBlocked;
    default:
      return strings.statusNeeded;
  }
}

export function InfinityNotificationsSettings() {
  const insets = useSafeAreaInsets();
  const formattingLocale = useFormattingLocale();
  const [localeOverride, setLocaleOverride] = useState<NotificationLocale | null>(null);
  const activeLocale: NotificationLocale =
    localeOverride ?? resolveNotificationLocale(formattingLocale);
  const strings = NOTIFICATION_SETTINGS_STRINGS[activeLocale];
  const bgStrings = BG_SYNC_NOTIFICATION_STRINGS[activeLocale];

  useEffect(() => {
    setNotificationLocale(activeLocale);
  }, [activeLocale]);

  const permission = useNotificationPermission();
  const { preferences, ready, updatePreferences } = useNotificationPreferences();
  const [testing, setTesting] = useState(false);
  const [batteryExempt, setBatteryExempt] = useState<boolean | null>(() =>
    isIgnoringBatteryOptimizations(),
  );
  const batteryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    const syncBattery = () => setBatteryExempt(isIgnoringBatteryOptimizations());
    syncBattery();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") syncBattery();
    });
    return () => {
      sub.remove();
      if (batteryTimerRef.current !== null) {
        clearTimeout(batteryTimerRef.current);
        batteryTimerRef.current = null;
      }
    };
  }, []);

  const isGranted = permission.state === "granted";
  const categoryDisabled = !ready || !preferences.enabled;

  const handleToggleLocale = () => {
    setLocaleOverride(activeLocale === "en-GB" ? "th" : "en-GB");
  };

  const handlePermissionAction = async () => {
    if (isGranted) {
      await openNotificationSystemSettings();
      return;
    }
    if (!permission.canAskAgain) {
      await openNotificationSystemSettings();
      return;
    }
    const result = await requestInfinityNotificationPermission();
    if (result.state !== "granted" && !result.canAskAgain) {
      Dialog.alert(strings.dialogBlockedTitle, strings.dialogBlockedBody, [
        { text: strings.cancel, style: "cancel" },
        {
          text: strings.openSettingsButton,
          onPress: () => void openNotificationSystemSettings(),
        },
      ]);
    }
  };

  const handleMasterToggle = async (enabled: boolean) => {
    if (enabled && !isGranted) {
      if (permission.canAskAgain) {
        const result = await requestInfinityNotificationPermission();
        if (result.state !== "granted") {
          return;
        }
      } else {
        Dialog.alert(strings.dialogPermissionTitle, strings.dialogPermissionBody, [
          { text: strings.cancel, style: "cancel" },
          {
            text: strings.openSettingsButton,
            onPress: () => void openNotificationSystemSettings(),
          },
        ]);
        return;
      }
    }
    await updatePreferences({ enabled });
  };

  const handleSendTest = () => {
    if (testing) return;
    setTesting(true);
    void sendTestInfinityNotification()
      .then((result) => {
        if (result.ok) {
          Dialog.alert(strings.dialogTestSentTitle, strings.dialogTestSentBody);
        } else if (result.reason === "permission_denied") {
          Dialog.alert(strings.dialogPermissionTitle, strings.dialogTestDeniedBody, [
            { text: strings.cancel, style: "cancel" },
            {
              text: strings.openSettingsButton,
              onPress: () => void openNotificationSystemSettings(),
            },
          ]);
        } else {
          Dialog.alert(
            strings.dialogTestUnavailableTitle,
            strings.dialogTestUnavailableBody,
          );
        }
      })
      .finally(() => {
        setTesting(false);
      });
  };

  return (
    <SettingsScreen title={strings.screenTitle}>
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4 pb-9"
      >
        <SettingsSection title={strings.sectionPermission}>
          <SettingsSwitchRow
            icon="bell.badge"
            label={strings.enableLabel}
            subtitle={permissionLabel(permission.state, permission.canAskAgain, strings)}
            disabled={!ready || permission.state === "unsupported"}
            value={preferences.enabled && isGranted}
            onValueChange={(value) => void handleMasterToggle(value)}
          />
          {!isGranted && permission.state !== "unsupported" ? (
            <SettingsRow
              icon="gearshape"
              label={
                permission.canAskAgain
                  ? strings.allowNotifications
                  : strings.openSystemSettings
              }
              value={permissionLabel(permission.state, permission.canAskAgain, strings)}
              onPress={() => void handlePermissionAction()}
            />
          ) : (
            <SettingsRow
              icon="gearshape"
              label={strings.androidSettings}
              value={strings.androidSettingsValue}
              onPress={() => void openNotificationSystemSettings()}
            />
          )}
          <SettingsRow
            icon="globe"
            label={strings.languageLabel}
            value={strings.languageValue}
            onPress={handleToggleLocale}
          />
          {batteryExempt !== null ? (
            <SettingsRow
              icon="checkmark.shield"
              label={bgStrings.batteryLabel}
              value={
                batteryExempt ? bgStrings.batteryUnrestricted : bgStrings.batteryRestricted
              }
              onPress={() => {
                requestIgnoreBatteryOptimizations();
                if (batteryTimerRef.current !== null) {
                  clearTimeout(batteryTimerRef.current);
                }
                batteryTimerRef.current = setTimeout(() => {
                  batteryTimerRef.current = null;
                  setBatteryExempt(isIgnoringBatteryOptimizations());
                }, 600);
              }}
            />
          ) : null}
        </SettingsSection>

        <SettingsSection title={strings.sectionTapDestination}>
          {(
            [
              {
                value: "inbox" as NotificationTapDestination,
                label: strings.tapDestinationInbox,
                subtitle: strings.tapDestinationInboxSubtitle,
              },
              {
                value: "thread" as NotificationTapDestination,
                label: strings.tapDestinationThread,
                subtitle: strings.tapDestinationThreadSubtitle,
              },
            ] as const
          ).map((option) => {
            const selected = preferences.tapDestination === option.value;
            return (
              <Pressable
                key={option.value}
                accessibilityRole="radio"
                accessibilityState={{ checked: selected, disabled: !ready }}
                disabled={!ready}
                onPress={() => void updatePreferences({ tapDestination: option.value })}
                className={`min-w-0 flex-row items-center gap-3 rounded-xl border px-3.5 py-3 active:opacity-80 ${
                  selected ? "border-accent bg-card" : "border-input-border bg-card"
                }`}
                style={{ opacity: !ready ? 0.5 : 1 }}
              >
                <View
                  className={`h-4 w-4 shrink-0 items-center justify-center rounded-full border ${
                    selected ? "border-accent" : "border-foreground-muted"
                  }`}
                >
                  {selected ? <View className="h-2 w-2 rounded-full bg-accent" /> : null}
                </View>
                <View className="min-w-0" style={{ flexShrink: 1 }}>
                  <Text
                    className={`text-sm ${
                      selected ? "font-t3-semibold text-foreground" : "font-t3-medium text-foreground"
                    }`}
                  >
                    {option.label}
                  </Text>
                  <Text className="text-xs leading-4 text-foreground-muted">
                    {option.subtitle}
                  </Text>
                </View>
              </Pressable>
            );
          })}
        </SettingsSection>

        <SettingsSection title={strings.sectionCategories}>
          <SettingsSwitchRow
            icon="questionmark.bubble"
            label={strings.questionsLabel}
            subtitle={strings.questionsSubtitle}
            disabled={categoryDisabled}
            value={preferences.questions}
            onValueChange={(value) => void updatePreferences({ questions: value })}
          />
          <SettingsSwitchRow
            icon="checkmark.shield"
            label={strings.approvalsLabel}
            subtitle={strings.approvalsSubtitle}
            disabled={categoryDisabled}
            value={preferences.approvals}
            onValueChange={(value) => void updatePreferences({ approvals: value })}
          />
          <SettingsSwitchRow
            icon="exclamationmark.triangle"
            label={strings.alertsLabel}
            subtitle={strings.alertsSubtitle}
            disabled={categoryDisabled}
            value={preferences.alerts}
            onValueChange={(value) => void updatePreferences({ alerts: value })}
          />
          <SettingsSwitchRow
            icon="bubble.left.and.bubble.right"
            label={strings.promptsLabel}
            subtitle={strings.promptsSubtitle}
            disabled={categoryDisabled}
            value={preferences.prompts}
            onValueChange={(value) => void updatePreferences({ prompts: value })}
          />
        </SettingsSection>

        <SettingsSection title={strings.sectionDiagnostics}>
          <SettingsRow
            icon="play"
            label={testing ? strings.sendingTest : strings.sendTest}
            value={strings.sendTestValue}
            disabled={testing || permission.state === "unsupported"}
            onPress={() => void handleSendTest()}
          />
        </SettingsSection>

        <View className="min-w-0 px-1 gap-2">
          <Text className="text-xs leading-5 text-foreground-muted">
            {strings.dedupFootnote}
          </Text>
          <Text className="text-xs leading-5 text-foreground-muted">
            {bgStrings.settingsLabel}: {bgStrings.settingsSubtitle}
          </Text>
        </View>
        <View style={{ height: Math.max(insets.bottom, 18) }} />
      </ScrollView>
    </SettingsScreen>
  );
}
