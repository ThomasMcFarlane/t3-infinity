// Shared by the transcript (immutable snapshots) and the live composer widget.
export const states = ["failed", "pending", "passed", "skipped", "neutral"];

// One budget for a wire event, a transcript card and the entire retained
// dashboard. Per-list limits alone multiply across rows, checks, jobs and steps.
export const ciLimits = Object.freeze({
  bytes: 2 * 1024 * 1024, values: 32768, depth: 16, fields: 64, key: 128,
  rows: 128, items: 256, diagnostics: 64, text: 1024, longText: 4096,
});
const longFields = new Set(["url", "message", "error", "errors", "log", "logs", "warning"]);
const utf8 = new TextEncoder();
// JSON escapes can expand a code unit to six ASCII bytes, plus the quotes.
const stringBuffer = new Uint8Array(6 * ciLimits.longText + 2);
const stringBytes = value => utf8.encodeInto(JSON.stringify(value), stringBuffer).written;

// Inspect data descriptors before the transcript makes its immutable copy.
// Include extension fields in the budget without invoking getters or toJSON.
function withinCiLimits(data) {
  let bytes = ciLimits.bytes;
  let values = ciLimits.values;
  function visit(value, field, depth) {
    if (--values < 0 || depth > ciLimits.depth) return false;
    if (typeof value === "string") {
      const max = longFields.has(field) ? ciLimits.longText : ciLimits.text;
      if (value.length > max) return false;
      bytes -= stringBytes(value);
      return bytes >= 0;
    }
    if (value == null || typeof value === "boolean" || Number.isFinite(value)) {
      bytes -= String(value).length;
      return bytes >= 0;
    }
    const array = Array.isArray(value);
    const prototype = array ? Array.prototype : Object.prototype;
    if (typeof value !== "object" || Object.getPrototypeOf(value) !== prototype) return false;
    if (array) {
      const max = field === "rows" ? ciLimits.rows
        : field === "logs" || field === "errors" ? ciLimits.diagnostics : ciLimits.items;
      if (value.length > max) return false;
    }
    const keys = Reflect.ownKeys(value);
    if (array ? keys.length !== value.length + 1 : keys.length > ciLimits.fields) return false;
    bytes -= 2 + Math.max(0, (array ? value.length : keys.length) - 1); // brackets and commas
    let index = 0;
    for (const key of keys) {
      if (array && key === "length") continue;
      if (typeof key !== "string" || key.length > ciLimits.key) return false;
      if (array && key !== String(index++)) return false;
      if (!array) bytes -= stringBytes(key) + 1;
      const prop = Object.getOwnPropertyDescriptor(value, key);
      if (bytes < 0 || !prop?.enumerable || !Object.hasOwn(prop, "value")
        || !visit(prop.value, array ? field : key, depth + 1)) return false;
    }
    return bytes >= 0;
  }
  return visit(data, "", 0);
}

const text = value => typeof value === "string" && value.trim().length > 0;
const count = value => Number.isSafeInteger(value) && value >= 0;
const timestamp = value => text(value) && Number.isFinite(Date.parse(value));
const list = (items, valid) => Array.isArray(items) && items.every(valid);
const strings = (data, ...keys) => keys.every(key => data?.[key] == null || typeof data[key] === "string");
const health = source => ["live", "stale", "error"].includes(source?.state) && strings(source, "fetchedAt");
const scope = value => ["local", "thread"].includes(value?.kind) && strings(value, "label");
const item = value => text(value?.name) && states.includes(value.state)
  && strings(value, "id", "conclusion", "startedAt", "completedAt", "endedAt");
const job = value => item(value) && (value.steps === undefined || list(value.steps, item));
const check = value => item(value) && (value.jobs === undefined || list(value.jobs, job));
const phases = ["active", "stale", "unknown", "finished"];

