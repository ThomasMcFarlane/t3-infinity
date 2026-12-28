export type PairingQrItem = {
  readonly key: string;
  readonly origin: string;
  readonly label: string;
  readonly pairingUrl: string;
  readonly status?: "queued" | "pairing" | "paired" | "failed";
  readonly error?: string | null;
};

export function parsePairingQrPayload(payload: unknown): PairingQrItem | null;
export function addPairingQrPayloads(
  items: ReadonlyArray<unknown>,
  payloads: unknown,
): ReadonlyArray<PairingQrItem & { readonly status: "queued" }>;
export function publicPairingItems(
  items: ReadonlyArray<unknown>,
): ReadonlyArray<Omit<PairingQrItem, "pairingUrl">>;
export function pairQueuedEnvironments(
  items: ReadonlyArray<unknown>,
  pair: (pairingUrl: string) => Promise<{ readonly ok?: boolean; readonly error?: string | null }>,
  onStatus?: (
    key: string,
    update: { readonly status: "pairing" | "paired" | "failed"; readonly error: string | null },
  ) => void,
): Promise<void>;
