import assert from "node:assert/strict";
import { tracingChannel } from "node:diagnostics_channel";
import { once } from "node:events";

// Observe the real server's startup binds without closing or rebinding sockets.
const listeners = [];
tracingChannel("net.server.listen").asyncStart.subscribe(({ server }) => {
  listeners.push(once(server, "listening").then(() => server.address().port));
});
await import("../src/server.mjs");
const ports = await Promise.all(listeners);
assert.equal(ports.length, 2, "only Desktop and metrics should listen");

// Identify metrics by its response, independent of bind order.
const res = await fetch(`http://127.0.0.1:${ports[0]}/healthz`);
await res.text();
const [metricsPort, frontendPort] = res.ok ? ports : ports.reverse();
process.send({ frontendPort, metricsPort });