function validRow(row) {
  const { target, github, wait } = row ?? {};
  const checks = github?.checks;
  return text(row?.rowKey) && text(target?.repo ?? row.repo)
    && ["pr", "branch", "run", "commit"].includes(target?.kind) && text(target.ref)
    && (target.watchNames === undefined || list(target.watchNames, text))
    && ["failing", "pending", "passing", "none", "unverified"].includes(checks?.state)
    && states.every(key => count(checks.counts?.[key])) && list(checks.items, check)
    && strings(row, "updatedAt") && strings(checks, "verifiedSha")
    && strings(github.pr, "title", "headRef", "headSha") && strings(github.pr?.merged, "sha", "by", "at")
    && (github.pr?.reviews === undefined || list(github.pr.reviews, review =>
      text(review?.state) && strings(review, "author", "submittedAt")))
    && (phases.includes(wait?.phase) || wait?.phase === "idle") && count(wait.activeCount)
    && list(wait.items, w => phases.includes(w?.phase) && timestamp(w.startedAt)
      && strings(w, "id", "since", "endedAt", "heartbeatAt", "deadlineAt", "matchedKind", "outcome")
      && (w.kinds === undefined || w.kinds === "any" || list(w.kinds, text)))
    && (row.source === undefined || health(row.source));
}

function validSnapshot(data) {
  return scope(data.scope) && health(data.source) && timestamp(data.observedAt)
    && list(data.rows, validRow) && new Set(data.rows.map(row => row.rowKey)).size === data.rows.length;
}

export function isCiWatchCard(card) {
  // Phase 1 emits schema; some hosts expose type plus an explicit schemaVersion.
  return withinCiLimits(card) && card?.kind === "ci_watch" && (card.schema ?? card.type) === "t3.card.v1"
    && (card.type === undefined || card.type === "t3.card.v1")
    && (card.schemaVersion === 1 || (card.schema === "t3.card.v1" && card.schemaVersion === undefined))
    && validSnapshot(card);
}

