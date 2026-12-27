import assert from "node:assert/strict";
import test from "node:test";

import {
  AUTO_REAUTH_BACKOFF_MS,
  AUTO_REAUTH_BOOTSTRAP_TIMEOUT_MS,
  AUTO_REAUTH_MAX_ATTEMPTS,
  attemptBootstrapReauth,
  computeAutoReauthDecision,
  isRecoverableAuthBlockedError,
  recordAutoReauthEvent,
  shouldRetryDirectDpopFailure,
} from "../src/auto-reauth.mjs";

test("isRecoverableAuthBlockedError accepts recoverable server/relay auth disconnects", () => {
  const cases = [
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "server",
      failureCause: "session_expired",
      detail: "The environment session has expired.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "server",
      failureCause: "dpop_proof_rejected",
      detail: "The environment credential is invalid.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "relay",
      failureCause: "clock_skew",
      detail: "Relay rejected the DPoP proof.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "server",
      failureCause: "missing_credential",
      detail: "The environment did not receive credentials for this request.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "server",
      detail: "Session token expired (401)",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "relay",
      detail: "Relay rejected the cloud session token.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "server",
      detail: "The environment credential is invalid.",
    },
  ];
  for (const err of cases) {
    assert.equal(isRecoverableAuthBlockedError(err), true, `Expected recoverable: ${JSON.stringify(err)}`);
  }
});

test("isRecoverableAuthBlockedError rejects revoked, missing local credentials, and non-auth blocked errors", () => {
  const cases = [
    null,
    undefined,
    {},
    {
      _tag: "ConnectionTransientError",
      reason: "transport",
      detail: "disconnected",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "unsupported",
      hop: "server",
      detail: "Client not supported.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "permission",
      hop: "server",
      detail: "Forbidden.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "server",
      failureCause: "session_revoked",
      detail: "The environment session was revoked.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "device",
      detail: "Connection credential conn-1 is unavailable.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "relay",
      failureCause: "not_linked",
      detail: "Environment is not linked.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      hop: "relay",
      failureCause: "sign_in_missing",
      detail: "Sign in again to authorize the environment.",
    },
    {
      _tag: "ConnectionBlockedError",
      reason: "authentication",
      detail: "Your cloud sign-in changed. Sign in again to authorize the environment.",
    },
  ];
  for (const err of cases) {
    assert.equal(isRecoverableAuthBlockedError(err), false, `Expected non-recoverable: ${JSON.stringify(err)}`);
  }
});

test("computeAutoReauthDecision applies bounded exponential backoff (1s, 2s, 4s) and stops after max attempts", () => {
  const expiredErr = {
    _tag: "ConnectionBlockedError",
    reason: "authentication",
    hop: "server",
    failureCause: "session_expired",
    detail: "The environment session has expired.",
  };

  assert.equal(AUTO_REAUTH_MAX_ATTEMPTS, 3);
  assert.deepEqual([...AUTO_REAUTH_BACKOFF_MS], [1000, 2000, 4000]);

  const d1 = computeAutoReauthDecision(expiredErr, 0);
  assert.deepEqual(d1, {
    shouldRetry: true,
    reason: "recoverable_auth",
    delayMs: 1000,
    nextAttemptCount: 1,
  });

  const d2 = computeAutoReauthDecision(expiredErr, d1.nextAttemptCount);
  assert.deepEqual(d2, {
    shouldRetry: true,
    reason: "recoverable_auth",
    delayMs: 2000,
    nextAttemptCount: 2,
  });

  const d3 = computeAutoReauthDecision(expiredErr, d2.nextAttemptCount);
  assert.deepEqual(d3, {
    shouldRetry: true,
    reason: "recoverable_auth",
    delayMs: 4000,
    nextAttemptCount: 3,
  });

  // Attempt 4 must fall back to manual Reconnect UI (bounded)
  const d4 = computeAutoReauthDecision(expiredErr, d3.nextAttemptCount);
  assert.deepEqual(d4, {
    shouldRetry: false,
    reason: "attempts_exhausted",
    delayMs: null,
    nextAttemptCount: 3,
  });

  // After a stable reconnect resets priorAttempts to 0, backoff starts fresh at 1s
  const resetDecision = computeAutoReauthDecision(expiredErr, 0);
  assert.equal(resetDecision.shouldRetry, true);
  assert.equal(resetDecision.delayMs, 1000);
  assert.equal(resetDecision.nextAttemptCount, 1);
});

