import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import {
  Alert,
  KeyboardAvoidingView,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AppText as Text, AppTextInput as Input } from "../../components/ui/AppText";
import { uuidv4 } from "../../lib/uuid";
import { File, Paths } from "expo-file-system";
import { getDocumentAsync } from "expo-document-picker";
import Storage from "expo-sqlite/kv-store";
import { removeDocumentPickerCacheFiles } from "../../lib/composerImages";
import { useGlobalVoiceInput } from "../voice-input/VoiceInputProvider";
import { AttachmentStrip, PaperclipButton } from "./QuestionAttachmentStrip";
import {
  collectCacheUrisToClean,
  createPendingAttachmentItems,
  getAttachmentSubmitGate,
  markAttachmentError,
  markAttachmentUploading,
  markUploadingAttachmentsInterrupted,
  removeAttachmentCacheFiles,
  removeAttachmentItem,
  runAttachmentUploadLifecycle,
  shouldFallbackContentUriUpload,
  toUploadedAttachmentsPayload,
  type QuestionAttachmentItem,
} from "./attachmentState";
export { shouldFallbackContentUriUpload };
import { QuestionText } from "./QuestionText";
import { isMdxDocument } from "./markdown";
import { UnifiedCardComposer, type UnifiedCardAttachment } from "./UnifiedCardComposer";
import { InlineAudioPlayer } from "./InlineAudioPlayer";
import {
  ImageGalleryLightbox,
  OptionImagePreviewThumb,
  QuestionMedia,
  type ImageMeta,
  type ResolvedImageItem,
} from "./QuestionMedia";
import {
  appendAttachmentsMarkdown,
  resolveApprovalThreadLineage,
  type ApprovalThreadLineageNode,
  type ApprovalThreadLookup,
} from "./momento-api-client.mjs";
import { parseT3ThreadHref } from "./t3-composer-bridge.mjs";
import {
  formatBytes,
  formatDurationShort,
  formatExpiryCountdown,
  parseApprovalCard,
  parseDurationString,
} from "./approvalCard";
import {
  MAX_SECRET_INTAKE_FILE_BYTES,
  estimateBase64ByteLength,
  extractSecretIntakeControl,
  getRecordedSecretReceiptId,
  getSecretIntakeCopy,
  isSecretIntakeExpired,
  submitSecretToIntake,
} from "./secret-intake.mjs";
import { ReadyForTestIcon } from "./PillBar";
import { getPromptPaginationState, stepNext, stepPrev } from "./pagination";
import { useFormattingLocale } from "../../i18n/formattingLocale";
import { getPillCopy } from "./pillI18n";
import {
  SLIDER_THUMB_SIZE,
  formatBytesAsGibInput,
  formatMillisAsCoresInput,
  isIntermediateNumericDraft,
  isResourceValueServerValid,
  locationXToRatio,
  nearestStopIndex,
  pageXToRatio,
  parseCoresInputToMillis,
  parseGibInputToBytes,
  shouldClaimSliderMove,
  sliderRatioToValue,
  snapResourceValueToServerRule,
  valueToSliderRatio,
} from "./resourceSlider";
import {
  DEFAULT_DRAFT_SAVE_DEBOUNCE_MS,
  buildApprovalAnswerBody,
  buildPromptDraftPayload,
  buildStructuredAnswers,
  canSyncApprovalReasonDraftToServer,
  collectOptionImagePreviewCanonicalKeys,
  collectOptionImagePreviewEntries,
  extractOptionAudioPreview,
  groupReadyForTestPrompts,
  getGrantScopeHeading,
  getGrantScopeHelper,
  getGrantScopeOptionLabel,
  hydrateDraftsFromQuestion,
  isApprovalQuestion,
  isFailedQuestionEnvelope,
  isQuestionDetail,
  isQuestionExpired as expired,
  isReadyForTestQuestion,
  resolveApprovalOptions,
  resolveCpuControlSpec,
  resolveDurationControlSpec,
  resolveEffectiveApprovalControls,
  resolveGrantScopeControlSpec,
  resolveGrantScopeLocale,
  resolveMemoryControlSpec,
  validateQuestionDrafts,
  type ApprovalGrantScope,
  type Draft,
  type Drafts,
  type Prompt,
  type Question,
} from "./momento-api-client.mjs";
import { client } from "./useMomento";

export function Choice({
  label,
  selected,
  disabled,
  onPress,
}: {
  label: string;
  selected?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ selected, disabled }}
      disabled={disabled}
      onPress={onPress}
      className={`min-h-10 min-w-0 max-w-full justify-center rounded-xl px-3 py-2 active:opacity-70 ${selected ? "bg-primary" : "bg-subtle"}`}
      style={{ opacity: disabled ? 0.5 : 1 }}
    >
      <Text
        className={`text-center text-sm font-t3-medium ${selected ? "text-primary-foreground" : "text-foreground"}`}
      >
        {label}
      </Text>
    </Pressable>
  );
}

// Ephemeral in-memory map holding ONLY non-secret receipt IDs keyed by question ID.
// Raw secret values are never stored here, in AsyncStorage, or in drafts.
const pendingSecretReceipts = new Map<string, string>();

export function clearPendingSecretReceipt(questionId: string): void {
  pendingSecretReceipts.delete(questionId);
}

interface SliderGestureState {
  trackWidth: number;
  trackPageX: number;
  stops: readonly number[];
  min: number;
  max: number;
  disabled: boolean;
  onChange: (nextValue: number) => void;
  didDrag: boolean;
}

export function createResourceSliderController() {
  const s: SliderGestureState = {
    trackWidth: 0,
    trackPageX: 0,
    stops: [],
    min: 0,
    max: 0,
    disabled: false,
    onChange: () => {},
    didDrag: false,
  };

  const applyRatio = (ratio: number) => {
    if (s.disabled || s.trackWidth <= 0) return;
    const next = sliderRatioToValue(ratio, s.stops, s.min, s.max);
    s.onChange(next);
  };

  const panResponder = PanResponder.create({
    // Do not claim touch-down so parent ScrollView can scroll vertically.
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, gs) =>
      !s.disabled && shouldClaimSliderMove(gs.dx, gs.dy),
    onPanResponderTerminationRequest: () => !s.didDrag,
    onShouldBlockNativeResponder: () => s.didDrag,
    onPanResponderGrant: (evt) => {
      s.didDrag = true;
      const { pageX, locationX } = evt.nativeEvent;
      if (Number.isFinite(pageX) && Number.isFinite(locationX)) {
        s.trackPageX = pageX - locationX;
      }
    },
    onPanResponderMove: (evt, gs) => {
      if (!s.didDrag && !shouldClaimSliderMove(gs.dx, gs.dy)) return;
      s.didDrag = true;
      const { pageX } = evt.nativeEvent;
      const width = s.trackWidth;
      if (width <= 0 || !Number.isFinite(pageX)) return;
      applyRatio(pageXToRatio(pageX, s.trackPageX, width));
    },
    onPanResponderRelease: () => {
      s.didDrag = false;
    },
    onPanResponderTerminate: () => {
      s.didDrag = false;
    },
  });

  return {
    panHandlers: panResponder.panHandlers,
    applyTap(locationX: number) {
      if (s.disabled || s.trackWidth <= 0) return;
      applyRatio(locationXToRatio(locationX, s.trackWidth));
    },
    update(next: Partial<SliderGestureState>) {
      if (next.trackWidth !== undefined) s.trackWidth = next.trackWidth;
      if (next.stops !== undefined) s.stops = next.stops;
      if (next.min !== undefined) s.min = next.min;
      if (next.max !== undefined) s.max = next.max;
      if (next.disabled !== undefined) s.disabled = next.disabled;
      if (next.onChange !== undefined) s.onChange = next.onChange;
    },
  };
}

function ResourceTrackSlider({
  value,
  stops,
  min,
  max,
  disabled,
  accessibilityLabel,
  accessibilityValueText,
  onChange,
  onStep,
}: {
  value: number;
  stops: readonly number[];
  min: number;
  max: number;
  disabled?: boolean;
  accessibilityLabel: string;
  accessibilityValueText: string;
  onChange: (nextValue: number) => void;
  onStep: (delta: number) => void;
}) {
  const [trackWidth, setTrackWidth] = useState(0);
  const [sliderController] = useState(createResourceSliderController);

  useEffect(() => {
    sliderController.update({
      trackWidth,
      stops,
      min,
      max,
      disabled: Boolean(disabled),
      onChange,
    });
  }, [sliderController, trackWidth, stops, min, max, disabled, onChange]);

  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    const w = e.nativeEvent.layout.width;
    if (w > 0) {
      sliderController.update({ trackWidth: w });
      setTrackWidth(w);
    }
  }, [sliderController]);

  const ratio = valueToSliderRatio(value, stops);
  const pct = Math.max(0, Math.min(100, ratio * 100));
  const travel = Math.max(0, trackWidth - SLIDER_THUMB_SIZE);
  const thumbLeft = trackWidth > 0 ? Math.max(0, Math.min(travel, ratio * travel)) : 0;

  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={accessibilityLabel}
      accessibilityValue={{ text: accessibilityValueText }}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(e) => {
        if (e.nativeEvent.actionName === "increment") onStep(1);
        if (e.nativeEvent.actionName === "decrement") onStep(-1);
      }}
      onLayout={handleLayout}
      {...sliderController.panHandlers}
      className={`h-8 min-w-0 flex-1 justify-center ${disabled ? "opacity-40" : ""}`}
    >
      <Pressable
        disabled={disabled}
        onPress={(evt) => {
          sliderController.applyTap(evt.nativeEvent.locationX);
        }}
        className="h-8 w-full justify-center"
      >
        <View
          pointerEvents="none"
          className="h-1.5 w-full overflow-hidden rounded-full bg-subtle"
        >
          <View
            className="h-full rounded-full bg-red-500/80"
            style={{ width: `${Math.max(4, pct)}%` }}
          />
        </View>
        <View
          pointerEvents="none"
          className="size-[18px] rounded-full border-2 border-red-400 bg-card"
          style={{
            position: "absolute",
            left: thumbLeft,
          }}
        />
      </Pressable>
    </View>
  );
}

export { expired };

function parseExpiryTimestampMs(expiresAt: string | number | null | undefined): number | null {
  if (expiresAt === null || expiresAt === undefined) return null;
  const ms = typeof expiresAt === "number" ? expiresAt : Date.parse(String(expiresAt));
  return Number.isFinite(ms) ? ms : null;
}

function useExpiryNow(expiresAt: string | number | null | undefined): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const expiryMs = parseExpiryTimestampMs(expiresAt);
    if (expiryMs === null) return;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      const current = Date.now();
      const remaining = expiryMs - current;
      if (remaining <= 0) return;
      // Tick every second only in the final minute; otherwise tick every 15s (or right at the 60s threshold).
      const delay = remaining <= 60_000 ? 1000 : Math.min(15_000, remaining - 60_000);
      timerId = setTimeout(() => {
        setNow(Date.now());
        schedule();
      }, Math.max(250, delay));
    };
    schedule();
    return () => {
      if (timerId !== null) clearTimeout(timerId);
    };
  }, [expiresAt]);
  return now;
}

const ExpiryBadge = memo(function ExpiryBadge({
  expiresAt,
}: {
  expiresAt: string | number | null;
}) {
  const now = useExpiryNow(expiresAt);
  const info = formatExpiryCountdown(expiresAt, now);
  if (!info) return null;
  const toneClass = info.expired
    ? "bg-red-500/15 text-red-400"
    : info.urgent
      ? "bg-amber-500/20 text-amber-400"
      : "bg-subtle text-foreground-muted";
  return (
    <View className={`rounded-full px-2 py-0.5 ${toneClass}`}>
      <Text className={`text-[11px] font-t3-medium ${info.expired ? "text-red-400" : info.urgent ? "text-amber-400" : "text-foreground-muted"}`}>
        {info.label}
      </Text>
    </View>
  );
});

const SecretIntakeExpiryText = memo(function SecretIntakeExpiryText({
  expiresAt,
}: {
  expiresAt: string | number | null | undefined;
}) {
  const now = useExpiryNow(expiresAt);
  const info = formatExpiryCountdown(expiresAt, now);
  if (!info) return null;
  return (
    <Text
      className={`shrink text-[11px] ${
        info.expired ? "text-danger" : "text-foreground-muted"
      }`}
    >
      {info.label}
    </Text>
  );
});

const EMPTY_DRAFT: Draft = { selectedOptionIds: [], freeText: "" };

async function pickAndAttachToMdrComment({
  commentId,
  questionId,
  projectSlug,
  cancelledMdrAttachmentsRef,
  setMdrUploadingByCommentId,
  update,
  onError,
}: {
  commentId: string;
  questionId: string;
  projectSlug?: string | null;
  cancelledMdrAttachmentsRef: { current: Set<string> };
  setMdrUploadingByCommentId: Dispatch<SetStateAction<Record<string, UnifiedCardAttachment[]>>>;
  update: (updater: Draft | ((prev: Draft) => Draft)) => void;
  onError?: (message: string) => void;
}): Promise<void> {
  const picked = await getDocumentAsync({ copyToCacheDirectory: true });
  const asset = picked.assets?.[0];
  if (!asset) return;
  const localId = `mdr-att-${uuidv4()}`;
  setMdrUploadingByCommentId((prev) => ({
    ...prev,
    [commentId]: [
      ...(prev[commentId] ?? []),
      { id: localId, filename: asset.name, status: "uploading", progress: 15 },
    ],
  }));
  try {
    const file = new File(asset.uri);
    const uploaded = projectSlug
      ? await client.uploadProjectAttachment(projectSlug, file, asset.name)
      : await client.uploadQuestionAttachment(questionId, file, asset.name);
    if (cancelledMdrAttachmentsRef.current.delete(localId)) {
      return;
    }
    const nextList = [
      {
        id: uploaded?.id ?? uploaded?.attachment_id ?? localId,
        filename: uploaded?.filename ?? asset.name,
        content_type: uploaded?.content_type ?? asset.mimeType ?? file.type,
        url: uploaded?.url,
      },
    ];
    update((prev) => ({
      ...prev,
      markdownReview: {
        ...prev.markdownReview,
        comments: (prev.markdownReview?.comments ?? []).map((c) =>
          c.id === commentId
            ? {
                ...c,
                comment: appendAttachmentsMarkdown(c.comment, nextList, projectSlug ?? null),
              }
            : c,
        ),
      },
    }));
    setMdrUploadingByCommentId((prev) => ({
      ...prev,
      [commentId]: (prev[commentId] ?? []).filter((item) => item.id !== localId),
    }));
  } catch (e) {
    if (cancelledMdrAttachmentsRef.current.delete(localId)) {
      return;
    }
    const msg = e instanceof Error ? e.message : "Could not upload attachment.";
    onError?.(msg);
    setMdrUploadingByCommentId((prev) => ({
      ...prev,
      [commentId]: (prev[commentId] ?? []).map((item) =>
        item.id === localId ? { ...item, status: "error", error: msg } : item,
      ),
    }));
  } finally {
    await removeDocumentPickerCacheFiles([asset.uri]);
  }
}

