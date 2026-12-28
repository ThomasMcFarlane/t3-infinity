// Never decode text or search arbitrary tool input for a schema marker.
const forbidden = new Set(["__proto__", "prototype", "constructor"]);
const unsafeSchemes = new Set(["javascript", "vbscript", "data", "file", "blob"]);
const eventKinds = new Set(["momento.question.answered", "momento.bridge", "t3.relay", "system.event"]);

function plain(value) {
  return value !== null && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype;
}

function safeText(text) {
  if (text.includes("<") || text.includes(">")) return false;
  for (const char of text) {
    if (char < " " && char !== "\n" && char !== "\r" && char !== "\t") return false;
  }
  const colon = text.indexOf(":");
  if (colon < 0) return true;
  const scheme = text.slice(0, colon).trim().toLowerCase()
    .replaceAll("\t", "").replaceAll("\r", "").replaceAll("\n", "");
  return !unsafeSchemes.has(scheme);
}

// Copy enumerable data properties only. Reject accessors, sparse arrays, cycles
// and unsafe keys even in fields the current renderer does not display.
function copyData(value, seen, checkText = safeText) {
  if (value === null || typeof value === "boolean" || Number.isFinite(value)) return value;
  if (typeof value === "string" && checkText(value)) return value;
  const array = Array.isArray(value);
  if (seen.has(value) || !(array ? Object.getPrototypeOf(value) === Array.prototype : plain(value))) {
    throw new TypeError("Expected JSON data");
  }
  seen.add(value);
  const result = array ? [] : {};
  for (const key of Reflect.ownKeys(value)) {
    if (array && key === "length") continue;
    const prop = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== "string" || forbidden.has(key) || !checkText(key)
      || !prop.enumerable || !Object.hasOwn(prop, "value") || (array && key !== String(result.length))) {
      throw new TypeError("Invalid envelope property");
    }
    result[key] = copyData(prop.value, seen, checkText);
  }
  if (array && result.length !== value.length) throw new TypeError("Sparse array");
  return Object.freeze(result);
}

function matches(value, required, optional = []) {
  return plain(value) && required.every(key => Object.hasOwn(value, key))
    && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
}

function strings(value, keys) {
  return keys.every(key => typeof value[key] === "string" && value[key].trim());
}

export function validateCardEnvelope(value) {
  try {
    const card = copyData(value, new WeakSet());
    const optional = ["entryKey", "project", "environmentId"];
    if (card?.kind === "question") optional.push("environment_id", "project_id", "projectId",
      "project_key", "projectKey", "project_name", "projectName", "project_icon_url", "projectIconUrl",
      "orchestrator_thread_id", "orchestratorThreadId", "orchestrator_environment_id", "orchestratorEnvironmentId",
      "orchestrator_thread_url", "orchestratorThreadUrl", "parent_thread_id", "parentThreadId",
      "parent_environment_id", "parentEnvironmentId", "parent_thread_url", "parentThreadUrl",
      "thread_id", "threadId", "thread_environment_id", "threadEnvironmentId", "thread_url", "threadUrl",
      "subthread_id", "subthreadId", "subthread_environment_id", "subthreadEnvironmentId", "subthread_url", "subthreadUrl",
      "question_id", "questionId", "question_url", "questionUrl", "momento_url", "momentoUrl", "url", "thread_key", "threadKey",
      "chat_key", "thread_link", "threadLink", "parent_thread_link", "parent_thread_key",
      "orchestrator_thread_link", "orchestrator_thread_key", "subthread_key");
    if (!matches(card, ["schema", "kind", "id", "title", "status", "toolName"], optional)
      || card.schema !== "t3.card.v1" || (card.kind !== "question" && card.kind !== "approval")
      || !strings(card, Object.keys(card).filter(key => key !== "project"))) return null;
    if (Object.hasOwn(card, "project") && !strings(card, ["project"])) {
      if (card.kind !== "question" || !plain(card.project) || !strings(card.project, Object.keys(card.project))) return null;
    }
    return card;
  } catch {
    return null;
  }
}

