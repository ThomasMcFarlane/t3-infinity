import test from "node:test";
import assert from "node:assert/strict";
import { createPairingBatch } from "../mobile/overlay/apps/mobile/src/features/connection/multi-qr-pairing.ts";

const qr = (host, token = "private-code") => ({ data: `https://${host}/pair#token=${token}` });
const batch = () => createPairingBatch(async (url) => async () => url);
const success = { ok: true, error: null };

test("collects every result in a frame and deduplicates only identical target and token", () => {
  const queue = batch();
  assert.equal(queue.scan([qr("eu2"), qr("eu3"), qr("EU2:443")]), true);
  assert.equal(queue.scan([qr("eu2", "rotated")]), true);
  queue.scan([qr("eu4"), qr("eu4:8443"), { data: "http://eu4/pair#token=x" }]);
  assert.deepEqual(queue.snapshot().map((item) => item.label), [
    "eu2", "eu3", "eu2", "eu4", "eu4:8443", "http://eu4",
  ]);
  assert.doesNotMatch(JSON.stringify(queue.snapshot()), /private-code|token|rotated/);
});

test("pairs a fresh token for the same target instead of retaining an expired token", async () => {
  const sealed = [];
  const queue = createPairingBatch(async (url) => {
    sealed.push(url);
    return async () => url;
  });
  assert.equal(queue.scan([qr("eu2", "expired")]), true);
  assert.equal(queue.scan([qr("eu2", "expired")]), false);
  assert.equal(queue.scan([qr("eu2", "fresh")]), true);
  assert.equal(queue.snapshot().length, 2);
  const calls = [];
  await queue.pair(async (url) => {
    calls.push(url);
    return success;
  }, () => {});
  assert.deepEqual(sealed, [
    "https://eu2/pair#token=expired",
    "https://eu2/pair#token=fresh",
  ]);
  assert.deepEqual(calls, [
    "https://eu2/pair#token=expired",
    "https://eu2/pair#token=fresh",
  ]);
  assert.doesNotMatch(JSON.stringify(queue.snapshot()), /expired|fresh|token/);
});

test("unwraps T3 app and hosted links and only sends the credential to the displayed backend", async () => {
  const queue = batch();
  const hosted = "https://app.t3.codes/pair?host=https%3A%2F%2FEU2%3A443%2F&label=misleading#token=a%2Bb";
  queue.scan([{ data: "t3code://pair?pairingUrl=" + encodeURIComponent(hosted) }]);
  assert.deepEqual(queue.snapshot(), [{ origin: "https://eu2", label: "eu2", status: "queued" }]);
  const calls = [];
  await queue.pair(async (url) => { calls.push(url); return success; }, () => {});
  assert.deepEqual(calls, ["https://eu2/pair#token=a%2Bb"]);
});

test("ignores unrelated codes and ambiguous or malformed credentials and destinations", () => {
  const queue = batch();
  for (const data of [
    null, "", "plain text", "file:///pair#token=x", "ftp://eu2/pair#token=x",
    "https://eu2/not-pair#token=x", "https://eu2/pair", "https://eu2/pair#other=x",
    "https://eu2/pair?token=x", "https://eu2/pair#token=+",
    "https://eu2/pair#token=%zz", "https://eu2/pair#token=%00",
    "https://eu2/pair#token=x&token=y", "https://u:p@eu2/pair#token=x",
    "https://eu2/pair?host=invalid#token=x", "https://eu2/pair?host=https://a&host=https://b#token=x",
    "t3code://open?pairingUrl=" + encodeURIComponent(qr("eu2").data),
  ]) assert.equal(queue.scan([{ data }]), false);
  assert.deepEqual(queue.snapshot(), []);
});

test("removing and re-adding an origin replaces its credential", async () => {
  const queue = batch();
  queue.scan([qr("eu2")]);
  queue.remove("https://eu2");
  assert.deepEqual(queue.snapshot(), []);
  queue.scan([qr("eu2", "replacement")]);
  const calls = [];
  await queue.pair(async (url) => { calls.push(url); return success; }, () => {});
  assert.deepEqual(calls, [qr("eu2", "replacement").data]);
});

test("handles throws and error outcomes independently and retries failed origins only", async () => {
  const queue = batch();
  queue.scan([qr("eu2"), qr("eu3"), qr("eu4"), qr("eu5")]);
  const history = [];
  const publish = (items) => history.push(items);
  const calls = [];
  const connect = async (url) => {
    const host = new URL(url).host;
    calls.push(host);
    if (host === "eu2") throw new Error("offline " + url);
    if (host === "eu3") return { ok: false, error: "expired private-code" };
    if (host === "eu4") return { ok: false, error: url };
    return success;
  };
  const first = queue.pair(connect, publish);
  await queue.pair(connect, publish);
  assert.equal(queue.scan([qr("eu6")]), false);
  queue.remove("https://eu2");
  await first;
  assert.ok(history[0].every((item) => item.status === "pairing"));
  assert.deepEqual(calls, ["eu2", "eu3", "eu4", "eu5"]);
  assert.deepEqual(queue.snapshot().map((item) => item.failure ?? item.status),
    ["connection", "code", "unknown", "paired"]);
  const retries = [];
  const retry = async (url) => { retries.push(new URL(url).host); return success; };
  await queue.pair(retry, publish);
  await queue.pair(retry, publish);
  assert.deepEqual(retries, ["eu2", "eu3", "eu4"]);
  assert.ok(queue.snapshot().every((item) => item.status === "paired"));
  assert.doesNotMatch(JSON.stringify(history), /token|private-code|expired|offline/);
});

test("a native encryption failure never falls back to plaintext or blocks another host", async () => {
  const queue = createPairingBatch(async (url) => {
    if (url.includes("eu2")) throw new Error(url);
    return async () => url;
  });
  queue.scan([qr("eu2"), qr("eu3")]);
  const calls = [];
  await queue.pair(async (url) => { calls.push(new URL(url).host); return success; }, () => {});
  assert.deepEqual(calls, ["eu3"]);
  assert.equal(queue.snapshot()[0].failure, "storage");
  assert.doesNotMatch(JSON.stringify(queue.snapshot()), /private-code/);
});

test("clearing a session cancels queued work and ignores late results", async () => {
  const queue = batch();
  queue.scan([qr("eu2")]);
  const calls = [];
  const work = queue.pair(async () => { calls.push("connect"); return success; }, () => calls.push("publish"));
  queue.clear();
  await work;
  assert.deepEqual(calls, ["publish"]);
  assert.deepEqual(queue.snapshot(), []);
});
