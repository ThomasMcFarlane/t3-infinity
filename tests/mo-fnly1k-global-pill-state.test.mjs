import assert from "node:assert/strict";
import test from "node:test";
import {
  createGlobalPillStateStore,
  getGlobalPillStateStore,
  makeGlobalPillStoreKey,
  resetGlobalPillStateStore,
} from "../src/native-bottom-pill.mjs";

test("makeGlobalPillStoreKey isolates inbox, thread, and project keys and avoids collisions", () => {
  assert.equal(makeGlobalPillStoreKey({ scope: "inbox" }), "inbox");
  assert.equal(makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-1" }), "thread:hq0:t-1");
  assert.equal(
    makeGlobalPillStoreKey({ scope: "thread", environmentId: "hq1", threadId: "t-2" }),
    "thread:hq1:t-2",
  );
  assert.equal(makeGlobalPillStoreKey({ scope: "thread", threadId: "inbox" }), "thread:inbox");
  assert.equal(makeGlobalPillStoreKey({ scope: "project", projectKey: "Acme/Repo" }), "project:acme/repo");
  assert.equal(makeGlobalPillStoreKey({ scope: "thread", threadId: "__proto__" }), "thread:__proto__");
  assert.equal(makeGlobalPillStoreKey({ scope: "thread", threadId: "constructor" }), "thread:constructor");
  assert.equal(makeGlobalPillStoreKey({ scope: "thread", threadId: "toString" }), "thread:toString");
});

test("createGlobalPillStateStore serves cached thread and inbox entries synchronously without bleed", () => {
  const store = createGlobalPillStateStore({ staleMs: 10_000 });
  const keyA = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-a" });
  const keyB = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-b" });

  store.setQuestions(
    keyA,
    [
      { id: "q-a1", status: "open", thread_key: "hq0:t-a", prompts: [{ id: "p1", prompt: "Pick?" }] },
      { id: "q-a2", status: "open", thread_key: "hq0:t-a", approval: { action: "deploy" } },
    ],
    { nowMs: 1000, meta: { scope: "thread", chatKey: "hq0:t-a", threadId: "t-a", environmentId: "hq0" } },
  );
  store.setFeed(
    keyA,
    {
      loaded: true,
      activeTasks: [{ id: "task-run-1", status: "in_progress" }],
      waitingTasks: [{ id: "task-rft-1", status: "ready_for_test" }],
    },
    { nowMs: 1000 },
  );

  store.setQuestions(
    keyB,
    [{ id: "q-b1", status: "open", thread_key: "hq0:t-b", prompts: [{ id: "p1", prompt: "Yes?" }] }],
    { nowMs: 1000, meta: { scope: "thread", chatKey: "hq0:t-b", threadId: "t-b", environmentId: "hq0" } },
  );

  store.setInboxQuestions(
    [
      { id: "q-a1", status: "open", thread_key: "hq0:t-a", prompts: [{ id: "p1", prompt: "Pick?" }] },
      { id: "q-a2", status: "open", thread_key: "hq0:t-a", approval: { action: "deploy" } },
      { id: "q-b1", status: "open", thread_key: "hq0:t-b", prompts: [{ id: "p1", prompt: "Yes?" }] },
    ],
    { nowMs: 1000 },
  );

  const entryA = store.getByThread({ scope: "thread", chatKey: "hq0:t-a" });
  const entryB = store.getByThread({ scope: "thread", chatKey: "hq0:t-b" });
  const inbox = store.getInbox();

  assert.equal(entryA.rawQuestions.length, 2);
  assert.deepEqual(entryA.counts, {
    questions: 1,
    approvals: 1,
    readyForTest: 1,
    running: 1,
    waiting: 1,
  });
  assert.equal(entryA.hasCachedItems, true);

  assert.equal(entryB.rawQuestions.length, 1);
  assert.equal(entryB.rawQuestions[0].id, "q-b1");
  assert.deepEqual(entryB.counts, {
    questions: 1,
    approvals: 0,
    readyForTest: 0,
    running: 0,
    waiting: 0,
  });

  assert.equal(inbox.rawQuestions.length, 3);
  assert.equal(inbox.counts.questions, 2);
  assert.equal(inbox.counts.approvals, 1);
});

test("createGlobalPillStateStore reconciles stale data in-place and preserves feed when questions update", () => {
  const store = createGlobalPillStateStore({ staleMs: 5_000 });
  const key = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-1" });
  let notifications = 0;
  const unsub = store.subscribe(() => {
    notifications += 1;
  });

  store.setFeed(
    key,
    {
      loaded: true,
      activeTasks: [{ id: "run-1", status: "in_progress" }],
      waitingTasks: [],
    },
    { nowMs: 1_000 },
  );
  assert.equal(store.isStale(key, 4_000), false);
  assert.equal(store.isStale(key, 6_000), true);

  store.setQuestions(
    key,
    [{ id: "q-1", status: "open", prompts: [{ id: "p1", prompt: "Go?" }] }],
    { nowMs: 6_500 },
  );
  const entry = store.get(key);
  assert.equal(entry.feedState.activeTasks.length, 1);
  assert.equal(entry.rawQuestions.length, 1);
  assert.equal(entry.counts.running, 1);
  assert.equal(entry.counts.questions, 1);
  assert.equal(store.isStale(key, 7_000), false);
  assert.equal(notifications, 2);

  unsub();
  store.setQuestions(key, [], { nowMs: 8_000 });
  assert.equal(notifications, 2);
});

test("createGlobalPillStateStore pruneQuestion removes settled question across inbox and thread entries", () => {
  const store = createGlobalPillStateStore();
  const keyA = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-a" });
  const keyB = makeGlobalPillStoreKey({ scope: "thread", chatKey: "hq0:t-b" });
  const shared = { id: "q-shared", status: "open", prompts: [{ id: "p1", prompt: "Confirm?" }] };
  const other = { id: "q-other", status: "open", prompts: [{ id: "p1", prompt: "Other?" }] };

  store.setInboxQuestions([shared, other], { nowMs: 100 });
  store.setQuestions(keyA, [shared], { nowMs: 100 });
  store.setQuestions(keyB, [other], { nowMs: 100 });

  assert.equal(store.pruneQuestion("q-shared"), true);
  assert.deepEqual(store.getInbox().rawQuestions.map((q) => q.id), ["q-other"]);
  assert.deepEqual(store.get(keyA).rawQuestions, []);
  assert.equal(store.get(keyA).hasCachedItems, false);
  assert.deepEqual(store.get(keyB).rawQuestions.map((q) => q.id), ["q-other"]);
  assert.equal(store.pruneQuestion("q-shared"), false);
});

test("createGlobalPillStateStore safely handles __proto__, constructor, and toString threadIds", () => {
  const store = createGlobalPillStateStore();
  for (const dangerous of ["__proto__", "constructor", "toString", "hasOwnProperty"]) {
    const key = makeGlobalPillStoreKey({ scope: "thread", threadId: dangerous });
    store.setQuestions(
      key,
      [{ id: `q-${dangerous}`, status: "open", prompts: [{ id: "p1", prompt: dangerous }] }],
      { nowMs: 500 },
    );
    const entry = store.getByThread({ scope: "thread", threadId: dangerous });
    assert.equal(entry.rawQuestions[0].id, `q-${dangerous}`);
  }
  assert.equal(({}).polluted, undefined);
});

test("getGlobalPillStateStore returns singleton per origin and resetGlobalPillStateStore clears it", () => {
  resetGlobalPillStateStore();
  const s1 = getGlobalPillStateStore("https://momento.example");
  const s2 = getGlobalPillStateStore("https://momento.example");
  const sOther = getGlobalPillStateStore("https://other.example");
  assert.equal(s1, s2);
  assert.notEqual(s1, sOther);
  s1.setInboxQuestions([{ id: "q-1", status: "open" }], { nowMs: 100 });
  assert.equal(s2.getInbox().rawQuestions.length, 1);
  assert.equal(sOther.getInbox(), null);
  resetGlobalPillStateStore("https://momento.example");
  assert.equal(getGlobalPillStateStore("https://momento.example").getInbox(), null);
  resetGlobalPillStateStore();
});
