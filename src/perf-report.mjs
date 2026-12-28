import { MAX_PERF_REPORT_BYTES, projectPerfReport } from "./perf-schema.mjs";
export { MAX_PERF_REPORT_BYTES, PERF_REPORT_PATH, PERF_REPORTS_PATH } from "./perf-schema.mjs";

export const MAX_PERF_REPORTS = 20;
export const PERF_REPORT_RATE_LIMIT_MS = 5_000;
export const MAX_PERF_CLIENTS = 1024;
export const PERF_CLIENT_TTL_MS = 15 * 60_000;

export function sanitizePerfReport(value) {
  const report = projectPerfReport(value, { strict: true });
  if (Buffer.byteLength(JSON.stringify(report), "utf8") > MAX_PERF_REPORT_BYTES) {
    throw new Error("perf report exceeds size limit");
  }
  return report;
}

export class PerfReportStore {
  #reports = [];
  #lastByAddress = new Map();

  constructor({ maxReports = MAX_PERF_REPORTS, rateLimitMs = PERF_REPORT_RATE_LIMIT_MS } = {}) {
    this.maxReports = Math.min(Math.max(1, maxReports), MAX_PERF_REPORTS);
    this.rateLimitMs = Math.max(0, rateLimitMs);
  }

  reserve(address = "unknown", now = Date.now(), method = "POST") {
    for (const [key, client] of this.#lastByAddress) {
      if (now - client.lastSeen >= PERF_CLIENT_TTL_MS) this.#lastByAddress.delete(key);
    }
    const client = this.#lastByAddress.get(address);
    if (!client && this.#lastByAddress.size >= MAX_PERF_CLIENTS) return false;
    if (client?.[method] !== undefined && now - client[method] < this.rateLimitMs) return false;
    this.#lastByAddress.set(address, { ...client, lastSeen: now, [method]: now });
    return true;
  }
  store(value, now = Date.now()) {
    const stored = { receivedAt: now, report: sanitizePerfReport(value) };
    this.#reports.push(stored);
    while (this.#reports.length > this.maxReports) this.#reports.shift();
    return stored;
  }
  add(value, address, now = Date.now()) {
    if (!this.reserve(address, now)) return { accepted: false, rateLimited: true };
    return { accepted: true, stored: this.store(value, now) };
  }
  list() { return this.#reports.slice().reverse(); }
}
