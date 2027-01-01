import { heartbeatMs } from "./protocol.mjs";

export function subscribeWatch(watches, request, response, drainTimeoutMs = 2 * heartbeatMs) {
  if (!Number.isInteger(drainTimeoutMs) || drainTimeoutMs < 1 || drainTimeoutMs > 2 * heartbeatMs) {
    throw new RangeError("Watch drain timeout must be between 1 ms and two heartbeats");
  }
  let socket;
  let drainTimer;
  // A pipelined watch must not disable the preceding asset's idle timeout.
  function configureSocket(assigned) {
    socket = assigned;
    socket.once("timeout", onSocketTimeout);
    socket.once("error", onSocketError);
    request.setTimeout(0);
    response.setTimeout(0);
    socket.setTimeout(0);
    socket.setNoDelay?.(true);
    socket.setKeepAlive?.(true, heartbeatMs);
  }
  function resume() {
    clearTimeout(drainTimer);
    drainTimer = undefined;
    response.off("drain", resume);
  }
  function disconnect(reason, error) {
    if (!watches.disconnect(watch, reason, error)) return;
    const draining = !!drainTimer;
    resume();
    response.off("socket", configureSocket);
    response.off("close", onClose);
    response.off("error", onResponseError);
    request.off("aborted", onAborted);
    socket?.off("timeout", onSocketTimeout);
    socket?.off("error", onSocketError);
    if (reason === "server_shutdown" && !draining) response.end();
    else if (reason !== "client_close") response.destroy();
  }
  const onClose = () => disconnect("client_close");
  function onAborted() {
    onClose();
    response.destroy();
  }
  const onResponseError = (error) => disconnect("response_error", error);
  const onSocketTimeout = () => disconnect("socket_timeout");
  const onSocketError = (error) => disconnect("socket_error", error);

  function send(frame) {
    if (!watches.has(watch) || drainTimer) return;
    if (response.destroyed || response.writableEnded) return onClose();
    // A false return means the frame was accepted. Never retry it or queue
    // more pings while blocked. Give the peer two intervals to catch up.
    try {
      if (!response.writableNeedDrain && response.write(frame)) return;
    } catch (error) {
      return disconnect("write_error", error);
    }
    if (!watches.has(watch)) return;
    response.once("drain", resume);
    drainTimer = setTimeout(() => disconnect("backpressure_timeout"), drainTimeoutMs);
    drainTimer.unref();
  }
  const watch = {
    id: crypto.randomUUID(),
    openedAt: performance.now(),
    send,
    close: () => disconnect("server_shutdown"),
  };
  watches.open(watch);
  response.once("close", onClose);
  response.once("error", onResponseError);
  request.once("aborted", onAborted);
  if (response.socket) configureSocket(response.socket);
  else response.once("socket", configureSocket);
  send(": connected\n\n");
}
