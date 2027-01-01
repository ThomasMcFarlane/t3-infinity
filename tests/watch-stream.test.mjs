import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { Writable } from "node:stream";
import test from "node:test";
import { heartbeatMs } from "../src/protocol.mjs";
import { WatchHub } from "../src/watch-hub.mjs";
import { subscribeWatch } from "../src/watch-stream.mjs";

function blockedWatch(t, alreadyBlocked = false) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request = new EventEmitter();
  const watches = new WatchHub();
  // Hold the write callback to simulate a socket that cannot flush a frame.
  let flush;
  const response = new Writable({
    highWaterMark: 1,
    write(_chunk, _encoding, callback) { flush = callback; },
  });
  if (alreadyBlocked) response.write("pending");
  subscribeWatch(watches, request, response);
  const [watch] = watches;
  return { request, response, watch, watches, flush: () => flush() };
}

test("mo-wf36ih: a stalled watch queues one frame and loses its slot after two intervals", (t) => {
  const { request, response, watch, watches } = blockedWatch(t);
  assert.equal(response.writableNeedDrain, true);
  const queued = response.writableLength;
  assert.equal(queued, Buffer.byteLength(": connected\n\n"));
  t.mock.timers.tick(heartbeatMs);
  watch.send(": ping\n\n");
  assert.equal(response.writableLength, queued);
  assert.equal(response.listenerCount("drain"), 1);
  t.mock.timers.tick(heartbeatMs - 1);
  assert.equal(response.destroyed, false);
  t.mock.timers.tick(1);
  assert.equal(response.destroyed, true);
  assert.equal(watches.size, 0);
  assert.equal(response.listenerCount("drain"), 0);
  assert.equal(request.listenerCount("aborted"), 0);
});

test("mo-wf36ih: existing pressure skips writes and drain cancels the deadline", async (t) => {
  const { response, watch, watches, flush } = blockedWatch(t, true);
  assert.equal(response.writableLength, Buffer.byteLength("pending"));
  const drained = once(response, "drain");
  flush();
  await drained;
  t.mock.timers.tick(3 * heartbeatMs);
  assert.equal(response.destroyed, false);
  assert.equal(watches.size, 1);
  watch.send(": ping\n\n");
  assert.equal(response.writableLength, Buffer.byteLength(": ping\n\n"));
  watch.close();
  assert.equal(watches.size, 0);
  assert.equal(response.listenerCount("drain"), 0);
});

test("mo-hivpoc: configureSocket enables TCP_NODELAY and TCP keepalive on watch socket", () => {
  const request = new EventEmitter();
  request.setTimeout = () => {};
  const socket = new EventEmitter();
  let noDelayArg = null;
  let keepAliveArgs = null;
  let timeoutArg = null;
  socket.setTimeout = (ms) => { timeoutArg = ms; };
  socket.setNoDelay = (enabled) => { noDelayArg = enabled; };
  socket.setKeepAlive = (enabled, delay) => { keepAliveArgs = [enabled, delay]; };

  const response = new Writable({
    write(_chunk, _encoding, callback) { callback(); },
  });
  response.setTimeout = () => {};
  response.socket = socket;

  const watches = new WatchHub();
  subscribeWatch(watches, request, response);
  assert.equal(timeoutArg, 0);
  assert.equal(noDelayArg, true);
  assert.deepEqual(keepAliveArgs, [true, heartbeatMs]);

  const [watch] = watches;
  watch.close();
});

test("mo-wf36ih: a disconnect cancels the pending drain deadline", (t) => {
  const { response, watches } = blockedWatch(t);
  response.emit("close");
  assert.equal(watches.size, 0);
  assert.equal(response.listenerCount("drain"), 0);
  t.mock.timers.tick(3 * heartbeatMs);
  assert.equal(response.destroyed, false);
  response.destroy();
});

const connected = ": connected\n\n";
const ping = ": ping\n\n";

