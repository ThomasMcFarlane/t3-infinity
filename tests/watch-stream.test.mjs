import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import { Writable } from "node:stream";
import test from "node:test";
import { heartbeatMs } from "../src/protocol.mjs";
import { subscribeWatch } from "../src/watch-stream.mjs";

function blockedWatch(t, alreadyBlocked = false) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const request = new EventEmitter();
  const watches = new Set();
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

test("mo-wf36ih: a disconnect cancels the pending drain deadline", (t) => {
  const { response, watches } = blockedWatch(t);
  response.emit("close");
  assert.equal(watches.size, 0);
  assert.equal(response.listenerCount("drain"), 0);
  t.mock.timers.tick(3 * heartbeatMs);
  assert.equal(response.destroyed, false);
  response.destroy();
});
