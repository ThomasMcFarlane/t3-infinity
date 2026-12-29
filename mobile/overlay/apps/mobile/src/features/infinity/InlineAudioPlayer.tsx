import { useReleasingSharedObjectWithLifecycle } from "expo";
import { createAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { File, Paths } from "expo-file-system";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, AppState, Pressable, View, type GestureResponderEvent } from "react-native";
import { AppText as Text } from "../../components/ui/AppText";
import { createAudioPlaybackSession, disposeAudioPlayer } from "../../lib/audioSession";
import { uuidv4 } from "../../lib/uuid";
import {
  createAudioPlaybackCoordinator,
  formatAudioTimestamp,
  type AudioPreview,
} from "./momento-api-client.mjs";
import { getPillCopy } from "./pillI18n";
import { client } from "./useMomento";

export const androidAudioCoordinator = createAudioPlaybackCoordinator();

function extensionForAudioMime(mimeType: string): string {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (base === "audio/mpeg" || base === "audio/mp3") return "mp3";
  if (base === "audio/mp4" || base === "audio/m4a" || base === "audio/x-m4a") return "m4a";
  if (base === "audio/wav" || base === "audio/x-wav" || base === "audio/wave") return "wav";
  if (base === "audio/ogg") return "ogg";
  if (base === "audio/webm") return "webm";
  if (base === "audio/aac") return "aac";
  if (base === "audio/flac") return "flac";
  return "mp3";
}

function stopTouchPropagation(event: GestureResponderEvent) {
  event?.stopPropagation?.();
}

