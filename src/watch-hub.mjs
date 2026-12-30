const reasons = [
  "client_close", "backpressure_timeout", "socket_timeout", "socket_error",
  "response_error", "write_error", "server_shutdown",
];

export class WatchHub extends Set {
  #disconnects = new Map(reasons.map((reason) => [reason, 0]));

  open(watch) {
    this.add(watch);
    console.log(JSON.stringify({
      event: "sse_watch_open",
      ts: new Date().toISOString(),
      watchId: watch.id,
      activeWatches: this.size,
    }));
  }

  disconnect(watch, reason, error) {
    if (!this.delete(watch)) return false;
    this.#disconnects.set(reason, this.#disconnects.get(reason) + 1);
    console.log(JSON.stringify({
      event: "sse_watch_disconnect",
      ts: new Date().toISOString(),
      watchId: watch.id,
      reason,
      durationMs: Math.round(performance.now() - watch.openedAt),
      activeWatches: this.size,
      errorCode: typeof error?.code === "string" && /^E[A-Z0-9_]+$/.test(error.code) ? error.code : undefined,
    }));
    return true;
  }

  disconnectMetrics() {
    return [
      "# TYPE t3_sidebar_watch_disconnects_total counter",
      ...reasons.map((reason) =>
        `t3_sidebar_watch_disconnects_total{reason="${reason}"} ${this.#disconnects.get(reason)}`),
    ];
  }
}
