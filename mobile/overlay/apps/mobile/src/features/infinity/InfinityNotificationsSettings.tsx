import { useState } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { SettingsRow } from "../settings/components/SettingsRow";
import { SettingsScreen } from "../settings/components/SettingsScreen";
import { SettingsSection } from "../settings/components/SettingsSection";
import { SettingsSwitchRow } from "../settings/components/SettingsSwitchRow";
import {
  openNotificationSystemSettings,
  requestInfinityNotificationPermission,
  sendTestInfinityNotification,
  useNotificationPermission,
  useNotificationPreferences,
} from "./useNotifications";

function permissionLabel(state: string, canAskAgain: boolean): string {
  switch (state) {
    case "granted":
      return "Allowed";
    case "checking":
      return "Checking permission";
    case "unsupported":
      return "Unavailable on this platform";
    case "denied":
      return canAskAgain ? "Permission needed" : "Blocked in system settings";
    default:
      return "Permission needed";
  }
}

export function InfinityNotificationsSettings() {
  const insets = useSafeAreaInsets();
  const permission = useNotificationPermission();
  const { preferences, ready, updatePreferences } = useNotificationPreferences();
  const [testing, setTesting] = useState(false);

  const isGranted = permission.state === "granted";
  const categoryDisabled = !ready || !preferences.enabled;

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
      Dialog.alert(
        "Notifications blocked",
        "Enable notifications for T3 Infinity in Android system settings.",
        [
          { text: "Cancel", style: "cancel" },
          { text: "Open settings", onPress: () => void openNotificationSystemSettings() },
        ],
      );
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
        Dialog.alert(
          "Permission required",
          "Enable notifications for T3 Infinity in Android system settings.",
          [
            { text: "Cancel", style: "cancel" },
            { text: "Open settings", onPress: () => void openNotificationSystemSettings() },
          ],
        );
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
          Dialog.alert("Test notification sent", "Check your Android notification shade.");
        } else if (result.reason === "permission_denied") {
          Dialog.alert(
            "Permission required",
            "Allow notifications for T3 Infinity in system settings to receive alerts.",
            [
              { text: "Cancel", style: "cancel" },
              { text: "Open settings", onPress: () => void openNotificationSystemSettings() },
            ],
          );
        } else {
          Dialog.alert("Could not send test", "Notifications are unavailable on this device.");
        }
      })
      .finally(() => {
        setTesting(false);
      });
  };

  return (
    <SettingsScreen title="Notifications">
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        showsVerticalScrollIndicator={false}
        className="flex-1"
        contentContainerClassName="gap-6 px-5 pt-4 pb-9"
      >
        <SettingsSection title="Device permission">
          <SettingsSwitchRow
            icon="bell.badge"
            label="Enable notifications"
            subtitle={permissionLabel(permission.state, permission.canAskAgain)}
            disabled={!ready || permission.state === "unsupported"}
            value={preferences.enabled && isGranted}
            onValueChange={(value) => void handleMasterToggle(value)}
          />
          {!isGranted && permission.state !== "unsupported" ? (
            <SettingsRow
              icon="gearshape"
              label={permission.canAskAgain ? "Allow notifications" : "Open system settings"}
              value={permissionLabel(permission.state, permission.canAskAgain)}
              onPress={() => void handlePermissionAction()}
            />
          ) : (
            <SettingsRow
              icon="gearshape"
              label="Android notification settings"
              value="Manage channels, sound, and vibration"
              onPress={() => void openNotificationSystemSettings()}
            />
          )}
        </SettingsSection>

        <SettingsSection title="Categories">
          <SettingsSwitchRow
            icon="questionmark.bubble"
            label="Questions"
            subtitle="Agent questions and decisions waiting for you."
            disabled={categoryDisabled}
            value={preferences.questions}
            onValueChange={(value) => void updatePreferences({ questions: value })}
          />
          <SettingsSwitchRow
            icon="checkmark.shield"
            label="Approvals"
            subtitle="Secret requests, pod raises, and permission approvals."
            disabled={categoryDisabled}
            value={preferences.approvals}
            onValueChange={(value) => void updatePreferences({ approvals: value })}
          />
          <SettingsSwitchRow
            icon="exclamationmark.triangle"
            label="Alerts"
            subtitle="Sync issues, failures, and system warnings."
            disabled={categoryDisabled}
            value={preferences.alerts}
            onValueChange={(value) => void updatePreferences({ alerts: value })}
          />
          <SettingsSwitchRow
            icon="bubble.left.and.bubble.right"
            label="Prompts & completions"
            subtitle="Thread prompts and finished agent turns."
            disabled={categoryDisabled}
            value={preferences.prompts}
            onValueChange={(value) => void updatePreferences({ prompts: value })}
          />
        </SettingsSection>

        <SettingsSection title="Diagnostics">
          <SettingsRow
            icon="play"
            label={testing ? "Sending test notification..." : "Send test notification"}
            value="Posts a local notification using the Alerts channel."
            disabled={testing || permission.state === "unsupported"}
            onPress={() => void handleSendTest()}
          />
        </SettingsSection>

        <View className="min-w-0 px-1">
          <Text className="text-xs text-foreground-muted">
            Each question, approval, alert, or prompt notifies at most once across Inbox, orchestrator threads, and child threads.
          </Text>
        </View>
        <View style={{ height: Math.max(insets.bottom, 18) }} />
      </ScrollView>
    </SettingsScreen>
  );
}