export function githubLink(raw) {
  if (typeof raw !== "string" || raw.length > ciLimits.longText || !raw.startsWith("https://github.com/")) return null;
  try {
    const url = new URL(raw);
    return url.origin === "https://github.com" && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export function checksFor({ github: { checks, pr } }) {
  const mismatch = text(pr?.headSha) && checks.state !== "none"
    && (!text(checks.verifiedSha) || pr.headSha.toLowerCase() !== checks.verifiedSha.toLowerCase());
  if (!mismatch && checks.state !== "unverified") return checks;
  return { state: "unverified", counts: {}, items: [] };
}

export function targetName({ target, repo }) {
  const ref = target.kind === "commit" ? target.ref.slice(0, 7) : target.ref;
  return (target.repo ?? repo) + (target.kind === "pr" ? " #" : " " + target.kind + " ") + ref;
}

export function summary(rows) {
  const counts = Object.fromEntries(states.map(key => [key, 0]));
  const totals = { failing: 0, pending: 0, passing: 0, unverified: 0, none: 0 };
  let waits = 0;
  for (const row of rows) {
    const checks = checksFor(row);
    totals[checks.state]++;
    for (const key of states) counts[key] += checks.counts[key] ?? 0;
    waits += row.wait.activeCount;
  }
  const noun = rows.every(row => row.target.kind === "pr") ? "PR" : "target";
  const label = rows.length ? rows.length + " " + noun + (rows.length === 1 ? "" : "s") : "No watches";
  const state = ["failing", "pending", "unverified", "passing"].find(key => totals[key]) ?? "none";
  return { counts, totals, waits, label, state };
}

export function rowPriority(row) {
  const { state } = checksFor(row);
  if (row.wait.phase === "active") return state === "failing" ? 0 : 1;
  if (["stale", "unknown"].includes(row.wait.phase)) return 2;
  return state === "failing" ? 3 : state === "pending" ? 4 : 5;
}

// A new EventSource always starts with a full snapshot. Refuse to combine
// deltas from different connections, scopes or generations.
export function applyDashboardEvent(previous, kind, data) {
  if (!withinCiLimits(data) || data?.schemaVersion !== 1 || !text(data.generation) || !count(data.sequence)
    || !timestamp(data.observedAt) || (data.type !== undefined && data.type !== kind)
    || (data.kind !== undefined && data.kind !== kind)) return null;
  if (kind === "snapshot") {
    if (previous?.generation === data.generation && previous.sequence >= data.sequence) return null;
    return validSnapshot(data) ? data : null;
  }
  if (!previous || previous.generation !== data.generation || previous.sequence + 1 !== data.sequence
    || (data.scope !== undefined && (data.scope?.kind !== previous.scope.kind || data.scope?.label !== previous.scope.label))
    || (data.source !== undefined && !health(data.source))) return null;
  if (kind === "remove" && data.row !== undefined) return null;
  const key = data.rowKey ?? data.row?.rowKey;
  const rows = new Map(previous.rows.map(row => [row.rowKey, row]));
  if (kind === "upsert" && validRow(data.row) && data.row.rowKey === key) rows.set(key, data.row);
  else if (kind === "remove" && text(data.rowKey)) rows.delete(data.rowKey);
  else return null;
  const next = { ...previous, rows: [...rows.values()], sequence: data.sequence,
    observedAt: data.observedAt, source: data.source ?? previous.source };
  return withinCiLimits(next) ? next : null;
}

export function eventsUrl(value, base = globalThis.location?.href) {
  if (typeof value !== "string" || value.length > ciLimits.longText || !text(value) || value.includes("\\")
    || !(value.startsWith("https://") || value.startsWith("http://")
    || (value.startsWith("/") && !value.startsWith("//")))) return null;
  try {
    const url = new URL(value, base);
    if (url.username || url.password || url.hash || url.search) return null;
    if (url.protocol === "https:" || (url.protocol === "http:" && url.origin === new URL(base).origin)) return url.href;
  } catch { /* Invalid or unsupported configuration disables the widget. */ }
  return null;
}

export function connectDashboard(url, notify, win = globalThis.window) {
  const endpoint = eventsUrl(url, win?.location?.href);
  if (!endpoint || !win?.EventSource) return () => {};
  let channel, timer, last;
  // Close EventSource before retrying to avoid a second, native retry loop.
  const initialDelay = 1000;
  let delay = initialDelay;
  function retry() {
    channel?.close();
    channel = null;
    notify("Offline", last);
    timer = win.setTimeout(open, delay);
    delay = Math.min(delay * 2, 30_000);
  }
  function open() {
    let stream;
    try {
      stream = new win.EventSource(endpoint);
    } catch {
      retry();
      return;
    }
    channel = stream;
    let hasSnapshot = false;
    stream.onerror = () => { if (channel === stream) retry(); };
    stream.onopen = () => { if (channel === stream && last) notify("Refreshing", last); };
    for (const kind of ["snapshot", "upsert", "remove"]) {
      stream.addEventListener(kind, event => {
        if (channel !== stream) return;
        let next;
        try {
          // Reject huge strings before allocating an encoded copy. Three bytes
          // per UTF-16 unit is the worst case for smaller strings.
          const raw = event.data;
          // Keep the last accepted sequence across connections, but never
          // apply a delta until this stream supplies its own snapshot.
          if ((hasSnapshot || kind === "snapshot") && typeof raw === "string" && raw.length <= ciLimits.bytes
            && (raw.length * 3 <= ciLimits.bytes || utf8.encode(raw).length <= ciLimits.bytes)) {
            next = applyDashboardEvent(last, kind, JSON.parse(raw));
          }
        } catch { /* Never show the raw event or error. */ }
        if (!next || (event.lastEventId && event.lastEventId !== next.generation + ":" + next.sequence)) {
          retry();
          return;
        }
        hasSnapshot = true;
        last = next;
        delay = initialDelay;
        notify("Live", last);
      });
    }
  }
  open();
  return () => {
    win.clearTimeout(timer);
    channel?.close();
    channel = null;
  };
}