const PromptEditor = memo(function PromptEditor({
  questionId,
  projectSlug,
  surface = "question",
  prompt,
  draft,
  locale,
  update,
  pillCopy,
  attachments,
  onAttachFiles,
  onRemoveAttachment,
  onRetryAttachment,
  onError,
  mdrUploadingByCommentId,
  setMdrUploadingByCommentId,
  cancelledMdrAttachmentsRef,
}: {
  questionId: string;
  projectSlug?: string | null;
  surface?: "question" | "ready_for_test";
  prompt: Prompt;
  draft: Draft;
  locale?: string | null;
  update: (updater: Draft | ((prev: Draft) => Draft)) => void;
  pillCopy: ReturnType<typeof getPillCopy>;
  attachments?: readonly UnifiedCardAttachment[];
  onAttachFiles?: () => void;
  onRemoveAttachment?: (id: string) => void;
  onRetryAttachment?: (att: UnifiedCardAttachment) => void;
  onError?: (message: string) => void;
  mdrUploadingByCommentId: Record<string, UnifiedCardAttachment[]>;
  setMdrUploadingByCommentId: Dispatch<
    SetStateAction<Record<string, UnifiedCardAttachment[]>>
  >;
  cancelledMdrAttachmentsRef: { current: Set<string> };
}) {
  const insets = useSafeAreaInsets();
  const mdrModalTopInset = Math.max(
    insets.top,
    Platform.OS === "android" ? (StatusBar.currentHeight ?? 0) : 0,
  );
  const mdrModalBottomInset = insets.bottom;
  const review = prompt.markdown_review;
  const allowEdit = review ? review.allow_edit !== false : false;
  const currentContent = review
    ? (draft.markdownReview?.editedContent ?? review.content)
    : "";
  const isEdited = Boolean(
    review &&
      typeof draft.markdownReview?.editedContent === "string" &&
      draft.markdownReview.editedContent !== review.content,
  );
  const reviewTitle =
    review?.title && review.title.trim() ? review.title.trim() : pillCopy.mdrDefaultTitle;
  const reviewFilename =
    review?.filename && review.filename.trim() ? review.filename.trim() : null;
  const isMdxReview = Boolean(
    review && (isMdxDocument(currentContent, reviewFilename) || (typeof review.content_type === "string" && review.content_type.toLowerCase().includes("mdx"))),
  );
  const [mdrModalOpen, setMdrModalOpen] = useState(false);
  const [mdrSessionText, setMdrSessionText] = useState("");
  const [mdrEditViewMode, setMdrEditViewMode] = useState<"source" | "preview">("source");
  const isMdrSessionMdx = Boolean(
    review && (isMdxDocument(mdrSessionText, reviewFilename) || (typeof review.content_type === "string" && review.content_type.toLowerCase().includes("mdx"))),
  );
  const openMdrEditor = () => {
    if (!review || !allowEdit) return;
    setMdrSessionText(draft.markdownReview?.editedContent ?? review.content);
    setMdrEditViewMode("source");
    setMdrModalOpen(true);
  };
  const cancelMdrEditor = () => {
    setMdrModalOpen(false);
    setMdrEditViewMode("source");
    setMdrSessionText("");
  };
  const commitMdrEditor = () => {
    if (!review) {
      setMdrModalOpen(false);
      return;
    }
    const nextEdited = mdrSessionText === review.content ? undefined : mdrSessionText;
    update((prev) => ({
      ...prev,
      markdownReview: {
        ...prev.markdownReview,
        editedContent: nextEdited,
      },
    }));
    setMdrModalOpen(false);
    setMdrEditViewMode("source");
    setMdrSessionText("");
  };
  const attachToMdrComment = useCallback(
    (commentId: string) =>
      pickAndAttachToMdrComment({
        commentId,
        questionId,
        projectSlug,
        cancelledMdrAttachmentsRef,
        setMdrUploadingByCommentId,
        update,
        onError,
      }),
    [cancelledMdrAttachmentsRef, onError, projectSlug, questionId, setMdrUploadingByCommentId, update],
  );
  const comments = draft.markdownReview?.comments ?? [];
  const options = prompt.options ?? [];
  const selected = draft.selectedOptionIds;
  const [resolvedOptionImages, setResolvedOptionImages] = useState<Record<string, ResolvedImageItem>>({});
  const [optionLightboxKey, setOptionLightboxKey] = useState<string | null>(null);
  const onRegisterOptionImage = useCallback((entryKey: string, item: ResolvedImageItem) => {
    setResolvedOptionImages((prev) => {
      const existing = prev[entryKey];
      if (
        existing
        && existing.uri === item.uri
        && existing.url === item.url
        && existing.label === item.label
        && existing.caption === item.caption
        && existing.alt === item.alt
      ) {
        return prev;
      }
      return { ...prev, [entryKey]: item };
    });
  }, []);
  const optionImageEntries = useMemo(
    () => collectOptionImagePreviewEntries(prompt, client.origin),
    [prompt],
  );
  const optionImageKeys = useMemo(
    () => new Set(optionImageEntries.map((entry) => entry.canonicalKey).filter(Boolean)),
    [optionImageEntries],
  );
  const optionImageMetaByOptionIndex = useMemo(() => {
    const map = new Map<number, { meta: ImageMeta; index: number }>();
    optionImageEntries.forEach((entry, idx) => {
      const itemKey = `${entry.optionIndex}:${entry.optionId}`;
      map.set(entry.optionIndex, {
        meta: {
          itemKey,
          url: entry.url,
          label: entry.label,
          caption: entry.caption,
          alt: entry.alt,
        },
        index: idx,
      });
    });
    return map;
  }, [optionImageEntries]);
  const readyOptionLightboxItems = useMemo(
    () =>
      optionImageEntries
        .map((entry) => {
          const itemKey = `${entry.optionIndex}:${entry.optionId}`;
          return resolvedOptionImages[itemKey] ?? {
            itemKey,
            url: entry.url,
            label: entry.label,
            caption: entry.caption,
            alt: entry.alt,
            uri: undefined,
            retry: () => {},
          };
        })
        .filter((item) => Boolean(item.uri)),
    [optionImageEntries, resolvedOptionImages],
  );
  const handleCloseOptionLightbox = useCallback(() => setOptionLightboxKey(null), []);
  const headerText =
    prompt.header && prompt.header.trim() && prompt.header.trim() !== prompt.prompt?.trim()
      ? prompt.header.trim()
      : null;

  return (
    <View className="min-w-0 gap-2.5">
      {headerText && (
        <Text className="text-xs font-t3-bold uppercase tracking-wide text-foreground-muted">
          {headerText}
        </Text>
      )}
      {prompt.prompt && (
        <QuestionText
          mdx={isMdxDocument(prompt.prompt)}
          locale={locale}
          className="text-sm leading-5 text-foreground"
          excludeImageKeys={optionImageKeys}
          allowedOrigin={client.origin}
        >
          {prompt.prompt}
        </QuestionText>
      )}
      {review && (
        <View className="min-w-0 overflow-hidden rounded-xl border border-input-border/60 bg-subtle/40">
          <View className="min-w-0 flex-row flex-wrap items-center justify-between gap-2 border-b border-input-border/60 px-3 py-2">
            <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1.5">
              <Text className="min-w-0 shrink text-xs font-t3-bold text-foreground">
                {reviewTitle}
              </Text>
              {reviewFilename && (
                <Text className="min-w-0 shrink rounded bg-card px-1.5 py-0.5 font-mono text-[10.5px] text-foreground-muted">
                  {reviewFilename}
                </Text>
              )}
              {isMdxReview && (
                <View className="shrink-0 rounded-full border border-input-border/70 bg-card px-2 py-0.5">
                  <Text className="text-[10.5px] font-t3-medium uppercase text-foreground-muted">
                    {pillCopy.mdrMdxBadge}
                  </Text>
                </View>
              )}
              {isEdited && (
                <View className="shrink-0 rounded-full border border-amber-500/40 bg-amber-500/15 px-2 py-0.5">
                  <Text className="text-[10.5px] font-t3-medium text-amber-400">
                    {pillCopy.mdrEdited}
                  </Text>
                </View>
              )}
            </View>
            {allowEdit && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={pillCopy.mdrEdit}
                onPress={openMdrEditor}
                className="shrink-0 rounded-lg border border-input-border/70 bg-card px-2.5 py-1 active:opacity-75"
              >
                <Text className="text-xs font-t3-medium text-foreground">
                  {pillCopy.mdrEdit}
                </Text>
              </Pressable>
            )}
          </View>
          <View className="min-w-0 px-3 py-2.5">
            {currentContent.trim() ? (
              <QuestionText mdx={isMdxReview} locale={locale} className="text-sm leading-5 text-foreground">
                {currentContent}
              </QuestionText>
            ) : (
              <Text className="text-xs italic text-foreground-muted">
                {pillCopy.mdrEmptyPreview}
              </Text>
            )}
          </View>
          {allowEdit && mdrModalOpen && (
            <Modal
              visible={mdrModalOpen}
              animationType="slide"
              presentationStyle="pageSheet"
              onRequestClose={cancelMdrEditor}
            >
              <KeyboardAvoidingView
                behavior={Platform.OS === "ios" ? "padding" : "height"}
                className="flex-1 bg-card"
              >
                <View
                  className="flex-1 min-w-0 bg-card"
                  style={{
                    paddingTop: mdrModalTopInset,
                    paddingBottom: mdrModalBottomInset,
                    paddingLeft: insets.left,
                    paddingRight: insets.right,
                  }}
                >
                  <View className="min-w-0 flex-row items-center justify-between gap-2 border-b border-input-border/60 px-4 py-3">
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={pillCopy.mdrCancel}
                      onPress={cancelMdrEditor}
                      className="shrink-0 rounded-lg px-2 py-1.5 active:opacity-70"
                    >
                      <Text className="text-sm font-t3-medium text-foreground-muted">
                        {pillCopy.mdrCancel}
                      </Text>
                    </Pressable>
                    <Text
                      numberOfLines={1}
                      className="min-w-0 flex-1 text-center text-sm font-t3-bold text-foreground"
                    >
                      {reviewTitle}
                    </Text>
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={pillCopy.mdrDone}
                      onPress={commitMdrEditor}
                      className="shrink-0 rounded-lg bg-primary px-3 py-1.5 active:opacity-75"
                    >
                      <Text className="text-sm font-t3-medium text-primary-foreground">
                        {pillCopy.mdrDone}
                      </Text>
                    </Pressable>
                  </View>
                  <View className="min-w-0 flex-row items-center gap-1.5 border-b border-input-border/40 px-4 py-2">
                    <Pressable
                      accessibilityRole="tab"
                      accessibilityState={{ selected: mdrEditViewMode === "source" }}
                      onPress={() => setMdrEditViewMode("source")}
                      className={`rounded-lg px-3 py-1.5 active:opacity-75 ${
                        mdrEditViewMode === "source"
                          ? "bg-primary/15 border border-primary/40"
                          : "border border-input-border/60 bg-subtle/40"
                      }`}
                    >
                      <Text
                        className={`text-xs font-t3-medium ${
                          mdrEditViewMode === "source" ? "text-primary-text" : "text-foreground-muted"
                        }`}
                      >
                        {pillCopy.mdrSource}
                      </Text>
                    </Pressable>
                    <Pressable
                      accessibilityRole="tab"
                      accessibilityState={{ selected: mdrEditViewMode === "preview" }}
                      onPress={() => setMdrEditViewMode("preview")}
                      className={`rounded-lg px-3 py-1.5 active:opacity-75 ${
                        mdrEditViewMode === "preview"
                          ? "bg-primary/15 border border-primary/40"
                          : "border border-input-border/60 bg-subtle/40"
                      }`}
                    >
                      <Text
                        className={`text-xs font-t3-medium ${
                          mdrEditViewMode === "preview" ? "text-primary-text" : "text-foreground-muted"
                        }`}
                      >
                        {pillCopy.mdrPreview}
                      </Text>
                    </Pressable>
                  </View>
                  <ScrollView
                    className="flex-1 min-w-0"
                    contentContainerStyle={{ flexGrow: 1, padding: 16 }}
                    keyboardShouldPersistTaps="handled"
                  >
                    {mdrEditViewMode === "preview" ? (
                      <View className="min-h-[260px] flex-1 rounded-xl border border-input-border bg-subtle/40 p-3">
                        {mdrSessionText.trim() ? (
                          <QuestionText
                            mdx={isMdrSessionMdx}
                            locale={locale}
                            className="text-sm leading-5 text-foreground"
                          >
                            {mdrSessionText}
                          </QuestionText>
                        ) : (
                          <Text className="text-xs italic text-foreground-muted">
                            {pillCopy.mdrEmptyPreview}
                          </Text>
                        )}
                      </View>
                    ) : (
                      <Input
                        accessibilityLabel={pillCopy.mdrEditorLabel(reviewTitle)}
                        multiline
                        autoFocus
                        autoCorrect={false}
                        autoCapitalize="none"
                        scrollEnabled
                        textAlignVertical="top"
                        value={mdrSessionText}
                        onChangeText={setMdrSessionText}
                        className="min-h-[260px] flex-1 rounded-xl border border-input-border bg-subtle/40 p-3 font-mono text-sm leading-5 text-foreground"
                      />
                    )}
                  </ScrollView>
                </View>
              </KeyboardAvoidingView>
            </Modal>
          )}
          {review.allow_comments !== false && (
            <View className="min-w-0 gap-2 border-t border-input-border/60 px-3 py-2">
              {comments.map((comment) => {
                const edit = (change: Partial<typeof comment>) =>
                  update((prev) => ({
                    ...prev,
                    markdownReview: {
                      ...prev.markdownReview,
                      comments: (prev.markdownReview?.comments ?? []).map((c) =>
                        c.id === comment.id ? { ...c, ...change } : c,
                      ),
                    },
                  }));
                const commentAttachments = mdrUploadingByCommentId[comment.id] ?? [];
                return (
                  <View key={comment.id} className="gap-1">
                    <Input
                      multiline
                      placeholder={pillCopy.mdrQuotedTextPlaceholder}
                      value={comment.quote}
                      onChangeText={(quote) => edit({ quote })}
                    />
                    <UnifiedCardComposer
                      surface="markdown_review"
                      multiline
                      placeholder={pillCopy.mdrCommentPlaceholder}
                      accessibilityLabel={pillCopy.mdrInlineCommentLabel}
                      value={comment.comment}
                      onChangeText={(value) => edit({ comment: value })}
                      attachments={commentAttachments}
                      onAttachFiles={() => void attachToMdrComment(comment.id)}
                      onRemoveAttachment={(attId) => {
                        cancelledMdrAttachmentsRef.current.add(attId);
                        setMdrUploadingByCommentId((prev) => ({
                          ...prev,
                          [comment.id]: (prev[comment.id] ?? []).filter((a) => a.id !== attId),
                        }));
                      }}
                      voiceTargetId={`mdr-comment:${prompt.id}:${comment.id}`}
                      minHeight={36}
                    />
                    <Choice
                      label={pillCopy.mdrRemoveComment}
                      onPress={() => {
                        for (const att of commentAttachments) {
                          cancelledMdrAttachmentsRef.current.add(att.id);
                        }
                        setMdrUploadingByCommentId((prev) => {
                          if (!(comment.id in prev)) return prev;
                          const next = { ...prev };
                          delete next[comment.id];
                          return next;
                        });
                        update((prev) => ({
                          ...prev,
                          markdownReview: {
                            ...prev.markdownReview,
                            comments: (prev.markdownReview?.comments ?? []).filter((c) => c.id !== comment.id),
                          },
                        }));
                      }}
                    />
                  </View>
                );
              })}
              <Choice
                label={pillCopy.mdrAddComment}
                onPress={() =>
                  update((prev) => ({
                    ...prev,
                    markdownReview: {
                      ...prev.markdownReview,
                      comments: [
                        ...(prev.markdownReview?.comments ?? []),
                        { id: uuidv4(), quote: "", comment: "" },
                      ],
                    },
                  }))
                }
              />
            </View>
          )}
        </View>
      )}
      {options.length > 0 && (
        <View className="min-w-0 gap-1.5">
          {options.map((option, optionIndex) => {
            const isSelected = selected.includes(option.id);
            const audioPreview = extractOptionAudioPreview(option, client.origin);
            const imagePreviewEntry = optionImageMetaByOptionIndex.get(optionIndex) ?? null;
            const optionCard = (
              <Pressable
                key={option.id}
                accessibilityRole="button"
                accessibilityState={{ selected: isSelected }}
                onPress={() => {
                  update((prev) => {
                    const prevSelected = prev.selectedOptionIds;
                    const ids = prevSelected.includes(option.id)
                      ? prevSelected.filter((id) => id !== option.id)
                      : prompt.multi_select
                        ? [...prevSelected, option.id]
                        : [option.id];
                    return { ...prev, selectedOptionIds: ids };
                  });
                }}
                className={`min-w-0 rounded-xl border px-3 py-2.5 active:opacity-75 ${
                  isSelected
                    ? "border-primary bg-primary/10"
                    : "border-input-border/70 bg-subtle/70"
                }`}
              >
                <View className="min-w-0 flex-row items-center gap-2">
                  <View
                    className={`size-4 shrink-0 items-center justify-center ${
                      prompt.multi_select ? "rounded" : "rounded-full"
                    } border ${
                      isSelected ? "border-primary bg-primary" : "border-foreground-muted/60"
                    }`}
                  >
                    {isSelected && <View className="size-1.5 rounded-full bg-primary-foreground" />}
                  </View>
                  <Text
                    className={`min-w-0 flex-1 text-sm ${
                      isSelected ? "font-t3-bold text-foreground" : "font-t3-medium text-foreground"
                    }`}
                  >
                    {option.label}
                  </Text>
                  {option.recommended && (
                    <View className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5">
                      <Text className="text-[11px] font-t3-medium text-primary-text">
                        Recommended
                      </Text>
                    </View>
                  )}
                </View>
                {imagePreviewEntry && (
                  <OptionImagePreviewThumb
                    meta={imagePreviewEntry.meta}
                    index={imagePreviewEntry.index}
                    total={optionImageEntries.length}
                    pillCopy={pillCopy}
                    onRegisterResolved={onRegisterOptionImage}
                    onOpenLightbox={setOptionLightboxKey}
                  />
                )}
                {option.description && (
                  <View className="mt-1 pl-6">
                    <QuestionText inline className="text-xs leading-4 text-foreground-muted">
                      {option.description}
                    </QuestionText>
                  </View>
                )}
                {option.warning && (
                  <View className="mt-1 pl-6">
                    <QuestionText inline className="text-xs font-t3-medium leading-4 text-amber-400">
                      {option.warning}
                    </QuestionText>
                  </View>
                )}
              </Pressable>
            );
            if (!audioPreview) return optionCard;
            return (
              <View key={option.id} className="min-w-0 gap-1.5">
                {optionCard}
                <InlineAudioPlayer
                  id={`${prompt.id}:opt:${option.id}`}
                  audio={audioPreview}
                  locale={locale}
                />
              </View>
            );
          })}
        </View>
      )}
      {(prompt.allow_free_text !== false || options.length > 0 || Boolean(onAttachFiles)) && (
        <UnifiedCardComposer
          surface={surface}
          showInput={prompt.allow_free_text !== false || options.length > 0}
          multiline
          placeholder={options.length ? "Add a note or custom answer…" : "Your reply"}
          accessibilityLabel={options.length ? "Add a note or custom answer…" : "Your reply"}
          value={draft.freeText}
          onChangeText={(freeText) => update((prev) => ({ ...prev, freeText }))}
          attachments={attachments}
          onAttachFiles={onAttachFiles}
          onRemoveAttachment={onRemoveAttachment}
          onRetryAttachment={onRetryAttachment}
          voiceTargetId={`question-prompt:${prompt.id}`}
          minHeight={40}
        />
      )}
      {optionLightboxKey && readyOptionLightboxItems.length > 0 && (
        <ImageGalleryLightbox
          items={readyOptionLightboxItems}
          initialKey={optionLightboxKey}
          pillCopy={pillCopy}
          onClose={handleCloseOptionLightbox}
        />
      )}
    </View>
  );
});

