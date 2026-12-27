import { File, Paths } from "expo-file-system";
import { VideoView, useVideoPlayer } from "expo-video";
import { useEffect, useState } from "react";
import { Image } from "react-native";
import { AppText } from "../../components/ui/AppText";
import { uuidv4 } from "../../lib/uuid";
import { collectAuthorizedMediaEntries, type Question, type Media } from "./momento-api-client.mjs";
import { client } from "./useMomento";

function Clip({ uri }: { uri: string }) {
  const player = useVideoPlayer(uri);
  return (
    <VideoView player={player} nativeControls style={{ width: "100%", aspectRatio: 16 / 9 }} />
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
  if (!uri) return <AppText>{uri === null ? "Preview unavailable" : "Loading preview…"}</AppText>;
  return kind === "video" ? (
    <Clip uri={uri} />
  ) : (
    <Image resizeMode="contain" source={{ uri }} style={{ width: "100%", aspectRatio: 16 / 9 }} />
  );
}

export function QuestionMedia({ question, index }: { question: Question; index: number }) {
  return collectAuthorizedMediaEntries(question, client.origin, { promptIndex: index }).map(
    (entry) => <Attachment key={entry.kind + entry.url} {...entry} />,
  );
}
