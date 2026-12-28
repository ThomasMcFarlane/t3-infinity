const PAIRING_PATH = "/pair";
const DEEP_LINK_PROTOCOLS = new Set([
  "t3code:",
  "t3code-dev:",
  "t3code-preview:",
  "t3nitro:",
  "t3nitro-dev:",
]);

function pairingUrlFromPayload(payload) {
  if (typeof payload !== "string") return null;
  const trimmed = payload.trim();
  if (!trimmed) return null;
  try {
    const deepLink = new URL(trimmed);
    if (DEEP_LINK_PROTOCOLS.has(deepLink.protocol)) {
      const nested = deepLink.searchParams.get("pairingUrl")?.trim();
      return nested || null;
    }
  } catch {
    return null;
  }
  return trimmed;
}

/** Parse one camera result without retaining a token in the public result. */
export function parsePairingQrPayload(payload) {
  const pairingUrl = pairingUrlFromPayload(payload);
  if (!pairingUrl) return null;
  let url;
  try {
    url = new URL(pairingUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (path !== PAIRING_PATH) return null;
  const token = new URLSearchParams(url.hash.slice(1)).get("token")?.trim()
    || url.searchParams.get("token")?.trim();
  if (!token) return null;
  const origin = url.origin.toLowerCase();
  return {
    key: origin,
    origin,
    label: url.hostname,
    pairingUrl: url.toString(),
  };
}

/** Add every result from a frame or a sequence of frames, deduplicating by origin. */
export function addPairingQrPayloads(items, payloads) {
  const next = [...(Array.isArray(items) ? items : [])];
  const seen = new Set(next.map((item) => item?.key).filter(Boolean));
  const values = Array.isArray(payloads) ? payloads : [payloads];
  for (const value of values) {
    const parsed = parsePairingQrPayload(typeof value === "string" ? value : value?.data);
    if (!parsed || seen.has(parsed.key)) continue;
    seen.add(parsed.key);
    next.push({ ...parsed, status: "queued", error: null });
  }
  return next;
}

export function publicPairingItems(items) {
  return (Array.isArray(items) ? items : []).map(({ pairingUrl: _pairingUrl, ...item }) => item);
}

/** Pair all entries independently. A failure is reported while later entries continue. */
export async function pairQueuedEnvironments(items, pair, onStatus) {
  const entries = (Array.isArray(items) ? items : []).filter(
    (item) => item?.status !== "paired" && typeof item?.pairingUrl === "string" && item.pairingUrl,
  );
  await Promise.all(entries.map(async (item) => {
    onStatus?.(item.key, { status: "pairing", error: null });
    try {
      const result = await pair(item.pairingUrl);
      if (result?.ok === false) throw new Error(result.error || "Pairing failed");
      onStatus?.(item.key, { status: "paired", error: null });
    } catch (error) {
      const reason = error instanceof Error && error.message ? error.message : "Pairing failed";
      onStatus?.(item.key, { status: "failed", error: reason });
    }
  }));
}