type PickedSecretFileResult =
  | { kind: "canceled" }
  | { kind: "too_large" }
  | { kind: "read_error" }
  | { kind: "ok"; encoded: string; name: string; bytes: number };

async function pickAndReadSecretIntakeFile(): Promise<PickedSecretFileResult> {
  const picked = await getDocumentAsync({
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (picked.canceled || !picked.assets?.[0]) {
    return { kind: "canceled" };
  }
  const asset = picked.assets[0];
  try {
    const size = typeof asset.size === "number" ? asset.size : null;
    if (size !== null && size > MAX_SECRET_INTAKE_FILE_BYTES) {
      return { kind: "too_large" };
    }
    const fileObj = new File(asset.uri);
    const encoded = await fileObj.base64();
    const byteLen = estimateBase64ByteLength(encoded);
    if (byteLen === null) {
      return { kind: "read_error" };
    }
    if (byteLen > MAX_SECRET_INTAKE_FILE_BYTES) {
      return { kind: "too_large" };
    }
    return {
      kind: "ok",
      encoded,
      name: asset.name || "secret",
      bytes: byteLen,
    };
  } finally {
    try {
      await removeDocumentPickerCacheFiles([asset.uri]);
    } catch {
      // Best-effort cleanup of picker cache copy.
    }
  }
}

// Serialise writes across a close and reopen. Only edited prompts are merged into a draft.
const saves = new Map<string, Promise<unknown>>();
const edited = new Map<string, Drafts>();
const uploads = new Map<string, QuestionAttachmentItem[]>();

interface RunAttachmentUploadArgs {
  questionId: string;
  item: QuestionAttachmentItem;
  controller: AbortController;
  controllers: Map<string, AbortController>;
  removedIds: Set<string>;
  commitFiles: (
    updater: (prev: QuestionAttachmentItem[]) => QuestionAttachmentItem[],
  ) => QuestionAttachmentItem[];
}

async function copyContentUriToCacheFile(uri: string, filename: string): Promise<string> {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_") || "attachment";
  const dest = new File(Paths.cache, `qatt-${uuidv4()}-${safeName}`);
  const src = new File(uri);
  await src.copy(dest);
  return dest.uri;
}

async function cleanupAttachmentCacheFiles(uris: ReadonlyArray<string | null | undefined>): Promise<void> {
  await removeAttachmentCacheFiles(uris, {
    cacheDirUri: Paths.cache.uri,
    createFile: (uri) => new File(uri),
    removePickerCacheFiles: (pickerUris) => removeDocumentPickerCacheFiles(pickerUris),
  });
}

async function runAttachmentUpload({
  questionId,
  item,
  controller,
  controllers,
  removedIds,
  commitFiles,
}: RunAttachmentUploadArgs): Promise<void> {
  await runAttachmentUploadLifecycle({
    questionId,
    item,
    controller,
    controllers,
    removedIds,
    commitFiles,
    upload: (qid, part, filename, signal, options) =>
      client.uploadQuestionAttachment(qid, part, filename, signal, options),
    deleteRemote: (qid, attachmentId) =>
      client.deleteQuestionAttachment(qid, attachmentId),
    copyToCache: (uri, filename) => copyContentUriToCacheFile(uri, filename),
    removeCacheFiles: (uris) => cleanupAttachmentCacheFiles(uris),
  });
}
const approvalReasonDraftKeyPrefix = "infinity.approvalReasonDraft.v1:";
const approvalReasonDraftMaxAgeMs = 7 * 24 * 60 * 60 * 1000;
const approvalReasonDraftMaxEntries = 100;
const approvalReasonDraftStorageDebounceMs = 250;
const approvalReasonDrafts = new Map<string, string>();
const approvalReasonDraftTimestamps = new Map<string, number>();
const approvalReasonUnsyncedClears = new Set<string>();
const approvalReasonSaveSeq = new Map<string, number>();
const approvalReasonStorageTimers = new Map<string, ReturnType<typeof setTimeout>>();
const approvalReasonPendingStorageWrites = new Map<string, string>();
const approvalReasonPersistedIds = new Set<string>();
let approvalReasonStorageScanPromise: Promise<void> | null = null;
let approvalReasonStorageScanned = false;
let lastPrunedApprovalOpenIdsSig = "";
const approvalReasonConfirmed = new Map<
  string,
  { text: string; staleServerText: string; confirmedAtMs: number }
>();

function persistApprovalReasonAsync(questionId: string, text: string): void {
  const key = approvalReasonDraftKeyPrefix + questionId;
  approvalReasonPersistedIds.add(questionId);
  try {
    const asyncStorage = Storage as typeof Storage & {
      setItem?: (k: string, v: string) => Promise<void>;
    };
    if (typeof asyncStorage.setItem === "function") {
      void asyncStorage.setItem(key, text).catch(() => {});
    } else {
      Storage.setItemSync(key, text);
    }
  } catch {
    // Ignore storage write errors; in-memory cache still preserves the draft.
  }
}

function removeApprovalReasonAsync(questionId: string): void {
  const key = approvalReasonDraftKeyPrefix + questionId;
  approvalReasonPersistedIds.delete(questionId);
  try {
    const asyncStorage = Storage as typeof Storage & {
      removeItem?: (k: string) => Promise<void>;
    };
    if (typeof asyncStorage.removeItem === "function") {
      void asyncStorage.removeItem(key).catch(() => {});
    } else {
      Storage.removeItemSync(key);
    }
  } catch {
    // Ignore storage cleanup errors.
  }
}

function cancelApprovalReasonStorageTimer(questionId: string): void {
  const existing = approvalReasonStorageTimers.get(questionId);
  if (existing !== undefined) {
    clearTimeout(existing);
    approvalReasonStorageTimers.delete(questionId);
  }
  approvalReasonPendingStorageWrites.delete(questionId);
}

function flushApprovalReasonDraftStorage(questionId: string): void {
  const existing = approvalReasonStorageTimers.get(questionId);
  if (existing !== undefined) {
    clearTimeout(existing);
    approvalReasonStorageTimers.delete(questionId);
  }
  const pendingText = approvalReasonPendingStorageWrites.get(questionId);
  if (pendingText === undefined) return;
  approvalReasonPendingStorageWrites.delete(questionId);
  persistApprovalReasonAsync(questionId, pendingText);
}

function parseServerDraftTimestampMs(question: Question): number {
  const q = question as unknown as Record<string, unknown>;
  for (const val of [q.draft_updated_at, q.draftUpdatedAt, q.updated_at, q.updatedAt]) {
    if (typeof val === "number" && Number.isFinite(val) && val > 0) return val;
    if (typeof val === "string" && val.trim()) {
      const parsed = Date.parse(val);
      if (Number.isFinite(parsed) && parsed > 0) return parsed;
    }
  }
  return 0;
}

function isAlreadyResolvedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const status = "status" in err && typeof err.status === "number" ? err.status : null;
  if (status === 409) return true;
  const message = "message" in err && typeof err.message === "string" ? err.message : "";
  return /already (?:been )?(?:answered|closed|resolved|dismissed)|no longer open/i.test(message);
}

function readApprovalReasonDraft(question: Question): string {
  // If a local clear has not yet been confirmed by the server, do not resurrect stale server text.
  if (approvalReasonUnsyncedClears.has(question.id)) return "";
  const canSync = canSyncApprovalReasonDraftToServer(question);
  const cached = approvalReasonDrafts.get(question.id);
  if (cached !== undefined) return cached;
  try {
    const raw = Storage.getItemSync(approvalReasonDraftKeyPrefix + question.id);
    if (typeof raw === "string" && raw.trim()) {
      approvalReasonDrafts.set(question.id, raw);
      return raw;
    }
  } catch {
    // Ignore storage read errors and fall back to server draft / empty string.
  }
  if (canSync) {
    const resolved = resolveApprovalOptions(question);
    const serverEntry = resolved?.promptId ? question.draft_answers?.[resolved.promptId] : null;
    const serverText = typeof serverEntry?.free_text === "string" ? serverEntry.free_text : "";
    const confirmed = approvalReasonConfirmed.get(question.id);
    if (confirmed) {
      const serverTs = parseServerDraftTimestampMs(question);
      if (serverText.trim() === confirmed.text.trim()) {
        // Server snapshot caught up with the confirmed save or clear.
        approvalReasonConfirmed.delete(question.id);
        return confirmed.text;
      }
      if (serverTs > confirmed.confirmedAtMs || serverText.trim() !== confirmed.staleServerText.trim()) {
        // Server snapshot moved ahead (e.g. edited from another device).
        approvalReasonConfirmed.delete(question.id);
        return serverText.trim() ? serverText : "";
      }
      // Snapshot is still the stale pre-save copy; keep the confirmed value/clear on reopen.
      return confirmed.text;
    }
    if (serverText.trim()) {
      // Do not permanently cache server-synced text locally so newer changes/clears from
      // another device win on reopen.
      return serverText;
    }
  }
  return "";
}

function writeApprovalReasonDraft(questionId: string, text: string, canSync = false): void {
  const nowMs = Date.now();
  approvalReasonSaveSeq.set(questionId, (approvalReasonSaveSeq.get(questionId) ?? 0) + 1);
  if (!text.trim()) {
    cancelApprovalReasonStorageTimer(questionId);
    approvalReasonConfirmed.delete(questionId);
    approvalReasonDrafts.set(questionId, "");
    approvalReasonDraftTimestamps.set(questionId, nowMs);
    if (canSync) {
      approvalReasonUnsyncedClears.add(questionId);
    } else {
      approvalReasonUnsyncedClears.delete(questionId);
    }
    removeApprovalReasonAsync(questionId);
    return;
  }
  approvalReasonUnsyncedClears.delete(questionId);
  approvalReasonConfirmed.delete(questionId);
  approvalReasonDrafts.set(questionId, text);
  approvalReasonDraftTimestamps.set(questionId, nowMs);
  // Debounce async SQLite writes so rapid keystrokes never block the JS thread.
  approvalReasonPendingStorageWrites.set(questionId, text);
  const prevTimer = approvalReasonStorageTimers.get(questionId);
  if (prevTimer !== undefined) clearTimeout(prevTimer);
  approvalReasonStorageTimers.set(
    questionId,
    setTimeout(() => {
      approvalReasonStorageTimers.delete(questionId);
      const latest = approvalReasonPendingStorageWrites.get(questionId);
      approvalReasonPendingStorageWrites.delete(questionId);
      if (latest !== undefined && latest.trim()) {
        persistApprovalReasonAsync(questionId, latest);
      }
    }, approvalReasonDraftStorageDebounceMs),
  );
}

export function clearApprovalReasonDraft(questionId: string): void {
  cancelApprovalReasonStorageTimer(questionId);
  approvalReasonSaveSeq.set(questionId, (approvalReasonSaveSeq.get(questionId) ?? 0) + 1);
  approvalReasonDrafts.delete(questionId);
  approvalReasonDraftTimestamps.delete(questionId);
  approvalReasonUnsyncedClears.delete(questionId);
  approvalReasonConfirmed.delete(questionId);
  approvalReasonPersistedIds.delete(questionId);
  try {
    Storage.removeItemSync(approvalReasonDraftKeyPrefix + questionId);
  } catch {
    // Ignore storage cleanup errors.
  }
}

export function pruneApprovalReasonDrafts(
  activeQuestionIds: Iterable<string>,
  {
    nowMs = Date.now(),
    maxAgeMs = approvalReasonDraftMaxAgeMs,
    maxEntries = approvalReasonDraftMaxEntries,
  }: { nowMs?: number; maxAgeMs?: number; maxEntries?: number } = {},
): void {
  const active = activeQuestionIds instanceof Set ? activeQuestionIds : new Set(activeQuestionIds);
  const openIdsSig = [...active].sort().join("\u001f");
  const hasInMemoryEntries =
    approvalReasonDrafts.size > 0
    || approvalReasonUnsyncedClears.size > 0
    || approvalReasonConfirmed.size > 0
    || approvalReasonPersistedIds.size > 0;
  if (
    approvalReasonStorageScanned
    && openIdsSig === lastPrunedApprovalOpenIdsSig
    && !hasInMemoryEntries
  ) {
    return;
  }
  lastPrunedApprovalOpenIdsSig = openIdsSig;
  for (const id of [...approvalReasonDrafts.keys()]) {
    const ts = approvalReasonDraftTimestamps.get(id) ?? 0;
    const expiredByTtl = maxAgeMs > 0 && ts > 0 && nowMs - ts > maxAgeMs;
    if (!active.has(id) || expiredByTtl) {
      clearApprovalReasonDraft(id);
    }
  }
  for (const id of [...approvalReasonUnsyncedClears]) {
    if (!active.has(id)) {
      clearApprovalReasonDraft(id);
    }
  }
  for (const id of [...approvalReasonConfirmed.keys()]) {
    if (!active.has(id)) {
      approvalReasonConfirmed.delete(id);
    }
  }
  for (const id of [...approvalReasonPersistedIds]) {
    if (!active.has(id)) {
      removeApprovalReasonAsync(id);
    }
  }
  if (!approvalReasonStorageScanned && !approvalReasonStorageScanPromise) {
    const storageWithAsyncKeys = Storage as typeof Storage & {
      getAllKeys?: () => Promise<string[]>;
    };
    if (typeof storageWithAsyncKeys.getAllKeys === "function") {
      const snapshotActive = new Set(active);
      approvalReasonStorageScanPromise = storageWithAsyncKeys
        .getAllKeys()
        .then((keys) => {
          approvalReasonStorageScanned = true;
          for (const key of keys) {
            if (typeof key !== "string" || !key.startsWith(approvalReasonDraftKeyPrefix)) continue;
            const id = key.slice(approvalReasonDraftKeyPrefix.length);
            if (!id || !snapshotActive.has(id)) {
              removeApprovalReasonAsync(id);
            } else {
              approvalReasonPersistedIds.add(id);
            }
          }
        })
        .catch(() => {
          approvalReasonStorageScanned = true;
        })
        .finally(() => {
          approvalReasonStorageScanPromise = null;
        });
    } else {
      approvalReasonStorageScanned = true;
    }
  }
  if (maxEntries >= 0 && approvalReasonDrafts.size > maxEntries) {
    const sorted = [...approvalReasonDrafts.keys()].sort(
      (a, b) => (approvalReasonDraftTimestamps.get(a) ?? 0) - (approvalReasonDraftTimestamps.get(b) ?? 0),
    );
    const excess = sorted.length - maxEntries;
    for (let i = 0; i < excess; i += 1) {
      const id = sorted[i];
      if (id) clearApprovalReasonDraft(id);
    }
  }
}
type OpenThreadParams = { environmentId: string; threadId: string };
type DetailProps = {
  question: Question;
  onResolved: () => void;
  threadLookup?: ApprovalThreadLookup | null;
  onOpenThread?: (params: OpenThreadParams) => void;
  projectLabel?: string | null;
  projectIcon?: ReactNode;
};

export function QuestionDetail(props: DetailProps) {
  const { question } = props;
  if (isQuestionDetail(question, question.id)) return <Editor key={question.id} {...props} />;
  return <LoadQuestion key={question.id} {...props} />;
}

function LoadQuestion({
  question,
  onResolved,
  threadLookup,
  onOpenThread,
  projectLabel,
  projectIcon,
}: DetailProps) {
  const [loaded, setLoaded] = useState<Question | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    void client
      .getQuestion(question.id, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (isFailedQuestionEnvelope(data)) {
          setFailed(true);
          return;
        }
        const item = data && typeof data === "object" && "question" in data ? data.question : data;
        if (!isQuestionDetail(item, question.id) || (expired(item) && !isApprovalQuestion(item)))
          setFailed(true);
        else setLoaded(item);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [question.id, attempt]);
  // Recheck the combined props before any editor hooks or nested render paths run.
  const detail = loaded && { ...question, ...loaded };
  if (detail && isQuestionDetail(detail, question.id))
    return (
      <Editor
        question={detail}
        onResolved={onResolved}
        threadLookup={threadLookup}
        onOpenThread={onOpenThread}
        projectLabel={projectLabel}
        projectIcon={projectIcon}
      />
    );
  if (failed || loaded)
    return (
      <Choice
        label="Could not load question · Retry"
        onPress={() => {
          setLoaded(undefined);
          setFailed(false);
          setAttempt(attempt + 1);
        }}
      />
    );
  return <Text>Loading question…</Text>;
}

function Editor({
  question: q,
  onResolved,
  threadLookup,
  onOpenThread,
  projectLabel,
  projectIcon,
}: DetailProps) {
  const [drafts, setDrafts] = useState<Drafts>(
    () => edited.get(q.id) ?? hydrateDraftsFromQuestion(q),
  );
  const draftsRef = useRef<Drafts>(drafts);
  const [stepIndex, setStepIndex] = useState(0);
  const [showTechDetails, setShowTechDetails] = useState(false);
  const pending = useRef<Record<string, unknown>>({});
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [reason, setReason] = useState(() => (isApprovalQuestion(q) ? readApprovalReasonDraft(q) : ""));
  const reasonRef = useRef(reason);
  useEffect(() => {
    reasonRef.current = reason;
  }, [reason]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const voice = useGlobalVoiceInput();
  const [files, setFiles] = useState<QuestionAttachmentItem[]>(() => uploads.get(q.id) ?? []);
  const filesRef = useRef<QuestionAttachmentItem[]>(files);
  const uploadControllersRef = useRef<Map<string, AbortController>>(new Map());
  const removedAttachmentIdsRef = useRef<Set<string>>(new Set());
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    const controllers = uploadControllersRef.current;
    const questionId = q.id;
    return () => {
      mountedRef.current = false;
      flushApprovalReasonDraftStorage(questionId);
      for (const controller of controllers.values()) {
        controller.abort();
      }
      controllers.clear();
      const interrupted = markUploadingAttachmentsInterrupted(
        filesRef.current,
        "Upload interrupted. Tap retry to upload again.",
      );
      filesRef.current = interrupted;
      uploads.set(questionId, interrupted);
    };
  }, [q.id]);
  const commitFiles = useCallback(
    (updater: (prev: QuestionAttachmentItem[]) => QuestionAttachmentItem[]) => {
      const prev = filesRef.current;
      const next = updater(prev);
      if (next === prev) return prev;
      filesRef.current = next;
      uploads.set(q.id, next);
      if (mountedRef.current) setFiles(next);
      return next;
    },
    [q.id],
  );
  const uploadSingleAttachment = useCallback(
    (item: QuestionAttachmentItem): Promise<void> => {
      if (!item.assetUri) {
        commitFiles((prev) => markAttachmentError(prev, item.localId, "Attachment file is unavailable."));
        return Promise.resolve();
      }
      removedAttachmentIdsRef.current.delete(item.localId);
      const controller = new AbortController();
      uploadControllersRef.current.get(item.localId)?.abort();
      uploadControllersRef.current.set(item.localId, controller);
      commitFiles((prev) => markAttachmentUploading(prev, item.localId));
      return runAttachmentUpload({
        questionId: q.id,
        item,
        controller,
        controllers: uploadControllersRef.current,
        removedIds: removedAttachmentIdsRef.current,
        commitFiles,
      });
    },
    [commitFiles, q.id],
  );
  const handlePickAttachments = useCallback(async () => {
    setError("");
    try {
      // copyToCacheDirectory: false returns content:// URIs immediately without
      // synchronously blocking the Android UI/bridge copying multi-select files.
      const picked = await getDocumentAsync({
        copyToCacheDirectory: false,
        multiple: true,
      });
      if (picked.canceled || !picked.assets?.length) return;
      const pending = createPendingAttachmentItems(picked.assets);
      if (!pending.length) return;
      // Commit optimistic uploading chips synchronously before kicking off any upload work.
      commitFiles((prev) => [...prev, ...pending]);
      // Limit concurrent uploads so picking multiple files does not saturate the JS bridge or network.
      const queue = [...pending];
      const concurrency = Math.min(2, queue.length);
      const workers = Array.from({ length: concurrency }, async () => {
        while (queue.length > 0 && mountedRef.current) {
          const nextItem = queue.shift();
          if (!nextItem || removedAttachmentIdsRef.current.has(nextItem.localId)) continue;
          await uploadSingleAttachment(nextItem);
        }
      });
      void Promise.all(workers);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not select attachments.");
    }
  }, [commitFiles, uploadSingleAttachment]);
  const handleRetryAttachment = useCallback(
    (localId: string) => {
      const target = filesRef.current.find((item) => item.localId === localId);
      if (!target) return;
      setError("");
      void uploadSingleAttachment(target);
    },
    [uploadSingleAttachment],
  );
  const handleRemoveAttachment = useCallback(
    async (localId: string) => {
      removedAttachmentIdsRef.current.add(localId);
      const activeController = uploadControllersRef.current.get(localId);
      if (activeController) {
        activeController.abort();
        uploadControllersRef.current.delete(localId);
      }
      let removed: QuestionAttachmentItem | null = null;
      commitFiles((prev) => {
        const res = removeAttachmentItem(prev, localId);
        removed = res.removed;
        return res.next;
      });
      const target = removed as QuestionAttachmentItem | null;
      if (!target) return;
      if (target.id) {
        try {
          await client.deleteQuestionAttachment(q.id, target.id);
        } catch {
          // Best-effort server delete on removal.
        }
      }
      if (target.assetUri) {
        try {
          await cleanupAttachmentCacheFiles([target.assetUri]);
        } catch {
          // Best-effort cleanup of picker cache copy.
        }
      }
    },
    [commitFiles, q.id],
  );
  const attachmentGate = useMemo(() => getAttachmentSubmitGate(files), [files]);
  const [mdrUploadingByCommentId, setMdrUploadingByCommentId] = useState<
    Record<string, UnifiedCardAttachment[]>
  >({});
  const cancelledMdrAttachmentsRef = useRef<Set<string>>(new Set());
  const { hasMdrUploadingAttachment, hasMdrErroredAttachment } = useMemo(() => {
    let uploading = false;
    let errored = false;
    for (const list of Object.values(mdrUploadingByCommentId)) {
      for (const a of list) {
        if (a.status === "uploading") uploading = true;
        else if (a.status === "error") errored = true;
        if (uploading && errored) break;
      }
      if (uploading && errored) break;
    }
    return { hasMdrUploadingAttachment: uploading, hasMdrErroredAttachment: errored };
  }, [mdrUploadingByCommentId]);
  const composerAttachments = useMemo<UnifiedCardAttachment[]>(
    () =>
      files.map((item) => ({
        id: item.localId,
        filename: item.filename,
        status: item.status,
        progress: item.progress,
        error: item.error ?? undefined,
        item,
      })),
    [files],
  );
  const hasUploadingAttachment = attachmentGate.uploadingCount > 0 || hasMdrUploadingAttachment;
  const hasErroredAttachment = attachmentGate.failedCount > 0 || hasMdrErroredAttachment;
  const approval = isApprovalQuestion(q);
  const parsedApproval = useMemo(
    () => (approval ? parseApprovalCard(q, threadLookup, resolveApprovalThreadLineage) : null),
    [approval, q, threadLookup],
  );
  const openLineageNode = useCallback(
    (node: ApprovalThreadLineageNode) => {
      if (node.link && /^t3-thread:\/\//i.test(node.link)) {
        const parsed = parseT3ThreadHref(node.link);
        if (parsed?.ok && onOpenThread) {
          onOpenThread({ environmentId: parsed.environmentId, threadId: parsed.threadId });
          return;
        }
      }
      if (node.environmentId && node.threadId && onOpenThread) {
        onOpenThread({ environmentId: node.environmentId, threadId: node.threadId });
        return;
      }
      if (node.link && /^https?:\/\//i.test(node.link)) {
        const href = node.link;
        void Linking.openURL(href).catch(() =>
          Alert.alert("Could not open link", href),
        );
      }
    },
    [onOpenThread],
  );
  const labels = useMemo(() => resolveApprovalOptions(q), [q]);
  const controls = useMemo(() => resolveEffectiveApprovalControls(q), [q]);
  const effectiveExpiresAt = parsedApproval?.expiresAt ?? null;
  const secretIntakeSpec = useMemo(() => extractSecretIntakeControl(q), [q]);
  const [expiryNow, setExpiryNow] = useState(Date.now);
  useEffect(() => {
    if (!approval) return;
    const nowMs = Date.now();
    const allBoundaries = [
      parseExpiryTimestampMs(q.expires_at),
      parseExpiryTimestampMs(effectiveExpiresAt),
      parseExpiryTimestampMs(secretIntakeSpec?.expires_at),
    ].filter((ms): ms is number => ms !== null);
    if (allBoundaries.some((ms) => ms <= nowMs && expiryNow < ms)) {
      setExpiryNow(nowMs);
      return;
    }
    const candidates = allBoundaries.filter((ms) => ms > nowMs);
    if (candidates.length === 0) return;
    const nextBoundaryMs = Math.min(...candidates);
    const delayMs = Math.min(2_147_483_000, Math.max(50, nextBoundaryMs - nowMs + 50));
    const timerId = setTimeout(() => setExpiryNow(Date.now()), delayMs);
    return () => clearTimeout(timerId);
  }, [approval, q.expires_at, effectiveExpiresAt, secretIntakeSpec?.expires_at, expiryNow]);
  const isExpired =
    expired(q, expiryNow) || Boolean(formatExpiryCountdown(effectiveExpiresAt, expiryNow)?.expired);
  const formattingLocale = useFormattingLocale();
  const uiLocale = resolveGrantScopeLocale(formattingLocale);
  const pillCopy = useMemo(() => getPillCopy(uiLocale), [uiLocale]);
  const spec = resolveDurationControlSpec(
    controls?.find((c) => c?.type === "duration_select"),
  );
  const specLabel = spec
    ? (uiLocale === "th" && (spec.label === "Time limit" || spec.label === "Grant duration")
      ? pillCopy.timeLimitLabel
      : spec.label)
    : "";
  const memSpec = resolveMemoryControlSpec(
    controls?.find((c) => c?.type === "memory_slider"),
  );
  const cpuSpec = resolveCpuControlSpec(
    controls?.find((c) => c?.type === "cpu_slider"),
  );
  const grantScopeSpec = resolveGrantScopeControlSpec(
    controls?.find((c) => c?.type === "grant_scope_select"),
  );
  const secretCopy = useMemo(() => getSecretIntakeCopy(uiLocale), [uiLocale]);
  const decidedSecretReceiptId = getRecordedSecretReceiptId(q);
  const isSecretIntakeExpiredNow = secretIntakeSpec
    ? (isSecretIntakeExpired(secretIntakeSpec.expires_at, expiryNow)
      || Boolean(formatExpiryCountdown(secretIntakeSpec.expires_at, expiryNow)?.expired))
    : false;
  // Ephemeral secret_intake state — NEVER persisted to AsyncStorage, drafts, or Momento.
  const [secretValue, setSecretValue] = useState("");
  const [secretFileMeta, setSecretFileMeta] = useState<{ name: string; bytes: number } | null>(null);
  const [secretRevealed, setSecretRevealed] = useState(false);
  const [secretFileError, setSecretFileError] = useState<string | null>(null);
  const [pendingSecretReceiptId, setPendingSecretReceiptId] = useState<string | null>(
    () => pendingSecretReceipts.get(q.id) ?? null,
  );
  const secretReadTokenRef = useRef(0);
  const activeSecretReceiptId = decidedSecretReceiptId ?? pendingSecretReceiptId;
  const wipeSecretInput = useCallback(() => {
    secretReadTokenRef.current += 1;
    setSecretValue("");
    setSecretFileMeta(null);
    setSecretRevealed(false);
    setSecretFileError(null);
  }, []);
  useEffect(() => {
    setPendingSecretReceiptId(pendingSecretReceipts.get(q.id) ?? null);
    wipeSecretInput();
  }, [q.id, wipeSecretInput]);
  useEffect(() => () => {
    secretReadTokenRef.current += 1;
  }, []);
  const [durationText, setDurationText] = useState(
    spec ? formatDurationShort(spec.requestedSecs) : "",
  );
  const [durationSecs, setDurationSecs] = useState<number>(spec?.requestedSecs ?? 0);
  const [memory, setMemory] = useState(String(memSpec?.requestedBytes ?? ""));
  const [memoryDraft, setMemoryDraft] = useState<string | null>(null);
  const [cpu, setCpu] = useState(String(cpuSpec?.requestedMilli ?? ""));
  const [cpuDraft, setCpuDraft] = useState<string | null>(null);
  const [grantScope, setGrantScope] = useState<ApprovalGrantScope | "">(
    grantScopeSpec?.defaultScope ?? "",
  );
  const selectedGrantScope: ApprovalGrantScope | null = grantScopeSpec
    ? (grantScope && grantScopeSpec.options.includes(grantScope)
      ? grantScope
      : grantScopeSpec.defaultScope)
    : null;
  const grantScopeLabel = grantScopeSpec
    ? (uiLocale === "th" && (grantScopeSpec.label === "Grant scope" || grantScopeSpec.label === "Scope")
      ? getGrantScopeHeading(uiLocale)
      : grantScopeSpec.label)
    : "";
  const grantScopeHelper = grantScopeSpec && selectedGrantScope
    ? getGrantScopeHelper(selectedGrantScope, uiLocale, { hasDuration: Boolean(spec) })
    : null;
  const durationParsed = spec
    ? parseDurationString(durationText, {
        minSecs: spec.minSecs,
        maxSecs: spec.maxSecs,
        allowCustom: spec.allowCustom,
        allowedSecs: spec.stops,
        locale: uiLocale,
      })
    : null;
  const seconds = durationParsed?.ok ? durationParsed.secs : durationSecs;
  const memoryBytes = Number(memory);
  const cpuMillis = Number(cpu);
  const memoryText = memSpec ? (memoryDraft ?? formatBytesAsGibInput(memoryBytes)) : "";
  const cpuText = cpuSpec ? (cpuDraft ?? formatMillisAsCoresInput(cpuMillis)) : "";
  const memoryError = memSpec && memoryDraft !== null
    ? (() => {
        const trimmed = memoryDraft.trim();
        if (!trimmed) return pillCopy.resourceNumberInvalid;
        const parsed = parseGibInputToBytes(trimmed, {
          minBytes: memSpec.minBytes,
          maxBytes: memSpec.maxBytes,
          stepBytes: memSpec.stepBytes,
          requestedBytes: memSpec.requestedBytes,
          stops: memSpec.stops,
          hasOptions: memSpec.hasOptions,
        });
        if (!parsed.ok) {
          if (parsed.reason === "range") {
            const fmtMin = formatBytes(memSpec.minBytes) ?? `${memSpec.minBytes} B`;
            const fmtMax = formatBytes(memSpec.maxBytes) ?? `${memSpec.maxBytes} B`;
            return pillCopy.resourceRangeError(fmtMin, fmtMax);
          }
          return pillCopy.resourceNumberInvalid;
        }
        return null;
      })()
    : null;
  const cpuError = cpuSpec && cpuDraft !== null
    ? (() => {
        const trimmed = cpuDraft.trim();
        if (!trimmed) return pillCopy.resourceNumberInvalid;
        const parsed = parseCoresInputToMillis(trimmed, {
          minMilli: cpuSpec.minMilli,
          maxMilli: cpuSpec.maxMilli,
          stepMilli: cpuSpec.stepMilli,
          requestedMilli: cpuSpec.requestedMilli,
          stops: cpuSpec.stops,
          hasOptions: cpuSpec.hasOptions,
        });
        if (!parsed.ok) {
          if (parsed.reason === "range") {
            const fmtMin = `${formatMillisAsCoresInput(cpuSpec.minMilli) || "0"} ${pillCopy.coresLabel}`;
            const fmtMax = `${formatMillisAsCoresInput(cpuSpec.maxMilli) || "0"} ${pillCopy.coresLabel}`;
            return pillCopy.resourceRangeError(fmtMin, fmtMax);
          }
          return pillCopy.resourceNumberInvalid;
        }
        return null;
      })()
    : null;
  const invalid =
    (spec && !durationParsed?.ok) ||
    (memSpec &&
      (Boolean(memoryError) ||
        !isResourceValueServerValid(memoryBytes, {
          min: memSpec.minBytes,
          max: memSpec.maxBytes,
          step: memSpec.stepBytes,
          requested: memSpec.requestedBytes,
          stops: memSpec.stops,
          hasOptions: memSpec.hasOptions,
        }))) ||
    (cpuSpec &&
      (Boolean(cpuError) ||
        !isResourceValueServerValid(cpuMillis, {
          min: cpuSpec.minMilli,
          max: cpuSpec.maxMilli,
          step: cpuSpec.stepMilli,
          requested: cpuSpec.requestedMilli,
          stops: cpuSpec.stops,
          hasOptions: cpuSpec.hasOptions,
        }))) ||
    (secretIntakeSpec &&
      !activeSecretReceiptId &&
      (!secretIntakeSpec.validUrl || isSecretIntakeExpiredNow || Boolean(secretFileError) || !secretValue));
  const canSyncApproval = canSyncApprovalReasonDraftToServer(q);
  const approvalPromptId = canSyncApproval ? (resolveApprovalOptions(q)?.promptId ?? null) : null;
  const serverDraftEntry = approvalPromptId ? q.draft_answers?.[approvalPromptId] : null;
  const serverDraftText =
    typeof serverDraftEntry?.free_text === "string" ? serverDraftEntry.free_text : "";
  const serverDraftTextRef = useRef(serverDraftText);
  const approvalPromptIdRef = useRef(approvalPromptId);
  useEffect(() => {
    serverDraftTextRef.current = serverDraftText;
    approvalPromptIdRef.current = approvalPromptId;
  }, [serverDraftText, approvalPromptId]);
  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const changes = pending.current;
    if (!Object.keys(changes).length) return;
    pending.current = {};
    const saveSeqAtStart = approvalReasonSaveSeq.get(q.id) ?? 0;
    const promptIdAtStart = approvalPromptIdRef.current;
    const staleServerTextAtStart = serverDraftTextRef.current;
    const save = (saves.get(q.id) ?? Promise.resolve())
      .then(() => client.saveQuestionDraft(q.id, changes))
      .then(() => {
        if (
          canSyncApproval
          && (approvalReasonSaveSeq.get(q.id) ?? 0) === saveSeqAtStart
        ) {
          // Record the confirmed value/clear so reopening from the cached pre-save
          // inbox snapshot does not restore the old note before the next poll.
          const savedEntry = promptIdAtStart && Object.prototype.hasOwnProperty.call(changes, promptIdAtStart)
            ? (changes[promptIdAtStart] as { free_text?: unknown } | null)
            : undefined;
          if (savedEntry !== undefined) {
            const savedText = typeof savedEntry?.free_text === "string" ? savedEntry.free_text : "";
            if (savedText.trim() !== staleServerTextAtStart.trim()) {
              approvalReasonConfirmed.set(q.id, {
                text: savedText,
                staleServerText: staleServerTextAtStart,
                confirmedAtMs: Date.now(),
              });
            } else {
              approvalReasonConfirmed.delete(q.id);
            }
          }
          // Server confirmed the approval note save/clear; remove local copy so
          // newer server state from other devices wins once the snapshot refreshes.
          approvalReasonDrafts.delete(q.id);
          approvalReasonDraftTimestamps.delete(q.id);
          approvalReasonUnsyncedClears.delete(q.id);
          cancelApprovalReasonStorageTimer(q.id);
          try {
            Storage.removeItemSync(approvalReasonDraftKeyPrefix + q.id);
          } catch {
            // Ignore storage cleanup errors.
          }
        }
      })
      .catch((err) => {
        if (isAlreadyResolvedError(err)) {
          clearApprovalReasonDraft(q.id);
          return;
        }
        setError("Draft did not sync. Your edits are still here.");
      })
      .finally(() => {
        if (saves.get(q.id) === save) saves.delete(q.id);
      });
    saves.set(q.id, save);
  }, [q.id, canSyncApproval]);
  useEffect(() => flush, [flush]);
  function checkAnswer(action: string) {
    if (action === "answer") {
      const gate = getAttachmentSubmitGate(filesRef.current);
      if (!gate.canSubmit) throw new Error(gate.reason || "Attachments are not ready.");
      const readyAttachments = toUploadedAttachmentsPayload(filesRef.current);
      const validation = validateQuestionDrafts(q, drafts, {
        hasAttachments: readyAttachments.length > 0,
      });
      if (!validation.valid) throw new Error(validation.error);
    }
    if (action === "approved") {
      const expiredNow =
        expired(q) || Boolean(formatExpiryCountdown(effectiveExpiresAt)?.expired);
      if (invalid || expiredNow) {
        throw new Error(pillCopy.checkGrantControls);
      }
    }
  }
  async function submit(action: "answer" | "dismiss" | "approved" | "denied") {
    if (lock.current) return;
    if (action !== "dismiss") {
      if (voice.isBusy) {
        setError(pillCopy.composerDictationActive);
        return;
      }
      if (hasUploadingAttachment) {
        setError(pillCopy.composerWaitUploads);
        return;
      }
      if (hasErroredAttachment) {
        setError(
          hasMdrErroredAttachment && attachmentGate.failedCount === 0
            ? "Remove failed inline comment attachments before submitting."
            : "Remove or retry failed attachments before submitting.",
        );
        return;
      }
    }
    lock.current = true;
    setBusy(true);
    setError("");
    const uploadedAttachments = toUploadedAttachmentsPayload(filesRef.current);
    const attachments = uploadedAttachments.length ? { attachments: uploadedAttachments } : {};
    try {
      flush();
      await saves.get(q.id);
      checkAnswer(action);
      if (action === "dismiss") await client.dismissQuestion(q.id);
      else if (action === "answer") {
        await client.answerQuestion(q.id, {
          answers: buildStructuredAnswers(q, drafts),
          answer_source: null,
          ...attachments,
        });
      } else {
        const grantedOverrides: {
          duration_seconds?: number;
          memory_bytes?: number;
          cpu_millis?: number;
          grant_scope?: ApprovalGrantScope;
          secret_receipt_id?: string;
        } = {};
        if (action === "approved") {
          const adjustedNotices: string[] = [];
          let resolvedMemoryBytes = memoryBytes;
          if (memSpec && memoryDraft !== null) {
            const parsedMem = parseGibInputToBytes(
              memoryDraft,
              {
                minBytes: memSpec.minBytes,
                maxBytes: memSpec.maxBytes,
                stepBytes: memSpec.stepBytes,
                requestedBytes: memSpec.requestedBytes,
                stops: memSpec.stops,
                hasOptions: memSpec.hasOptions,
              },
              { snap: true },
            );
            if (!parsedMem.ok) {
              setError(pillCopy.checkGrantControls);
              lock.current = false;
              setBusy(false);
              return;
            }
            resolvedMemoryBytes = parsedMem.value;
            if (parsedMem.snapped) {
              setMemory(String(parsedMem.value));
              setMemoryDraft(null);
              const fmtMem = formatBytes(parsedMem.value) ?? `${formatBytesAsGibInput(parsedMem.value)} GiB`;
              adjustedNotices.push(pillCopy.resourceAdjustedNotice(pillCopy.memoryLabel, fmtMem));
            }
          }
          let resolvedCpuMillis = cpuMillis;
          if (cpuSpec && cpuDraft !== null) {
            const parsedCpu = parseCoresInputToMillis(
              cpuDraft,
              {
                minMilli: cpuSpec.minMilli,
                maxMilli: cpuSpec.maxMilli,
                stepMilli: cpuSpec.stepMilli,
                requestedMilli: cpuSpec.requestedMilli,
                stops: cpuSpec.stops,
                hasOptions: cpuSpec.hasOptions,
              },
              { snap: true },
            );
            if (!parsedCpu.ok) {
              setError(pillCopy.checkGrantControls);
              lock.current = false;
              setBusy(false);
              return;
            }
            resolvedCpuMillis = parsedCpu.value;
            if (parsedCpu.snapped) {
              setCpu(String(parsedCpu.value));
              setCpuDraft(null);
              const fmtCpu = `${formatMillisAsCoresInput(parsedCpu.value)} ${pillCopy.coresLabel}`;
              adjustedNotices.push(pillCopy.resourceAdjustedNotice(pillCopy.cpuLabel, fmtCpu));
            }
          }
          if (adjustedNotices.length > 0) {
            setError(adjustedNotices.join(" "));
            lock.current = false;
            setBusy(false);
            return;
          }
          if (spec) grantedOverrides.duration_seconds = seconds;
          if (memSpec) grantedOverrides.memory_bytes = resolvedMemoryBytes;
          if (cpuSpec) grantedOverrides.cpu_millis = resolvedCpuMillis;
          if (grantScopeSpec && selectedGrantScope) {
            grantedOverrides.grant_scope = selectedGrantScope;
          }
          if (secretIntakeSpec) {
            let receiptId = pendingSecretReceipts.get(q.id) ?? activeSecretReceiptId;
            if (!receiptId) {
              if (isSecretIntakeExpired(secretIntakeSpec.expires_at)) {
                setError(secretCopy.expired);
                lock.current = false;
                setBusy(false);
                return;
              }
              if (!secretIntakeSpec.validUrl) {
                setError(secretCopy.invalidUrl);
                lock.current = false;
                setBusy(false);
                return;
              }
              if (!secretValue) {
                setError(secretCopy.required);
                lock.current = false;
                setBusy(false);
                return;
              }
              try {
                receiptId = await submitSecretToIntake({
                  submitUrl: secretIntakeSpec.submit_url,
                  format: secretIntakeSpec.format,
                  value: secretValue,
                  filename: secretFileMeta?.name ?? "secret",
                });
              } catch (intakeErr) {
                const code = (intakeErr as { code?: string; status?: number } | null)?.code;
                if (code === "invalid_receipt") {
                  wipeSecretInput();
                  setError(secretCopy.invalidReceipt);
                } else if (code === "submit_failed") {
                  const status = (intakeErr as { status?: number }).status ?? 0;
                  setError(secretCopy.submitFailed(status));
                } else if (code === "file_too_large") {
                  setError(secretCopy.fileTooLarge);
                } else if (code === "invalid_url") {
                  setError(secretCopy.invalidUrl);
                } else {
                  setError(secretCopy.networkError);
                }
                lock.current = false;
                setBusy(false);
                return;
              }
              wipeSecretInput();
              pendingSecretReceipts.set(q.id, receiptId);
              setPendingSecretReceiptId(receiptId);
            }
            grantedOverrides.secret_receipt_id = receiptId;
          }
        } else if (secretIntakeSpec) {
          wipeSecretInput();
        }
        await client.answerQuestion(
          q.id,
          {
            ...buildApprovalAnswerBody(q, {
              reason: reasonRef.current,
              decision: action,
              ...(Object.keys(grantedOverrides).length > 0 ? { grantedOverrides } : {}),
            }),
            ...attachments,
          },
        );
        if (secretIntakeSpec) {
          pendingSecretReceipts.delete(q.id);
          setPendingSecretReceiptId(null);
          wipeSecretInput();
        }
      }
      const cacheUris = collectCacheUrisToClean(filesRef.current);
      if (cacheUris.length > 0) {
        void cleanupAttachmentCacheFiles(cacheUris).catch(() => {});
      }
      uploads.delete(q.id);
      edited.delete(q.id);
      clearApprovalReasonDraft(q.id);
      onResolved();
    } catch (e) {
      if (isAlreadyResolvedError(e)) {
        const cacheUris = collectCacheUrisToClean(filesRef.current);
        if (cacheUris.length > 0) {
          void cleanupAttachmentCacheFiles(cacheUris).catch(() => {});
        }
        uploads.delete(q.id);
        edited.delete(q.id);
        clearApprovalReasonDraft(q.id);
      }
      setError(e instanceof Error ? e.message : "Reply failed. Try again.");
      lock.current = false;
      setBusy(false);
    }
  }

  const isRft = !approval && isReadyForTestQuestion(q);
  const effectivePrompts = useMemo(
    () => (!approval ? groupReadyForTestPrompts(q) : []),
    [approval, q],
  );
  const pagination = useMemo(
    () => (!approval ? getPromptPaginationState(effectivePrompts, stepIndex, drafts) : null),
    [approval, effectivePrompts, stepIndex, drafts],
  );
  const currentPrompt = pagination?.currentPrompt ?? null;
  const contextExcludeImageKeys = useMemo(
    () =>
      currentPrompt
        ? collectOptionImagePreviewCanonicalKeys(currentPrompt, client.origin)
        : null,
    [currentPrompt],
  );
  const handlePromptUpdate = useCallback(
    (nextOrUpdater: Draft | ((prev: Draft) => Draft)) => {
      if (!currentPrompt) return;
      const prev = draftsRef.current;
      const currentDraft = prev[currentPrompt.id] ?? EMPTY_DRAFT;
      const next = typeof nextOrUpdater === "function"
        ? nextOrUpdater(currentDraft)
        : nextOrUpdater;
      const changed = { ...prev, [currentPrompt.id]: next };
      draftsRef.current = changed;
      edited.set(q.id, changed);
      setDrafts(changed);
      pending.current[currentPrompt.id] = buildPromptDraftPayload(currentPrompt, next);
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, DEFAULT_DRAFT_SAVE_DEBOUNCE_MS);
    },
    [currentPrompt, flush, q.id],
  );
  const handlePickFilesPress = useCallback(() => {
    void handlePickAttachments();
  }, [handlePickAttachments]);
  const handleRemoveAttachmentPress = useCallback(
    (localId: string) => {
      void handleRemoveAttachment(localId);
    },
    [handleRemoveAttachment],
  );
  const handleRetryUnifiedAttachment = useCallback(
    (att: UnifiedCardAttachment) => {
      handleRetryAttachment(att.id);
    },
    [handleRetryAttachment],
  );
  const handlePromptError = useCallback((msg: string) => {
    setError(msg);
  }, []);

  return (
    <View className="min-w-0 gap-2.5" pointerEvents={busy ? "none" : "auto"}>
      {approval && parsedApproval ? (
        <>
          <View className="min-w-0 flex-row flex-wrap items-center gap-1.5">
            <View className="rounded-full bg-amber-500/20 px-2 py-0.5">
              <Text className="text-[11px] font-t3-bold text-amber-400">
                {parsedApproval.actionBadge}
              </Text>
            </View>
            {(grantScopeSpec && selectedGrantScope
              ? getGrantScopeOptionLabel(selectedGrantScope, uiLocale)
              : parsedApproval.scopeBadge) && (
              <View className="rounded-full bg-subtle px-2 py-0.5">
                <Text className="text-[11px] font-t3-medium text-foreground-muted">
                  {grantScopeSpec && selectedGrantScope
                    ? getGrantScopeOptionLabel(selectedGrantScope, uiLocale)
                    : parsedApproval.scopeBadge}
                </Text>
              </View>
            )}
            <ExpiryBadge expiresAt={effectiveExpiresAt} />
          </View>

          {!!parsedApproval.summary && (
            <QuestionText className="text-sm leading-5 text-foreground">
              {parsedApproval.summary}
            </QuestionText>
          )}
          {!!parsedApproval.reason && (
            <QuestionText className="text-xs leading-4 text-foreground-muted">
              {parsedApproval.reason}
            </QuestionText>
          )}
          {!!parsedApproval.promptText && (
            <QuestionText className="text-sm leading-5 text-foreground">
              {parsedApproval.promptText}
            </QuestionText>
          )}
          {q.prompts?.map((p, index) => (
            <QuestionMedia
              key={p.id}
              question={q}
              index={index}
              locale={uiLocale}
              dedupOptionPreviews={false}
            />
          ))}

          {((projectLabel || parsedApproval.projectLabel) || parsedApproval.lineageNodes.length > 0) && (
            <View
              testID="approval-thread-lineage"
              accessibilityLabel={pillCopy.threadLineage}
              className="min-w-0 gap-1.5 rounded-xl border border-input-border/60 bg-subtle/50 px-3 py-2"
            >
              {(projectLabel || parsedApproval.projectLabel) ? (
                <View
                  testID="approval-project-row"
                  className="min-w-0 flex-row items-center gap-2"
                >
                  <Text className="w-24 shrink-0 text-xs font-t3-medium text-foreground-muted">
                    Project
                  </Text>
                  <View className="min-w-0 flex-1 flex-row items-center gap-1.5">
                    {projectIcon ? (
                      <View className="shrink-0">{projectIcon}</View>
                    ) : null}
                    <Text
                      selectable
                      className="min-w-0 flex-1 text-xs text-foreground"
                    >
                      {projectLabel || parsedApproval.projectLabel}
                    </Text>
                  </View>
                </View>
              ) : null}
              {parsedApproval.lineageNodes.length > 0 ? (
                <View className="min-w-0 flex-row items-start gap-2">
                  <Text className="w-24 shrink-0 pt-0.5 text-xs font-t3-medium text-foreground-muted">
                    {pillCopy.threadLineage}
                  </Text>
                  <View className="min-w-0 flex-1 flex-row items-start gap-1.5">
                    {projectIcon ? (
                      <View className="mt-0.5 shrink-0">{projectIcon}</View>
                    ) : null}
                    <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-1">
                      {parsedApproval.lineageNodes.flatMap((node, idx) => {
                        const canOpenT3 = Boolean(
                          onOpenThread &&
                            ((node.link && /^t3-thread:\/\//i.test(node.link) && parseT3ThreadHref(node.link)?.ok) ||
                              (node.environmentId && node.threadId)),
                        );
                        const canOpenHttp = Boolean(node.link && /^https?:\/\//i.test(node.link));
                        const clickable = canOpenT3 || canOpenHttp;
                        const nodeEl = clickable ? (
                          <Pressable
                            key={`lin-${idx}-${node.id}`}
                            accessibilityRole="link"
                            accessibilityLabel={node.title}
                            onPress={() => openLineageNode(node)}
                            className="min-w-0 rounded px-0.5 py-0.5 active:opacity-70"
                          >
                            <Text
                              className={`min-w-0 text-xs underline ${node.isCurrent ? "font-t3-semibold text-foreground" : "text-primary"}`}
                            >
                              {node.title}
                            </Text>
                          </Pressable>
                        ) : (
                          <Text
                            key={`lin-${idx}-${node.id}`}
                            selectable
                            className={`min-w-0 text-xs ${node.isCurrent ? "font-t3-semibold text-foreground" : "text-foreground-muted"}`}
                          >
                            {node.title}
                          </Text>
                        );
                        if (idx < parsedApproval.lineageNodes.length - 1) {
                          return [
                            nodeEl,
                            <Text
                              key={`lin-sep-${idx}`}
                              accessibilityElementsHidden
                              importantForAccessibility="no"
                              className="text-xs text-foreground-muted"
                            >
                              /
                            </Text>,
                          ];
                        }
                        return [nodeEl];
                      })}
                    </View>
                  </View>
                </View>
              ) : null}
            </View>
          )}

          {parsedApproval.metadataRows.length > 0 && (
            <View className="min-w-0 gap-1.5 rounded-xl border border-input-border/60 bg-subtle/50 px-3 py-2">
              {parsedApproval.metadataRows.map((row, idx) => (
                <View key={`${row.label}-${idx}`} className="min-w-0 flex-row items-start gap-2">
                  <Text className="w-20 shrink-0 text-xs font-t3-medium text-foreground-muted">
                    {row.label}
                  </Text>
                  <Text selectable className="min-w-0 flex-1 text-xs text-foreground">
                    {row.value}
                  </Text>
                </View>
              ))}
            </View>
          )}

          {parsedApproval.readOnlyControlRows.length > 0 && (
            <View className="min-w-0 gap-1 rounded-xl border border-input-border/60 bg-subtle/40 px-3 py-2">
              <Text className="text-[11px] font-t3-medium text-foreground-muted">
                {pillCopy.requestedLimits}
              </Text>
              {parsedApproval.readOnlyControlRows.map((row, idx) => (
                <View key={`${row.label}-${idx}`} className="min-w-0 flex-row items-start gap-2">
                  <Text className="w-20 shrink-0 text-xs font-t3-medium text-foreground-muted">
                    {row.label}
                  </Text>
                  <Text selectable className="min-w-0 flex-1 text-xs text-foreground">
                    {row.value}
                  </Text>
                </View>
              ))}
            </View>
          )}

          {spec && (
            <View className="min-w-0 gap-1.5 border-b border-input-border/60 pb-2.5">
              <View className="min-w-0 flex-row items-center justify-between gap-2">
                <Text className="min-w-0 shrink text-xs font-t3-medium text-foreground-muted">
                  {specLabel}
                </Text>
                <Text className="font-mono text-xs font-t3-bold text-foreground">
                  {formatDurationShort(seconds)}
                </Text>
              </View>
              <View className="min-w-0 flex-row flex-wrap items-center gap-1.5">
                {spec.stops.map((stop) => {
                  const active = stop === seconds;
                  return (
                    <Pressable
                      key={stop}
                      accessibilityRole="button"
                      accessibilityState={{ selected: active }}
                      onPress={() => {
                        setDurationSecs(stop);
                        setDurationText(formatDurationShort(stop));
                      }}
                      className={`rounded-full border px-2.5 py-1 active:opacity-70 ${
                        active
                          ? "border-amber-500/60 bg-subtle"
                          : "border-input-border/60 bg-transparent"
                      }`}
                    >
                      <Text
                        className={`font-mono text-[11px] ${
                          active ? "font-t3-bold text-foreground" : "text-foreground-muted"
                        }`}
                      >
                        {formatDurationShort(stop)}
                      </Text>
                    </Pressable>
                  );
                })}
                {spec.allowCustom && (
                  <Input
                    accessibilityLabel={pillCopy.customDurationLabel}
                    placeholder={pillCopy.customDurationPlaceholder}
                    value={durationText}
                    onChangeText={(text) => {
                      setDurationText(text);
                      const parsed = parseDurationString(text, {
                        minSecs: spec.minSecs,
                        maxSecs: spec.maxSecs,
                        allowCustom: spec.allowCustom,
                        allowedSecs: spec.stops,
                        locale: uiLocale,
                      });
                      if (parsed.ok) setDurationSecs(parsed.secs);
                    }}
                    autoCapitalize="none"
                    autoCorrect={false}
                    className="min-w-[76px] max-w-[110px] shrink border-b border-input-border px-2 py-1 font-mono text-xs text-foreground"
                  />
                )}
              </View>
              {durationParsed && !durationParsed.ok && (
                <Text className="text-xs text-red-400">
                  {durationParsed.error}
                </Text>
              )}
            </View>
          )}
          {memSpec && (() => {
            const formatMem = (bytes: number) =>
              formatBytes(bytes) ?? `${Math.round(bytes / 1024 ** 2)} MiB`;
            const memSnapSpec = {
              min: memSpec.minBytes,
              max: memSpec.maxBytes,
              step: memSpec.stepBytes,
              requested: memSpec.requestedBytes,
              stops: memSpec.stops,
              hasOptions: memSpec.hasOptions,
            };
            const memIdx = nearestStopIndex(memSpec.stops, memoryBytes);
            const setMemValue = (nextBytes: number) => {
              const snapped = snapResourceValueToServerRule(nextBytes, memSnapSpec);
              setMemory(String(snapped));
              setMemoryDraft(null);
            };
            const stepMem = (delta: number) => {
              const next = memSpec.stops[Math.max(0, Math.min(memSpec.stops.length - 1, memIdx + delta))];
              if (next !== undefined) setMemValue(next);
            };
            return (
              <View className="min-w-0 gap-1.5 border-b border-input-border/60 pb-2.5">
                <View className="min-w-0 flex-row items-center justify-between gap-2">
                  <Text className="min-w-0 shrink text-xs font-t3-medium text-foreground-muted">
                    {memSpec.label} · {pillCopy.memoryLabel}
                  </Text>
                  <View className="min-w-0 shrink-0 flex-row items-center gap-1.5">
                    <Input
                      accessibilityLabel={pillCopy.memoryInputLabel}
                      keyboardType="decimal-pad"
                      value={memoryText}
                      onChangeText={(next) => {
                        setMemoryDraft(next);
                        if (isIntermediateNumericDraft(next) && next.trim() === "") return;
                        const parsed = parseGibInputToBytes(
                          next,
                          {
                            minBytes: memSpec.minBytes,
                            maxBytes: memSpec.maxBytes,
                            stepBytes: memSpec.stepBytes,
                            requestedBytes: memSpec.requestedBytes,
                            stops: memSpec.stops,
                            hasOptions: memSpec.hasOptions,
                          },
                          { snap: true },
                        );
                        if (parsed.ok) {
                          setMemory(String(parsed.value));
                        }
                      }}
                      onBlur={() => {
                        if (memoryDraft === null) return;
                        const parsed = parseGibInputToBytes(
                          memoryDraft,
                          {
                            minBytes: memSpec.minBytes,
                            maxBytes: memSpec.maxBytes,
                            stepBytes: memSpec.stepBytes,
                            requestedBytes: memSpec.requestedBytes,
                            stops: memSpec.stops,
                            hasOptions: memSpec.hasOptions,
                          },
                          { clamp: true, snap: true },
                        );
                        if (parsed.ok) {
                          setMemValue(parsed.value);
                        } else {
                          setMemValue(memoryBytes > 0 ? memoryBytes : memSpec.requestedBytes);
                        }
                      }}
                      selectTextOnFocus
                      className="min-w-[58px] max-w-[84px] border-b border-input-border px-1.5 py-0.5 text-right font-mono text-xs font-t3-bold text-foreground"
                    />
                    <Text className="font-mono text-xs text-foreground-muted">GiB</Text>
                  </View>
                </View>
                <View className="min-w-0 flex-row items-center gap-2">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={pillCopy.decrease(pillCopy.memoryLabel)}
                    disabled={memIdx <= 0}
                    onPress={() => stepMem(-1)}
                    className={`size-7 items-center justify-center rounded-full border border-input-border/60 ${memIdx <= 0 ? "opacity-40" : "active:opacity-70"}`}
                  >
                    <Text className="font-mono text-sm font-t3-bold text-foreground">−</Text>
                  </Pressable>
                  <ResourceTrackSlider
                    value={memoryBytes}
                    stops={memSpec.stops}
                    min={memSpec.sliderMinBytes}
                    max={memSpec.sliderMaxBytes}
                    accessibilityLabel={`${memSpec.label} ${pillCopy.memoryLabel}`}
                    accessibilityValueText={formatMem(memoryBytes)}
                    onChange={setMemValue}
                    onStep={stepMem}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={pillCopy.increase(pillCopy.memoryLabel)}
                    disabled={memIdx >= memSpec.stops.length - 1}
                    onPress={() => stepMem(1)}
                    className={`size-7 items-center justify-center rounded-full border border-input-border/60 ${memIdx >= memSpec.stops.length - 1 ? "opacity-40" : "active:opacity-70"}`}
                  >
                    <Text className="font-mono text-sm font-t3-bold text-foreground">+</Text>
                  </Pressable>
                </View>
                <View className="min-w-0 flex-row items-center justify-between gap-2">
                  <Text className="font-mono text-[10.5px] text-foreground-muted">
                    {formatMem(memSpec.sliderMinBytes)}
                  </Text>
                  <Text className="shrink font-mono text-[10.5px] text-foreground-muted" numberOfLines={1}>
                    {`${pillCopy.requestedPrefix}: ${formatMem(memSpec.requestedBytes)}`}
                  </Text>
                  <Text className="font-mono text-[10.5px] text-foreground-muted">
                    {formatMem(memSpec.sliderMaxBytes)}
                  </Text>
                </View>
                {memoryError && (
                  <Text className="text-xs text-red-400">{memoryError}</Text>
                )}
              </View>
            );
          })()}
          {cpuSpec && (() => {
            const formatCpu = (milli: number) =>
              `${(milli / 1000).toFixed(2).replace(/\.?0+$/, "")} CPU`;
            const cpuSnapSpec = {
              min: cpuSpec.minMilli,
              max: cpuSpec.maxMilli,
              step: cpuSpec.stepMilli,
              requested: cpuSpec.requestedMilli,
              stops: cpuSpec.stops,
              hasOptions: cpuSpec.hasOptions,
            };
            const cpuIdx = nearestStopIndex(cpuSpec.stops, cpuMillis);
            const setCpuValue = (nextMilli: number) => {
              const snapped = snapResourceValueToServerRule(nextMilli, cpuSnapSpec);
              setCpu(String(snapped));
              setCpuDraft(null);
            };
            const stepCpu = (delta: number) => {
              const next = cpuSpec.stops[Math.max(0, Math.min(cpuSpec.stops.length - 1, cpuIdx + delta))];
              if (next !== undefined) setCpuValue(next);
            };
            return (
              <View className="min-w-0 gap-1.5 border-b border-input-border/60 pb-2.5">
                <View className="min-w-0 flex-row items-center justify-between gap-2">
                  <Text className="min-w-0 shrink text-xs font-t3-medium text-foreground-muted">
                    {cpuSpec.label} · {pillCopy.cpuLabel}
                  </Text>
                  <View className="min-w-0 shrink-0 flex-row items-center gap-1.5">
                    <Input
                      accessibilityLabel={pillCopy.cpuInputLabel}
                      keyboardType="decimal-pad"
                      value={cpuText}
                      onChangeText={(next) => {
                        setCpuDraft(next);
                        if (isIntermediateNumericDraft(next) && next.trim() === "") return;
                        const parsed = parseCoresInputToMillis(
                          next,
                          {
                            minMilli: cpuSpec.minMilli,
                            maxMilli: cpuSpec.maxMilli,
                            stepMilli: cpuSpec.stepMilli,
                            requestedMilli: cpuSpec.requestedMilli,
                            stops: cpuSpec.stops,
                            hasOptions: cpuSpec.hasOptions,
                          },
                          { snap: true },
                        );
                        if (parsed.ok) {
                          setCpu(String(parsed.value));
                        }
                      }}
                      onBlur={() => {
                        if (cpuDraft === null) return;
                        const parsed = parseCoresInputToMillis(
                          cpuDraft,
                          {
                            minMilli: cpuSpec.minMilli,
                            maxMilli: cpuSpec.maxMilli,
                            stepMilli: cpuSpec.stepMilli,
                            requestedMilli: cpuSpec.requestedMilli,
                            stops: cpuSpec.stops,
                            hasOptions: cpuSpec.hasOptions,
                          },
                          { clamp: true, snap: true },
                        );
                        if (parsed.ok) {
                          setCpuValue(parsed.value);
                        } else {
                          setCpuValue(cpuMillis > 0 ? cpuMillis : cpuSpec.requestedMilli);
                        }
                      }}
                      selectTextOnFocus
                      className="min-w-[58px] max-w-[84px] border-b border-input-border px-1.5 py-0.5 text-right font-mono text-xs font-t3-bold text-foreground"
                    />
                    <Text className="font-mono text-xs text-foreground-muted">{pillCopy.coresLabel}</Text>
                  </View>
                </View>
                <View className="min-w-0 flex-row items-center gap-2">
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={pillCopy.decrease(pillCopy.cpuLabel)}
                    disabled={cpuIdx <= 0}
                    onPress={() => stepCpu(-1)}
                    className={`size-7 items-center justify-center rounded-full border border-input-border/60 ${cpuIdx <= 0 ? "opacity-40" : "active:opacity-70"}`}
                  >
                    <Text className="font-mono text-sm font-t3-bold text-foreground">−</Text>
                  </Pressable>
                  <ResourceTrackSlider
                    value={cpuMillis}
                    stops={cpuSpec.stops}
                    min={cpuSpec.sliderMinMilli}
                    max={cpuSpec.sliderMaxMilli}
                    accessibilityLabel={`${cpuSpec.label} ${pillCopy.cpuLabel}`}
                    accessibilityValueText={formatCpu(cpuMillis)}
                    onChange={setCpuValue}
                    onStep={stepCpu}
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={pillCopy.increase(pillCopy.cpuLabel)}
                    disabled={cpuIdx >= cpuSpec.stops.length - 1}
                    onPress={() => stepCpu(1)}
                    className={`size-7 items-center justify-center rounded-full border border-input-border/60 ${cpuIdx >= cpuSpec.stops.length - 1 ? "opacity-40" : "active:opacity-70"}`}
                  >
                    <Text className="font-mono text-sm font-t3-bold text-foreground">+</Text>
                  </Pressable>
                </View>
                <View className="min-w-0 flex-row items-center justify-between gap-2">
                  <Text className="font-mono text-[10.5px] text-foreground-muted">
                    {formatCpu(cpuSpec.sliderMinMilli)}
                  </Text>
                  <Text className="shrink font-mono text-[10.5px] text-foreground-muted" numberOfLines={1}>
                    {`${pillCopy.requestedPrefix}: ${formatCpu(cpuSpec.requestedMilli)}`}
                  </Text>
                  <Text className="font-mono text-[10.5px] text-foreground-muted">
                    {formatCpu(cpuSpec.sliderMaxMilli)}
                  </Text>
                </View>
                {cpuError && (
                  <Text className="text-xs text-red-400">{cpuError}</Text>
                )}
              </View>
            );
          })()}

          {(parsedApproval.technicalRows.length > 0 || parsedApproval.rawJson) && (
            <View className="min-w-0 gap-1.5">
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ expanded: showTechDetails }}
                onPress={() => setShowTechDetails((prev) => !prev)}
                className="self-start rounded-lg px-1 py-0.5 active:opacity-70"
              >
                <Text className="text-xs font-t3-medium text-foreground-muted">
                  {showTechDetails ? pillCopy.hideDetails : pillCopy.showDetails}
                </Text>
              </Pressable>
              {showTechDetails && (
                <View className="min-w-0 gap-1.5 rounded-xl border border-input-border/60 bg-subtle/40 px-2.5 py-2">
                  {parsedApproval.technicalRows.map((row, idx) => (
                    <View key={`${row.label}-${idx}`} className="min-w-0 flex-row items-start gap-2">
                      <Text className="w-24 shrink-0 text-[11px] text-foreground-muted">
                        {row.label}
                      </Text>
                      <Text selectable className="min-w-0 flex-1 font-mono text-[11px] text-foreground-muted">
                        {row.value}
                      </Text>
                    </View>
                  ))}
                  {parsedApproval.rawJson && (
                    <Text selectable className="mt-1 font-mono text-[10px] leading-4 text-foreground-muted">
                      {parsedApproval.rawJson}
                    </Text>
                  )}
                </View>
              )}
            </View>
          )}

          {labels &&
            [labels.approveOption, labels.denyOption].map((option) => (
              <View key={option.id} className="min-w-0 gap-1">
                {!!option.description && (
                  <QuestionText inline className="text-xs leading-4 text-foreground-muted">
                    {`${option.label}: ${option.description}`}
                  </QuestionText>
                )}
                {!!option.warning && (
                  <View
                    accessibilityRole="text"
                    className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-2.5 py-1.5"
                  >
                    <QuestionText
                      inline
                      className="text-xs font-t3-medium leading-4 text-amber-400"
                    >
                      {`${option.label}: ${option.warning}`}
                    </QuestionText>
                  </View>
                )}
              </View>
            ))}

          <UnifiedCardComposer
            surface="approval"
            multiline
            placeholder="Reason (optional)"
            accessibilityLabel="Reason (optional)"
            value={reason}
            onBlur={() => flushApprovalReasonDraftStorage(q.id)}
            attachments={composerAttachments}
            onAttachFiles={() => void handlePickAttachments()}
            onRemoveAttachment={handleRemoveAttachmentPress}
            onRetryAttachment={(att) => handleRetryAttachment(att.id)}
            voiceTargetId={`approval-reason:${q.id}`}
            minHeight={40}
            onChangeText={(nextReason) => {
              const canSync = canSyncApprovalReasonDraftToServer(q);
              reasonRef.current = nextReason;
              setReason(nextReason);
              writeApprovalReasonDraft(q.id, nextReason, canSync);
              if (canSync) {
                const resolved = resolveApprovalOptions(q);
                if (resolved?.promptId) {
                  const trimmed = nextReason.trim();
                  pending.current[resolved.promptId] = trimmed
                    ? { selected_option_ids: [], selected_labels: [], free_text: trimmed }
                    : null;
                  clearTimeout(timer.current);
                  timer.current = setTimeout(flush, DEFAULT_DRAFT_SAVE_DEBOUNCE_MS);
                }
              }
            }}
          />
          {grantScopeSpec && selectedGrantScope && (
            <View className="min-w-0 gap-1.5 overflow-hidden">
              <View className="min-w-0 flex-row flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
                <Text className="shrink text-[11px] font-t3-semibold text-foreground-muted">
                  {grantScopeLabel}
                </Text>
                <Text className="shrink font-mono text-[10.5px] text-foreground-muted">
                  grant_scope_select
                </Text>
              </View>
              <View
                accessibilityRole="radiogroup"
                accessibilityLabel={grantScopeLabel}
                className="min-w-0 flex-row gap-1 overflow-hidden rounded-[9px] border border-input-border bg-subtle p-1"
              >
                {grantScopeSpec.options.map((scopeValue) => {
                  const active = scopeValue === selectedGrantScope;
                  return (
                    <Pressable
                      key={scopeValue}
                      accessibilityRole="radio"
                      accessibilityState={{ checked: active, disabled: busy }}
                      disabled={busy}
                      onPress={() => setGrantScope(scopeValue)}
                      className={`min-w-0 flex-1 shrink items-center justify-center rounded-md border px-2 py-1.5 active:opacity-80 ${
                        active
                          ? "border-input-border bg-card"
                          : "border-transparent bg-transparent"
                      }`}
                    >
                      <Text
                        className={`text-center text-[11.5px] leading-4 ${
                          active
                            ? "font-t3-semibold text-foreground"
                            : "font-t3-medium text-foreground-muted"
                        }`}
                      >
                        {getGrantScopeOptionLabel(scopeValue, uiLocale)}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
              {grantScopeHelper && (
                <Text className="min-w-0 text-[11px] leading-4 text-foreground-muted">
                  <Text className="font-t3-medium text-foreground">{grantScopeHelper.title}</Text>
                  {" · "}
                  <Text className="font-mono text-[10.5px] text-foreground">{selectedGrantScope}</Text>
                  {` — ${grantScopeHelper.description}`}
                </Text>
              )}
            </View>
          )}
          {secretIntakeSpec && (
            <View
              testID="secret-intake-control"
              className="min-w-0 gap-2 overflow-hidden rounded-[9px] border border-input-border bg-subtle p-3"
            >
              <View className="min-w-0 flex-row flex-wrap items-center justify-between gap-2">
                <Text className="min-w-0 shrink text-[12px] font-t3-semibold text-foreground">
                  {secretIntakeSpec.label}
                </Text>
                {secretIntakeSpec.expires_at != null && (
                  <SecretIntakeExpiryText expiresAt={secretIntakeSpec.expires_at} />
                )}
              </View>
              <View className="min-w-0 flex-row flex-wrap gap-x-3 gap-y-1">
                <Text className="min-w-0 text-[11px] text-foreground-muted">
                  {`${secretCopy.projectLabel}: ${secretIntakeSpec.project}`}
                </Text>
                <Text className="min-w-0 font-mono text-[11px] text-foreground">
                  {secretIntakeSpec.secret_name}
                </Text>
                {secretIntakeSpec.destinationHost && (
                  <Text className="min-w-0 text-[11px] text-foreground-muted">
                    {`${secretCopy.destinationLabel}: `}
                    <Text className="font-mono text-foreground">{secretIntakeSpec.destinationHost}</Text>
                  </Text>
                )}
              </View>
              {secretIntakeSpec.note && (
                <Text className="min-w-0 text-[11px] leading-4 text-foreground-muted">
                  {secretIntakeSpec.note}
                </Text>
              )}
              {!secretIntakeSpec.validUrl && !activeSecretReceiptId && (
                <Text
                  accessibilityRole="alert"
                  className="min-w-0 rounded-md border border-danger/40 bg-danger/10 px-2.5 py-1.5 text-[11px] text-danger"
                >
                  {secretCopy.invalidUrl}
                </Text>
              )}
              {activeSecretReceiptId ? (
                <View
                  testID="secret-intake-receipt"
                  className="min-w-0 flex-row flex-wrap items-center gap-2 rounded-md border border-input-border bg-card px-2.5 py-2"
                >
                  <View className="rounded-full border border-input-border px-2 py-0.5">
                    <Text className="text-[10.5px] font-t3-semibold text-foreground">
                      {secretCopy.badge}
                    </Text>
                  </View>
                  <Text className="min-w-0 text-[11px] text-foreground-muted">
                    {`${secretCopy.receiptLabel}: `}
                    <Text className="font-mono text-foreground">{activeSecretReceiptId}</Text>
                  </Text>
                </View>
              ) : (
                <View className="min-w-0 gap-2">
                  {secretIntakeSpec.format === "single_line" && (
                    <View className="min-w-0 flex-row items-center gap-2">
                      <Input
                        testID="secret-intake-input"
                        accessibilityLabel={secretCopy.valueLabel}
                        placeholder={secretCopy.singleLinePlaceholder}
                        secureTextEntry={!secretRevealed}
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="off"
                        value={secretValue}
                        editable={!busy && !isSecretIntakeExpiredNow && secretIntakeSpec.validUrl}
                        onChangeText={setSecretValue}
                        className="min-w-0 flex-1 rounded-md border border-input-border bg-card px-2.5 py-2 text-[12px] text-foreground"
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={secretRevealed ? secretCopy.hide : secretCopy.reveal}
                        onPress={() => setSecretRevealed((prev) => !prev)}
                        className="rounded-md border border-input-border bg-card px-2.5 py-2 active:opacity-80"
                      >
                        <Text className="text-[11px] font-t3-medium text-foreground">
                          {secretRevealed ? secretCopy.hide : secretCopy.reveal}
                        </Text>
                      </Pressable>
                    </View>
                  )}
                  {secretIntakeSpec.format === "multiline" && (
                    <View className="min-w-0 gap-1.5">
                      <Input
                        testID="secret-intake-multiline-input"
                        accessibilityLabel={secretCopy.valueLabel}
                        placeholder={secretCopy.multilinePlaceholder}
                        multiline
                        numberOfLines={4}
                        autoCapitalize="none"
                        autoCorrect={false}
                        autoComplete="off"
                        value={secretRevealed ? secretValue : "•".repeat(Math.min(secretValue.length, 64))}
                        editable={secretRevealed && !busy && !isSecretIntakeExpiredNow && secretIntakeSpec.validUrl}
                        onChangeText={(nextText) => {
                          if (secretRevealed) setSecretValue(nextText);
                        }}
                        className="min-h-[84px] min-w-0 rounded-md border border-input-border bg-card px-2.5 py-2 font-mono text-[12px] text-foreground"
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={secretRevealed ? secretCopy.hide : secretCopy.reveal}
                        onPress={() => setSecretRevealed((prev) => !prev)}
                        className="self-start rounded-md border border-input-border bg-card px-2.5 py-1.5 active:opacity-80"
                      >
                        <Text className="text-[11px] font-t3-medium text-foreground">
                          {secretRevealed ? secretCopy.hide : secretCopy.reveal}
                        </Text>
                      </Pressable>
                    </View>
                  )}
                  {secretIntakeSpec.format === "file" && (
                    <View className="min-w-0 gap-1.5">
                      <Pressable
                        testID="secret-intake-file-picker"
                        accessibilityRole="button"
                        disabled={busy || isSecretIntakeExpiredNow || !secretIntakeSpec.validUrl}
                        onPress={() => {
                          const token = secretReadTokenRef.current + 1;
                          secretReadTokenRef.current = token;
                          void (async () => {
                            try {
                              const result = await pickAndReadSecretIntakeFile();
                              if (secretReadTokenRef.current !== token) return;
                              if (result.kind === "canceled") return;
                              if (result.kind === "too_large") {
                                setSecretFileError(secretCopy.fileTooLarge);
                                setSecretValue("");
                                setSecretFileMeta(null);
                                return;
                              }
                              if (result.kind === "read_error") {
                                setSecretFileError(secretCopy.fileReadError);
                                return;
                              }
                              setSecretFileError(null);
                              setSecretValue(result.encoded);
                              setSecretFileMeta({ name: result.name, bytes: result.bytes });
                            } catch {
                              if (secretReadTokenRef.current === token) {
                                setSecretFileError(secretCopy.fileReadError);
                              }
                            }
                          })();
                        }}
                        className="self-start rounded-md border border-input-border bg-card px-3 py-2 active:opacity-80"
                      >
                        <Text className="text-[11.5px] font-t3-medium text-foreground">
                          {secretCopy.fileLabel}
                        </Text>
                      </Pressable>
                      {secretFileMeta && (
                        <View className="min-w-0 flex-row flex-wrap items-center gap-2">
                          <Text className="min-w-0 shrink text-[11px] text-foreground">
                            {`${secretCopy.fileSelected(secretFileMeta.name)} (${secretFileMeta.bytes} B)`}
                          </Text>
                          <Pressable
                            accessibilityRole="button"
                            onPress={wipeSecretInput}
                            className="rounded-md border border-input-border bg-card px-2 py-1 active:opacity-80"
                          >
                            <Text className="text-[11px] text-foreground">{secretCopy.fileClear}</Text>
                          </Pressable>
                        </View>
                      )}
                      {secretFileError && (
                        <Text
                          accessibilityRole="alert"
                          className="min-w-0 text-[11px] text-danger"
                        >
                          {secretFileError}
                        </Text>
                      )}
                    </View>
                  )}
                  <Text className="min-w-0 text-[11px] leading-4 text-foreground-muted">
                    {secretCopy.directNotice}
                  </Text>
                </View>
              )}
            </View>
          )}
          <View className="flex-row gap-2">
            <View className="min-w-0 flex-1">
              <Choice
                label={labels?.denyOption.label ?? "Deny"}
                onPress={() => void submit("denied")}
              />
            </View>
            <View className="min-w-0 flex-1">
              <Choice
                label={labels?.approveOption.label ?? "Approve"}
                disabled={Boolean(invalid || isExpired)}
                selected
                onPress={() => void submit("approved")}
              />
            </View>
          </View>
        </>
      ) : (
        <>
          {isRft && (
            <View className="min-w-0 flex-row items-center gap-1.5 border-b border-input-border/60 pb-2">
              <ReadyForTestIcon size={13} />
              <Text className="min-w-0 shrink text-xs font-t3-bold text-foreground-muted">
                {pillCopy.readyForTestLabel}
              </Text>
            </View>
          )}
          {q.context && (
            <QuestionText
              excludeImageKeys={contextExcludeImageKeys}
              allowedOrigin={client.origin}
            >
              {q.context}
            </QuestionText>
          )}
          {pagination?.isMulti && (
            <View className="min-w-0 flex-row items-center justify-between gap-2 border-b border-input-border/60 pb-2">
              <Text className="text-xs font-t3-medium text-foreground-muted">
                {isRft
                  ? pillCopy.step(pagination.index + 1, pagination.total)
                  : pillCopy.questionOf(pagination.index + 1, pagination.total)}
              </Text>
              <View className="flex-row flex-wrap items-center gap-1">
                {pagination.answeredSteps.map((answered, idx) => {
                  const isCurrent = idx === pagination.index;
                  return (
                    <Pressable
                      key={idx}
                      accessibilityRole="button"
                      accessibilityLabel={pillCopy.questionNumber(idx + 1)}
                      accessibilityState={{ selected: isCurrent }}
                      onPress={() => {
                        flush();
                        setStepIndex(idx);
                      }}
                      className={`min-h-6 min-w-6 items-center justify-center rounded-full px-1.5 ${
                        isCurrent
                          ? "bg-primary"
                          : answered
                            ? "bg-primary/20"
                            : "bg-subtle"
                      }`}
                    >
                      <Text
                        className={`text-[11px] font-t3-bold ${
                          isCurrent
                            ? "text-primary-foreground"
                            : answered
                              ? "text-primary-text"
                              : "text-foreground-muted"
                        }`}
                      >
                        {idx + 1}
                      </Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>
          )}
          {pagination?.currentPrompt && (
            <View key={pagination.currentPrompt.id} className="min-w-0 gap-2">
              <QuestionMedia question={q} index={pagination.index} locale={uiLocale} />
              <PromptEditor
                key={pagination.currentPrompt.id}
                questionId={q.id}
                projectSlug={q.project ?? null}
                surface={isRft ? "ready_for_test" : "question"}
                prompt={pagination.currentPrompt}
                draft={drafts[pagination.currentPrompt.id] ?? EMPTY_DRAFT}
                pillCopy={pillCopy}
                locale={uiLocale}
                attachments={composerAttachments}
                onAttachFiles={handlePickFilesPress}
                onRemoveAttachment={handleRemoveAttachmentPress}
                onRetryAttachment={handleRetryUnifiedAttachment}
                onError={handlePromptError}
                mdrUploadingByCommentId={mdrUploadingByCommentId}
                setMdrUploadingByCommentId={setMdrUploadingByCommentId}
                cancelledMdrAttachmentsRef={cancelledMdrAttachmentsRef}
                update={handlePromptUpdate}
              />
            </View>
          )}
          {!pagination?.currentPrompt && (
            <View
              testID="composer-input-box"
              className="min-w-0 overflow-hidden rounded-xl border border-input-border bg-subtle/40"
            >
              <AttachmentStrip
                items={files}
                disabled={busy}
                onRetry={handleRetryAttachment}
                onRemove={handleRemoveAttachmentPress}
              />
              <View
                testID="composer-toolbar"
                className="flex-row items-center justify-between px-2 py-1.5"
              >
                <PaperclipButton
                  uploadingCount={attachmentGate.uploadingCount}
                  readyCount={attachmentGate.readyCount}
                  disabled={busy}
                  onPress={handlePickFilesPress}
                />
              </View>
            </View>
          )}
          {!attachmentGate.canSubmit && attachmentGate.reason && (
            <Text
              accessibilityRole="alert"
              className={`text-xs ${attachmentGate.failedCount > 0 ? "text-red-400" : "text-sky-300"}`}
            >
              {attachmentGate.reason}
            </Text>
          )}
          <View className="flex-row flex-wrap items-center justify-between gap-2">
            <Choice
              label="Dismiss"
              onPress={() =>
                Alert.alert("Dismiss this question?", q.title, [
                  { text: "Cancel", style: "cancel" },
                  { text: "Dismiss", style: "destructive", onPress: () => void submit("dismiss") },
                ])
              }
            />
            <View className="flex-row items-center gap-2">
              {pagination?.isMulti && !pagination.isFirst && (
                <Choice
                  label="Prev"
                  onPress={() => {
                    flush();
                    setStepIndex((prev) => stepPrev(prev, pagination.total));
                  }}
                />
              )}
              {pagination?.isMulti && !pagination.isLast ? (
                <Choice
                  label="Next"
                  selected
                  onPress={() => {
                    flush();
                    setStepIndex((prev) => stepNext(prev, pagination.total));
                  }}
                />
              ) : (
                <Choice
                  label="Send answer"
                  selected
                  disabled={!attachmentGate.canSubmit}
                  onPress={() => void submit("answer")}
                />
              )}
            </View>
          </View>
        </>
      )}
      {busy && <Text className="text-xs text-foreground-muted">Working…</Text>}
      {!!error && (
        <Text accessibilityRole="alert" className="text-xs text-red-400">
          {error}
        </Text>
      )}
    </View>
  );
}
