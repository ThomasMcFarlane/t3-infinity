import { expect, it, vi } from "vite-plus/test";

import { createPairingBatch } from "./multi-qr-pairing";

const scan = { data: "https://node-a.invalid/pair#token=sample" };
const success = { ok: true, error: null };

it.each(["seal", "open"])("accepts the same code after a terminal %s failure", async (stage) => {
  const seal = vi.fn(async (url: string) => async () => url);
  const error = new Error("storage unavailable");
  if (stage === "seal") seal.mockRejectedValueOnce(error);
  else
    seal.mockResolvedValueOnce(async () => {
      throw error;
    });
  const batch = createPairingBatch(seal);
  const connect = vi.fn(async () => success);

  batch.scan([scan]);
  await batch.pair(connect, vi.fn(), batch.snapshot());
  expect(batch.snapshot()[0]?.failure).toBe("storage");
  expect(connect).not.toHaveBeenCalled();
  expect(batch.scan([scan])).toBe(true);
  await batch.pair(connect, vi.fn(), batch.snapshot());
  expect(seal).toHaveBeenCalledTimes(2);
  expect(connect).toHaveBeenCalledExactlyOnceWith(scan.data);
  expect(batch.snapshot()[0]?.status).toBe("paired");
});

it("does not open a credential that finishes sealing after disposal", async () => {
  const sealed = Promise.withResolvers<() => Promise<string>>();
  const open = vi.fn(async () => scan.data);
  const batch = createPairingBatch(() => sealed.promise);
  const connect = vi.fn(async () => success);
  const publish = vi.fn();

  batch.scan([scan]);
  const pairing = batch.pair(connect, publish, batch.snapshot());
  batch.clear();
  sealed.resolve(open);
  await pairing;
  expect(open).not.toHaveBeenCalled();
  expect(connect).not.toHaveBeenCalled();
  expect(publish).toHaveBeenCalledTimes(1);
  expect(batch.snapshot()).toEqual([]);
});

it("does not submit a credential that finishes opening after disposal", async () => {
  const started = Promise.withResolvers<void>();
  const opened = Promise.withResolvers<string>();
  const batch = createPairingBatch(async () => () => {
    started.resolve();
    return opened.promise;
  });
  const connect = vi.fn(async () => success);

  batch.scan([scan]);
  const pairing = batch.pair(connect, vi.fn(), batch.snapshot());
  await started.promise;
  batch.clear();
  opened.resolve(scan.data);
  await pairing;
  expect(connect).not.toHaveBeenCalled();
  expect(batch.snapshot()).toEqual([]);
});
