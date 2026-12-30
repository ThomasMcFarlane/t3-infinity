/**
 * Low-latency voice activation helpers for Desktop (mo-qmixj4).
 *
 * Caches ONLY the `enumerateDevices()` audio-input device list (invalidated
 * on `navigator.mediaDevices` `devicechange`). NEVER caches the selected
 * microphone preference across clicks — every voice click reads the current
 * saved microphone preference fresh and resolves it against the cached
 * device list, so switching mics in the same window takes effect immediately.
 *
 * Pre-warms the device list passively at page load / mount without ever
 * calling `getUserMedia()` or opening the microphone while idle.
 */

export const DEFAULT_COLD_MIC_TIMEOUT_MS = 250;

function filterAudioInputDevices(devices) {
  if (!Array.isArray(devices)) return [];
  return devices.filter((device) => device && device.kind === "audioinput");
}

function hasNonEmptyDeviceIds(devices) {
  return devices.some((device) => typeof device?.deviceId === "string" && device.deviceId.length > 0);
}

/**
 * Creates a cache for ONLY the `enumerateDevices()` audio-input device list.
 * Invalidates and refreshes automatically when `mediaDevices` emits `devicechange`.
 * Never attaches a `storage` listener and never caches a selected microphone ID.
 */
export function createCachedDeviceList({
  mediaDevices = null,
  coldTimeoutMs = DEFAULT_COLD_MIC_TIMEOUT_MS,
  prewarm = true,
} = {}) {
  let cachedDevices = null;
  let hasCachedValue = false;
  let inFlight = null;
  let listeningMedia = false;
  let disposed = false;

  const refresh = () => {
    if (disposed || !mediaDevices || typeof mediaDevices.enumerateDevices !== "function") {
      return Promise.resolve(cachedDevices ?? []);
    }
    if (inFlight) return inFlight;
    let promise;
    try {
      promise = Promise.resolve(mediaDevices.enumerateDevices());
    } catch {
      return Promise.resolve(cachedDevices ?? []);
    }
    let wrapped;
    wrapped = promise
      .then((devices) => {
        const audioInputs = filterAudioInputDevices(devices);
        if (!disposed) {
          cachedDevices = audioInputs;
          hasCachedValue = true;
        }
        return audioInputs;
      })
      .catch(() => cachedDevices ?? [])
      .finally(() => {
        if (inFlight === wrapped) inFlight = null;
      });
    inFlight = wrapped;
    return inFlight;
  };

  const invalidate = () => {
    if (disposed) return;
    cachedDevices = null;
    hasCachedValue = false;
    void refresh();
  };

  const ensureListener = () => {
    if (disposed || listeningMedia) return;
    if (mediaDevices && typeof mediaDevices.addEventListener === "function") {
      try {
        mediaDevices.addEventListener("devicechange", invalidate);
        listeningMedia = true;
      } catch {
        // Ignore hosts that disallow devicechange listeners.
      }
    }
  };

  const waitWithBoundedTimeout = (lookupPromise) => {
    const timeoutMs = Math.max(0, Number(coldTimeoutMs) || 0);
    if (timeoutMs === 0) return Promise.resolve(cachedDevices ?? []);
    return new Promise((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) {
          settled = true;
          resolve(cachedDevices ?? []);
        }
      }, timeoutMs);
      if (typeof timer?.unref === "function") {
        timer.unref();
      }
      lookupPromise.then(
        (devices) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(devices);
          }
        },
        () => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(cachedDevices ?? []);
          }
        },
      );
    });
  };

  const getDevices = () => {
    ensureListener();
    if (!hasCachedValue) {
      const lookup = refresh();
      if (hasCachedValue) {
        return Promise.resolve(cachedDevices);
      }
      return waitWithBoundedTimeout(lookup);
    }
    // Pre-permission enumerateDevices() returns empty deviceId stubs. Refresh
    // passively in the background so real IDs populate once permission is granted.
    if (cachedDevices && cachedDevices.length > 0 && !hasNonEmptyDeviceIds(cachedDevices) && !inFlight) {
      void refresh();
    }
    return Promise.resolve(cachedDevices);
  };

  const dispose = () => {
    disposed = true;
    if (listeningMedia && mediaDevices && typeof mediaDevices.removeEventListener === "function") {
      try {
        mediaDevices.removeEventListener("devicechange", invalidate);
      } catch {
        // Ignore cleanup errors.
      }
    }
    listeningMedia = false;
  };

  if (prewarm) {
    ensureListener();
    void refresh();
  }

  return {
    getDevices,
    invalidate,
    refresh,
    hasCachedValue: () => hasCachedValue,
    getCachedDevices: () => cachedDevices,
    dispose,
  };
}

const cachedDeviceListsByMediaDevices = new WeakMap();

/**
 * Passively pre-warms the audio-input device list cache for `mediaDevices`
 * without calling `getUserMedia()` or opening the microphone while idle.
 */
export function prewarmAudioDeviceList(
  mediaDevices = globalThis.navigator?.mediaDevices ?? null,
  options = {},
) {
  if (!mediaDevices || typeof mediaDevices !== "object") return null;
  let cache = cachedDeviceListsByMediaDevices.get(mediaDevices);
  if (!cache) {
    cache = createCachedDeviceList({
      mediaDevices,
      ...options,
    });
    cachedDeviceListsByMediaDevices.set(mediaDevices, cache);
  }
  return cache;
}

/**
 * Drop-in replacement for `navigator.mediaDevices.enumerateDevices()` inside
 * the voice microphone resolver chunk. Returns the cached audio-input list
 * immediately when warm (invalidated on `devicechange`), and never caches
 * the selected microphone preference.
 */
export function cachedEnumerateDevices(
  mediaDevices = globalThis.navigator?.mediaDevices ?? null,
  options = {},
) {
  if (!mediaDevices || typeof mediaDevices.enumerateDevices !== "function") {
    return Promise.resolve([]);
  }
  const cache = prewarmAudioDeviceList(mediaDevices, options);
  return cache ? cache.getDevices() : Promise.resolve([]);
}

/**
 * Resolves the active microphone ID by reading the saved preference fresh on
 * every call and matching it against the cached audio-input device list.
 */
export async function resolveMicrophoneIdWithDeviceCache({
  readPreference,
  selectMicrophone = (devices, preference) => {
    if (!preference) return undefined;
    return devices.find((device) => device?.deviceId === preference)?.deviceId;
  },
  mediaDevices = globalThis.navigator?.mediaDevices ?? null,
  options = {},
} = {}) {
  const preference = typeof readPreference === "function" ? readPreference() : undefined;
  const devices = await cachedEnumerateDevices(mediaDevices, options);
  return selectMicrophone(devices, preference);
}
