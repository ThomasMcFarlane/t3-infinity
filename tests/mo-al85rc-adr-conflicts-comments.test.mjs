import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createMomentoApiClient,
  formatAdrConflictLabel,
  isAdrRefreshEvent,
  normalizeAdrComment,
  normalizeAdrConflictDetail,
  normalizeAdrConflicts,
  normalizeAdrDetail,
  normalizeAdrSummary,
} from "../src/momento-api-client.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, "..");

function makeJsonResponse(status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeClientWithRoutes(routes) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(String(url));
    const method = String(init.method || "GET").toUpperCase();
    const key = `${method} ${parsed.pathname}${parsed.search}`;
    calls.push({ url: String(url), path: `${parsed.pathname}${parsed.search}`, method, headers: init.headers || {}, body: init.body });
    if (parsed.pathname === "/api/v1/widget/tailscale-token") {
      return makeJsonResponse(200, { token: "tok-test", expires_in: 3600 });
    }
    const handler = routes[key] ?? routes[`${method} ${parsed.pathname}`];
    if (handler) {
      return typeof handler === "function" ? handler(parsed, init) : handler();
    }
    return makeJsonResponse(404, { error: "not found" });
  };
  const client = createMomentoApiClient({
    origin: "https://momento.example.com",
    fetchImpl,
    tokenExchangeImpl: async () => ({
      token: "tok-test",
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    }),
  });
  return { client, calls };
}

test("normalizeAdrConflictDetail handles structured and string entries", () => {
  assert.deepEqual(normalizeAdrConflictDetail("moadr-abc12345"), {
    adr_id: "moadr-abc12345",
    adr_number: null,
    title: "",
    status: null,
    project: "",
    reason: "",
  });
  assert.deepEqual(
    normalizeAdrConflictDetail({
      adr_id: "moadr-abc12345",
      adr_number: 67,
      title: "0067. Single-writer WAL coordination",
      status: "APPROVED",
      project: "DynacomSolutions/HoardDB",
      reason: "Both ADRs define competing write-lock ownership.",
    }),
    {
      adr_id: "moadr-abc12345",
      adr_number: 67,
      title: "0067. Single-writer WAL coordination",
      status: "approved",
      project: "DynacomSolutions/HoardDB",
      reason: "Both ADRs define competing write-lock ownership.",
    },
  );
  assert.equal(normalizeAdrConflictDetail(null), null);
  assert.equal(normalizeAdrConflictDetail(""), null);
  assert.equal(normalizeAdrConflictDetail({}), null);
});

test("formatAdrConflictLabel avoids duplicating ADR number prefix", () => {
  assert.equal(
    formatAdrConflictLabel({
      adr_id: "moadr-1",
      adr_number: 67,
      title: "0067. Single-writer WAL coordination",
    }),
    "0067. Single-writer WAL coordination",
  );
  assert.equal(
    formatAdrConflictLabel({
      adr_id: "moadr-2",
      adr_number: 67,
      title: "Single-writer WAL coordination",
    }),
    "ADR 0067 — Single-writer WAL coordination",
  );
  assert.equal(
    formatAdrConflictLabel({ adr_id: "moadr-3", adr_number: 12, title: "" }),
    "ADR 0012",
  );
  assert.equal(
    formatAdrConflictLabel({ adr_id: "moadr-4", adr_number: null, title: "" }),
    "moadr-4",
  );
});

test("normalizeAdrConflicts prefers conflict_details and flags cross-project targets", () => {
  const enriched = normalizeAdrConflicts({
    project: "DynacomSolutions/Momento",
    conflicts_with: [{ adr_id: "moadr-old", reason: "Legacy reason" }],
    conflict_details: [
      {
        adr_id: "moadr-cross",
        adr_number: 67,
        title: "0067. Single-writer WAL coordination",
        status: "approved",
        project: "DynacomSolutions/HoardDB",
        reason: "Both ADRs define competing write-lock ownership.",
      },
      {
        adr_id: "moadr-same",
        adr_number: 42,
        title: "Event stream ordering",
        status: "proposed",
        project: "DynacomSolutions/Momento",
        reason: "Overlapping ordering guarantee.",
      },
    ],
  });
  assert.equal(enriched.length, 2);
  assert.equal(enriched[0].adr_id, "moadr-cross");
  assert.equal(enriched[0].cross_project, true);
  assert.equal(enriched[0].label, "0067. Single-writer WAL coordination");
  assert.equal(enriched[1].adr_id, "moadr-same");
  assert.equal(enriched[1].cross_project, false);
  assert.equal(enriched[1].label, "ADR 0042 — Event stream ordering");

  const fallback = normalizeAdrConflicts({
    project: "DynacomSolutions/Momento",
    conflict_details: [],
    conflicts_with: [{ adr_id: "moadr-legacy", reason: "Competing lock policy." }],
  });
  assert.equal(fallback.length, 1);
  assert.equal(fallback[0].adr_id, "moadr-legacy");
  assert.equal(fallback[0].label, "moadr-legacy");
  assert.equal(fallback[0].reason, "Competing lock policy.");

  assert.deepEqual(normalizeAdrConflicts(null), []);
  assert.deepEqual(normalizeAdrConflicts({}), []);
});

