import test from "node:test";
import assert from "node:assert/strict";

import {
  addPairingQrPayloads,
  pairQueuedEnvironments,
  parsePairingQrPayload,
  publicPairingItems,
} from "../mobile/overlay/apps/mobile/src/features/connection/multi-qr-pairing.mjs";

const qr = (host, token = "opaque-token") => `https://${host}/pair#token=${token}`;

test("parses T3 pair QR codes and exposes only a readable host", () => {
  const item = parsePairingQrPayload(qr("eu2.example.test", "secret-eu2"));
  assert.deepEqual(item && { key: item.key, origin: item.origin, label: item.label }, {
    key: "https://eu2.example.test",
    origin: "https://eu2.example.test",
    label: "eu2.example.test",
  });
  assert.equal(publicPairingItems([item])[0].pairingUrl, undefined);
});

test("filters non-T3 and malformed payloads, including wrong paths", () => {
  assert.equal(parsePairingQrPayload("https://eu2.example.test/not-pair#token=x"), null);
  assert.equal(parsePairingQrPayload("https://eu2.example.test/pair"), null);
  assert.equal(parsePairingQrPayload("https://example.test/pair#other=x"), null);
  assert.equal(parsePairingQrPayload("hello world"), null);
  assert.equal(
    parsePairingQrPayload(
      "t3code://open?pairingUrl=https%3A%2F%2Feu2.example.test%2Fpair%23token%3Dx",
    )?.label,
    "eu2.example.test",
  );
});

test("accumulates distinct QR codes across frames and deduplicates origins", () => {
  const first = addPairingQrPayloads([], [
    { data: qr("eu2.example.test", "first") },
    { data: qr("eu3.example.test", "second") },
  ]);
  const second = addPairingQrPayloads(first, [
    qr("EU2.EXAMPLE.TEST", "rotated"),
    qr("eu4.example.test", "third"),
    "not a pairing code",
  ]);
  assert.deepEqual(second.map((item) => item.label), [
    "eu2.example.test",
    "eu3.example.test",
    "eu4.example.test",
  ]);
});

test("pairs every queued environment and keeps per-item failures retryable", async () => {
  const items = addPairingQrPayloads([], [qr("eu2.example.test", "a"), qr("eu3.example.test", "b")]);
  const statuses = new Map();
  const calls = [];
  await pairQueuedEnvironments(items, async (pairingUrl) => {
    calls.push(pairingUrl);
    if (pairingUrl.includes("eu3")) return { ok: false, error: "offline" };
    return { ok: true };
  }, (key, status) => statuses.set(key, status));
  assert.equal(calls.length, 2);
  assert.equal(statuses.get("https://eu2.example.test").status, "paired");
  assert.equal(statuses.get("https://eu3.example.test").status, "failed");
  assert.equal(statuses.get("https://eu3.example.test").error, "offline");
  assert.equal(items[0].status, "queued");
});

test("never includes raw pairing credentials in public queue projections", () => {
  const item = parsePairingQrPayload(qr("eu4.example.test", "do-not-expose"));
  const publicItems = publicPairingItems([item]);
  assert.equal(JSON.stringify(publicItems).includes("do-not-expose"), false);
  assert.equal(JSON.stringify(publicItems).includes("#token"), false);
});
