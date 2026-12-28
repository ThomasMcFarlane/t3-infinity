import type { createMomentoApiClient, filterQuestionsByScope, Question } from "./momento-api-client.mjs";

type Client = Pick<
  ReturnType<typeof createMomentoApiClient>,
  "listQuestions" | "startLiveUpdates" | "resetAuthBackoff"
>;
type Snapshot = { questions: Question[]; paused?: string; retrying?: boolean };
type Listener = () => void;

function reason(error: unknown) {
  const status = error && typeof error === "object" && "status" in error ? error.status : null;
  if (status === 401 || status === 403) return "Momento could not authorise this device.";
  if (typeof status === "number") return "Momento returned HTTP " + status + ".";
  return "Could not refresh all questions. Check the connection to Momento.";
}

// One inbox per app. Navigation changes only the task feed, never the question scope.
export function createInbox(
  client: Client,
  filter: typeof filterQuestionsByScope,
  delay: (error: unknown, attempt: number) => number | null,
) {
  const listeners = new Set<Listener>();
  const feeds = new Set<(signal: AbortSignal) => void>();
  let snapshot: Snapshot = { questions: [] };
  let session: AbortController | undefined;
  let refresh: (retry?: boolean) => void = () => {};
  const settled = new Set<string>();

  function publish(next: Snapshot) {
    snapshot = next;
    for (const listener of listeners) listener();
  }

  function start() {
    const controller = new AbortController();
    session = controller;
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let streamError: string | undefined;
    let pending = false;
    let queued = false;
    let waitingForPoll = false;
    let retryRequested = false;

    async function readQuestions() {
      if (signal.aborted || waitingForPoll || timer !== undefined) return;
      if (pending) {
        queued = true;
        return;
      }
      queued = false;
      pending = true;
      try {
        const items = await client.listQuestions({ status: "open" }, signal);
        if (signal.aborted) return;
        if (!Array.isArray(items) || items.some((q) =>
          typeof q?.id !== "string" || !q.id.trim() ||
          (q.status !== undefined && (typeof q.status !== "string" || !q.status.trim()))
        )) {
          throw new Error("Invalid inbox");
        }
        const open = filter(items, { scope: "inbox" }).filter(
          (q) => q.id && (!q.status || q.status === "open"),
        );
        // The shared client walks cursors and deduplicates ids. A partial page
        // cannot authoritatively remove questions from other projects.
        if (items.__fetchMeta?.truncated) {
          const merged = new Map(snapshot.questions.map((q) => [q.id, q]));
          for (const q of open) if (!settled.has(q.id)) merged.set(q.id, q);
          publish({ ...snapshot, questions: Array.from(merged.values()) });
          throw new Error("Incomplete inbox");
        }
        const ids = new Set(open.map((q) => q.id));
        for (const id of settled) if (!ids.has(id)) settled.delete(id);
        attempt = 0;
        const questions = open.filter((q) => !settled.has(q.id));
        publish(streamError ? { questions, paused: streamError } : { questions });
      } catch (error) {
        if (signal.aborted || retryRequested) return;
        // A scheduled retry covers events received during the failed read
        // and the backoff. Only a user retry can bring that deadline forward.
        queued = false;
        const wait = delay(error, attempt++);
        if (wait === null) {
          // The live client's periodic poll is the recovery deadline. Neither
          // events nor reconnects can restart the exhausted retry sequence.
          waitingForPoll = true;
          publish({ questions: snapshot.questions, paused: reason(error) });
        } else {
          timer = setTimeout(() => {
            timer = undefined;
            void readQuestions();
          }, wait);
        }
      } finally {
        pending = false;
        retryRequested = false;
        if (queued) void readQuestions();
      }
    }

    function update(source?: "poll") {
      if (signal.aborted) return;
      if (source === "poll") waitingForPoll = false;
      // Each scope coalesces its own reads, independently of question retries.
      void readQuestions();
      for (const feed of feeds) feed(signal);
    }
    refresh = (retry) => {
      if (retry) {
        waitingForPoll = false;
        retryRequested = pending;
        clearTimeout(timer);
        timer = undefined;
        client.resetAuthBackoff();
        attempt = 0;
        if (snapshot.paused) publish({ ...snapshot, retrying: true });
      }
      update();
    };
    update();
    const stop = client.startLiveUpdates({
      onOpen() {
        if (signal.aborted) return;
        streamError = undefined;
        update();
      },
      onRefresh: update,
      onError(error) {
        // Polling can succeed while the event stream is still unauthorised.
        if (signal.aborted || (error?.status !== 401 && error?.status !== 403)) return;
        streamError = reason(error);
        publish({ questions: snapshot.questions, paused: streamError });
      },
    });
    return () => {
      controller.abort();
      stop();
      clearTimeout(timer);
      session = undefined;
      refresh = () => {};
    };
  }

  return {
    start,
    getSnapshot: () => snapshot,
    subscribe(listener: Listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    watchFeed(feed: (signal: AbortSignal) => Promise<void>) {
      // Each focused scope owns its request. A burst of changes needs only
      // one follow-up after that request has had a chance to publish.
      let current: AbortController | undefined;
      let queued = false;
      async function update(signal: AbortSignal) {
        if (signal.aborted) return;
        if (current && !current.signal.aborted) {
          queued = true;
          return;
        }
        const request = new AbortController();
        current = request;
        queued = false;
        const cancel = () => request.abort();
        signal.addEventListener("abort", cancel, { once: true });
        try {
          await feed(request.signal);
        } catch {
          // Retain the last task feed until the next live update.
        } finally {
          signal.removeEventListener("abort", cancel);
          if (current === request) {
            current = undefined;
            if (queued && !request.signal.aborted) void update(signal);
          }
        }
      }
      feeds.add(update);
      if (session) void update(session.signal);
      return () => {
        feeds.delete(update);
        current?.abort();
      };
    },
    retry: () => refresh(true),
    resolve(id: string) {
      settled.add(id);
      publish({ ...snapshot, questions: snapshot.questions.filter((q) => q.id !== id) });
      refresh();
    },
  };
}