export function validateEventEnvelope(value) {
  try {
    const event = copyData(value, new WeakSet());
    const sourceKeys = ["threadId", "environmentId", "projectId"];
    if (!matches(event, ["schema", "kind", "badge", "eventType", "summary", "fields", "source"], ["answers", "attachments"])
      || event.schema !== "t3.event.v1" || !eventKinds.has(event.kind)
      || !strings(event, ["badge", "eventType", "summary"])
      || !matches(event.source, sourceKeys) || !strings(event.source, sourceKeys)
      || !plain(event.fields)
      || (Object.hasOwn(event, "answers") && !plain(event.answers) && !Array.isArray(event.answers))
      || (Object.hasOwn(event, "attachments") && (!Array.isArray(event.attachments) || !event.attachments.every(plain)))) return null;
    return event;
  } catch {
    return null;
  }
}

function own(object, key) {
  if (!object || typeof object !== "object") return undefined;
  return Object.getOwnPropertyDescriptor(object, key)?.value;
}

// undefined means absent (legacy eligible), null means present but invalid.
function envelopeSlot(source, validate) {
  for (const holder of [source, own(source, "metadata")]) {
    if (holder && Object.hasOwn(holder, "envelope")) return validate(own(holder, "envelope"));
  }
  return undefined;
}

function eventSlot(sources, validate) {
  for (const source of sources) {
    for (const slot of [source, own(source, "message"), own(source, "item"),
      own(source, "projectedItem"), own(own(source, "projectedItem"), "item")]) {
      const value = envelopeSlot(slot, validate);
      if (value !== undefined) return value;
    }
  }
}

export function readEventEnvelope(...sources) {
  return eventSlot(sources, validateEventEnvelope);
}

// The earlier Answered UI accepted an answer-only shape. Confine this to
// the historical fields and inert text nodes. Never downgrade a full event.
export function readPartialAnswer(source) {
  return eventSlot([source], value => {
    if (own(value, "schema") !== "t3.event.v1" || own(value, "answers") == null
      || (own(value, "kind") !== "momento.question.answered" && own(value, "eventType") !== "question.answered")
      || !matches(value, ["schema", "answers"], ["kind", "eventType", "fields", "title",
        "question_id", "answered_by", "decision", "answer_source"])) return null;
    try {
      return copyData(value, new WeakSet(), () => true);
    } catch {
      return null;
    }
  });
}

function cardSlot(source) {
  const explicit = envelopeSlot(source, validateCardEnvelope);
  if (explicit !== undefined) return explicit;
  const metadata = own(source, "metadata");
  const metadataSchema = own(metadata, "schema");
  if (typeof metadataSchema === "string" && metadataSchema.startsWith("t3.")) {
    return validateCardEnvelope(metadata);
  }
  for (const holder of [source, metadata]) {
    const content = own(holder, "structuredContent");
    // Historical MCP results also use structuredContent without a UI schema.
    const schema = own(content, "schema");
    if (typeof schema === "string" && schema.startsWith("t3.")) return validateCardEnvelope(content);
  }
  if (own(source, "type") === "momento_card") return validateCardEnvelope(own(source, "data"));
}

// Dynamic tool outputs wrap the MCP result. Inspect only documented result
// slots. Retain null from a rejected version so prose cannot override it.
function readResult(container) {
  const output = own(container, "output");
  for (const result of [container, own(container, "toolResult"), own(container, "result"),
    own(output, "result"), output]) {
    if (!result) continue;
    const card = cardSlot(result);
    if (card !== undefined) return card;
    const content = own(result, "content");
    if (Array.isArray(content) && content.length === 1) {
      const part = cardSlot(content[0]);
      if (part !== undefined) return part;
    }
  }
}

export function readCardEnvelope(source, { ownedOnly = false } = {}) {
  const part = own(source, "part") ?? own(source, "messagePart");
  if (part) return readResult(part);

  const entry = own(source, "entry");
  const work = own(source, "workEntry") ?? own(entry, "workEntry") ?? entry;
  const item = own(own(work, "projectedItem"), "item") ?? own(work, "structuredPayload");
  for (const container of [source, item, work, own(work, "toolCall"), own(source, "toolCall"),
    own(source, "item"), own(own(source, "projectedItem"), "item")]) {
    if (!container) continue;
    const card = readResult(container);
    if (card !== undefined) return card;
  }

  // A parent message describes the whole row. Never select one of its
  // children on behalf of a mounted DOM candidate, even for a single part.
  if (ownedOnly) return undefined;
  const message = own(source, "message") ?? source;
  const parts = own(message, "parts");
  if (Array.isArray(parts)) return parts.length === 1 ? readResult(parts[0]) : undefined;
  if (message !== source) return readResult(message);
}
