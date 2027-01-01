import { memo } from "react";
import { Image, Pressable, View } from "react-native";
import { Path, Polyline, Rect, Svg } from "react-native-svg";
import { AppText as Text } from "../../components/ui/AppText";
import {
  formatAttachmentSize,
  isImageAttachment,
  type QuestionAttachmentItem,
} from "./attachmentState";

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

function FileIcon({ color = "#9ca3af" }: { color?: string }) {
  return (
    <Svg width={18} height={18} viewBox="0 0 24 24" fill="none">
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
    <Svg width={16} height={16} viewBox="0 0 24 24" fill="none">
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

const AttachmentChip = memo(function AttachmentChip({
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
  const isImage = isImageAttachment(item);
  const isUploading = item.status === "uploading";
  const isError = item.status === "error";
  const sizeLabel = formatAttachmentSize(item.size_bytes);
  const progressPct = Math.max(0, Math.min(100, Math.round(item.progress)));
  const hasPreview = isImage && Boolean(item.previewUri);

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
        minWidth: 120,
        maxWidth: hasPreview ? 200 : "100%",
        flexShrink: 1,
      }}
    >
      <View className="min-w-0 flex-row items-center gap-2 px-2 py-1.5">
        {hasPreview ? (
          <View
            className="h-9 w-9 overflow-hidden rounded-md bg-black/40"
            style={{ position: "relative" }}
          >
            <Image
              source={{ uri: item.previewUri as string }}
              style={{ width: 36, height: 36 }}
              resizeMode="cover"
              resizeMethod="resize"
              fadeDuration={0}
            />
            {isUploading && (
              <View
                style={{
                  position: "absolute",
                  inset: 0,
                  backgroundColor: "rgba(0,0,0,0.55)",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                <Text className="text-[9px] font-semibold text-white">
                  {progressPct}%
                </Text>
              </View>
            )}
          </View>
        ) : (
          <View className="h-7 w-7 items-center justify-center rounded-md bg-white/10">
            {isImage ? (
              <ImagePlaceholderIcon color={isError ? "#f87171" : "#9ca3af"} />
            ) : (
              <FileIcon color={isError ? "#f87171" : "#9ca3af"} />
            )}
          </View>
        )}

        <View className="min-w-0 shrink" style={{ minWidth: 0, flexShrink: 1 }}>
          <Text
            numberOfLines={1}
            ellipsizeMode="middle"
            className={`text-xs font-medium ${isError ? "text-red-300" : "text-foreground"}`}
          >
            {item.filename}
          </Text>
          <View className="flex-row items-center gap-1.5">
            {isUploading ? (
              <Text className="text-[10px] text-sky-300">
                Uploading {progressPct}%
              </Text>
            ) : isError ? (
              <Text
                numberOfLines={1}
                className="min-w-0 shrink text-[10px] text-red-400"
                style={{ minWidth: 0, flexShrink: 1 }}
              >
                {item.error || "Upload failed"}
              </Text>
            ) : (
              <Text className="text-[10px] text-foreground-muted">
                {sizeLabel ? `${sizeLabel} · Ready` : "Ready"}
              </Text>
            )}
          </View>
        </View>

        <View className="flex-row items-center gap-1">
          {isError && item.assetUri && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`Retry upload ${item.filename}`}
              disabled={disabled}
              onPress={() => onRetry(item.localId)}
              hitSlop={6}
              className="h-6 w-6 items-center justify-center rounded-full bg-white/10"
            >
              <Text className="text-xs font-semibold text-foreground">↻</Text>
            </Pressable>
          )}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`Remove ${item.filename}`}
            disabled={disabled}
            onPress={() => onRemove(item.localId)}
            hitSlop={6}
            className="h-6 w-6 items-center justify-center rounded-full bg-white/10"
          >
            <Text className="text-xs font-semibold text-foreground-muted">×</Text>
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

export const AttachmentStrip = memo(function AttachmentStrip({
  items,
  uploadingCount,
  readyCount,
  disabled,
  onPickFiles,
  onRetry,
  onRemove,
}: {
  items: ReadonlyArray<QuestionAttachmentItem>;
  uploadingCount: number;
  readyCount: number;
  disabled?: boolean;
  onPickFiles: () => void;
  onRetry: (localId: string) => void;
  onRemove: (localId: string) => void;
}) {
  return (
    <View className="min-w-0 gap-2">
      {items.length > 0 && (
        <View className="min-w-0 flex-row flex-wrap gap-1.5">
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
      )}
      <View className="flex-row items-center gap-2">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Attach files"
          disabled={disabled}
          onPress={onPickFiles}
          style={{ opacity: disabled ? 0.5 : 1 }}
          className={`flex-row items-center gap-1.5 rounded-full border px-3 py-1.5 ${
            uploadingCount > 0
              ? "border-sky-400/50 bg-sky-500/10"
              : "border-white/15 bg-white/5"
          }`}
        >
          <PaperclipIcon color={uploadingCount > 0 ? "#38bdf8" : "#d1d5db"} />
          <Text className="text-xs font-medium text-foreground">
            {uploadingCount > 0 ? `Uploading (${uploadingCount})…` : "Attach files"}
          </Text>
          {readyCount > 0 && (
            <View className="min-w-[16px] items-center justify-center rounded-full bg-white/15 px-1">
              <Text className="text-[10px] font-semibold text-foreground">
                {readyCount}
              </Text>
            </View>
          )}
        </Pressable>
      </View>
    </View>
  );
});
