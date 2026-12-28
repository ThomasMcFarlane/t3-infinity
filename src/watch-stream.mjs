import { heartbeatMs } from "./protocol.mjs";

export function subscribeWatch(watches, request, response) {
  let drainTimer;
  function resume() {
    clearTimeout(drainTimer);
    drainTimer = undefined;
    response.off("drain", resume);
  }
  function cleanup() {
    resume();
    watches.delete(watch);
    response.off("close", cleanup);
    response.off("error", destroy);
    request.off("aborted", destroy);
  }
  function destroy() {
    cleanup();
    response.destroy();
  }
  function send(frame) {
    if (response.destroyed || response.writableEnded) return cleanup();
    if (drainTimer) return;
    // A false return means the frame was accepted. Never retry it or queue
    // more pings while blocked. Give the peer two intervals to catch up.
    if (response.writableNeedDrain || !response.write(frame)) {
      response.once("drain", resume);
      drainTimer = setTimeout(destroy, 2 * heartbeatMs);
      drainTimer.unref();
    }
  }
  const watch = {
    send,
    close() {
      if (drainTimer) return destroy();
      cleanup();
      response.end();
    },
  };
  watches.add(watch);
  response.once("close", cleanup);
  response.once("error", destroy);
  request.once("aborted", destroy);
  send(": connected\n\n");
}
