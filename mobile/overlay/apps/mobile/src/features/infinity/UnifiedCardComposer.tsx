import { useCallback, useRef } from "react";
import { Pressable, View, type TextInputProps } from "react-native";
import { Path, Rect, Svg } from "react-native-svg";
import { AppText as Text, AppTextInput as Input } from "../../components/ui/AppText";
import { useGlobalVoiceInput } from "../voice-input/GlobalVoiceInputControl";

export type UnifiedCardAttachment = {
  id: string;
  filename?: string;
  name?: string;
  status?: "uploading" | "ready" | "error";
  progress?: number;
  error?: string;
};

export type UnifiedCardComposerProps = {
  surface: "question" | "approval" | "adr" | "ready_for_test" | "markdown_review";
  value: string;
  onChangeText: (nextText: string) => void;
  placeholder?: string;
  accessibilityLabel?: string;
  editable?: boolean;
  multiline?: boolean;
  minHeight?: number;
  numberOfLines?: number;
  testID?: string;
  onFocus?: TextInputProps["onFocus"];
  onBlur?: TextInputProps["onBlur"];
  onSubmitShortcut?: () => void;
  attachments?: readonly UnifiedCardAttachment[];
  onAttachFiles?: () => void;
  onRemoveAttachment?: (id: string) => void;
  onRetryAttachment?: (att: UnifiedCardAttachment) => void;
  attachLabel?: string;
  voiceLabel?: string;
  voiceTargetId?: string;
  isDark?: boolean;
  className?: string;
};

