import { useCallback, useEffect, useRef } from "react";
import { Pressable, View, type TextInputProps } from "react-native";
import { Path, Rect, Svg } from "react-native-svg";
import { AppText as Text, AppTextInput as Input } from "../../components/ui/AppText";
import { useControlTheme } from "../../components/ui/useControlTheme";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import { createVoiceInputTarget } from "../voice-input/voiceInputSession";
import { AttachmentStrip } from "./QuestionAttachmentStrip";
import type { QuestionAttachmentItem } from "./attachmentState";
import { getPillCopy } from "./pillI18n";

export type UnifiedCardAttachment = {
  id: string;
  filename?: string;
  name?: string;
  status?: "uploading" | "ready" | "error";
  progress?: number;
  error?: string;
  /** Optional rich attachment item for square 64×64 image thumbnails / file chips. */
  item?: QuestionAttachmentItem;
};

export type UnifiedCardComposerProps = {
  surface: "question" | "approval" | "adr" | "ready_for_test" | "markdown_review";
  value: string;
  onChangeText: (nextText: string) => void;
  placeholder?: string;
  accessibilityLabel?: string;
  editable?: boolean;
  /** When false, hides the text input while keeping the outer box, attachment strip, and toolbar. */
  showInput?: boolean;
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

export function UnifiedCardComposer({
  surface,
  value,
  onChangeText,
  placeholder,
  accessibilityLabel,
  editable = true,
  showInput = true,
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
  attachLabel,
  voiceLabel,
  voiceTargetId,
  isDark,
  className = "",
}: UnifiedCardComposerProps) {
  const voice = useGlobalVoiceInput();
  const { colorScheme } = useControlTheme();
  const locale = useFormattingLocale();
  const copy = getPillCopy(locale);

  const resolvedDark = isDark ?? (colorScheme === "dark");
  const ownerKey = voiceTargetId ?? `unified:${surface}`;
  const supportsAttachments = typeof onAttachFiles === "function";

  const valueRef = useRef(value);
  const onChangeTextRef = useRef(onChangeText);
  const mountedRef = useRef(true);
  const sessionRef = useRef(voice.session);
  const ownerKeyRef = useRef(ownerKey);
  const resetGenerationRef = useRef(0);
  const prevValueRef = useRef(value);

  useEffect(() => {
    // Increment reset generation when the composer is programmatically cleared
    // (non-empty -> empty while not actively recording) so stale recordings cannot refill it.
    if (prevValueRef.current.length > 0 && value.length === 0) {
      resetGenerationRef.current += 1;
    }
    prevValueRef.current = value;
    valueRef.current = value;
  }, [value]);

  useEffect(() => {
    onChangeTextRef.current = onChangeText;
  }, [onChangeText]);

  useEffect(() => {
    sessionRef.current = voice.session;
  }, [voice.session]);

  useEffect(() => {
    const prevKey = ownerKeyRef.current;
    if (prevKey !== ownerKey) {
      resetGenerationRef.current += 1;
      if (sessionRef.current.getSnapshot().ownerKey === prevKey) {
        sessionRef.current.cancel(prevKey);
      }
      sessionRef.current.setOwnerFocused(prevKey, false);
      ownerKeyRef.current = ownerKey;
    }
  }, [ownerKey]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const key = ownerKeyRef.current;
      sessionRef.current.setOwnerFocused(key, false);
      if (sessionRef.current.getSnapshot().ownerKey === key) {
        sessionRef.current.cancel(key);
      }
    };
  }, []);

  const isOwningVoice = voice.ownerKey === ownerKey;
  const isRecording = isOwningVoice && voice.state.phase === "recording";
  const isListening = isOwningVoice && voice.isBusy;
  const voiceDisabled = !editable || !voice.isAvailable || (voice.isBusy && !isOwningVoice);

  const resolvedAttachLabel = attachLabel ?? copy.composerAttachFiles;
  const resolvedVoiceLabel = voiceLabel ?? (isListening ? copy.composerStopDictation : copy.composerDictateReply);
  const iconMuted = resolvedDark ? "#a1a1aa" : "#52525b";
  const iconActive = "#3b82f6";
  const borderColor = resolvedDark ? "rgba(255,255,255,0.12)" : "rgba(0,0,0,0.16)";
  const bgColor = resolvedDark ? "rgba(255,255,255,0.04)" : "rgba(0,0,0,0.03)";
  const readyCount = attachments.filter((a) => !a.status || a.status === "ready").length;
  const uploading = attachments.some((a) => a.status === "uploading");

  const handleFocus = useCallback<NonNullable<TextInputProps["onFocus"]>>((e) => {
    sessionRef.current.setOwnerFocused(ownerKeyRef.current, true);
    onFocus?.(e);
  }, [onFocus]);

  const handleBlur = useCallback<NonNullable<TextInputProps["onBlur"]>>((e) => {
    sessionRef.current.setOwnerFocused(ownerKeyRef.current, false);
    onBlur?.(e);
  }, [onBlur]);

  const handleToggleVoice = useCallback(() => {
    if (!editable) return;
    if (isRecording) {
      voice.stop();
      return;
    }
    if (isListening) {
      voice.cancel();
      return;
    }
    if (voice.isBusy || !voice.isAvailable) return;

    const target = createVoiceInputTarget(
      ownerKey,
      () => (mountedRef.current ? valueRef.current : null),
      (nextText) => {
        if (!mountedRef.current) return;
        onChangeTextRef.current(nextText);
      },
      () => {
        const len = valueRef.current.length;
        return { start: len, end: len };
      },
    );
    void voice.session.start({
      ...target,
      readResetGeneration: () => resetGenerationRef.current,
      label: accessibilityLabel ?? placeholder ?? copy.composerDictateReply,
    });
  }, [
    accessibilityLabel,
    copy.composerDictateReply,
    editable,
    isListening,
    isRecording,
    ownerKey,
    placeholder,
    voice,
  ]);

  const richItems: QuestionAttachmentItem[] = [];
  const compactAttachments: UnifiedCardAttachment[] = [];
  for (const att of attachments) {
    if (att.item) richItems.push(att.item);
    else compactAttachments.push(att);
  }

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
      {richItems.length > 0 && (
        <AttachmentStrip
          items={richItems}
          disabled={!editable}
          onRetry={(localId) => {
            const match = attachments.find((a) => a.id === localId);
            if (match && onRetryAttachment) onRetryAttachment(match);
          }}
          onRemove={(localId) => onRemoveAttachment?.(localId)}
        />
      )}
      {compactAttachments.length > 0 && (
        <View
          testID="unified-composer-attachments"
          className="min-w-0 flex-row flex-wrap gap-1.5"
        >
          {compactAttachments.map((att) => {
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
                    accessibilityLabel={copy.composerRetryUploadFor(label)}
                    onPress={() => onRetryAttachment(att)}
                  >
                    <Text className="text-[11px] text-foreground">↻</Text>
                  </Pressable>
                )}
                {onRemoveAttachment && (
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={copy.composerRemoveAttachmentFor(label)}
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
      {showInput && (
        <Input
          multiline={multiline}
          numberOfLines={numberOfLines}
          editable={editable}
          placeholder={placeholder}
          accessibilityLabel={accessibilityLabel ?? placeholder}
          value={value}
          onChangeText={onChangeText}
          onFocus={handleFocus}
          onBlur={handleBlur}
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
      )}
      <View className="min-w-0 flex-row items-center justify-between gap-2">
        <View className="flex-row items-center gap-1">
          <Pressable
            testID="unified-composer-attach"
            accessibilityRole="button"
            accessibilityLabel={supportsAttachments ? resolvedAttachLabel : copy.composerAttachmentsUnsupported}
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
        {showInput && (
          <View className="flex-row items-center gap-1">
            <Pressable
              testID="unified-composer-mic"
              accessibilityRole="button"
              accessibilityLabel={resolvedVoiceLabel}
              accessibilityState={{ selected: isListening, disabled: voiceDisabled }}
              disabled={voiceDisabled}
              onPress={handleToggleVoice}
              className="h-7 w-7 items-center justify-center rounded-full"
              style={{
                backgroundColor: isListening ? "rgba(59,130,246,0.16)" : "transparent",
                borderWidth: isListening ? 1 : 0,
                borderColor: isListening ? iconActive : "transparent",
                opacity: voiceDisabled ? 0.4 : 1,
              }}
            >
              <MicIcon color={isListening ? iconActive : iconMuted} />
            </Pressable>
          </View>
        )}
      </View>
    </View>
  );
}
