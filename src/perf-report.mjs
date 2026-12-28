export const PERF_REPORT_PATH = "/t3-infinity-perf-report";
export const PERF_REPORTS_PATH = "/t3-infinity-perf-reports";
export const MAX_PERF_REPORT_BYTES = 256 * 1024;
export const MAX_PERF_REPORTS = 20;
export const PERF_REPORT_RATE_LIMIT_MS = 5_000;
export const MAX_PERF_CLIENTS = 1024;
export const PERF_CLIENT_TTL_MS = 15 * 60_000;
const TOP_LEVEL_KEYS = new Set(["schemaVersion","capturedAt","trigger","durationMs","buildVersion","viewport","environment","longAnimationFrames","longTasks","profiler","raf","animations","backdropFilterCount","willChangeCount","domNodeCount","iframeCount","observers"]);
const ENTRY_KEYS = new Set(["startTime","duration","blockingDuration","styleAndLayoutStart","renderStart","sourceCharPosition","scripts"]);
const SCRIPT_KEYS = new Set(["sourceCharPosition","duration"]);
const VIEWPORT_KEYS = new Set(["cssWidth","cssHeight","physicalWidth","physicalHeight","devicePixelRatio"]);
const RAF_KEYS = new Set(["callbackCount","elapsedMs","averageFrameMs","maxFrameMs"]);
const OBSERVER_KEYS = new Set(["mutationCallbacks","resizeCallbacks"]);
const ANIMATION_KEYS = new Set(["playState","width","height"]);
const PROFILER_KEYS = new Set(["sampleInterval","samples","topSelfTime"]);
const FRAME_KEYS = new Set(["timestamp","stack"]);
const SUMMARY_KEYS = new Set(["line","selfTimeMs"]);
const ANIMATION_STATES = new Set(["idle","running","paused","finished"]);
const finite = (v, fallback=0, min=0, max=Number.MAX_SAFE_INTEGER) => typeof v === "number" && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
function rejectUnknownKeys(value, allowed, label) { if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(label+" must be an object"); for (const key of Object.keys(value)) if (!allowed.has(key)) throw new Error("unknown "+label+" field: "+key); }
function numbers(value, allowed, label, fields) { rejectUnknownKeys(value, allowed, label); return Object.fromEntries(fields.map(([k,min,max]) => [k, finite(value[k],0,min,max)])); }
function entry(value) { rejectUnknownKeys(value, ENTRY_KEYS, "performance entry"); return { startTime:finite(value.startTime,0,0,86400000), duration:finite(value.duration,0,0,60000), blockingDuration:finite(value.blockingDuration,0,0,60000), styleAndLayoutStart:finite(value.styleAndLayoutStart,0,0,86400000), renderStart:finite(value.renderStart,0,0,86400000), sourceCharPosition:finite(value.sourceCharPosition,0,0,10000000), scripts:Array.isArray(value.scripts) ? value.scripts.slice(0,32).map(s => numbers(s,SCRIPT_KEYS,"script attribution",[["sourceCharPosition",0,10000000],["duration",0,60000]])) : [] }; }
function profiler(value) { if (value == null) return null; rejectUnknownKeys(value,PROFILER_KEYS,"profiler"); return { sampleInterval:finite(value.sampleInterval,10,1,1000), samples:Array.isArray(value.samples) ? value.samples.slice(0,10000).map(s => { rejectUnknownKeys(s,FRAME_KEYS,"profiler sample"); return { timestamp:finite(s.timestamp,0,0,86400000), stack:Array.isArray(s.stack) ? s.stack.slice(0,32).map(id => finite(id,0,0,1000000)) : [] }; }) : [], topSelfTime:Array.isArray(value.topSelfTime) ? value.topSelfTime.slice(0,100).map(s => numbers(s,SUMMARY_KEYS,"profiler summary",[["line",0,10000000],["selfTimeMs",0,60000]])) : [] }; }
export function sanitizePerfReport(value) {
  rejectUnknownKeys(value,TOP_LEVEL_KEYS,"perf report"); if (value.schemaVersion !== 1) throw new Error("unsupported perf report schema"); if (!["manual","auto"].includes(value.trigger)) throw new Error("invalid perf report trigger");
  const report = { schemaVersion:1, capturedAt:finite(value.capturedAt,0,0,8640000000000000), trigger:value.trigger, durationMs:finite(value.durationMs,0,0,10000), buildVersion:typeof value.buildVersion === "string" && /^(?:[0-9]+\.[0-9]+\.[0-9]+(?:[-.][A-Za-z0-9]+)*|[a-f0-9]{64})$/.test(value.buildVersion) ? value.buildVersion : "unknown", viewport:numbers(value.viewport,VIEWPORT_KEYS,"viewport",[["cssWidth",0,16384],["cssHeight",0,16384],["physicalWidth",0,32768],["physicalHeight",0,32768],["devicePixelRatio",0.1,8]]), environment:{}, longAnimationFrames:Array.isArray(value.longAnimationFrames) ? value.longAnimationFrames.slice(0,200).map(entry) : [], longTasks:Array.isArray(value.longTasks) ? value.longTasks.slice(0,200).map(entry) : [], profiler:profiler(value.profiler), raf:numbers(value.raf,RAF_KEYS,"raf",[["callbackCount",0,100000],["elapsedMs",0,10000],["averageFrameMs",0,10000],["maxFrameMs",0,10000]]), animations:Array.isArray(value.animations) ? value.animations.slice(0,200).map(a => { rejectUnknownKeys(a,ANIMATION_KEYS,"animation"); return { playState:ANIMATION_STATES.has(a.playState) ? a.playState : "idle", width:finite(a.width,0,0,16384), height:finite(a.height,0,0,16384) }; }) : [], backdropFilterCount:finite(value.backdropFilterCount,0,0,100000), willChangeCount:finite(value.willChangeCount,0,0,100000), domNodeCount:finite(value.domNodeCount,0,0,10000000), iframeCount:finite(value.iframeCount,0,0,100000), observers:numbers(value.observers,OBSERVER_KEYS,"observers",[["mutationCallbacks",0,100000],["resizeCallbacks",0,100000]]) };
  if (Buffer.byteLength(JSON.stringify(report),"utf8") > MAX_PERF_REPORT_BYTES) throw new Error("perf report exceeds size limit"); return report;
}
export class PerfReportStore {
  #reports=[]; #lastByAddress=new Map();
  constructor({maxReports=MAX_PERF_REPORTS,rateLimitMs=PERF_REPORT_RATE_LIMIT_MS}={}) { this.maxReports=Math.min(Math.max(1,maxReports),MAX_PERF_REPORTS); this.rateLimitMs=Math.max(0,rateLimitMs); }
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
