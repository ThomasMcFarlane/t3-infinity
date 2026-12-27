/**
 * Bounded auto-reauth and auto-reconnect policy for T3 Infinity environments.
 *
 * Recovers from transient authentication / session-expiry / DPoP-proof
 * disconnects using bounded exponential backoff (1s, 2s, 4s; max 3 attempts
 * per disconnect cycle, resetting on a stable connection or manual reset)
 * before cleanly falling back to the manual Reconnect UI.
 *
 * Security invariant: never log, return, or store raw tokens or credentials.
 */

export const AUTO_REAUTH_MAX_ATTEMPTS = 3;
export const AUTO_REAUTH_BACKOFF_MS = Object.freeze([1000, 2000, 4000]);
export const AUTO_REAUTH_BOOTSTRAP_TIMEOUT_MS = 10_000;

const NON_RECOVERABLE_CAUSES = new Set([
  "session_revoked",
  "not_linked",
  "sign_in_missing",
  "tunnel_not_enabled",
]);

const RECOVERABLE_CAUSES = new Set([
  "session_expired",
  "dpop_proof_rejected",
  "clock_skew",
  "missing_credential",
]);

const NON_RECOVERABLE_DETAIL_PATTERNS = [
  /revoked/i,
  /credential\b.*\bunavailable/i,
  /sign in again/i,
  /signed out/i,
  /not linked/i,
  /cloud sign-in changed/i,
];

const RECOVERABLE_DETAIL_PATTERNS = [
  /session\s+(?:token\s+)?(?:has\s+)?expired/i,
  /dpop/i,
  /clock/i,
  /401/,
  /unauthorized/i,
  /rejected the cloud session token/i,
  /did not receive credentials/i,
  /environment credential is invalid/i,
];

/**
 * Decide whether a ConnectionBlockedError represents a recoverable auth/session
 * disconnect that should be retried automatically with bounded backoff.
 */
