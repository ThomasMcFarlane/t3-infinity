import { memo } from "react";
import { Image, Pressable, View } from "react-native";
import { Path, Polyline, Rect, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import {
  formatAttachmentSize,
  isImageAttachment,
  type QuestionAttachmentItem,
} from "./attachmentState";

export const ATTACHMENT_THUMB_SIZE = 64;

export function PaperclipIcon({ color = "#9ca3af" }: { color?: string }) {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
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

function FileIcon({ color = "#9ca3af" }: { color?: string }) {
  return (
    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
      <Path
        d="M14 2H6a2 2 0 00-2 2v16a2 2 0 002 2h12a2 2 0 002-2V8z"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Polyline
        points="14 2 14 8 20 8"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function ImagePlaceholderIcon({ color = "#9ca3af" }: { color?: string }) {
  return (
    <Svg width={20} height={20} viewBox="0 0 24 24" fill="none">
      <Rect
        x={3}
        y={3}
        width={18}
        height={18}
        rx={2}
        stroke={color}
        strokeWidth={1.8}
      />
      <Path
        d="M21 15l-5-5L5 21"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

const ImageAttachmentTile = memo(function ImageAttachmentTile({
  item,
  disabled,
  progressPct,
  onRetry,
  onRemove,
}: {
  item: QuestionAttachmentItem;
  disabled?: boolean;
  progressPct: number;
  onRetry: (localId: string) => void;
  onRemove: (localId: string) => void;
}) {
  const isUploading = item.status === "uploading";
  const isError = item.status === "error";
  const hasPreview = Boolean(item.previewUri);

  return (
    <View
      testID={`attachment-thumb-${item.localId}`}
      accessibilityLabel={
        isUploading
          ? `${item.filename}, uploading ${progressPct}%`
          : isError
            ? `${item.filename}, upload failed${item.error ? `: ${item.error}` : ""}`
            : item.filename
      }
      className={`overflow-hidden rounded-[10px] border bg-black/40 ${
        isError ? "border-red-500/70" : "border-white/15"
      }`}
      style={{
        width: ATTACHMENT_THUMB_SIZE,
        height: ATTACHMENT_THUMB_SIZE,
        position: "relative",
        flexShrink: 0,
      }}
    >
      {hasPreview ? (
        <Image
          source={{ uri: item.previewUri as string }}
          style={{ width: "100%", height: "100%" }}
          resizeMode="cover"
          resizeMethod="resize"
          fadeDuration={0}
        />
      ) : (
        <View className="h-full w-full items-center justify-center bg-white/10">
          <ImagePlaceholderIcon color={isError ? "#f87171" : "#9ca3af"} />
        </View>
      )}

      {isUploading && (
        <>
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              inset: 0,
              backgroundColor: "rgba(0,0,0,0.58)",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Text className="text-[11px] font-semibold text-white">
              {progressPct}%
            </Text>
          </View>
          <View
            pointerEvents="none"
            style={{
              position: "absolute",
              left: 0,
              right: 0,
              bottom: 0,
              height: 3,
              backgroundColor: "rgba(255,255,255,0.22)",
              overflow: "hidden",
            }}
          >
            <View
              style={{
                height: "100%",
                width: `${progressPct}%`,
                backgroundColor: "#38bdf8",
              }}
            />
          </View>
        </>
      )}

      {isError && (
        <View
          style={{
            position: "absolute",
            inset: 0,
            backgroundColor: "rgba(127,29,29,0.62)",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          {item.assetUri ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Retry upload ${item.filename}`}
              disabled={disabled}
              onPress={() => onRetry(item.localId)}
              hitSlop={6}
              className="h-7 w-7 items-center justify-center rounded-full bg-black/70"
            >
              <Text className="text-xs font-semibold text-white">↻</Text>
            </Pressable>
          ) : (
            <Text className="text-xs font-semibold text-red-200">!</Text>
          )}
        </View>
      )}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${item.filename}`}
        disabled={disabled}
        onPress={() => onRemove(item.localId)}
        hitSlop={6}
        style={{
          position: "absolute",
          top: 3,
          right: 3,
          width: 18,
          height: 18,
          borderRadius: 9,
          backgroundColor: "rgba(0,0,0,0.72)",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <Text className="text-[11px] font-semibold leading-none text-white">×</Text>
      </Pressable>
    </View>
  );
});

const FileAttachmentChip = memo(function FileAttachmentChip({
  item,
  disabled,
  progressPct,
  onRetry,
  onRemove,
}: {
  item: QuestionAttachmentItem;
  disabled?: boolean;
  progressPct: number;
  onRetry: (localId: string) => void;
  onRemove: (localId: string) => void;
}) {
  const isUploading = item.status === "uploading";
  const isError = item.status === "error";
  const sizeLabel = formatAttachmentSize(item.size_bytes);

  return (
    <View
      testID={`attachment-chip-${item.localId}`}
      accessibilityLabel={
        isUploading
          ? `${item.filename}, uploading ${progressPct}%`
          : isError
            ? `${item.filename}, upload failed${item.error ? `: ${item.error}` : ""}`
            : item.filename
      }
      className={`min-w-0 max-w-full overflow-hidden rounded-lg border ${
        isError
          ? "border-red-500/60 bg-red-950/30"
          : "border-white/15 bg-white/5"
      }`}
      style={{
        minWidth: 0,
        maxWidth: "100%",
        flexShrink: 1,
      }}
    >
      <View className="min-w-0 flex-row items-center gap-1.5 px-2 py-1">
        <FileIcon color={isError ? "#f87171" : "#9ca3af"} />
        <View className="min-w-0 shrink" style={{ minWidth: 0, flexShrink: 1 }}>
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            className={`text-xs font-medium ${isError ? "text-red-300" : "text-foreground"}`}
            style={{ maxWidth: 150 }}
          >
            {item.filename}
          </Text>
          {isUploading ? (
            <Text className="text-[10px] text-sky-300">
              {progressPct}%
            </Text>
          ) : isError ? (
            <Text
              numberOfLines={1}
              className="min-w-0 shrink text-[10px] text-red-400"
              style={{ minWidth: 0, flexShrink: 1 }}
            >
              {item.error || "Upload failed"}
            </Text>
          ) : sizeLabel ? (
            <Text className="text-[10px] text-foreground-muted">
              {sizeLabel}
            </Text>
          ) : null}
        </View>

        <View className="flex-row items-center gap-1">
          {isError && item.assetUri && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Retry upload ${item.filename}`}
              disabled={disabled}
              onPress={() => onRetry(item.localId)}
              hitSlop={6}
              className="h-5 w-5 items-center justify-center rounded-full bg-white/10"
            >
              <Text className="text-[11px] font-semibold text-foreground">↻</Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove ${item.filename}`}
            disabled={disabled}
            onPress={() => onRemove(item.localId)}
            hitSlop={6}
            className="h-5 w-5 items-center justify-center rounded-full bg-white/10"
          >
            <Text className="text-[11px] font-semibold text-foreground-muted">×</Text>
          </Pressable>
        </View>
      </View>

      {isUploading && (
        <View
          style={{
            height: 2,
            width: "100%",
            backgroundColor: "rgba(255,255,255,0.12)",
            overflow: "hidden",
          }}
        >
          <View
            style={{
              height: "100%",
              width: `${progressPct}%`,
              backgroundColor: "#38bdf8",
            }}
          />
        </View>
      )}
    </View>
  );
});

export const AttachmentChip = memo(function AttachmentChip({
  item,
  disabled,
  onRetry,
  onRemove,
}: {
  item: QuestionAttachmentItem;
  disabled?: boolean;
  onRetry: (localId: string) => void;
  onRemove: (localId: string) => void;
}) {
  const progressPct = Math.max(0, Math.min(100, Math.round(item.progress)));
  if (isImageAttachment(item)) {
    return (
      <ImageAttachmentTile
        item={item}
        disabled={disabled}
        progressPct={progressPct}
        onRetry={onRetry}
        onRemove={onRemove}
      />
    );
  }
  return (
    <FileAttachmentChip
      item={item}
      disabled={disabled}
      progressPct={progressPct}
      onRetry={onRetry}
      onRemove={onRemove}
    />
  );
});

export function PaperclipButton({
  uploadingCount = 0,
  readyCount = 0,
  disabled,
  onPress,
}: {
  uploadingCount?: number;
  readyCount?: number;
  disabled?: boolean;
  onPress: () => void;
}) {
  const isUploading = uploadingCount > 0;
  return (
    <Pressable
      testID="composer-attach-btn"
      accessibilityRole="button"
      accessibilityLabel="Attach files"
      accessibilityState={{ disabled: Boolean(disabled), busy: isUploading }}
      disabled={disabled}
      onPress={onPress}
      hitSlop={6}
      style={{
        position: "relative",
        opacity: disabled ? 0.45 : 1,
      }}
      className={`h-7 w-7 items-center justify-center rounded-full active:opacity-70 ${
        isUploading ? "bg-sky-500/15" : "bg-transparent"
      }`}
    >
      <PaperclipIcon color={isUploading ? "#38bdf8" : "#9ca3af"} />
      {readyCount > 0 && (
        <View
          pointerEvents="none"
          style={{
            position: "absolute",
            top: -2,
            right: -2,
            minWidth: 14,
            height: 14,
            paddingHorizontal: 3,
            borderRadius: 7,
            backgroundColor: "#38bdf8",
            alignItems: "center",
            justifyContent: "center",
          }}
        >
          <Text className="text-[9px] font-bold leading-none text-slate-950">
            {readyCount}
          </Text>
        </View>
      )}
    </Pressable>
  );
}

export const AttachmentStrip = memo(function AttachmentStrip({
  items,
  disabled,
  onRetry,
  onRemove,
}: {
  items: ReadonlyArray<QuestionAttachmentItem>;
  disabled?: boolean;
  onRetry: (localId: string) => void;
  onRemove: (localId: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <View
      testID="composer-attachments"
      className="min-w-0 flex-row flex-wrap items-center gap-2 px-2.5 pt-2.5 pb-1"
    >
      {items.map((item) => (
        <AttachmentChip
          key={item.localId}
          item={item}
          disabled={disabled}
          onRetry={onRetry}
          onRemove={onRemove}
        />
      ))}
    </View>
  );
});
