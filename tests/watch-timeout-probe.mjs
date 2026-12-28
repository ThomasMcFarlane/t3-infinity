import assert from "node:assert/strict";
import { subscribe } from "node:diagnostics_channel";

// Loaded only in the test server. Shorten the real idle timer before routing
// so the asset stalls and the watch has to opt out before its first ping.
subscribe("http.server.request.start", ({ server, response, socket }) => {
  assert.equal(server.requestTimeout, 10_000);
  assert.equal(server.timeout, 60_000);
  assert.equal(socket.timeout, server.timeout);
  socket.setTimeout(250);
  response.once("pipe", (source) => {
    let timedOut = false;
    socket.once("timeout", () => { timedOut = true; });
    source.once("close", () => {
      assert.ok(timedOut && socket.destroyed);
      assert.equal(source.fd, null);
      console.error("Timed out and released asset descriptor");
    });
  });
});
