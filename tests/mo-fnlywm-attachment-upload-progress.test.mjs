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
