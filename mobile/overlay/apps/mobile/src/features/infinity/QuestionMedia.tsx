import { File, Paths } from "expo-file-system";
import { VideoView, useVideoPlayer } from "expo-video";
import { useEffect, useState } from "react";
import { Image, Modal, Pressable, View, useWindowDimensions } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { uuidv4 } from "../../lib/uuid";
import {
  collectAuthorizedMediaEntries,
  extractPromptAudioMedia,
  type Question,
  type Media,
} from "./momento-api-client.mjs";
import { InlineAudioPlayer } from "./InlineAudioPlayer";
import { client } from "./useMomento";

function Clip({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  return (
    <View className="min-w-0 overflow-hidden rounded-xl border border-input-border/60 bg-subtle/40">
      <VideoView player={player} nativeControls style={{ width: "100%", aspectRatio: 16 / 9 }} />
    </View>
  );
}

function ImageAttachment({ uri }: { uri: string }) {
  const [ratio, setRatio] = useState<number>(16 / 9);
  const [zoomed, setZoomed] = useState(false);
  const { width, height } = useWindowDimensions();

  useEffect(() => {
    let active = true;
    Image.getSize(
      uri,
      (w, h) => {
        if (!active || !w || !h) return;
        const natural = w / h;
        if (Number.isFinite(natural) && natural > 0) {
          setRatio(Math.max(0.56, Math.min(2.2, natural)));
        }
      },
      () => {},
    );
    return () => {
      active = false;
    };
  }, [uri]);

  return (
    <>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Expand image preview"
        onPress={() => setZoomed(true)}
        className="min-w-0 overflow-hidden rounded-xl border border-input-border/60 bg-subtle/40 active:opacity-80"
      >
        <Image
          resizeMode="contain"
          source={{ uri }}
          onLoad={(event) => {
            const source = event.nativeEvent?.source;
            if (source?.width && source?.height) {
              const natural = source.width / source.height;
              if (Number.isFinite(natural) && natural > 0) {
                setRatio(Math.max(0.56, Math.min(2.2, natural)));
              }
            }
          }}
          style={{ width: "100%", aspectRatio: ratio, maxHeight: 340 }}
        />
      </Pressable>
      {zoomed && (
        <Modal
          visible
          transparent
          animationType="fade"
          onRequestClose={() => setZoomed(false)}
        >
          <View className="flex-1 items-center justify-center bg-black/90 p-4">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Close full-screen image"
              onPress={() => setZoomed(false)}
              className="absolute right-4 top-12 z-10 rounded-full bg-black/70 px-3 py-1.5"
            >
              <AppText className="text-sm font-t3-bold text-white">Close</AppText>
            </Pressable>
            <Image
              resizeMode="contain"
              source={{ uri }}
              style={{ width: width - 24, height: height - 120 }}
            />
          </View>
        </Modal>
      )}
    </>
  );
}

// Native players take file URLs. The shared client alone handles authentication and MIME checks.
function Attachment({ url, kind }: Media) {
  const [uri, setUri] = useState<string | null>();
  useEffect(() => {
    const controller = new AbortController();
    let file: File | undefined;
    const reader = new FileReader();
    const fail = () => {
      if (!controller.signal.aborted) setUri(null);
    };
    reader.onerror = fail;
    void client
      .fetchAttachmentBlob(url, { kind, signal: controller.signal })
      .then((blob) => {
        if (controller.signal.aborted) return;
        if (!blob) return fail();
        reader.onload = () => {
          if (controller.signal.aborted || !(reader.result instanceof ArrayBuffer)) return fail();
          try {
            file = new File(Paths.cache, uuidv4() + "." + blob.type.split("/")[1]);
            file.write(new Uint8Array(reader.result));
            setUri(file.uri);
          } catch {
            fail();
          }
        };
        reader.readAsArrayBuffer(blob);
      })
      .catch(fail);
    return () => {
      controller.abort();
      reader.abort();
      if (file?.exists) file.delete();
    };
  }, [kind, url]);
  if (!uri) {
    return (
      <AppText className="text-xs text-foreground-muted">
        {uri === null ? "Preview unavailable" : "Loading preview…"}
      </AppText>
    );
  }
  return kind === "video" ? <Clip uri={uri} /> : <ImageAttachment uri={uri} />;
}

export function QuestionMedia({
  question,
  index,
  locale,
}: {
  question: Question;
  index: number;
  locale?: string | null;
}) {
  const entries = collectAuthorizedMediaEntries(question, client.origin, { promptIndex: index })
    .filter((entry) => entry.kind !== "audio");
  const prompt = question.prompts?.[index];
  const audioItems = Array.isArray(prompt?.media)
    ? prompt.media
        .map((item, mediaIdx) => ({
          key: `aud-${prompt.id ?? index}-${mediaIdx}`,
          audio: extractPromptAudioMedia(item, client.origin),
        }))
        .filter((entry): entry is { key: string; audio: NonNullable<typeof entry.audio> } => Boolean(entry.audio))
    : [];
  if (!entries.length && !audioItems.length) return null;
  return (
    <View className="min-w-0 gap-2">
      {entries.map((entry) => (
        <Attachment key={entry.kind + entry.url} {...entry} />
      ))}
      {audioItems.map((entry) => (
        <InlineAudioPlayer
          key={entry.key}
          id={`${question.id}:${prompt?.id ?? index}:${entry.key}`}
          audio={entry.audio}
          locale={locale}
        />
      ))}
    </View>
  );
}