function PaperclipIcon({ color = "#9ca3af" }: { color?: string }) {
  return (
    <Svg width={15} height={15} viewBox="0 0 24 24" fill="none">
      <Path
        d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48"
        stroke={color}
        strokeWidth={2}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function MicIcon({ color = "#9ca3af" }: { color?: string }) {
  return (
    <Svg width={15} height={15} viewBox="0 0 16 16" fill="none">
      <Rect
        x={5.75}
        y={2}
        width={4.5}
        height={7.5}
        rx={2.25}
        stroke={color}
        strokeWidth={1.4}
      />
      <Path
        d="M3.5 7.5a4.5 4.5 0 009 0M8 12v2.25M5.75 14.25h4.5"
        stroke={color}
        strokeWidth={1.4}
        strokeLinecap="round"
      />
    </Svg>
  );
}

function useSafeGlobalVoice() {
  try {
    return useGlobalVoiceInput?.() ?? null;
  } catch {
    return null;
  }
}

export function UnifiedCardComposer({
  surface,
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  editable = true,
  multiline = true,
  minHeight = 40,
  numberOfLines,
  testID,
  onFocus,
  onBlur,
  onSubmitShortcut,
  attachments = [],
  onAttachFiles,
  onRemoveAttachment,
  onRetryAttachment,
  attachLabel = "Attach files",
  voiceLabel,
  voiceTargetId,
  isDark = true,
  className = "",
}: UnifiedCardComposerProps) {
  const voice = useSafeGlobalVoice();
  const supportsAttachments = typeof onAttachFiles === "function";
  const valueRef = useRef(value);
  valueRef.current = value;

  const isListening = Boolean(
    voice?.state?.active
    || voice?.state?.recording
    || voice?.state?.phase === "recording"
    || voice?.state?.phase === "listening",
  );
  const resolvedVoiceLabel = voiceLabel ?? (isListening ? "Stop dictation" : "Dictate reply");
  const iconMuted = isDark ? "#a1a1aa" : "#52525b";
  const iconActive = "#3b82f6";
  const borderColor = isDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.12)";
  const bgColor = isDark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.025)";
  const readyCount = attachments.filter((a) => !a.status || a.status === "ready").length;
  const uploading = attachments.some((a) => a.status === "uploading");

  const handleToggleVoice = useCallback(() => {
    if (!editable) return;
    const session = voice?.session as Record<string, unknown> | undefined;
    if (!session) return;
    const appendTranscript = (raw: unknown) => {
      const text = typeof raw === "string"
        ? raw.trim()
        : (typeof (raw as { text?: unknown } | null)?.text === "string"
          ? String((raw as { text: string }).text).trim()
          : "");
      if (!text) return;
      const cur = valueRef.current ?? "";
      const sep = cur && !/\s$/.test(cur) ? " " : "";
      onChangeText(`${cur}${sep}${text}`);
    };
    if (isListening) {
      if (typeof session.stop === "function") (session.stop as () => void)();
      else if (typeof session.toggle === "function") (session.toggle as () => void)();
      return;
    }
    const opts = {
      targetId: voiceTargetId ?? `unified:${surface}`,
      onTranscript: appendTranscript,
    };
    if (typeof session.start === "function") (session.start as (o: typeof opts) => void)(opts);
    else if (typeof session.toggle === "function") (session.toggle as (o: typeof opts) => void)(opts);
    else if (typeof session.openDraft === "function") (session.openDraft as () => void)();
  }, [editable, isListening, onChangeText, surface, voice, voiceTargetId]);

  return (
    <View
      testID={testID ?? `unified-composer-${surface}`}
      className={`min-w-0 gap-1.5 rounded-xl px-2.5 py-2 ${className}`}
      style={{
        borderWidth: 1,
        borderColor,
        backgroundColor: bgColor,
      }}
    >
      {attachments.length > 0 && (
        <View
          testID="unified-composer-attachments"
          className="min-w-0 flex-row flex-wrap gap-1.5"
        >
          {attachments.map((att) => {
            const label = att.filename ?? att.name ?? att.id;
            const pct = typeof att.progress === "number" && Number.isFinite(att.progress)
              ? Math.max(0, Math.min(100, Math.round(att.progress)))
              : null;
            return (
              <View
                key={att.id}
                className="max-w-full flex-row items-center gap-1 rounded-md px-2 py-1"
                style={{
                  borderWidth: 1,
                  borderColor: att.status === "error" ? "rgba(239,68,68,0.55)" : borderColor,
                }}
              >
                <Text numberOfLines={1} className="max-w-[160px] text-[11px] text-foreground">
                  {att.status === "uploading"
                    ? (pct !== null ? `${label} (${pct}%)` : `${label}…`)
                    : label}
                </Text>
                {att.status === "uploading" && pct !== null && (
                  <View
                    accessibilityRole="progressbar"
                    accessibilityValue={{ min: 0, max: 100, now: pct }}
                    style={{
                      width: 28,
                      height: 3,
                      borderRadius: 999,
                      backgroundColor: borderColor,
                      overflow: "hidden",
                    }}
                  >
                    <View
                      style={{
                        width: `${pct}%`,
                        height: "100%",
                        backgroundColor: iconActive,
                      }}
                    />
                  </View>
                )}
                {att.status === "error" && onRetryAttachment && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Retry upload ${label}`}
                    onPress={() => onRetryAttachment(att)}
                  >
                    <Text className="text-[11px] text-foreground">↻</Text>
                  </Pressable>
                )}
                {onRemoveAttachment && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Remove ${label}`}
                    onPress={() => onRemoveAttachment(att.id)}
                  >
                    <Text className="text-[11px] text-foreground-muted">×</Text>
                  </Pressable>
                )}
              </View>
            );
          })}
        </View>
      )}
      <Input
        multiline={multiline}
        numberOfLines={numberOfLines}
        editable={editable}
        placeholder={placeholder}
        accessibilityLabel={accessibilityLabel ?? placeholder}
        value={value}
        onChangeText={onChangeText}
        onFocus={onFocus}
        onBlur={onBlur}
        onSubmitEditing={onSubmitShortcut}
        style={{
          minHeight,
          borderWidth: 0,
          backgroundColor: "transparent",
          paddingHorizontal: 0,
          paddingVertical: 2,
          textAlignVertical: multiline ? "top" : "center",
        }}
      />
      <View className="min-w-0 flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-1">
          <Pressable
            testID="unified-composer-attach"
            accessibilityRole="button"
            accessibilityLabel={supportsAttachments ? attachLabel : "Attachments are not supported for this field"}
            accessibilityState={{ disabled: !editable || !supportsAttachments }}
            disabled={!editable || !supportsAttachments}
            onPress={() => {
              if (supportsAttachments) onAttachFiles?.();
            }}
            className="h-7 w-7 flex-row items-center justify-center rounded-full"
            style={{ opacity: supportsAttachments ? (uploading ? 1 : 0.85) : 0.35 }}
          >
            <PaperclipIcon color={uploading ? iconActive : iconMuted} />
            {readyCount > 0 && (
              <Text className="ml-0.5 text-[10px] font-t3-bold text-foreground">
                {String(readyCount)}
              </Text>
            )}
          </Pressable>
        </View>
        <View className="flex-row items-center gap-1">
          <Pressable
            testID="unified-composer-mic"
            accessibilityRole="button"
            accessibilityLabel={resolvedVoiceLabel}
            accessibilityState={{ selected: isListening, disabled: !editable }}
            disabled={!editable}
            onPress={handleToggleVoice}
            className="h-7 w-7 items-center justify-center rounded-full"
            style={{
              backgroundColor: isListening ? "rgba(59,130,246,0.16)" : "transparent",
              borderWidth: isListening ? 1 : 0,
              borderColor: isListening ? iconActive : "transparent",
            }}
          >
            <MicIcon color={isListening ? iconActive : iconMuted} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}
