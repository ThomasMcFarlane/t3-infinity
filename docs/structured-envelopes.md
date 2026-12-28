# Structured UI envelopes

`src/structured-envelopes.mjs` is the shared Phase 1 consumer contract. It
accepts data from named MCP and T3 metadata fields only. It does not parse
message prose, HTML, URLs, or JSON strings.

## `t3.card.v1`

MCP `structuredContent`, a tool result's `structuredContent`, or a message
part's `metadata.envelope` may contain this object. Dynamic tools can wrap
the result in `output.result.structuredContent`. A `momento_card` part can
also carry it in `data`. Each mounted part reads only its own result.

```json
{
  "schema": "t3.card.v1",
  "kind": "question",
  "id": "moq-abc123",
  "title": "Choose a rollout",
  "status": "pending",
  "toolName": "momento__ask_user_question",
  "entryKey": "momento:moq-abc123",
  "project": "ThomasMcFarlane/t3-infinity",
  "environmentId": "hq0"
}
```

`kind` is `question` or `approval`. The first six fields are required. The
other fields are optional strings. A valid card envelope is authoritative and
the transcript card consumer skips its legacy text, regex, and DOM scraping
path. Pending lists cannot reopen a card with a terminal envelope status.

## `t3.event.v1`

The timeline and rail check the row, message, item and projected item in
that order. Each can store the event in `envelope` or `metadata.envelope`.
The source environment and project ID together identify the project.

```json
{
  "schema": "t3.event.v1",
  "kind": "momento.question.answered",
  "badge": "Momento",
  "eventType": "question.answered",
  "source": {
    "threadId": "thread-123",
    "environmentId": "hq0",
    "projectId": "project-456"
  },
  "summary": "Rollout choice received",
  "fields": { "question_id": "moq-abc123", "decision": "approved" },
  "answers": { "region": "eu3" },
  "attachments": []
}
```

`kind` is one of `momento.question.answered`, `momento.bridge`, `t3.relay`
or `system.event`. The three source IDs, `badge`, `eventType` and `summary`
are non-empty strings. `fields` is a required object. Optional `answers`
accepts an object or array. Optional `attachments` is an array of objects. All
objects must use ordinary object prototypes. Prototype-polluting keys,
control characters, HTML-looking strings, unsafe URL schemes, cycles, and
non-finite numbers are rejected. Consumers render validated values as text.

## Legacy boundary

The readers return a validated copy, `null` for an invalid envelope and
`undefined` for absence. Only absence enables general detection in
`src/legacy/`. Historical MCP results with ordinary `structuredContent`
and no T3 schema still use that path. The older answer-only payload from
the Answered UI has a separate compatibility reader. It uses the bridge
header for missing question details. Unsupported versions never enable
prose detection. No producer cutover date has been set.
