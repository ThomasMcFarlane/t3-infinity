import test from "node:test";
import assert from "node:assert/strict";
import { createPairingBatch } from "../mobile/overlay/apps/mobile/src/features/connection/multi-qr-pairing.ts";

const qr = (host, token = "private-code") => ({ data: `https://${host}/pair#token=${token}` });
const batch = () => createPairingBatch(async (url) => async () => url);
const success = { ok: true, error: null };

test("keeps the first position per origin and distinguishes ports and schemes", () => {
  const queue = batch();
  assert.equal(queue.scan([qr("eu2"), qr("eu3"), qr("EU2:443")]), true);
  assert.equal(queue.scan([qr("eu2", "rotated")]), true);
  queue.scan([qr("eu4"), qr("eu4:8443"), { data: "http://eu4/pair#token=x" }]);
  assert.deepEqual(queue.snapshot().map((item) => item.label), [
    "eu2", "eu3", "eu4", "eu4:8443", "http://eu4",
  ]);
  assert.doesNotMatch(JSON.stringify(queue.snapshot()), /private-code|token|rotated/);
});

for (const state of ["queued", "failed"]) {
  test(`a fresh scan replaces a ${state} code for both Pair and Retry`, async () => {
    const expired = qr("eu2", "expired");
    const fresh = qr("eu2", "fresh");
    const sealed = [];
    const queue = createPairingBatch(async (url) => {
      sealed.push(url);
      return async () => url;
    });
    const calls = [];
    const pair = (result) => queue.pair(async (url) => {
      calls.push(url);
      return result;
    }, () => {}, queue.snapshot());

    assert.equal(queue.scan([expired]), true);
    if (state === "failed") {
      await pair({ ok: false, error: "expired" });
      assert.deepEqual(calls.splice(0), [expired.data]);
      assert.equal(queue.snapshot()[0].failure, "code");
    }
    assert.equal(queue.scan([qr("EU2:443", "%65xpired")]), false);
    assert.equal(queue.snapshot()[0].status, state);
    assert.equal(queue.scan([qr("EU2:443", "fresh")]), true);
    assert.equal(queue.scan([fresh]), false);
    assert.deepEqual(sealed, [expired.data, fresh.data]);
    assert.deepEqual(queue.snapshot(), [{ origin: "https://eu2", label: "eu2", status: "queued" }]);

    await pair({ ok: false, error: "offline" });
    assert.deepEqual(calls, [fresh.data]);
    await pair(success);
    assert.deepEqual(calls, [fresh.data, fresh.data]);
    assert.equal(queue.scan([fresh]), false);
    await pair(success);
    assert.equal(calls.length, 2);
    assert.deepEqual(queue.snapshot(), [{ origin: "https://eu2", label: "eu2", status: "paired" }]);
  });
}

test("unwraps T3 app and hosted links and only sends the credential to the displayed backend", async () => {
  const queue = batch();
  const hosted = "https://app.t3.codes/pair?host=https%3A%2F%2FEU2%3A443%2F&label=misleading#token=a%2Bb";
  queue.scan([{ data: "t3code://pair?pairingUrl=" + encodeURIComponent(hosted) }]);
  assert.deepEqual(queue.snapshot(), [{ origin: "https://eu2", label: "eu2", status: "queued" }]);
  const calls = [];
  await queue.pair(async (url) => { calls.push(url); return success; }, () => {}, queue.snapshot());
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
  await queue.pair(async (url) => { calls.push(url); return success; }, () => {}, queue.snapshot());
  assert.deepEqual(calls, [qr("eu2", "replacement").data]);
});

test("confirmation excludes later scans, including replacements of displayed credentials", async () => {
  const queue = batch();
  queue.scan([qr("eu2"), qr("eu3")]);
  const displayed = queue.snapshot();
  queue.scan([qr("eu4"), qr("EU3:443", "rotated")]);
  const calls = [];
  const connect = async (url) => { calls.push(url); return success; };
  await queue.pair(connect, () => {}, displayed);
  assert.deepEqual(calls, [qr("eu2").data]);
  assert.deepEqual(queue.snapshot().map((item) => item.status), ["paired", "queued", "queued"]);
  await queue.pair(connect, () => {}, queue.snapshot());
  assert.deepEqual(calls, [qr("eu2").data, qr("eu3", "rotated").data, qr("eu4").data]);
});

test("removing a displayed row also discards a concurrent replacement for its origin", () => {
  const queue = batch();
  queue.scan([qr("eu2"), qr("eu3")]);
  const [removed, retained] = queue.snapshot();
  queue.scan([qr("EU2:443", "rotated")]);
  queue.remove(removed.origin);
  assert.deepEqual(queue.snapshot(), [retained]);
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
  const first = queue.pair(connect, publish, queue.snapshot());
  await queue.pair(connect, publish, queue.snapshot());
  assert.equal(queue.scan([qr("eu6")]), false);
  queue.remove("https://eu2");
  await first;
  assert.ok(history[0].every((item) => item.status === "pairing"));
  assert.deepEqual(calls, ["eu2", "eu3", "eu4", "eu5"]);
  assert.deepEqual(queue.snapshot().map((item) => item.failure ?? item.status),
    ["connection", "code", "unknown", "paired"]);
  const retries = [];
  const retry = async (url) => { retries.push(new URL(url).host); return success; };
  await queue.pair(retry, publish, queue.snapshot());
  await queue.pair(retry, publish, queue.snapshot());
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
  await queue.pair(async (url) => { calls.push(new URL(url).host); return success; }, () => {}, queue.snapshot());
  assert.deepEqual(calls, ["eu3"]);
  assert.equal(queue.snapshot()[0].failure, "storage");
  assert.doesNotMatch(JSON.stringify(queue.snapshot()), /private-code/);
});

test("clearing a session cancels queued work and ignores late results", async () => {
  const queue = batch();
  queue.scan([qr("eu2")]);
  const calls = [];
  const work = queue.pair(async () => { calls.push("connect"); return success; }, () => calls.push("publish"), queue.snapshot());
  queue.clear();
  await work;
  assert.deepEqual(calls, ["publish"]);
  assert.deepEqual(queue.snapshot(), []);
});