test("normalizeAdrSummary and normalizeAdrDetail preserve conflict_details, comments, and comment_count", () => {
  const detail = normalizeAdrDetail({
    id: "moadr-123",
    project: "ThomasMcFarlane/t3-infinity",
    title: "ADR detail test",
    status: "proposed",
    revision: 2,
    body_markdown: "# Hello",
    conflict_details: [
      {
        adr_id: "moadr-67",
        adr_number: 67,
        title: "0067. Single-writer WAL coordination",
        status: "approved",
        project: "DynacomSolutions/HoardDB",
        reason: "Lock ownership mismatch.",
      },
    ],
    comments: [
      {
        id: 1,
        adr_id: "moadr-123",
        author: "Thomas",
        author_kind: "human",
        author_is_human: true,
        kind: "question",
        reply_to: null,
        body: "Why not reuse the existing lease lock?",
        created_at: "2027-01-01T12:00:00Z",
      },
    ],
  });
  assert.equal(detail.conflict_details.length, 1);
  assert.equal(detail.comments.length, 1);
  assert.equal(detail.comment_count, 1);
  assert.equal(detail.comments[0].author_is_human, true);
  assert.equal(detail.comments[0].kind, "question");

  const summary = normalizeAdrSummary({
    id: "moadr-123",
    comment_count: 5,
    conflict_details: [{ adr_id: "moadr-67", reason: "Mismatch" }],
  });
  assert.equal(summary.comment_count, 5);
  assert.equal(summary.conflict_details.length, 1);
});

test("normalizeAdrComment validates malformed inputs", () => {
  assert.equal(normalizeAdrComment(null), null);
  assert.equal(normalizeAdrComment({}), null);
  const c = normalizeAdrComment({
    id: 42,
    adr_id: "moadr-1",
    author: "Agent",
    author_is_human: false,
    kind: "reply",
    reply_to: 41,
    body: "Because leases expire on network partition.",
    created_at: "2027-01-01T12:05:00Z",
  });
  assert.equal(c.id, 42);
  assert.equal(c.reply_to, 41);
  assert.equal(c.author_kind, "agent");
});

test("listAdrComments and addAdrComment use encoded URLs and Idempotency-Key", async () => {
  const { client, calls } = makeClientWithRoutes({
    "GET /api/v1/adrs/moadr%2F123/comments?limit=25&cursor=cur-1": () => makeJsonResponse(200, {
      comments: [
        {
          id: 1,
          adr_id: "moadr/123",
          author: "Thomas",
          author_kind: "human",
          author_is_human: true,
          kind: "question",
          reply_to: null,
          body: "How is failover handled?",
          created_at: "2027-01-01T12:00:00Z",
        },
      ],
      next_cursor: "cur-2",
    }),
    "POST /api/v1/adrs/moadr%2F123/comments": () => makeJsonResponse(201, {
      comment: {
        id: 2,
        adr_id: "moadr/123",
        author: "Thomas",
        author_kind: "human",
        author_is_human: true,
        kind: "question",
        reply_to: null,
        body: "Is this backwards compatible?",
        created_at: "2027-01-01T12:10:00Z",
      },
    }),
  });

  const listRes = await client.listAdrComments("moadr/123", { limit: 25, cursor: "cur-1" });
  assert.equal(listRes.comments.length, 1);
  assert.equal(listRes.next_cursor, "cur-2");

  const addRes = await client.addAdrComment("moadr/123", {
    body: "Is this backwards compatible?",
    kind: "question",
  });
  assert.equal(addRes.comment.id, 2);
  assert.equal(addRes.comment.kind, "question");

  const postCall = calls.find((c) => c.method === "POST");
  assert.ok(postCall);
  assert.equal(postCall.path, "/api/v1/adrs/moadr%2F123/comments");
  const idempotencyKey = postCall.headers["Idempotency-Key"] ?? postCall.headers["idempotency-key"];
  assert.ok(typeof idempotencyKey === "string" && idempotencyKey.startsWith("adr-comment-moadr/123-"));
  const sentBody = JSON.parse(postCall.body);
  assert.deepEqual(sentBody, { body: "Is this backwards compatible?", kind: "question" });

  await assert.rejects(() => client.addAdrComment("moadr/123", { body: "   " }), { code: "ADR_COMMENT_REQUIRED" });
  await assert.rejects(() => client.listAdrComments(""), /ADR ID is required/);
});

test("isAdrRefreshEvent matches adr.comment_added", () => {
  assert.equal(isAdrRefreshEvent({ kind: "adr.comment_added" }), true);
  assert.equal(isAdrRefreshEvent(null, "adr.comment_added"), true);
});

test("Desktop/Web pill and Mobile AdrDetail wire conflicts, Q&A, and SSE without thick left borders", () => {
  const pillSrc = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.mjs"), "utf8");
  const pillCss = fs.readFileSync(path.join(repoRoot, "src/native-bottom-pill.css"), "utf8");
  const mobileSrc = fs.readFileSync(
    path.join(repoRoot, "mobile/overlay/apps/mobile/src/features/infinity/AdrDetail.tsx"),
    "utf8",
  );

  assert.match(pillSrc, /normalizeAdrConflicts\(adr\)/);
  assert.match(pillSrc, /evtType === "adr\.comment_added"/);
  assert.match(pillSrc, /client\.addAdrComment/);
  assert.match(pillSrc, /data-t3-pill-adr-qa/);

  assert.match(pillCss, /\.mo-adr-conflict-item/);
  assert.match(pillCss, /\.mo-adr-qa-item/);
  assert.doesNotMatch(pillCss, /border-left\s*:\s*[34]px\s+solid/);

  assert.match(mobileSrc, /normalizeAdrConflicts\(active\)/);
  assert.match(mobileSrc, /subscribeMomentoAdrRefresh\(/);
  assert.match(mobileSrc, /client\.addAdrComment/);
  assert.doesNotMatch(mobileSrc, /borderLeftWidth\s*:\s*[34]/);
});