export function isRecoverableAuthBlockedError(error) {
  if (!error || typeof error !== "object") {
    return false;
  }
  if (error._tag !== "ConnectionBlockedError") {
    return false;
  }
  if (error.reason !== "authentication") {
    return false;
  }
  // Device-side auth errors mean no saved credential, missing local DPoP key,
  // or local cloud sign-in mismatch — retrying cannot recover without user action.
  if (error.hop === "device") {
    return false;
  }
  const cause = typeof error.failureCause === "string" ? error.failureCause : "";
  if (cause) {
    if (NON_RECOVERABLE_CAUSES.has(cause)) {
      return false;
    }
    if (RECOVERABLE_CAUSES.has(cause)) {
      return true;
    }
  }
  const detail = typeof error.detail === "string" ? error.detail : "";
  if (detail) {
    for (const pattern of NON_RECOVERABLE_DETAIL_PATTERNS) {
      if (pattern.test(detail)) {
        return false;
      }
    }
    for (const pattern of RECOVERABLE_DETAIL_PATTERNS) {
      if (pattern.test(detail)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Compute the bounded exponential backoff decision for a ConnectionBlockedError.
 *
 * @param {object} error - ConnectionBlockedError instance
 * @param {number} priorAttempts - Number of auto-reauth attempts already used in this cycle
 * @param {object} [options]
 * @param {number} [options.maxAttempts] - Max auto-reauth attempts (default 3)
 * @param {readonly number[]} [options.backoffMs] - Backoff schedule in ms (default [1000, 2000, 4000])
 * @returns {{ shouldRetry: boolean, reason: string, delayMs: number | null, nextAttemptCount: number }}
 */
export function computeAutoReauthDecision(error, priorAttempts = 0, options = {}) {
  const attempts = Number.isFinite(priorAttempts) && priorAttempts > 0 ? Math.floor(priorAttempts) : 0;
  const maxAttempts =
    Number.isFinite(options.maxAttempts) && options.maxAttempts >= 0
      ? Math.floor(options.maxAttempts)
      : AUTO_REAUTH_MAX_ATTEMPTS;
  const schedule =
    Array.isArray(options.backoffMs) && options.backoffMs.length > 0
      ? options.backoffMs
      : AUTO_REAUTH_BACKOFF_MS;

  if (!isRecoverableAuthBlockedError(error)) {
    return {
      shouldRetry: false,
      reason: "non_recoverable",
      delayMs: null,
      nextAttemptCount: attempts,
    };
  }

  if (attempts >= maxAttempts) {
    return {
      shouldRetry: false,
      reason: "attempts_exhausted",
      delayMs: null,
      nextAttemptCount: attempts,
    };
  }

  const index = Math.min(attempts, schedule.length - 1);
  const rawDelay = schedule[index];
  const delayMs = Number.isFinite(rawDelay) && rawDelay > 0 ? Math.round(rawDelay) : 1000;

  return {
    shouldRetry: true,
    reason: "recoverable_auth",
    delayMs,
    nextAttemptCount: attempts + 1,
  };
}

/**
 * Decide how authorizeDirectDpop should retry an EnvironmentAuthInvalidError
 * before surfacing it to the supervisor.
 *
 * @param {object} failure
 * @returns {"renew_token" | "retry_proof" | "none"}
 */
export function shouldRetryDirectDpopFailure(failure) {
  if (!failure || typeof failure !== "object") {
    return "none";
  }
  if (failure._tag !== "EnvironmentAuthInvalidError") {
    return "none";
  }
  if (failure.credentialFailureReason === "session_revoked") {
    return "none";
  }
  if (failure.dpopFailureReason !== undefined && failure.dpopFailureReason !== null) {
    return "retry_proof";
  }
  if (failure.reason === "invalid_credential") {
    return "renew_token";
  }
  return "none";
}

function readDefaultPrimaryBootstrapToken() {
  try {
    const win = typeof globalThis !== "undefined" ? globalThis.window : undefined;
    const bootstraps = win?.desktopBridge?.getLocalEnvironmentBootstraps?.();
    if (!Array.isArray(bootstraps)) {
      return null;
    }
    const primary = bootstraps.find((entry) => entry && entry.id === "primary");
    if (typeof primary?.bootstrapToken === "string" && primary.bootstrapToken.length > 0) {
      return primary.bootstrapToken;
    }
  } catch {
    // Ignore bridge lookup errors and fall through cleanly.
  }
  return null;
}

/**
 * For PrimaryConnectionTarget with a saved desktop bootstrap token, re-exchange
 * the bootstrap credential via POST /api/auth/browser-session before reconnecting.
 *
 * For non-primary targets (Relay / Direct DPoP / Direct Bearer / SSH), this is a
 * fast no-op because the supervisor's next connect attempt runs broker.prepare()
 * which refreshes DPoP / WS tickets using the saved environment credentials.
 *
 * Never logs or returns secret token values.
 *
 * @param {object} target - Environment connection target
 * @param {object} error - ConnectionBlockedError that triggered auto-reauth
 * @param {object} [deps]
 * @param {() => string | null} [deps.getBootstrapToken]
 * @param {typeof fetch} [deps.fetchImpl]
 * @param {AbortSignal} [deps.signal]
 * @param {number} [deps.timeoutMs]
 * @returns {Promise<{ attempted: boolean, ok: boolean, fatal: boolean, status?: number, aborted?: boolean, timedOut?: boolean }>}
 */
export async function attemptBootstrapReauth(target, error, deps = {}) {
  if (!target || typeof target !== "object") {
    return { attempted: false, ok: false, fatal: false };
  }
  if (target._tag !== "PrimaryConnectionTarget" || typeof target.httpBaseUrl !== "string" || !target.httpBaseUrl) {
    return { attempted: false, ok: false, fatal: false };
  }
  if (!isRecoverableAuthBlockedError(error)) {
    return { attempted: false, ok: false, fatal: false };
  }

  const externalSignal = deps.signal;
  if (externalSignal?.aborted) {
    return { attempted: false, ok: false, fatal: false, aborted: true, timedOut: false };
  }

  const getToken =
    typeof deps.getBootstrapToken === "function"
      ? deps.getBootstrapToken
      : readDefaultPrimaryBootstrapToken;
  const token = getToken();
  if (typeof token !== "string" || token.length === 0) {
    return { attempted: false, ok: false, fatal: false };
  }

  const fetchImpl =
    typeof deps.fetchImpl === "function"
      ? deps.fetchImpl
      : typeof globalThis !== "undefined" && typeof globalThis.fetch === "function"
        ? globalThis.fetch.bind(globalThis)
        : null;
  if (!fetchImpl) {
    return { attempted: false, ok: false, fatal: false };
  }

  let endpoint;
  try {
    endpoint = new URL("/api/auth/browser-session", target.httpBaseUrl).toString();
  } catch {
    return { attempted: false, ok: false, fatal: false };
  }

  const timeoutMs =
    Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
      ? Math.round(deps.timeoutMs)
      : AUTO_REAUTH_BOOTSTRAP_TIMEOUT_MS;

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  let timedOut = false;
  let timer = null;
  const onExternalAbort = () => {
    if (controller && !controller.signal.aborted) {
      controller.abort(externalSignal?.reason);
    }
  };

  if (externalSignal && typeof externalSignal.addEventListener === "function") {
    externalSignal.addEventListener("abort", onExternalAbort, { once: true });
    if (externalSignal.aborted) {
      onExternalAbort();
      if (typeof externalSignal.removeEventListener === "function") {
        externalSignal.removeEventListener("abort", onExternalAbort);
      }
      return { attempted: false, ok: false, fatal: false, aborted: true, timedOut: false };
    }
  }

  if (controller && timeoutMs > 0) {
    timer = setTimeout(() => {
      timedOut = true;
      if (!controller.signal.aborted) {
        controller.abort(new Error(`Bootstrap reauth timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);
  }

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ credential: token }),
      ...(controller ? { signal: controller.signal } : {}),
    });
    if (response && response.ok) {
      return { attempted: true, ok: true, fatal: false, status: response.status };
    }
    const status = typeof response?.status === "number" ? response.status : 0;
    if (status === 401 || status === 403) {
      return { attempted: true, ok: false, fatal: true, status };
    }
    return { attempted: true, ok: false, fatal: false, status };
  } catch {
    if (controller?.signal.aborted || externalSignal?.aborted) {
      return { attempted: true, ok: false, fatal: false, aborted: true, timedOut };
    }
    return { attempted: true, ok: false, fatal: false };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
    if (externalSignal && typeof externalSignal.removeEventListener === "function") {
      externalSignal.removeEventListener("abort", onExternalAbort);
    }
  }
}

const MAX_RECENT_EVENTS = 50;

/**
 * Record non-secret diagnostic telemetry for runtime verification and debugging.
 * Never stores tokens, headers, or credential strings.
 */
export function recordAutoReauthEvent(environmentId, eventType, details = {}) {
  try {
    if (typeof globalThis === "undefined") {
      return;
    }
    if (!globalThis.__t3AutoReauthStats || typeof globalThis.__t3AutoReauthStats !== "object") {
      globalThis.__t3AutoReauthStats = {
        retriesScheduled: 0,
        fallbacksBlocked: 0,
        events: [],
      };
    }
    const stats = globalThis.__t3AutoReauthStats;
    if (eventType === "retry_scheduled") {
      stats.retriesScheduled = (stats.retriesScheduled || 0) + 1;
    } else if (eventType === "fallback_blocked") {
      stats.fallbacksBlocked = (stats.fallbacksBlocked || 0) + 1;
    }
    const safeEvent = {
      at: Date.now(),
      environmentId: typeof environmentId === "string" ? environmentId : "",
      type: typeof eventType === "string" ? eventType : "",
      attempt: typeof details.attempt === "number" ? details.attempt : undefined,
      attempts: typeof details.attempts === "number" ? details.attempts : undefined,
      delayMs: typeof details.delayMs === "number" ? details.delayMs : undefined,
      reason: typeof details.reason === "string" ? details.reason : undefined,
      failureCause: typeof details.failureCause === "string" ? details.failureCause : null,
    };
    if (!Array.isArray(stats.events)) {
      stats.events = [];
    }
    stats.events.push(safeEvent);
    if (stats.events.length > MAX_RECENT_EVENTS) {
      stats.events.splice(0, stats.events.length - MAX_RECENT_EVENTS);
    }
  } catch {
    // Diagnostics must never break connection recovery.
  }
}