test("computeAutoReauthDecision immediately falls back for revoked sessions", () => {
  const revokedErr = {
    _tag: "ConnectionBlockedError",
    reason: "authentication",
    hop: "server",
    failureCause: "session_revoked",
    detail: "The environment session was revoked.",
  };
  const d = computeAutoReauthDecision(revokedErr, 0);
  assert.deepEqual(d, {
    shouldRetry: false,
    reason: "non_recoverable",
    delayMs: null,
    nextAttemptCount: 0,
  });
});

test("shouldRetryDirectDpopFailure distinguishes renew_token, retry_proof, and none", () => {
  assert.equal(
    shouldRetryDirectDpopFailure({
      _tag: "EnvironmentAuthInvalidError",
      reason: "invalid_credential",
      credentialFailureReason: "session_expired",
    }),
    "renew_token",
  );
  assert.equal(
    shouldRetryDirectDpopFailure({
      _tag: "EnvironmentAuthInvalidError",
      reason: "invalid_credential",
      dpopFailureReason: "time_window",
    }),
    "retry_proof",
  );
  assert.equal(
    shouldRetryDirectDpopFailure({
      _tag: "EnvironmentAuthInvalidError",
      reason: "invalid_credential",
      dpopFailureReason: "replay",
    }),
    "retry_proof",
  );
  assert.equal(
    shouldRetryDirectDpopFailure({
      _tag: "EnvironmentAuthInvalidError",
      reason: "invalid_credential",
      credentialFailureReason: "session_revoked",
    }),
    "none",
  );
  assert.equal(
    shouldRetryDirectDpopFailure({
      _tag: "ConnectionBlockedError",
      reason: "authentication",
    }),
    "none",
  );
});

test("attemptBootstrapReauth exchanges saved primary bootstrap token via /api/auth/browser-session", async () => {
  const calls = [];
  const primaryTarget = {
    _tag: "PrimaryConnectionTarget",
    environmentId: "env-hq0",
    httpBaseUrl: "https://t3-hq0.example.test",
  };
  const expiredErr = {
    _tag: "ConnectionBlockedError",
    reason: "authentication",
    hop: "server",
    failureCause: "session_expired",
  };

  const okRes = await attemptBootstrapReauth(primaryTarget, expiredErr, {
    getBootstrapToken: () => "saved-bootstrap-secret",
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return { ok: true, status: 200 };
    },
  });
  assert.deepEqual(okRes, { attempted: true, ok: true, fatal: false, status: 200 });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://t3-hq0.example.test/api/auth/browser-session");
  assert.equal(calls[0].init.method, "POST");
  assert.equal(calls[0].init.credentials, "include");
  assert.deepEqual(JSON.parse(calls[0].init.body), { credential: "saved-bootstrap-secret" });

  // 401/403 from bootstrap exchange marks fatal so supervisor falls back to manual Reconnect immediately
  const fatalRes = await attemptBootstrapReauth(primaryTarget, expiredErr, {
    getBootstrapToken: () => "revoked-bootstrap-secret",
    fetchImpl: async () => ({ ok: false, status: 401 }),
  });
  assert.deepEqual(fatalRes, { attempted: true, ok: false, fatal: true, status: 401 });

  // 503 transient failure is NOT fatal
  const transientRes = await attemptBootstrapReauth(primaryTarget, expiredErr, {
    getBootstrapToken: () => "saved-bootstrap-secret",
    fetchImpl: async () => ({ ok: false, status: 503 }),
  });
  assert.deepEqual(transientRes, { attempted: true, ok: false, fatal: false, status: 503 });

  // Missing bootstrap token is a clean no-op
  const missingRes = await attemptBootstrapReauth(primaryTarget, expiredErr, {
    getBootstrapToken: () => null,
    fetchImpl: async () => {
      throw new Error("fetch should not be called without bootstrap token");
    },
  });
  assert.deepEqual(missingRes, { attempted: false, ok: false, fatal: false });

  // Non-primary target is a clean no-op (DPoP/Bearer targets refresh in broker.prepare)
  const relayTarget = { _tag: "RelayConnectionTarget", environmentId: "env-hq0" };
  const relayRes = await attemptBootstrapReauth(relayTarget, expiredErr, {
    getBootstrapToken: () => "saved-bootstrap-secret",
    fetchImpl: async () => {
      throw new Error("fetch should not be called for relay target");
    },
  });
  assert.deepEqual(relayRes, { attempted: false, ok: false, fatal: false });
});

