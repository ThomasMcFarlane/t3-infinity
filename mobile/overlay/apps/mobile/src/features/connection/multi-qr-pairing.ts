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

type ParsedTarget = {
  readonly origin: string;
  readonly label: string;
  readonly token: string;
  readonly url: string;
};

type Entry = {
  readonly origin: string;
  readonly label: string;
  // Keep the comparison token only while the sealed credential can be used.
  token: string | null;
  credential: Promise<Open | null> | null;
  item: PairingItem;
};

function releaseCredential(entry: Entry) {
  entry.credential = null;
  entry.token = null;
}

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
function parse(payload: string): ParsedTarget | null {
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
      token: tokens[0],
      url: origin + "/pair#" + new URLSearchParams([["token", tokens[0]]]).toString(),
    };
  } catch {
    return null;
  }
}

// A server or exception can echo the entire request. Only return known categories.
function failureReason(error: unknown): Failure {
  const raw = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  // A host or token in an echoed URL can contain words such as "invalid" or "expired".
  const message = raw.replace(/https?:\/\/\S+/gi, "");
  if (/unsupported|not supported/i.test(message)) return "unsupported";
  if (/expired|invalid|unauthori[sz]ed|rejected/i.test(message)) return "code";
  if (/network|offline|connect|timeout|timed out|unreachable/i.test(message)) return "connection";
  return "unknown";
}

export function createPairingBatch(seal: Seal) {
  const entries: Entry[] = [];
  let running = false;
  const snapshot = () => entries.map((entry) => entry.item);

  return {
    snapshot,
    // Reserve one row per origin before encryption yields. Expo can emit several callbacks per frame.
    scan(results: readonly { readonly data: string }[]) {
      if (running) return false;
      let changed = false;
      for (const { data } of results) {
        const target = parse(data);
        if (!target) continue;
        const index = entries.findIndex((entry) => entry.origin === target.origin);
        const existing = entries[index];
        if (existing?.item.status === "paired" || existing?.token === target.token) continue;
        entries[index < 0 ? entries.length : index] = {
          origin: target.origin,
          label: target.label,
          token: target.token,
          credential: seal(target.url).catch(() => null),
          item: { origin: target.origin, label: target.label, status: "queued" },
        };
        changed = true;
      }
      return changed;
    },
    remove(origin: string) {
      if (running) return;
      const index = entries.findIndex((entry) => entry.origin === origin);
      if (index >= 0) entries.splice(index, 1);
    },
    clear() {
      for (const entry of entries) releaseCredential(entry);
      entries.splice(0);
    },
    async pair(
      connect: Connect,
      publish: (items: PairingItem[]) => void,
      displayed: readonly PairingItem[],
    ) {
      if (running) return;
      // A replacement has a new item identity even when the destination is unchanged.
      const confirmed = new Set(displayed);
      const pending = entries.filter((entry) => entry.credential && confirmed.has(entry.item));
      if (!pending.length) return;
      running = true;
      try {
        for (const entry of pending) {
          entry.item = { origin: entry.origin, label: entry.label, status: "pairing" };
        }
        publish(snapshot());
        await Promise.all(
          pending.map(async (entry) => {
            const current = entry.item;
            const isCurrent = () => entries.includes(entry) && entry.item === current;
            let failure: Failure | undefined;
            try {
              const open = entry.credential ? await entry.credential : null;
              if (!isCurrent()) return;
              if (!open) throw new Error();
              const url = await open();
              if (!isCurrent()) return;
              try {
                const outcome = await connect(url);
                if (!outcome.ok) failure = failureReason(outcome.error);
              } catch (error) {
                failure = failureReason(error);
              }
            } catch {
              failure = "storage";
            }
            if (!isCurrent()) return;
            if (!failure || failure === "storage") releaseCredential(entry);
            entry.item = failure
              ? { ...current, status: "failed", failure }
              : { ...current, status: "paired" };
            publish(snapshot());
          }),
        );
      } finally {
        running = false;
      }
    },
  };
}