function AudioPlayerBody({
  id,
  uri,
  audio,
  locale,
  onRetry,
}: {
  id: string;
  uri: string;
  audio: AudioPreview;
  locale?: string | null;
  onRetry: () => void;
}) {
  const copy = getPillCopy(locale);
  const player = useReleasingSharedObjectWithLifecycle(
    {
      factory: () => createAudioPlayer(uri, { updateInterval: 250 }),
      release: disposeAudioPlayer,
    },
    [uri],
  );
  const status = useAudioPlayerStatus(player);
  const [seekError, setSeekError] = useState(false);
  const [playbackError, setPlaybackError] = useState(false);
  const [barWidth, setBarWidth] = useState(0);

  const session = useMemo(
    () =>
      createAudioPlaybackSession(player, false, (requested) => {
        if (!requested) {
          androidAudioCoordinator.notifyStopped(id);
        }
      }),
    [id, player],
  );

  const effectiveDuration =
    Number.isFinite(status.duration) && status.duration > 0
      ? status.duration
      : (audio.durationSeconds ?? 0);
  const currentTime =
    Number.isFinite(status.currentTime) && status.currentTime > 0 ? status.currentTime : 0;
  const progressRatio =
    effectiveDuration > 0 ? Math.max(0, Math.min(1, currentTime / effectiveDuration)) : 0;
  const isPlaying = Boolean(status.playing);
  const hasError = Boolean(status.error) || playbackError || seekError;
  const isBuffering = Boolean(status.isBuffering) || (!status.isLoaded && !hasError);

  useEffect(() => {
    if (status.error) {
      setPlaybackError(true);
    } else if (status.playing) {
      setPlaybackError(false);
    }
  }, [status.error, status.playing]);

  useEffect(() => {
    session.playingChanged(isPlaying);
  }, [isPlaying, session]);

  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") {
        try {
          session.pause();
        } catch {
          // Best-effort pause when app leaves foreground.
        }
        androidAudioCoordinator.notifyStopped(id);
      }
    });
    return () => {
      subscription.remove();
      try {
        session.stop();
      } catch {
        // Best-effort pause on unmount.
      }
      androidAudioCoordinator.notifyStopped(id);
    };
  }, [id, session]);

  useEffect(() => {
    if (status.didJustFinish || status.error) {
      session.stop();
      androidAudioCoordinator.notifyStopped(id);
    }
  }, [id, session, status.didJustFinish, status.error]);

  const handleTogglePlay = (event: GestureResponderEvent) => {
    stopTouchPropagation(event);
    if (isPlaying) {
      try {
        session.pause();
      } catch {
        // Ignore stale native player pause errors.
      }
      androidAudioCoordinator.notifyStopped(id);
      return;
    }
    setSeekError(false);
    setPlaybackError(false);
    androidAudioCoordinator.requestPlay(id, () => {
      try {
        session.pause();
      } catch {
        // Ignore pause errors from replaced players.
      }
    });
    const shouldRewind =
      Boolean(status.didJustFinish) ||
      (effectiveDuration > 0 && currentTime >= effectiveDuration - 0.1);
    const prepare = shouldRewind
      ? async () => {
          await player.seekTo(0);
        }
      : undefined;
    void session
      .play(prepare)
      .then((allowed) => {
        if (!allowed) {
          androidAudioCoordinator.notifyStopped(id);
        }
      })
      .catch(() => {
        setPlaybackError(true);
        androidAudioCoordinator.notifyStopped(id);
      });
  };

  const handleSeekPress = (event: GestureResponderEvent) => {
    stopTouchPropagation(event);
    if (barWidth <= 0 || effectiveDuration <= 0) return;
    const locationX = event.nativeEvent?.locationX ?? 0;
    const ratio = Math.max(0, Math.min(1, locationX / barWidth));
    const target = ratio * effectiveDuration;
    setSeekError(false);
    void player.seekTo(target).catch(() => {
      setSeekError(true);
    });
  };

  return (
    <View className="min-w-0 gap-1.5 rounded-xl border border-input-border/60 bg-subtle/40 px-3 py-2">
      <View className="min-w-0 flex-row items-center gap-2.5">
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            isPlaying ? copy.pauseAudio : isBuffering ? copy.loadingAudio : copy.playAudio
          }
          accessibilityState={{ selected: isPlaying, busy: isBuffering }}
          onPress={hasError ? (e) => { stopTouchPropagation(e); onRetry(); } : handleTogglePlay}
          className="size-8 shrink-0 items-center justify-center rounded-full border border-input-border bg-background active:opacity-75"
        >
          {isBuffering && !hasError ? (
            <ActivityIndicator size="small" />
          ) : (
            <Text className="text-xs font-t3-bold text-foreground">
              {isPlaying ? "❚❚" : "▶"}
            </Text>
          )}
        </Pressable>
        <View className="min-w-0 flex-1 gap-1">
          {audio.label ? (
            <Text className="min-w-0 text-xs font-t3-semibold text-foreground">
              {audio.label}
            </Text>
          ) : null}
          <View className="min-w-0 flex-row items-center gap-2">
            <Pressable
              accessibilityRole="adjustable"
              accessibilityLabel={
                audio.label ? `${copy.audioSeekLabel}: ${audio.label}` : copy.audioSeekLabel
              }
              onLayout={(event) => {
                const nextWidth = event.nativeEvent?.layout?.width ?? 0;
                if (nextWidth > 0) setBarWidth(nextWidth);
              }}
              onPress={handleSeekPress}
              className="min-w-0 flex-1 justify-center py-2"
            >
              <View className="h-1.5 w-full overflow-hidden rounded-full bg-input-border/60">
                <View
                  className="h-full rounded-full bg-primary"
                  style={{ width: `${Math.round(progressRatio * 100)}%` }}
                />
              </View>
            </Pressable>
            <Text className="shrink-0 font-mono text-[11px] text-foreground-muted">
              {formatAudioTimestamp(currentTime)} / {formatAudioTimestamp(effectiveDuration)}
            </Text>
          </View>
        </View>
      </View>
      {hasError ? (
        <View className="min-w-0 flex-row flex-wrap items-center gap-2">
          <Text accessibilityRole="alert" className="text-xs text-red-400">
            {copy.audioUnavailable}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copy.retryAudio}
            onPress={(event) => {
              stopTouchPropagation(event);
              setSeekError(false);
              setPlaybackError(false);
              onRetry();
            }}
            className="rounded-full border border-input-border bg-background px-2.5 py-0.5 active:opacity-75"
          >
            <Text className="text-[11px] font-t3-medium text-foreground">{copy.retryAudio}</Text>
          </Pressable>
        </View>
      ) : null}
      {audio.caption ? (
        <Text className="min-w-0 text-[11px] leading-4 text-foreground-muted">
          {audio.caption}
        </Text>
      ) : null}
    </View>
  );
}

