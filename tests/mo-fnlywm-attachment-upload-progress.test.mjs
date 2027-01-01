import test from "node:test";
import assert from "node:assert/strict";
import { createMomentoApiClient } from "../src/momento-api-client.mjs";

const ORIGIN = "https://momento.example";

function createClientWithToken(fetchImpl, token = "tok-initial") {
  let tokenCall = 0;
  return {
    getTokenCalls: () => tokenCall,
    client: createMomentoApiClient({
      origin: ORIGIN,
      fetchImpl: async (url, init) => {
        if (String(url).includes("/api/v1/auth/tailscale-widget-token")) {
          tokenCall += 1;
          const issued = tokenCall > 1 ? "tok-refreshed" : token;
          return new Response(
            JSON.stringify({ token: issued, expires_at: Date.now() + 3600_000 }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          );
        }
        return fetchImpl(url, init);
      },
    }),
  };
}

test("mo-fnlywm: uploadQuestionAttachment reports 0%->100% progress via XMLHttpRequest with auth headers", async () => {
  const prevXhr = globalThis.XMLHttpRequest;
  const requests = [];

  class MockXHR {
    constructor() {
      this.headers = {};
      this.upload = {};
      this.status = 0;
      this.responseText = "";
      requests.push(this);
    }
    open(method, url, asyncFlag) {
      this.method = method;
      this.url = url;
      this.asyncFlag = asyncFlag;
    }
    setRequestHeader(key, value) {
      this.headers[key] = value;
    }
    send(body) {
      this.body = body;
      this.upload.onprogress?.({ lengthComputable: true, loaded: 0, total: 1000 });
      this.upload.onprogress?.({ lengthComputable: true, loaded: 450, total: 1000 });
      this.upload.onprogress?.({ lengthComputable: true, loaded: 1000, total: 1000 });
      this.status = 201;
      this.responseText = JSON.stringify({
        id: "att-123",
        filename: "photo.png",
        content_type: "image/png",
        size_bytes: 1000,
      });
      this.onload?.();
    }
    abort() {
      this.onabort?.();
    }
  }

  globalThis.XMLHttpRequest = MockXHR;
  try {
    const progressEvents = [];
    const { client } = createClientWithToken(async () => {
      throw new Error("fetch should not be called when XHR + onProgress are available");
    });
    const blob = new Blob([new Uint8Array(1000)], { type: "image/png" });
    const uploaded = await client.uploadQuestionAttachment(
      "q-42",
      blob,
      "photo.png",
      undefined,
      { onProgress: (evt) => progressEvents.push(evt) },
    );

    assert.equal(uploaded.id, "att-123");
    assert.equal(requests.length, 1);
    assert.equal(requests[0].method, "POST");
    assert.equal(requests[0].url, `${ORIGIN}/api/v1/questions/q-42/attachments`);
    assert.equal(requests[0].headers.Accept, "application/json");
    assert.equal(requests[0].headers.Authorization, "Bearer tok-initial");
    assert.equal(requests[0].headers["X-Momento-Client"], "t3-infinity-pill");
    assert.deepEqual(
      progressEvents.map((e) => e.percent),
      [0, 45, 100, 100],
    );
  } finally {
    globalThis.XMLHttpRequest = prevXhr;
  }
});

test("mo-fnlywm: uploadQuestionAttachment retries once with refreshed token on 401 when using XHR", async () => {
  const prevXhr = globalThis.XMLHttpRequest;
  const authHeaders = [];

  class MockXHR {
    constructor() {
      this.headers = {};
      this.upload = {};
    }
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    setRequestHeader(key, value) {
      this.headers[key] = value;
    }
    send() {
      authHeaders.push(this.headers.Authorization);
      if (authHeaders.length === 1) {
        this.status = 401;
        this.responseText = JSON.stringify({ error: "expired" });
      } else {
        this.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 });
        this.status = 200;
        this.responseText = JSON.stringify({ id: "att-retry", filename: "doc.pdf", size_bytes: 100 });
      }
      this.onload?.();
    }
    abort() {
      this.onabort?.();
    }
  }

  globalThis.XMLHttpRequest = MockXHR;
  try {
    const percents = [];
    const { client } = createClientWithToken(async () => {
      throw new Error("fetch should not be called");
    }, "tok-expired");
    const uploaded = await client.uploadQuestionAttachment(
      "q-99",
      new Blob(["hello"], { type: "application/pdf" }),
      "doc.pdf",
      undefined,
      (evt) => percents.push(evt.percent),
    );
    assert.equal(uploaded.id, "att-retry");
    assert.deepEqual(authHeaders, ["Bearer tok-expired", "Bearer tok-refreshed"]);
    assert.deepEqual(percents, [50, 100]);
  } finally {
    globalThis.XMLHttpRequest = prevXhr;
  }
});

