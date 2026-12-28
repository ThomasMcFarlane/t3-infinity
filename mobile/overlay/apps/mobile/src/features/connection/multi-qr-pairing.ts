type Failure = "connection" | "code" | "unsupported" | "storage" | "unknown";
export type PairingItem = {
  readonly origin: string;
  readonly label: string;
  readonly status: "queued" | "pairing" | "paired" | "failed";
  readonly failure?: Failure;
};

type Open = () => Promise<string>;
type Seal = (url: string) => Promise<Open>;
type Connect = (url: string) => Promise<{ readonly ok: boolean; readonly error: string | null }>;

const appProtocols = new Set([
  "t3code:",
  "t3code-dev:",
  "t3code-preview:",
  "t3nitro:",
  "t3nitro-dev:",
  "t3infinity:",
]);

function httpUrl(value: string) {
  if (!/^https?:\/\/[^/]/i.test(value) || /[\s\\]/.test(value)) return null;
  const url = new URL(value);
  if (url.username || url.password || !url.hostname) return null;
  return url;
}

// Display and pair the actual backend of a hosted link, ignoring any suggested label.
function parse(payload: string) {
  try {
    let value = payload.trim();
    const wrapper = new URL(value);
    if (appProtocols.has(wrapper.protocol)) {
      const nested = wrapper.searchParams.getAll("pairingUrl");
      if (wrapper.host !== "pair" || !["", "/"].includes(wrapper.pathname) || nested.length !== 1)
        return null;
      value = nested[0]!;
    }
    const url = httpUrl(value);
    if (!url || !/^\/pair\/?$/.test(url.pathname) || url.searchParams.has("token")) return null;
    const tokens = new URLSearchParams(url.hash.slice(1)).getAll("token");
    if (tokens.length !== 1 || !tokens[0] || /[\s\u0000-\u001f\u007f\uFFFD]/.test(tokens[0]))
      return null;
    decodeURIComponent(url.hash); // URLSearchParams accepts malformed percent escapes.
    const hosts = url.searchParams.getAll("host");
    if (hosts.length > 1) return null;
    const target = hosts.length ? httpUrl(hosts[0]!) : url;
    if (!target || (hosts.length && (target.pathname !== "/" || target.search || target.hash)))
      return null;
    const { origin, host, protocol } = target;
    return {
      origin,
      label: protocol === "https:" ? host : origin,
      url: origin + "/pair#" + new URLSearchParams([["token", tokens[0]]]).toString(),
    };
  } catch {
    return null;
  }
}

// A server or exception can echo the entire request. Only return known categories.
function failureReason(error: unknown): Failure {
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  if (/unsupported|not supported/i.test(message)) return "unsupported";
  if (/expired|invalid|unauthori[sz]ed|rejected/i.test(message)) return "code";
  if (/network|offline|connect|timeout|timed out|unreachable/i.test(message)) return "connection";
  return "unknown";
}

export function createPairingBatch(seal: Seal) {
  const items = new Map<string, PairingItem>();
  const credentials = new Map<string, Promise<Open | null>>();
  let running = false;
  const snapshot = () => Array.from(items.values());

  return {
    snapshot,
    // Reserve each origin before encryption yields. Expo can emit several callbacks per frame.
    scan(results: readonly { readonly data: string }[]) {
      if (running) return false;
      let changed = false;
      for (const { data } of results) {
        const target = parse(data);
        if (!target || items.has(target.origin)) continue;
        const { origin, label } = target;
        items.set(origin, { origin, label, status: "queued" });
        credentials.set(
          origin,
          seal(target.url).catch(() => null),
        );
        changed = true;
      }
      return changed;
    },
    remove(origin: string) {
      if (running) return;
      credentials.delete(origin);
      items.delete(origin);
    },
    clear() {
      credentials.clear();
      items.clear();
    },
    async pair(connect: Connect, publish: (items: PairingItem[]) => void) {
      if (running || !credentials.size) return;
      running = true;
      try {
        const pending = Array.from(credentials.keys());
        for (const origin of pending) {
          const { label } = items.get(origin)!;
          items.set(origin, { origin, label, status: "pairing" });
        }
        publish(snapshot());
        await Promise.all(
          pending.map(async (origin) => {
            const entry = items.get(origin)!;
            let failure: Failure | undefined;
            try {
              const open = await credentials.get(origin);
              if (!open) throw new Error();
              const url = await open();
              if (items.get(origin) !== entry) return;
              try {
                const outcome = await connect(url);
                if (!outcome.ok) failure = failureReason(outcome.error);
              } catch (error) {
                failure = failureReason(error);
              }
            } catch {
              failure = "storage";
            }
            if (items.get(origin) !== entry) return;
            if (!failure || failure === "storage") credentials.delete(origin);
            items.set(
              origin,
              failure ? { ...entry, status: "failed", failure } : { ...entry, status: "paired" },
            );
            publish(snapshot());
          }),
        );
      } finally {
        running = false;
      }
    },
  };
}