export function InlineAudioPlayer({
  id,
  audio,
  locale,
}: {
  id: string;
  audio: AudioPreview;
  locale?: string | null;
}) {
  const copy = getPillCopy(locale);
  const [resolvedUri, setResolvedUri] = useState<string | null>(
    audio.needsAuth ? null : audio.url,
  );
  const [failed, setFailed] = useState(false);
  const [retryCount, setRetryCount] = useState(0);

  useEffect(() => {
    if (!audio.needsAuth) {
      setResolvedUri(audio.url);
      setFailed(false);
      return;
    }
    const controller = new AbortController();
    let file: File | undefined;
    const reader = new FileReader();
    const fail = () => {
      if (!controller.signal.aborted) {
        setResolvedUri(null);
        setFailed(true);
      }
    };
    setFailed(false);
    reader.onerror = fail;
    void client
      .fetchAttachmentBlob(audio.url, { kind: "audio", signal: controller.signal })
      .then((blob) => {
        if (controller.signal.aborted) return;
        if (!blob) return fail();
        reader.onload = () => {
          if (controller.signal.aborted || !(reader.result instanceof ArrayBuffer)) return fail();
          let nextUri: string | null = null;
          try {
            const ext = extensionForAudioMime(blob.type);
            file = new File(Paths.cache, `${uuidv4()}.${ext}`);
            file.write(new Uint8Array(reader.result));
            nextUri = file.uri;
          } catch {
            nextUri = null;
          }
          if (!nextUri) return fail();
          setResolvedUri(nextUri);
          setFailed(false);
        };
        reader.readAsArrayBuffer(blob);
      })
      .catch(fail);
    return () => {
      controller.abort();
      reader.abort();
      if (file?.exists) file.delete();
    };
  }, [audio.needsAuth, audio.url, retryCount]);

  const handleRetry = () => {
    setFailed(false);
    if (audio.needsAuth) {
      setResolvedUri(null);
    }
    setRetryCount((count) => count + 1);
  };

  if (failed) {
    return (
      <View className="min-w-0 gap-1.5 rounded-xl border border-input-border/60 bg-subtle/40 px-3 py-2">
        <View className="min-w-0 flex-row flex-wrap items-center justify-between gap-2">
          <Text accessibilityRole="alert" className="min-w-0 flex-1 text-xs text-red-400">
            {copy.audioUnavailable}
            {audio.label ? ` — ${audio.label}` : ""}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={copy.retryAudio}
            onPress={(event) => {
              stopTouchPropagation(event);
              handleRetry();
            }}
            className="shrink-0 rounded-full border border-input-border bg-background px-2.5 py-0.5 active:opacity-75"
          >
            <Text className="text-[11px] font-t3-medium text-foreground">{copy.retryAudio}</Text>
          </Pressable>
        </View>
        {audio.caption ? (
          <Text className="min-w-0 text-[11px] leading-4 text-foreground-muted">
            {audio.caption}
          </Text>
        ) : null}
      </View>
    );
  }

  if (!resolvedUri) {
    return (
      <View className="min-w-0 flex-row items-center gap-2 rounded-xl border border-input-border/60 bg-subtle/40 px-3 py-2.5">
        <ActivityIndicator size="small" />
        <Text className="min-w-0 flex-1 text-xs text-foreground-muted">
          {copy.loadingAudio}
          {audio.label ? ` — ${audio.label}` : ""}
        </Text>
        {audio.durationSeconds ? (
          <Text className="shrink-0 font-mono text-[11px] text-foreground-muted">
            0:00 / {formatAudioTimestamp(audio.durationSeconds)}
          </Text>
        ) : null}
      </View>
    );
  }

  return (
    <AudioPlayerBody
      key={retryCount}
      id={id}
      uri={resolvedUri}
      audio={audio}
      locale={locale}
      onRetry={handleRetry}
    />
  );
}