test("mo-fnlywm: uploadQuestionAttachment falls back cleanly to fetchImpl when XMLHttpRequest is unavailable", async () => {
  const prevXhr = globalThis.XMLHttpRequest;
  delete globalThis.XMLHttpRequest;
  try {
    let fetchCalls = 0;
    const percents = [];
    const { client } = createClientWithToken(async (url, init) => {
      fetchCalls += 1;
      assert.equal(url, `${ORIGIN}/api/v1/questions/q-7/attachments`);
      assert.equal(init.method, "POST");
      assert.equal(init.headers.Authorization, "Bearer tok-initial");
      return new Response(
        JSON.stringify({ id: "att-fetch", filename: "notes.txt", content_type: "text/plain", size_bytes: 5 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const uploaded = await client.uploadQuestionAttachment(
      "q-7",
      new Blob(["hello"], { type: "text/plain" }),
      "notes.txt",
      undefined,
      { onProgress: (evt) => percents.push(evt.percent) },
    );
    assert.equal(fetchCalls, 1);
    assert.equal(uploaded.id, "att-fetch");
    assert.deepEqual(percents, [100]);
  } finally {
    globalThis.XMLHttpRequest = prevXhr;
  }
});

test("mo-fnlywm: uploadQuestionAttachment surfaces server error status and message via XHR", async () => {
  const prevXhr = globalThis.XMLHttpRequest;
  class MockXHR {
    constructor() {
      this.upload = {};
    }
    open() {}
    setRequestHeader() {}
    send() {
      this.status = 413;
      this.responseText = JSON.stringify({ error: { message: "File too large." } });
      this.onload?.();
    }
  }
  globalThis.XMLHttpRequest = MockXHR;
  try {
    const { client } = createClientWithToken(async () => {
      throw new Error("fetch should not be called");
    });
    await assert.rejects(
      () => client.uploadQuestionAttachment(
        "q-1",
        new Blob(["x"], { type: "text/plain" }),
        "big.txt",
        undefined,
        { onProgress: () => {} },
      ),
      (err) => err instanceof Error && err.status === 413 && err.message === "File too large.",
    );
  } finally {
    globalThis.XMLHttpRequest = prevXhr;
  }
});

test("mo-fnlywm: uploadQuestionAttachment preserves RN FormData part own enumerable properties under shallow spread", async () => {
  const prevXhr = globalThis.XMLHttpRequest;
  const prevFormData = globalThis.FormData;
  const capturedParts = [];

  class RNFormData {
    constructor() {
      this._parts = [];
    }
    append(key, value) {
      this._parts.push([key, value]);
    }
    getParts() {
      return this._parts.map(([fieldName, val]) => {
        if (typeof val === "object" && val !== null) {
          // Simulates React Native's FormData.getParts() shallow object spread.
          return { ...val, fieldName };
        }
        return { string: String(val), fieldName };
      });
    }
  }

  class MockXHR {
    constructor() {
      this.headers = {};
      this.upload = {};
    }
    open() {}
    setRequestHeader(key, value) {
      this.headers[key] = value;
    }
    send(body) {
      capturedParts.push(...body.getParts());
      this.status = 201;
      this.responseText = JSON.stringify({
        id: "att-rn",
        filename: "clip.png",
        content_type: "image/png",
        size_bytes: 512,
      });
      this.onload?.();
    }
    abort() {
      this.onabort?.();
    }
  }

  globalThis.FormData = RNFormData;
  globalThis.XMLHttpRequest = MockXHR;
  try {
    // Mimics an Expo File-like object with prototype/getter properties.
    class ProtoFile {
      get name() {
        return "proto-name.png";
      }
    }
    Object.defineProperty(ProtoFile.prototype, "uri", { value: "file:///cache/clip.png", enumerable: false });
    Object.defineProperty(ProtoFile.prototype, "type", { value: "image/png", enumerable: false });
    const fileLike = new ProtoFile();

    const { client } = createClientWithToken(async () => {
      throw new Error("fetch should not be called");
    });
    const uploaded = await client.uploadQuestionAttachment(
      "q-rn",
      fileLike,
      "clip.png",
      undefined,
      { onProgress: () => {} },
    );

    assert.equal(uploaded.id, "att-rn");
    assert.equal(capturedParts.length, 1);
    assert.equal(capturedParts[0].fieldName, "file");
    assert.equal(capturedParts[0].uri, "file:///cache/clip.png");
    assert.equal(capturedParts[0].name, "clip.png");
    assert.equal(capturedParts[0].type, "image/png");
    assert.ok(Object.prototype.hasOwnProperty.call(capturedParts[0], "uri"));
    assert.ok(Object.prototype.hasOwnProperty.call(capturedParts[0], "name"));
    assert.ok(Object.prototype.hasOwnProperty.call(capturedParts[0], "type"));
  } finally {
    globalThis.FormData = prevFormData;
    globalThis.XMLHttpRequest = prevXhr;
  }
});

test("mo-fnlywm: uploadQuestionAttachment sets XHR timeout and rejects cleanly on ontimeout", async () => {
  const prevXhr = globalThis.XMLHttpRequest;
  const seenTimeouts = [];

  class MockXHR {
    constructor() {
      this.headers = {};
      this.upload = {};
      this.timeout = 0;
    }
    open() {}
    setRequestHeader(key, value) {
      this.headers[key] = value;
    }
    send() {
      seenTimeouts.push(this.timeout);
      this.ontimeout?.();
    }
    abort() {
      this.onabort?.();
    }
  }

  globalThis.XMLHttpRequest = MockXHR;
  try {
    const { client } = createClientWithToken(async () => {
      throw new Error("fetch should not be called");
    });
    await assert.rejects(
      () => client.uploadQuestionAttachment(
        "q-timeout",
        new Blob(["x"], { type: "text/plain" }),
        "slow.txt",
        undefined,
        { onProgress: () => {}, timeoutMs: 45_000 },
      ),
      (err) => err instanceof Error && err.name === "TimeoutError" && err.code === "ETIMEDOUT" && /45s/.test(err.message),
    );
    assert.deepEqual(seenTimeouts, [45_000]);

    await assert.rejects(
      () => client.uploadQuestionAttachment(
        "q-timeout-default",
        new Blob(["x"], { type: "text/plain" }),
        "slow-default.txt",
        undefined,
        { onProgress: () => {} },
      ),
      (err) => err instanceof Error && err.name === "TimeoutError" && /120s/.test(err.message),
    );
    assert.deepEqual(seenTimeouts, [45_000, 120_000]);

    // Large RN file (100 MiB) scales the XHR deadline past the 120s floor to match Momento's server deadline.
    const hundredMiB = 100 * 1024 * 1024;
    const expectedLargeTimeoutMs = 90_000 + Math.ceil((hundredMiB / (128 * 1024)) * 1000);
    await assert.rejects(
      () => client.uploadQuestionAttachment(
        "q-timeout-large",
        { uri: "file:///cache/recording.mp4", name: "recording.mp4", type: "video/mp4", size: hundredMiB },
        "recording.mp4",
        undefined,
        { onProgress: () => {} },
      ),
      (err) => err instanceof Error && err.name === "TimeoutError" && err.code === "ETIMEDOUT",
    );
    assert.equal(seenTimeouts[2], expectedLargeTimeoutMs);
    assert.ok(expectedLargeTimeoutMs > 800_000, "100 MiB upload timeout should exceed 800s");
  } finally {
    globalThis.XMLHttpRequest = prevXhr;
  }
});