test("attemptBootstrapReauth passes AbortSignal, honours external abort, and enforces bounded timeout", async () => {
  assert.equal(AUTO_REAUTH_BOOTSTRAP_TIMEOUT_MS, 10_000);

  const primaryTarget = {
    _tag: "PrimaryConnectionTarget",
    environmentId: "env-hq0",
    httpBaseUrl: "https://t3-hq0.example.test",
  };
  const expiredErr = {
    _tag: "ConnectionBlockedError",
    reason: "authentication",
    hop: "server",
    failureCause: "session_expired",
  };

  // 1. Pre-aborted external signal does not call fetch
  const preAborted = new AbortController();
  preAborted.abort(new Error("already disposed"));
  const preRes = await attemptBootstrapReauth(primaryTarget, expiredErr, {
    getBootstrapToken: () => "saved-bootstrap-secret",
    signal: preAborted.signal,
    fetchImpl: async () => {
      throw new Error("fetch should not be called when signal is already aborted");
    },
  });
  assert.deepEqual(preRes, { attempted: false, ok: false, fatal: false, aborted: true, timedOut: false });

  // 2. External abort (disconnect / manual retry / scope disposal) aborts in-flight fetch immediately
  const external = new AbortController();
  let fetchSignalAborted = false;
  const inflight = attemptBootstrapReauth(primaryTarget, expiredErr, {
    getBootstrapToken: () => "saved-bootstrap-secret",
    signal: external.signal,
    timeoutMs: 5000,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        assert.ok(init.signal instanceof AbortSignal, "fetch must receive an AbortSignal");
        init.signal.addEventListener(
          "abort",
          () => {
            fetchSignalAborted = true;
            reject(new DOMException("Aborted", "AbortError"));
          },
          { once: true },
        );
      }),
  });
  external.abort(new Error("disconnect requested"));
  const abortedRes = await inflight;
  assert.equal(fetchSignalAborted, true);
  assert.deepEqual(abortedRes, { attempted: true, ok: false, fatal: false, aborted: true, timedOut: false });

  // 3. Bounded timeout aborts hung bootstrap fetch cleanly
  let timedOutSignalAborted = false;
  const timedOutRes = await attemptBootstrapReauth(primaryTarget, expiredErr, {
    getBootstrapToken: () => "saved-bootstrap-secret",
    timeoutMs: 30,
    fetchImpl: (_url, init) =>
      new Promise((_resolve, reject) => {
        assert.ok(init.signal instanceof AbortSignal, "fetch must receive an AbortSignal");
        init.signal.addEventListener(
          "abort",
          () => {
            timedOutSignalAborted = true;
            reject(new DOMException("Timed out", "AbortError"));
          },
          { once: true },
        );
      }),
  });
  assert.equal(timedOutSignalAborted, true);
  assert.deepEqual(timedOutRes, { attempted: true, ok: false, fatal: false, aborted: true, timedOut: true });
});

test("recordAutoReauthEvent stores non-secret diagnostic counters without leaking tokens", () => {
  delete globalThis.__t3AutoReauthStats;
  recordAutoReauthEvent("env-hq0", "retry_scheduled", {
    attempt: 1,
    delayMs: 1000,
    failureCause: "session_expired",
    token: "should-not-be-stored",
  });
  recordAutoReauthEvent("env-hq0", "fallback_blocked", {
    reason: "attempts_exhausted",
    attempts: 3,
    failureCause: "session_expired",
  });

  const stats = globalThis.__t3AutoReauthStats;
  assert.equal(stats.retriesScheduled, 1);
  assert.equal(stats.fallbacksBlocked, 1);
  assert.equal(stats.events.length, 2);
  assert.equal(JSON.stringify(stats).includes("should-not-be-stored"), false);
  delete globalThis.__t3AutoReauthStats;
});