function openWatch(t, write) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const logs = [];
  t.mock.method(console, "log", (line) => logs.push(JSON.parse(line)));
  const watches = new WatchHub();
  const socket = Object.assign(new EventEmitter(), { setTimeout() {}, setKeepAlive: t.mock.fn() });
  const request = Object.assign(new EventEmitter(), { setTimeout() {} });
  const response = Object.assign(new EventEmitter(), {
    socket, write: t.mock.fn(write), setTimeout() {}, end: t.mock.fn(), destroy: t.mock.fn(),
  });
  subscribeWatch(watches, request, response, 100);
  assert.deepEqual(socket.setKeepAlive.mock.calls[0].arguments, [true, heartbeatMs]);
  const opened = logs.shift();
  assert.match(opened.watchId, /^[a-f0-9-]{36}$/);
  assert.deepEqual(opened, {
    event: "sse_watch_open", ts: new Date(opened.ts).toISOString(), watchId: opened.watchId, activeWatches: 1,
  });
  const [watch] = watches;

  function checkDisconnect(reason, errorCode) {
    response.emit("close");
    watch?.close();
    t.mock.timers.tick(200);
    assert.equal(watches.size, 0);
    for (const emitter of [request, response, socket]) assert.deepEqual(emitter.eventNames(), []);
    assert.ok(Number.isInteger(logs[0].durationMs) && logs[0].durationMs >= 0);
    assert.deepEqual(logs, [{
      ts: new Date(logs[0].ts).toISOString(), watchId: opened.watchId,
      event: "sse_watch_disconnect", reason, durationMs: logs[0].durationMs, activeWatches: 0,
      ...(errorCode ? { errorCode } : {}),
    }]);
    const [type, ...samples] = watches.disconnectMetrics();
    assert.equal(type, "# TYPE t3_sidebar_watch_disconnects_total counter");
    assert.equal(samples.length, 7);
    assert.deepEqual(samples.filter((line) => !line.endsWith(" 0")), [
      `t3_sidebar_watch_disconnects_total{reason="${reason}"} 1`,
    ]);
  }
  return { watch, response, socket, logs, checkDisconnect };
}

for (const frame of [connected, ping]) {
  test(`transient pressure on ${frame.trim()} skips pings until drain`, (t) => {
    let blocked = true;
    const { watch, response, logs } = openWatch(t, (data) => data !== frame || !blocked);
    if (frame === ping) watch.send(ping);
    const expected = frame === ping ? [connected, ping] : [connected];
    watch.send(ping);
    assert.equal(response.listenerCount("drain"), 1);
    blocked = false;
    response.emit("drain");
    t.mock.timers.tick(200);
    watch.send(ping);
    assert.deepEqual(response.write.mock.calls.map(({ arguments: [data] }) => data), [...expected, ping]);
    assert.equal(response.listenerCount("drain"), 0);
    assert.equal(response.destroy.mock.callCount(), 0);
    assert.deepEqual(logs, []);
    watch.close();
    assert.equal(response.end.mock.callCount(), 1);
  });

  test(`synchronous write failure on ${frame.trim()} records only the code`, (t) => {
    const { watch, response, checkDisconnect } = openWatch(t, (data) => {
      if (data === frame) throw Object.assign(new Error("private details"), { code: "EPIPE" });
      return true;
    });
    if (frame === ping) watch.send(ping);
    checkDisconnect("write_error", "EPIPE");
    assert.equal(response.destroy.mock.callCount(), 1);
  });
}

test("skipped pings do not extend the drain deadline", (t) => {
  const { watch, response, checkDisconnect } = openWatch(t, (data) => data !== ping);
  watch.send(ping);
  t.mock.timers.tick(99);
  watch.send(ping);
  assert.equal(response.destroy.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(response.destroy.mock.callCount(), 1);
  checkDisconnect("backpressure_timeout");
});

for (const [reason, target, event] of [
  ["client_close", "response", "close"],
  ["socket_timeout", "socket", "timeout"],
  ["socket_error", "socket", "error"],
  ["response_error", "response", "error"],
  ["server_shutdown", "watch", "close"],
]) {
  test(`${reason} during drain removes all listeners and records one reason`, (t) => {
    const state = openWatch(t, () => false);
    if (target === "watch") state.watch.close();
    else state[target].emit(event, Object.assign(new Error("private details"), { code: "ECONNRESET" }));
    state.checkDisconnect(reason, event === "error" ? "ECONNRESET" : undefined);
    assert.equal(state.response.destroy.mock.callCount(), reason === "client_close" ? 0 : 1);
  });
}
