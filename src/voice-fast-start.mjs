/**
 * Low-latency voice activation helpers for Desktop (mo-qmixj4).
 *
 * Pre-warms and caches the preferred microphone ID in the background so
 * clicking the mic does not block on `enumerateDevices()`, refreshes on
 * `devicechange` and settings `storage` events, and uses a short bounded wait
 * when the cache is still cold on the very first click after page load.
 * Never opens or holds a microphone stream while idle.
 */

export const DEFAULT_COLD_MIC_TIMEOUT_MS = 250;

/**
 * Caches the preferred microphone ID, pre-warming in the background without
 * opening the mic and refreshing on `devicechange` or `storage` events.
 *
 * When warm, `getMicrophoneId()` returns the cached ID synchronously (0 ms)
 * and schedules a non-blocking background refresh.
 * When cold (first call before pre-warm finishes), `getMicrophoneId()` returns
 * a Promise that waits for the in-flight lookup up to `coldTimeoutMs` so the
 * saved microphone is respected on the very first dictation without blocking
 * indefinitely.
 */
export function createCachedMicrophoneIdResolver({
  resolvePreferred,
  mediaDevices = null,
  eventTarget = globalThis.window ?? null,
  coldTimeoutMs = DEFAULT_COLD_MIC_TIMEOUT_MS,
  prewarm = true,
} = {}) {
  let cachedId = undefined;
  let hasCachedValue = false;
  let inFlight = null;
  let listeningMedia = false;
  let listeningStorage = false;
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

  const onRefreshEvent = () => {
    if (!disposed) {
      void refresh();
    }
  };

  const ensureListeners = () => {
    if (disposed) return;
    if (!listeningMedia && mediaDevices && typeof mediaDevices.addEventListener === "function") {
      try {
        mediaDevices.addEventListener("devicechange", onRefreshEvent);
        listeningMedia = true;
      } catch {
        // Ignore hosts that disallow devicechange listeners.
      }
    }
    if (!listeningStorage && eventTarget && typeof eventTarget.addEventListener === "function") {
      try {
        eventTarget.addEventListener("storage", onRefreshEvent);
        listeningStorage = true;
      } catch {
        // Ignore hosts that disallow storage listeners.
      }
    }
  };

  const waitWithBoundedTimeout = (lookupPromise) => {
    const timeoutMs = Math.max(0, Number(coldTimeoutMs) || 0);
    if (timeoutMs === 0) return Promise.resolve(cachedId);
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(cachedId);
        }
      }, timeoutMs);
      if (typeof timer?.unref === "function") {
        timer.unref();
      }
      lookupPromise.then(
        (id) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(id);
          }
        },
        () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(cachedId);
          }
        },
      );
    });
  };

  const getMicrophoneId = () => {
    ensureListeners();
    if (!hasCachedValue) {
      const lookup = refresh();
      if (hasCachedValue) {
        return cachedId;
      }
      return waitWithBoundedTimeout(lookup);
    }
    // Keep cache fresh in the background without blocking this click.
    if (!inFlight) {
      void refresh();
    }
    return cachedId;
  };

  const dispose = () => {
    disposed = true;
    if (listeningMedia && mediaDevices && typeof mediaDevices.removeEventListener === "function") {
      try {
        mediaDevices.removeEventListener("devicechange", onRefreshEvent);
      } catch {
        // Ignore cleanup errors.
      }
    }
    if (listeningStorage && eventTarget && typeof eventTarget.removeEventListener === "function") {
      try {
        eventTarget.removeEventListener("storage", onRefreshEvent);
      } catch {
        // Ignore cleanup errors.
      }
    }
    listeningMedia = false;
    listeningStorage = false;
  };

  if (prewarm) {
    ensureListeners();
    void refresh();
  }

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
 * Pre-warms the cached resolver for `resolvePreferred` in the background
 * without opening a microphone stream.
 */
export function prewarmMicrophoneId(
  resolvePreferred,
  mediaDevices = globalThis.navigator?.mediaDevices ?? null,
  options = {},
) {
  if (typeof resolvePreferred !== "function") return null;
  let resolver = cachedResolversByFn.get(resolvePreferred);
  if (!resolver) {
    resolver = createCachedMicrophoneIdResolver({
      resolvePreferred,
      mediaDevices,
      ...options,
    });
    cachedResolversByFn.set(resolvePreferred, resolver);
  }
  return resolver;
}

/**
 * Drop-in wrapper around upstream's `getMicrophoneId` (`rU`).
 * Returns synchronously from cache when warm, and waits up to `coldTimeoutMs`
 * when cold so the user's saved microphone is used on the first dictation.
 */
export function resolveCachedMicrophoneId(
  resolvePreferred,
  mediaDevices = globalThis.navigator?.mediaDevices ?? null,
  options = {},
) {
  if (typeof resolvePreferred !== "function") return undefined;
  const resolver = prewarmMicrophoneId(resolvePreferred, mediaDevices, options);
  return resolver ? resolver.getMicrophoneId() : undefined;
}
