/**
 * Low-latency voice activation helpers for Desktop (mo-qmixj4).
 *
 * Eliminates blocking `enumerateDevices()` calls on mic click, buffers early
 * audio chunks while STT/WebSocket handshakes complete, and runs recorder setup
 * in parallel with transcriber preparation without holding the microphone open
 * while idle.
 */

export const MAX_BUFFERED_AUDIO_CHUNKS = 256;
export const MAX_BUFFERED_AUDIO_BYTES = 2 * 1024 * 1024; // 2 MiB

/**
 * Returns the cached preferred microphone ID immediately (0 ms) while
 * refreshing `enumerateDevices()` asynchronously in the background and on
 * `devicechange`. Never opens or holds a microphone stream while idle.
 */
export function createCachedMicrophoneIdResolver({
  resolvePreferred,
  mediaDevices = null,
} = {}) {
  let cachedId = undefined;
  let hasCachedValue = false;
  let inFlight = null;
  let listening = false;
  let disposed = false;

  const refresh = () => {
    if (disposed || typeof resolvePreferred !== "function") {
      return Promise.resolve(cachedId);
    }
    if (inFlight) return inFlight;
    let promise;
    try {
      promise = Promise.resolve(resolvePreferred());
    } catch {
      return Promise.resolve(cachedId);
    }
    let wrapped;
    wrapped = promise
      .then((nextId) => {
        if (!disposed) {
          cachedId = typeof nextId === "string" ? nextId : undefined;
          hasCachedValue = true;
        }
        return cachedId;
      })
      .catch(() => cachedId)
      .finally(() => {
        if (inFlight === wrapped) inFlight = null;
      });
    inFlight = wrapped;
    return inFlight;
  };

  const onDeviceChange = () => {
    if (!disposed) {
      void refresh();
    }
  };

  const ensureListener = () => {
    if (listening || disposed || !mediaDevices) return;
    if (typeof mediaDevices.addEventListener === "function") {
      try {
        mediaDevices.addEventListener("devicechange", onDeviceChange);
        listening = true;
      } catch {
        // Ignore hosts that disallow devicechange listeners.
      }
    }
  };

  const getMicrophoneId = () => {
    ensureListener();
    if (!hasCachedValue) {
      // Trigger a non-blocking background refresh so the next click uses the
      // resolved device ID, while this click proceeds immediately to getUserMedia.
      void refresh();
      return undefined;
    }
    // Keep cache fresh in the background without blocking this click.
    if (!inFlight) {
      void refresh();
    }
    return cachedId;
  };

  const dispose = () => {
    disposed = true;
    if (listening && mediaDevices && typeof mediaDevices.removeEventListener === "function") {
      try {
        mediaDevices.removeEventListener("devicechange", onDeviceChange);
      } catch {
        // Ignore cleanup errors.
      }
    }
    listening = false;
  };

  return {
    getMicrophoneId,
    refresh,
    hasCachedValue: () => hasCachedValue,
    getCachedId: () => cachedId,
    dispose,
  };
}

const cachedResolversByFn = new WeakMap();

/**
 * Drop-in non-blocking wrapper around upstream's `getMicrophoneId` (`rU`).
 * Always returns synchronously from cache and refreshes in the background.
 */
export function resolveCachedMicrophoneId(resolvePreferred, mediaDevices = globalThis.navigator?.mediaDevices ?? null) {
  if (typeof resolvePreferred !== "function") return undefined;
  let resolver = cachedResolversByFn.get(resolvePreferred);
  if (!resolver) {
    resolver = createCachedMicrophoneIdResolver({
      resolvePreferred,
      mediaDevices,
    });
    cachedResolversByFn.set(resolvePreferred, resolver);
  }
  return resolver.getMicrophoneId();
}

/**
 * Bounded FIFO buffer for early audio chunks captured while an STT/WebSocket
 * handshake is still in progress. Ensures the start of speech is never clipped
 * or dropped without risking unbounded memory growth.
 */
export function createAudioChunkBuffer({
  maxChunks = MAX_BUFFERED_AUDIO_CHUNKS,
  maxBytes = MAX_BUFFERED_AUDIO_BYTES,
} = {}) {
  const chunks = [];
  let totalBytes = 0;
  let sink = null;
  let droppedCount = 0;

  const sizeOf = (chunk) => {
    if (!chunk) return 0;
    if (typeof chunk.byteLength === "number") return chunk.byteLength;
    if (typeof chunk.size === "number") return chunk.size;
    return 0;
  };

  const push = (chunk) => {
    if (chunk === undefined || chunk === null) return false;
    if (sink) {
      sink(chunk);
      return true;
    }
    const size = sizeOf(chunk);
    if (size > maxBytes) {
      droppedCount += 1;
      return false;
    }
    while (chunks.length >= maxChunks || totalBytes + size > maxBytes) {
      const oldest = chunks.shift();
      if (oldest === undefined) break;
      totalBytes = Math.max(0, totalBytes - sizeOf(oldest));
      droppedCount += 1;
    }
    chunks.push(chunk);
    totalBytes += size;
    return true;
  };

  const attach = (nextSink) => {
    if (typeof nextSink !== "function") return;
    sink = nextSink;
    while (chunks.length > 0) {
      const next = chunks.shift();
      totalBytes = Math.max(0, totalBytes - sizeOf(next));
      sink(next);
    }
  };

  const clear = () => {
    chunks.length = 0;
    totalBytes = 0;
    sink = null;
  };

  return {
    push,
    attach,
    clear,
    isAttached: () => sink !== null,
    getBufferedCount: () => chunks.length,
    getBufferedBytes: () => totalBytes,
    getDroppedCount: () => droppedCount,
  };
}
