import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  AssistantReplyBlocks,
  EXCERPT_HIGHLIGHT_NAME,
  REPLY_CHIP_CLASS,
  collectTimelineWidgetDirectives,
  extractJevDroppedLines,
  extractWidgetDirectives,
  findQuoteRangeInElement,
  parseJevDroppedLine,
  parseLeadingReplyMarker,
  parseReplyBlocks,
  parseReplyMarkerLine,
  pulseReplyHighlight,
  renderJevDroppedSummary,
  resolveJevDroppedLocale,
  resolveReplyTarget,
  scrollToAndHighlightReply,
  unwrapBacktickedLinks,
} from "../src/reply-chips.mjs";
import { createPinnedWidgetStore } from "../src/composer-widget-slot.mjs";

function makeTimeline() {
  return [
    { kind: "message", message: { id: "u-1", role: "user", text: "Check   the   staging\ndeploy status" } },
    { kind: "message", message: { id: "a-1", role: "assistant", text: "Checking now." } },
    { kind: "message", message: { id: "u-2", role: "user", text: "Also check the STAGING deploy logs" } },
    { kind: "message", message: { id: "u-3", role: "user", text: "Should we defer cleanup?" } },
    { kind: "message", message: { id: "a-2", role: "assistant", text: "Answering both." } },
    { kind: "message", message: { id: "u-4", role: "user", text: "Later message after a-2 about staging deploy" } },
  ];
}

test("parseReplyMarkerLine parses id, quote, and id+quote forms", () => {
  assert.deepEqual(parseReplyMarkerLine("[[reply:id=msg-42]]"), {
    id: "msg-42",
    quote: null,
  });
  assert.deepEqual(parseReplyMarkerLine('  [[reply:"deploy status"]]  '), {
    id: null,
    quote: "deploy status",
  });
  assert.deepEqual(parseReplyMarkerLine('[[reply:id=msg-42 "quoted \\"text\\""]]'), {
    id: "msg-42",
    quote: 'quoted "text"',
  });
  assert.equal(parseReplyMarkerLine('[[reply:""]]'), null);
  assert.equal(parseReplyMarkerLine("inline [[reply:id=msg-42]] text"), null);
  assert.equal(parseReplyMarkerLine("[[reply:id=msg-42"), null);
});

test("parseLeadingReplyMarker parses standalone and inline leading markers with space or colon separators", () => {
  assert.deepEqual(parseLeadingReplyMarker("[[reply:id=msg-42]]"), {
    marker: { id: "msg-42", quote: null },
    rest: "",
  });
  assert.deepEqual(parseLeadingReplyMarker("[[reply:id=msg-42]] Body text"), {
    marker: { id: "msg-42", quote: null },
    rest: "Body text",
  });
  assert.deepEqual(parseLeadingReplyMarker('[[reply:"deploy status"]] All green.'), {
    marker: { id: null, quote: "deploy status" },
    rest: "All green.",
  });
  assert.deepEqual(parseLeadingReplyMarker('  [[reply:"deploy status"]]: All green.'), {
    marker: { id: null, quote: "deploy status" },
    rest: "All green.",
  });
  assert.deepEqual(
    parseLeadingReplyMarker('[[reply:id=msg-42 "quoted \\"text\\""]] Following reply.'),
    {
      marker: { id: "msg-42", quote: 'quoted "text"' },
      rest: "Following reply.",
    },
  );
  assert.equal(parseLeadingReplyMarker('`[[reply:"deploy status"]]` inline code'), null);
  assert.equal(parseLeadingReplyMarker('inline [[reply:"deploy status"]] text'), null);
  assert.equal(parseLeadingReplyMarker('[[reply:""]] Body'), null);
  assert.equal(parseLeadingReplyMarker("[[reply:id=msg-42"), null);
});

test("reply markers accept Unicode whitespace before a body, colon or line ending", () => {
  for (const raw of ['[[reply:"And T3"]]', "[[reply:id=u-1]]", '[[reply:id=u-2 "And T3"]]']) {
    const marker = parseReplyMarkerLine(raw);
    for (const space of ["\u0085", "\u00a0", "\u2003", "\u2009", "\u202f", "\u3000", "\t\u00a0 "]) {
      for (const separator of [space, space + ":" + space]) {
        assert.deepEqual(parseLeadingReplyMarker(raw + separator + "Body: text"), { marker, rest: "Body: text" });
      }
      assert.deepEqual(parseReplyBlocks(raw + space + "\r\nIncluded ..."), [
        { reply: marker, markdown: "Included ..." },
      ]);
    }
    for (const separator of ["", "\u200b", "\n", "\r\n"]) {
      assert.equal(parseLeadingReplyMarker(raw + separator + "Body"), null);
    }
  }
});

test("reply bodies starting with a fence protect examples until a matching close", () => {
  for (const fence of ["```", "~~~~"]) {
    const example = [
      fence + "md",
      '[[reply:"sample"]] example',
      fence.slice(1),
      fence[0] === "`" ? "~~~" : "```",
      "[[reply:id=still-code]] example",
      fence + fence[0],
    ].join("\n");
    const expected = [
      { reply: { id: null, quote: "topic" }, markdown: example },
      { reply: { id: "next", quote: null }, markdown: "After" },
    ];
    for (const separator of [" ", "\n", "\u00a0:\u2003"]) {
      const text = '[[reply:"topic"]]' + separator + example + "\n[[reply:id=next]] After";
      assert.deepEqual(parseReplyBlocks(text), expected);
    }
    const partial = fence + "md\n[[reply:id=in-progress";
    assert.deepEqual(parseReplyBlocks("[[reply:id=topic]] " + partial, { isStreaming: true }), [
      { reply: { id: "topic", quote: null }, markdown: partial },
    ]);
  }
});

test("multiline code spans protect leading markers and resume replies after the exact closer", () => {
  for (const example of [
    '`code\n[[reply:"sample"]] example\nend`',
    'Use ``a `\n[[reply:"sample"]] ` still code\n[[reply:id=sample]] end`` here.',
    "Use ```code\n[[reply:id=example]] end```, then `start\n[[reply:id=example]] end`",
    "Use `code\n[[reply:id=sample]] end\\`",
    "Use \\``code\n[[reply:id=sample]] end`",
  ]) {
    assert.deepEqual(parseReplyBlocks(example), [{ reply: null, markdown: example }]);
    const text = '[[reply:id=u-1 "quote `"]]\u202f' + example + "\n[[reply:id=next]] After";
    assert.deepEqual(parseReplyBlocks(text.replaceAll("\n", "\r\n")), [
      { reply: { id: "u-1", quote: "quote `" }, markdown: example },
      { reply: { id: "next", quote: null }, markdown: "After" },
    ]);
  }
});

test("escaped, unmatched and paragraph-separated backticks do not consume real replies", () => {
  for (const [before, body] of [
    ["Escaped \\`", "Body `"],
    ["Unmatched ``", "Body `"],
    ["Unmatched `", "Body"],
    ["Previous `\n\n", "Body `"],
    ["Previous `\n~~~\n`\n~~~", "Body"],
  ]) {
    assert.deepEqual(parseReplyBlocks(before + "\n[[reply:id=real]] " + body), [
      { reply: null, markdown: before.trimEnd() },
      { reply: { id: "real", quote: null }, markdown: body },
    ]);
  }
});

test("R2-01 list fences keep examples literal and release the next reply", () => {
  for (const prefix of ["- ", "1. ", "+ ", "2) ", "- - "]) {
    const indent = " ".repeat(prefix.length);
    for (const fence of ["```", "~~~"]) {
      const example = [prefix + fence + "text", indent + '[[reply:"sample"]] example', indent + fence].join("\n");
      for (const separator of [" ", "\n"]) {
        const input = '[[reply:"topic"]]' + separator + example + '\n[[reply:"next"]] After';
        assert.deepEqual(parseReplyBlocks(input), [
          { reply: { id: null, quote: "topic" }, markdown: example },
          { reply: { id: null, quote: "next" }, markdown: "After" },
        ]);
      }
    }
  }
});

test("reply fences follow alternating list and blockquote prefixes through the closer", () => {
  for (const [opening, continuation, fence] of [
    ["- > ", "  > ", "~~~"],
    ["> - ", ">   ", "```"],
    ["1. > * > + ", "   >   >   ", "~~~"],
    ["- - > > 1. ", "    > >    ", "```"],
  ]) {
    const language = fence === "~~~" ? "text" : "md";
    const code = [opening + fence + language, continuation + '[[reply:"literal"]]', continuation + fence].join("\n");
    const next = { reply: { id: "next", quote: null }, markdown: "Done" };
    assert.deepEqual(parseReplyBlocks(code + "\n[[reply:id=next]] Done"), [{ reply: null, markdown: code }, next]);
    for (const prefix of ["", '[[reply:"first"]] ']) {
      assert.deepEqual(parseReplyBlocks(prefix + code + "\n" + continuation + "[[reply:id=next]] Done"), [
        { reply: prefix ? { id: null, quote: "first" } : null, markdown: code + "\n" + continuation.trimEnd() },
        next,
      ]);
    }
  }
  const unclosed = '- > ~~~text\n  > [[reply:"literal"]]';
  assert.deepEqual(parseReplyBlocks(unclosed + '\n> [[reply:"outside"]] Done'), [
    { reply: null, markdown: unclosed + "\n>" },
    { reply: { id: null, quote: "outside" }, markdown: "Done" },
  ]);
});

test("list fences end on dedent or a matching close within the list item", () => {
  const code = "- ~~~~\n  ~~~\n  ```\n      ~~~~\n\n  [[reply:id=literal]] example";
  for (const ending of ["", "\n     ~~~~~\t"]) {
    assert.deepEqual(parseReplyBlocks(code + ending + "\n[[reply:id=next]] After"), [
      { reply: null, markdown: code + ending },
      { reply: { id: "next", quote: null }, markdown: "After" },
    ]);
  }
});

test("R2-02 heading and paragraph backticks cannot pair across Markdown blocks", () => {
  for (const before of [
    "# How to type `", "Type ` here\n***", "Type ` here\n  - - -", "Type ` here\n___",
    "Type ` here\n## Commands", "Type ` here\n===", "Type ` here\n \t",
  ]) {
    assert.deepEqual(parseReplyBlocks(before + '\n[[reply:"And T3"]]\nRun `npm test`.'), [
      { reply: null, markdown: before.trimEnd() },
      { reply: { id: null, quote: "And T3" }, markdown: "Run `npm test`." },
    ]);
  }
  assert.deepEqual(parseReplyBlocks('[[reply:id=a]] # Type `\n[[reply:id=b]] Run `npm test`.'), [
    { reply: { id: "a", quote: null }, markdown: "# Type `" },
    { reply: { id: "b", quote: null }, markdown: "Run `npm test`." },
  ]);
});

test("R2-03 Unicode spaces are content inside multiline code spans", () => {
  for (const middle of ["\u00a0", "\u2003", " \u0085\t", "#no-space", "___\u00a0"]) {
    const example = ["`code", middle, '[[reply:"sample"]] example', "end`"].join("\n");
    assert.deepEqual(parseReplyBlocks(example), [{ reply: null, markdown: example }]);
    assert.deepEqual(parseReplyBlocks(example + '\n[[reply:"next"]]\u2003After'), [
      { reply: null, markdown: example },
      { reply: { id: null, quote: "next" }, markdown: "After" },
    ]);
  }
});

test("R2-04 indented code protects complete and streaming markers at block starts", () => {
  for (const indent of ["    ", "\t", "  \t"]) {
    const example = indent + '[[reply:"sample"]] example';
    for (const before of ["", "Intro\n\n", "# Heading\n", "```\n```\n", "    code\n"]) {
      assert.deepEqual(parseReplyBlocks(before + example + '\n\n[[reply:"next"]] After'), [
        { reply: null, markdown: before + example },
        { reply: { id: null, quote: "next" }, markdown: "After" },
      ]);
    }
    const partial = example + "\n\n" + indent + "[[reply:partial";
    assert.deepEqual(parseReplyBlocks(partial, { isStreaming: true }), [{ reply: null, markdown: partial }]);
  }
  for (const before of ["   ", "Prose\n    "]) {
    const result = parseReplyBlocks(before + "[[reply:id=real]] After");
    assert.deepEqual(result.at(-1), { reply: { id: "real", quote: null }, markdown: "After" });
  }
});

test("blockquote indentation protects literal replies at the start of a code block", () => {
  for (const start of [">     ", "> \t", "> >     ", "> Intro\n>\n>     ", "Intro\n>     "]) {
    const code = start + '[[reply:"literal"]]';
    assert.deepEqual(parseReplyBlocks(code + '\n\n[[reply:"next"]] Done'), [
      { reply: null, markdown: code },
      { reply: { id: null, quote: "next" }, markdown: "Done" },
    ]);
    const partial = start + '[[reply:"literal';
    assert.deepEqual(parseReplyBlocks(partial, { isStreaming: true }), [{ reply: null, markdown: partial }]);
  }
});

test("mixed code, Unicode separators and streaming text preserve only genuine replies", () => {
  const span = "Use ``example\n[[reply:id=literal]] `\nend``";
  const fence = "~~~md\n[[reply:id=literal]] `example\n~~~";
  const text = "[[reply:id=one]]\u00a0" + span + "\n[[reply:id=two]]:\u2003" + fence
    + "\n[[reply:id=three]] Done\n[[reply:partial";
  assert.deepEqual(parseReplyBlocks(text, { isStreaming: true }), [
    { reply: { id: "one", quote: null }, markdown: span },
    { reply: { id: "two", quote: null }, markdown: fence },
    { reply: { id: "three", quote: null }, markdown: "Done" },
  ]);
});

test("parseReplyBlocks splits inline leading markers including consecutive Inbox-style paragraphs", () => {
  const inline = [
    '[[reply:"Back in k3s - need my artifacts login shit restored ASAP"]] Steered both pods back onto the cluster.',
    "",
    '[[reply:"And T3"]] Included T3 auth in the same check.',
    "Extra detail line.",
  ].join("\n");

  assert.deepEqual(parseReplyBlocks(inline), [
    {
      reply: { id: null, quote: "Back in k3s - need my artifacts login shit restored ASAP" },
      markdown: "Steered both pods back onto the cluster.",
    },
    {
      reply: { id: null, quote: "And T3" },
      markdown: "Included T3 auth in the same check.\nExtra detail line.",
    },
  ]);

  const mixed = [
    "Intro text.",
    '[[reply:id=u-1]] Status is green.',
    '[[reply:id=u-2 "staging deploy logs"]]: Logs look clean.',
    '[[reply:"defer cleanup"]]',
    "Yes, logged as deferred.",
  ].join("\n");

  assert.deepEqual(parseReplyBlocks(mixed), [
    { reply: null, markdown: "Intro text." },
    { reply: { id: "u-1", quote: null }, markdown: "Status is green." },
    { reply: { id: "u-2", quote: "staging deploy logs" }, markdown: "Logs look clean." },
    { reply: { id: null, quote: "defer cleanup" }, markdown: "Yes, logged as deferred." },
  ]);
});

test("parseReplyBlocks consumes consecutive reply markers without leaking raw syntax", () => {
  const ownerRepro = '[[reply:"Is INIX just that much fucking slower"]] [[reply:"caching everything moving forward"]] iNIX Orchestrator is auditing...';
  const expected = [
    { reply: { id: null, quote: "Is INIX just that much fucking slower" }, markdown: "" },
    { reply: { id: null, quote: "caching everything moving forward" }, markdown: "iNIX Orchestrator is auditing..." },
  ];
  assert.deepEqual(parseReplyBlocks(ownerRepro), expected);
  assert.deepEqual(parseReplyBlocks('[[reply:"a"]]\n[[reply:"b"]]\n[[reply:"c"]]\nbody'), [
    { reply: { id: null, quote: "a" }, markdown: "" },
    { reply: { id: null, quote: "b" }, markdown: "" },
    { reply: { id: null, quote: "c" }, markdown: "body" },
  ]);
  assert.deepEqual(parseReplyBlocks('[[reply:"a"]][[reply:"b"]][[reply:"c"]]body'), [
    { reply: { id: null, quote: "a" }, markdown: "" },
    { reply: { id: null, quote: "b" }, markdown: "" },
    { reply: { id: null, quote: "c" }, markdown: "body" },
  ]);
});

test("parseReplyBlocks handles inline, escaped, smart and single-quoted markers", () => {
  assert.deepEqual(parseReplyBlocks('Before [[reply:"middle"]] after'), [
    { reply: null, markdown: "Before" },
    { reply: { id: null, quote: "middle" }, markdown: "after" },
  ]);
  assert.deepEqual(parseReplyBlocks(String.raw`[[reply:\"escaped\"]] [[reply:“smart quotes”]] [[reply:'single quotes']] body`), [
    { reply: { id: null, quote: "escaped" }, markdown: "" },
    { reply: { id: null, quote: "smart quotes" }, markdown: "" },
    { reply: { id: null, quote: "single quotes" }, markdown: "body" },
  ]);
  for (const marker of [
    String.raw`\[[reply:"markdown escaped"]]`,
    String.raw`\[\[reply:"markdown escaped"\]\]`,
    String.raw`\[\[reply:\"markdown escaped\"\]\]`,
  ]) {
    const reply = { id: null, quote: "markdown escaped" };
    assert.deepEqual(parseReplyMarkerLine(marker), reply);
    assert.deepEqual(parseReplyBlocks(marker + " body"), [{ reply, markdown: "body" }]);
    assert.deepEqual(parseReplyBlocks("`" + marker + "` " + marker), [
      { reply: null, markdown: "`" + marker + "`" },
      { reply, markdown: "" },
    ]);
  }
  assert.deepEqual(parseReplyMarkerLine(String.raw`[[reply:\"He said \"yes\"\"]]`), {
    id: null, quote: 'He said "yes"',
  });
});

test("fences after consecutive or inline replies protect literals and release the next reply", () => {
  for (const fence of ["```", "~~~"]) {
    for (const prefix of ["", "> ", "> > "]) {
      const code = [prefix + fence + "text", prefix + '[[reply:"literal"]]', prefix + fence].join("\n");
      const after = { reply: { id: "next", quote: null }, markdown: "Done" };
      const text = code + "\n[[reply:id=next]] Done";
      assert.deepEqual(parseReplyBlocks(text), [{ reply: null, markdown: code }, after]);
      for (const start of ['[[reply:"one"]] ', "Before "]) {
        assert.deepEqual(parseReplyBlocks(start + '[[reply:"two"]] ' + text), [
          start === "Before " ? { reply: null, markdown: "Before" } : { reply: { id: null, quote: "one" }, markdown: "" },
          { reply: { id: null, quote: "two" }, markdown: code },
          after,
        ]);
      }
    }
  }
  const quoted = '> ~~~\n> [[reply:"literal"]]';
  assert.deepEqual(parseReplyBlocks(quoted + "\n[[reply:id=next]] Done"), [
    { reply: null, markdown: quoted },
    { reply: { id: "next", quote: null }, markdown: "Done" },
  ]);
  const nested = '```md\n> ```\n[[reply:"literal"]]\n```';
  assert.deepEqual(parseReplyBlocks(nested + "\n[[reply:id=next]] Done"), [
    { reply: null, markdown: nested },
    { reply: { id: "next", quote: null }, markdown: "Done" },
  ]);
});

test("streaming keeps the final line of a closed multiline code span", () => {
  for (const span of ['`text\n[[reply:"literal"]] end`', '``text\n[[reply:partial``', '`text\n[[reply:"literal"]]\nend`']) {
    assert.deepEqual(parseReplyBlocks(span, { isStreaming: true }), [{ reply: null, markdown: span }]);
    assert.deepEqual(parseReplyBlocks(span + ' [[reply:"unfinished', { isStreaming: true }), [
      { reply: null, markdown: span },
    ]);
  }
});

test("streaming holds only an incomplete trailing marker after prose or a previous reply", () => {
  const first = '[[reply:"first"]]';
  const firstBlock = { reply: { id: null, quote: "first" }, markdown: "" };
  for (const second of ['[[reply:"second"]]', String.raw`\[\[reply:\"second\"\]\]`]) {
    for (let end = second.lastIndexOf("[") + 1; end < second.length; end += 1) {
      const partial = second.slice(0, end);
      for (const separator of ["", " ", "\n"]) {
        assert.deepEqual(parseReplyBlocks(first + separator + partial, { isStreaming: true }), [firstBlock]);
      }
      assert.deepEqual(parseReplyBlocks("Before " + partial, { isStreaming: true }), [
        { reply: null, markdown: "Before" },
      ]);
      assert.deepEqual(parseReplyBlocks(first + " " + partial), [{ ...firstBlock, markdown: partial }]);
    }
    assert.deepEqual(parseReplyBlocks(first + " " + second, { isStreaming: true }), [
      firstBlock, { reply: { id: null, quote: "second" }, markdown: "" },
    ]);
  }
});

test("streaming holds double brackets inside a quoted excerpt until the marker closes", () => {
  const first = '[[reply:"first"]]';
  const block = { reply: { id: null, quote: "first" }, markdown: "" };
  const excerpt = "see [[docs]] today";
  const partial = '[[reply:"see [[docs]] today';
  assert.deepEqual(parseReplyBlocks(partial, { isStreaming: true }), [{ reply: null, markdown: "" }]);
  assert.deepEqual(parseReplyBlocks(partial), [{ reply: null, markdown: partial }]);
  for (const marker of [
    partial + '"]]',
    "[[reply:'see [[docs]] today']]",
    '[[reply:“see [[docs]] today”]]',
    String.raw`\[\[reply:\"see [[docs]] today\"\]\]`,
  ]) {
    for (const separator of [" ", "\n"]) {
      const prefix = first + separator;
      for (let i = marker.indexOf("reply:") + 6; i < marker.length; i += 1) {
        assert.deepEqual(parseReplyBlocks(prefix + marker.slice(0, i), { isStreaming: true }), [block]);
      }
      assert.deepEqual(parseReplyBlocks(prefix + marker, { isStreaming: true }), [
        block, { reply: { id: null, quote: excerpt }, markdown: "" },
      ]);
    }
  }
});

test("parseReplyBlocks preserves literal inline and fenced code examples", () => {
  const text = [
    'Use `[[reply:"inline example"]]` here.',
    "```markdown",
    '[[reply:"fenced example"]]',
    "```",
    '[[reply:"real reply"]] Done.',
  ].join("\n");
  assert.deepEqual(parseReplyBlocks(text), [
    {
      reply: null,
      markdown: [
        'Use `[[reply:"inline example"]]` here.',
        "```markdown",
        '[[reply:"fenced example"]]',
        "```",
      ].join("\n"),
    },
    { reply: { id: null, quote: "real reply" }, markdown: "Done." },
  ]);
});

test("AssistantReplyBlocks renders one chip per consecutive token and no raw marker text", () => {
  const markdown = [];
  const tree = AssistantReplyBlocks({
    text: '[[reply:"a"]] [[reply:"b"]] body',
    timelineEntries: [],
    renderMarkdown: (value) => {
      markdown.push(value);
      return { type: "ChatMarkdown", props: { text: value } };
    },
  });
  assert.equal(tree.props.children.length, 2);
  assert.equal(tree.props.children.filter((child) => child.props.children?.[0]?.type === "button").length, 2);
  assert.equal(markdown.join("\n").includes("[[reply:"), false);
});

test("parseReplyBlocks ignores inline markers inside fenced code blocks and backtick spans", () => {
  const md = [
    "```markdown",
    '[[reply:"inside fence"]] Should not parse.',
    "```",
    "~~~text",
    '[[reply:id=u-1]] Also inside fence.',
    "~~~",
    '`[[reply:"inline code"]]` should stay literal.',
    '[[reply:"real quote"]] Real body.',
  ].join("\n");

  const blocks = parseReplyBlocks(md);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].reply, null);
  assert.match(blocks[0].markdown, /\[\[reply:"inside fence"\]\] Should not parse\./);
  assert.match(blocks[0].markdown, /\[\[reply:id=u-1\]\] Also inside fence\./);
  assert.match(blocks[0].markdown, /`\[\[reply:"inline code"\]\]` should stay literal\./);
  assert.deepEqual(blocks[1], {
    reply: { id: null, quote: "real quote" },
    markdown: "Real body.",
  });
});

test("AssistantReplyBlocks renders inline leading reply markers identically to standalone markers", () => {
  const timeline = makeTimeline();
  const inlineTree = AssistantReplyBlocks({
    text: [
      '[[reply:id=u-3]] Deferred.',
      '[[reply:id=u-2 "staging deploy logs"]]: Logs look clean.',
    ].join("\n"),
    messageId: "a-2",
    timelineEntries: timeline,
    listRef: null,
    renderMarkdown: (md) => ({ type: "ChatMarkdown", props: { text: md } }),
  });

  const standaloneTree = AssistantReplyBlocks({
    text: [
      "[[reply:id=u-3]]",
      "Deferred.",
      '[[reply:id=u-2 "staging deploy logs"]]',
      "Logs look clean.",
    ].join("\n"),
    messageId: "a-2",
    timelineEntries: timeline,
    listRef: null,
    renderMarkdown: (md) => ({ type: "ChatMarkdown", props: { text: md } }),
  });

  const stripHandlers = (node) =>
    JSON.parse(
      JSON.stringify(node, (key, value) => (key === "onClick" && typeof value === "function" ? "[Function]" : value)),
    );
  assert.deepEqual(stripHandlers(inlineTree), stripHandlers(standaloneTree));
  assert.equal(typeof inlineTree.props.children[0].props.children[0].props.onClick, "function");
  assert.equal(typeof inlineTree.props.children[1].props.children[0].props.onClick, "function");
});

test("parseReplyBlocks splits single and multi-block assistant responses and strips marker lines", () => {
  const plain = "Plain response without markers.";
  assert.deepEqual(parseReplyBlocks(plain), [{ reply: null, markdown: plain }]);

  const single = '[[reply:id=u-1]]\nAll services are green.';
  assert.deepEqual(parseReplyBlocks(single), [
    { reply: { id: "u-1", quote: null }, markdown: "All services are green." },
  ]);

  const multi = [
    "Quick summary first.",
    "",
    '[[reply:id=u-2 "staging deploy logs"]]',
    "Logs look clean.",
    "",
    '[[reply:"defer cleanup"]]',
    "Yes, logged as deferred.",
  ].join("\r\n");

  assert.deepEqual(parseReplyBlocks(multi), [
    { reply: null, markdown: "Quick summary first." },
    { reply: { id: "u-2", quote: "staging deploy logs" }, markdown: "Logs look clean." },
    { reply: { id: null, quote: "defer cleanup" }, markdown: "Yes, logged as deferred." },
  ]);
});

test("parseReplyBlocks ignores markers inside backtick and tilde fenced code blocks", () => {
  const md = [
    "Example syntax:",
    "```markdown",
    '[[reply:id=u-1]]',
    '[[reply:"inside backticks"]]',
    "```",
    "~~~text",
    '[[reply:id=u-2 "inside tildes"]]',
    "~~~",
    '[[reply:id=u-3]]',
    "Real reply after fences.",
  ].join("\n");

  const blocks = parseReplyBlocks(md);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].reply, null);
  assert.match(blocks[0].markdown, /\[\[reply:id=u-1\]\]/);
  assert.match(blocks[0].markdown, /\[\[reply:"inside backticks"\]\]/);
  assert.match(blocks[0].markdown, /\[\[reply:id=u-2 "inside tildes"\]\]/);
  assert.deepEqual(blocks[1], {
    reply: { id: "u-3", quote: null },
    markdown: "Real reply after fences.",
  });
});

test("parseReplyBlocks does not treat a single-line inline code span as an unclosed fence", () => {
  const md = [
    "```foo```",
    '[[reply:id=u-1]]',
    "Still parsed after inline code span.",
  ].join("\n");

  assert.deepEqual(parseReplyBlocks(md), [
    { reply: null, markdown: "```foo```" },
    { reply: { id: "u-1", quote: null }, markdown: "Still parsed after inline code span." },
  ]);
});

test("parseReplyBlocks suppresses incomplete trailing [[reply: lines only while streaming outside fences", () => {
  const partial = 'Answer body\n[[reply:"partial quote';
  assert.deepEqual(parseReplyBlocks(partial, { isStreaming: true }), [
    { reply: null, markdown: "Answer body" },
  ]);
  assert.deepEqual(parseReplyBlocks(partial, { isStreaming: false }), [
    { reply: null, markdown: partial },
  ]);

  const partialInFence = "```md\n[[reply:id=in-progress";
  assert.deepEqual(parseReplyBlocks(partialInFence, { isStreaming: true }), [
    { reply: null, markdown: partialInFence },
  ]);
});

test("resolveReplyTarget resolves exact ID, newest-first normalized quote, and respects prior-only boundary", () => {
  const timeline = makeTimeline();

  // Exact ID match without quote uses the user message preview
  assert.deepEqual(resolveReplyTarget({ id: "u-1", quote: null }, timeline, "a-2"), {
    messageId: "u-1",
    rowIndex: 0,
    previewText: "Check the staging deploy status",
    quote: null,
    resolved: true,
  });

  // ID after assistant message is excluded when assistantMessageId is known
  assert.deepEqual(resolveReplyTarget({ id: "u-4", quote: "later fallback" }, timeline, "a-2"), {
    messageId: "u-4",
    rowIndex: -1,
    previewText: "later fallback",
    quote: "later fallback",
    resolved: false,
  });

  // Unknown assistantMessageId searches all user messages
  assert.deepEqual(resolveReplyTarget({ id: "u-4", quote: null }, timeline, "a-missing"), {
    messageId: "u-4",
    rowIndex: 5,
    previewText: "Later message after a-2 about staging deploy",
    quote: null,
    resolved: true,
  });

  // Quote match: newest-first, case-insensitive, whitespace-normalized; keeps exact quoted excerpt on chip
  assert.deepEqual(resolveReplyTarget({ id: null, quote: "  staging   DEPLOY " }, timeline, "a-2"), {
    messageId: "u-2",
    rowIndex: 2,
    previewText: "staging   DEPLOY",
    quote: "staging   DEPLOY",
    resolved: true,
  });

  // Quote matching only u-1 with collapsed newline
  assert.deepEqual(resolveReplyTarget({ id: null, quote: "staging deploy status" }, timeline, "a-2"), {
    messageId: "u-1",
    rowIndex: 0,
    previewText: "staging deploy status",
    quote: "staging deploy status",
    resolved: true,
  });

  // ID is authoritative even when quote matches another message; chip still shows exact quoted excerpt
  assert.deepEqual(resolveReplyTarget({ id: "u-3", quote: "staging deploy" }, timeline, "a-2"), {
    messageId: "u-3",
    rowIndex: 3,
    previewText: "staging deploy",
    quote: "staging deploy",
    resolved: true,
  });

  // Unresolved ID+quote uses quote as fallback label; unresolved quote-only keeps quote
  assert.deepEqual(resolveReplyTarget({ id: "u-old", quote: "Truncated question" }, timeline, "a-2"), {
    messageId: "u-old",
    rowIndex: -1,
    previewText: "Truncated question",
    quote: "Truncated question",
    resolved: false,
  });
  assert.deepEqual(resolveReplyTarget({ id: null, quote: "Not in history" }, timeline, "a-2"), {
    messageId: null,
    rowIndex: -1,
    previewText: "Not in history",
    quote: "Not in history",
    resolved: false,
  });
});

test("AssistantReplyBlocks renders resolved clickable chips and disabled unresolved fallback chips", () => {
  const timeline = makeTimeline();
  const renderedMarkdownCalls = [];
  const scrolled = [];
  const fakeListRef = {
    current: {
      scrollToIndex: (opts) => scrolled.push(opts),
      getScrollableNode: () => null,
    },
  };

  // Fast-path when there are no reply markers
  const plainResult = AssistantReplyBlocks({
    text: "No markers here",
    messageId: "a-2",
    timelineEntries: timeline,
    listRef: fakeListRef,
    renderMarkdown: (md) => ({ kind: "md", md }),
  });
  assert.deepEqual(plainResult, { kind: "md", md: "No markers here" });

  // Multi-block with one resolved chip and one unresolved fallback chip
  const tree = AssistantReplyBlocks({
    text: [
      '[[reply:id=u-3]]',
      "Deferred.",
      '[[reply:id=u-truncated "Old truncated prompt"]]',
      "Handled anyway.",
    ].join("\n"),
    messageId: "a-2",
    timelineEntries: timeline,
    listRef: fakeListRef,
    renderMarkdown: (md) => {
      renderedMarkdownCalls.push(md);
      return { type: "ChatMarkdown", props: { text: md } };
    },
  });

  assert.equal(tree.type, "div");
  assert.equal(tree.props["data-trial-reply-blocks"], "true");
  assert.equal(tree.props.children.length, 2);
  assert.deepEqual(renderedMarkdownCalls, ["Deferred.", "Handled anyway."]);

  const resolvedChip = tree.props.children[0].props.children[0];
  assert.equal(resolvedChip.type, "button");
  assert.equal(resolvedChip.props.disabled, false);
  assert.equal(resolvedChip.props["data-trial-reply-resolved"], "true");
  assert.equal(resolvedChip.props["data-trial-reply-target-id"], "u-3");
  assert.ok(resolvedChip.props.className.includes(REPLY_CHIP_CLASS));
  assert.equal(typeof resolvedChip.props.onClick, "function");
  assert.equal("dangerouslySetInnerHTML" in resolvedChip.props, false);

  const unresolvedChip = tree.props.children[1].props.children[0];
  assert.equal(unresolvedChip.type, "button");
  assert.equal(unresolvedChip.props.disabled, true);
  assert.equal(unresolvedChip.props["aria-disabled"], "true");
  assert.equal(unresolvedChip.props["data-trial-reply-resolved"], "false");
  assert.equal(unresolvedChip.props.onClick, undefined);
  assert.equal(unresolvedChip.props.children.props.children[1].props.children, "Old truncated prompt");

  // Triggering click invokes scrollToIndex
  resolvedChip.props.onClick({ stopPropagation() {} });
  assert.deepEqual(scrolled, [{ index: 3, animated: true, viewPosition: 0.3 }]);
});

test("scrollToAndHighlightReply polls requestAnimationFrame until mounted and pulses highlight", async () => {
  const attrs = new Map();
  let scrolledIntoView = null;
  const fakeElement = {
    offsetWidth: 100,
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    scrollIntoView(opts) {
      scrolledIntoView = opts;
    },
  };

  let queries = 0;
  const fakeRoot = {
    querySelector(selector) {
      assert.equal(selector, '[data-message-id="u-2"][data-message-role="user"]');
      queries += 1;
      return queries >= 3 ? fakeElement : null;
    },
  };

  const scrollCalls = [];
  const queuedFrames = [];
  const ok = scrollToAndHighlightReply({
    target: { messageId: "u-2", rowIndex: 2, previewText: "hi", resolved: true },
    listRef: {
      current: {
        scrollToIndex: (opts) => scrollCalls.push(opts),
        getScrollableNode: () => fakeRoot,
      },
    },
    requestFrame: (cb) => queuedFrames.push(cb),
    durationMs: 25,
  });

  assert.equal(ok, true);
  assert.deepEqual(scrollCalls, [{ index: 2, animated: true, viewPosition: 0.3 }]);

  // Simulate 3 animation frames until the virtualized user row mounts
  while (queuedFrames.length > 0) {
    const fn = queuedFrames.shift();
    fn();
  }
  assert.equal(queries, 3);
  assert.equal(attrs.get("data-trial-reply-highlight"), "true");

  await new Promise((resolve) => setTimeout(resolve, 45));
  assert.equal(attrs.has("data-trial-reply-highlight"), false);

  // Unresolved target does nothing
  assert.equal(
    scrollToAndHighlightReply({
      target: { messageId: null, rowIndex: -1, previewText: "missing", resolved: false },
      listRef: null,
    }),
    false,
  );

  // DOM fallback when listRef is unavailable
  const originalDocument = globalThis.document;
  globalThis.document = {
    querySelector: () => fakeElement,
  };
  try {
    const frames2 = [];
    const fallbackOk = scrollToAndHighlightReply({
      target: { messageId: "u-2", rowIndex: 2, previewText: "hi", resolved: true },
      listRef: null,
      requestFrame: (cb) => frames2.push(cb),
      durationMs: 20,
    });
    assert.equal(fallbackOk, true);
    assert.deepEqual(scrolledIntoView, { behavior: "smooth", block: "center" });
    frames2.shift()();
    assert.equal(attrs.get("data-trial-reply-highlight"), "true");
    pulseReplyHighlight(fakeElement, 15);
    await new Promise((resolve) => setTimeout(resolve, 35));
    assert.equal(attrs.has("data-trial-reply-highlight"), false);
  } finally {
    globalThis.document = originalDocument;
  }
});

test("scrollToAndHighlightReply falls back to scrollIntoView when scrollToIndex throws", async () => {
  const attrs = new Map();
  const scrollIntoViewCalls = [];
  const fakeElement = {
    offsetWidth: 100,
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
    scrollIntoView(opts) {
      scrollIntoViewCalls.push(opts);
    },
  };

  let mounted = false;
  const fakeRoot = {
    querySelector(selector) {
      assert.equal(selector, '[data-message-id="u-2"][data-message-role="user"]');
      return mounted ? fakeElement : null;
    },
  };

  // Case 1: already mounted when scrollToIndex throws -> immediate scrollIntoView
  mounted = true;
  const framesImmediate = [];
  const okImmediate = scrollToAndHighlightReply({
    target: { messageId: "u-2", rowIndex: 2, previewText: "hi", resolved: true },
    listRef: {
      current: {
        scrollToIndex() {
          throw new Error("list not ready");
        },
        getScrollableNode: () => fakeRoot,
      },
    },
    requestFrame: (cb) => framesImmediate.push(cb),
    durationMs: 20,
  });

  assert.equal(okImmediate, true);
  assert.deepEqual(scrollIntoViewCalls, [{ behavior: "smooth", block: "center" }]);
  framesImmediate.shift()();
  assert.equal(attrs.get("data-trial-reply-highlight"), "true");

  // Case 2: not yet mounted when scrollToIndex throws -> poll fallback calls scrollIntoView
  scrollIntoViewCalls.length = 0;
  attrs.clear();
  mounted = false;
  const framesDelayed = [];
  const okDelayed = scrollToAndHighlightReply({
    target: { messageId: "u-2", rowIndex: 2, previewText: "hi", resolved: true },
    listRef: {
      current: {
        scrollToIndex() {
          throw new Error("list not ready");
        },
        getScrollableNode: () => fakeRoot,
      },
    },
    requestFrame: (cb) => framesDelayed.push(cb),
    durationMs: 20,
  });

  assert.equal(okDelayed, true);
  assert.equal(scrollIntoViewCalls.length, 0);
  mounted = true;
  framesDelayed.shift()();
  assert.deepEqual(scrollIntoViewCalls, [{ behavior: "smooth", block: "center" }]);
  assert.equal(attrs.get("data-trial-reply-highlight"), "true");

  await new Promise((resolve) => setTimeout(resolve, 35));
  assert.equal(attrs.has("data-trial-reply-highlight"), false);
});

test("scrollToAndHighlightReply cancels the prior RAF poll on rapid clicks", async () => {
  const attrsA = new Map();
  const attrsB = new Map();
  const makeEl = (attrs) => ({
    offsetWidth: 100,
    setAttribute(name, value) {
      attrs.set(name, value);
    },
    removeAttribute(name) {
      attrs.delete(name);
    },
  });
  const elA = makeEl(attrsA);
  const elB = makeEl(attrsB);

  let mountedA = false;
  let mountedB = false;
  const fakeRoot = {
    querySelector(selector) {
      if (selector === '[data-message-id="u-1"][data-message-role="user"]') {
        return mountedA ? elA : null;
      }
      if (selector === '[data-message-id="u-2"][data-message-role="user"]') {
        return mountedB ? elB : null;
      }
      return null;
    },
  };

  let nextId = 1;
  const scheduled = new Map();
  const cancelledIds = [];
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCaf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = (cb) => {
    const id = nextId++;
    scheduled.set(id, cb);
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    cancelledIds.push(id);
    scheduled.delete(id);
  };

  try {
    const listRef = {
      current: {
        scrollToIndex() {},
        getScrollableNode: () => fakeRoot,
      },
    };

    // Click 1 starts polling for u-1 (handle 1)
    assert.equal(
      scrollToAndHighlightReply({
        target: { messageId: "u-1", rowIndex: 0, previewText: "first", resolved: true },
        listRef,
        durationMs: 25,
      }),
      true,
    );
    assert.deepEqual([...scheduled.keys()], [1]);

    // Advance one frame while u-1 is still unmounted so it re-queues (handle 2)
    const firstPoll = scheduled.get(1);
    scheduled.delete(1);
    firstPoll();
    assert.deepEqual([...scheduled.keys()], [2]);
    const staleCallback = scheduled.get(2);

    // Rapid click 2 targets u-2 -> must cancel handle 2 and schedule handle 3
    assert.equal(
      scrollToAndHighlightReply({
        target: { messageId: "u-2", rowIndex: 2, previewText: "second", resolved: true },
        listRef,
        durationMs: 25,
      }),
      true,
    );
    assert.deepEqual(cancelledIds, [2]);
    assert.deepEqual([...scheduled.keys()], [3]);

    // Even if u-1 mounts and the stale callback somehow runs, u-1 must not be highlighted
    mountedA = true;
    mountedB = true;
    staleCallback();
    assert.equal(attrsA.has("data-trial-reply-highlight"), false);

    // Running the active poll highlights u-2 only
    const activePoll = scheduled.get(3);
    scheduled.delete(3);
    activePoll();
    assert.equal(attrsA.has("data-trial-reply-highlight"), false);
    assert.equal(attrsB.get("data-trial-reply-highlight"), "true");

    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(attrsB.has("data-trial-reply-highlight"), false);
  } finally {
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCaf;
  }
});

function makeFakeDomTextElement(textParts) {
  const attrs = new Map();
  const childNodes = textParts.map((text) => ({ nodeType: 3, nodeValue: text }));
  const ownerDocument = {
    createRange() {
      return {
        startContainer: null,
        startOffset: 0,
        endContainer: null,
        endOffset: 0,
        setStart(node, offset) {
          this.startContainer = node;
          this.startOffset = offset;
        },
        setEnd(node, offset) {
          this.endContainer = node;
          this.endOffset = offset;
        },
      };
    },
  };
  return {
    attrs,
    childNodes,
    element: {
      nodeType: 1,
      offsetWidth: 100,
      ownerDocument,
      childNodes,
      setAttribute(name, value) {
        attrs.set(name, value);
      },
      removeAttribute(name) {
        attrs.delete(name);
      },
    },
  };
}

test("pulseReplyHighlight highlights matched DOM excerpt via CSS.highlights and falls back when unmatched", async () => {
  const highlightsMap = new Map();
  class FakeHighlight {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }

  const originalCSS = globalThis.CSS;
  const originalHighlight = globalThis.Highlight;
  globalThis.CSS = {
    ...(originalCSS ?? {}),
    highlights: highlightsMap,
  };
  globalThis.Highlight = FakeHighlight;

  try {
    const { attrs, childNodes, element } = makeFakeDomTextElement([
      "1) Check Alpha deploy\n2) Review ",
      "Beta   PR #9",
      "\n3) Triage Gamma alerts",
    ]);

    // Sub-part match across normalized whitespace highlights via CSS.highlights, not full-message attr
    const range = findQuoteRangeInElement(element, "Review Beta PR #9");
    assert.ok(range);
    assert.equal(range.startContainer, childNodes[0]);
    assert.equal(range.startOffset, "1) Check Alpha deploy\n2) ".length);
    assert.equal(range.endContainer, childNodes[1]);
    assert.equal(range.endOffset, "Beta   PR #9".length);

    pulseReplyHighlight(element, 25, "Review Beta PR #9");
    assert.equal(attrs.has("data-trial-reply-highlight"), false);
    const active = highlightsMap.get(EXCERPT_HIGHLIGHT_NAME);
    assert.ok(active instanceof FakeHighlight);
    assert.equal(active.ranges.length, 1);
    assert.equal(active.ranges[0].startContainer, childNodes[0]);
    assert.equal(active.ranges[0].endContainer, childNodes[1]);

    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(highlightsMap.has(EXCERPT_HIGHLIGHT_NAME), false);

    // Unmatched excerpt falls back to full-message highlight attribute
    pulseReplyHighlight(element, 25, "non-existent excerpt");
    assert.equal(highlightsMap.has(EXCERPT_HIGHLIGHT_NAME), false);
    assert.equal(attrs.get("data-trial-reply-highlight"), "true");

    await new Promise((resolve) => setTimeout(resolve, 45));
    assert.equal(attrs.has("data-trial-reply-highlight"), false);
  } finally {
    globalThis.CSS = originalCSS;
    globalThis.Highlight = originalHighlight;
  }
});

test("AssistantReplyBlocks renders per-excerpt chips for multi-part replies to one user message and highlights each sub-part independently", async () => {
  const multiPartText =
    "Can you check Alpha deploy, review Beta PR #9, and triage Gamma alerts?";
  const timeline = [
    { kind: "message", message: { id: "u-multi", role: "user", text: multiPartText } },
    { kind: "message", message: { id: "a-multi", role: "assistant", text: "" } },
  ];

  const { attrs, childNodes, element } = makeFakeDomTextElement([multiPartText]);
  const fakeRoot = {
    querySelector(selector) {
      return selector === '[data-message-id="u-multi"][data-message-role="user"]' ? element : null;
    },
  };

  const scrollCalls = [];
  const listRef = {
    current: {
      scrollToIndex: (opts) => scrollCalls.push(opts),
      getScrollableNode: () => fakeRoot,
    },
  };

  const highlightsMap = new Map();
  class FakeHighlight {
    constructor(...ranges) {
      this.ranges = ranges;
    }
  }

  const originalCSS = globalThis.CSS;
  const originalHighlight = globalThis.Highlight;
  const originalRaf = globalThis.requestAnimationFrame;
  const originalCaf = globalThis.cancelAnimationFrame;
  const queuedFrames = [];

  globalThis.CSS = {
    ...(originalCSS ?? {}),
    highlights: highlightsMap,
  };
  globalThis.Highlight = FakeHighlight;
  globalThis.requestAnimationFrame = (cb) => {
    queuedFrames.push(cb);
    return queuedFrames.length;
  };
  globalThis.cancelAnimationFrame = () => {};

  try {
    const tree = AssistantReplyBlocks({
      text: [
        '[[reply:"Alpha deploy"]]',
        "Alpha is green.",
        '[[reply:id=u-multi "Beta PR #9"]]',
        "Beta PR #9 is ready.",
        "[[reply:id=u-multi]]",
        "All three items checked.",
      ].join("\n"),
      messageId: "a-multi",
      timelineEntries: timeline,
      listRef,
      renderMarkdown: (md) => ({ type: "ChatMarkdown", props: { text: md } }),
    });

    assert.equal(tree.props.children.length, 3);
    const chipAlpha = tree.props.children[0].props.children[0];
    const chipBeta = tree.props.children[1].props.children[0];
    const chipFull = tree.props.children[2].props.children[0];

    // Excerpt chips display their exact quoted excerpts; ID-only chip displays full message preview
    assert.equal(chipAlpha.props.children.props.children[1].props.children, "Alpha deploy");
    assert.equal(chipBeta.props.children.props.children[1].props.children, "Beta PR #9");
    assert.equal(chipFull.props.children.props.children[1].props.children, multiPartText);

    // Click chip 1 -> highlights "Alpha deploy"
    chipAlpha.props.onClick({ stopPropagation() {} });
    queuedFrames.shift()();
    const alphaHighlight = highlightsMap.get(EXCERPT_HIGHLIGHT_NAME);
    assert.ok(alphaHighlight);
    assert.equal(
      childNodes[0].nodeValue.slice(
        alphaHighlight.ranges[0].startOffset,
        alphaHighlight.ranges[0].endOffset,
      ),
      "Alpha deploy",
    );
    assert.equal(attrs.has("data-trial-reply-highlight"), false);

    // Click chip 2 -> replaces highlight with "Beta PR #9"
    chipBeta.props.onClick({ stopPropagation() {} });
    queuedFrames.shift()();
    const betaHighlight = highlightsMap.get(EXCERPT_HIGHLIGHT_NAME);
    assert.ok(betaHighlight);
    assert.equal(
      childNodes[0].nodeValue.slice(
        betaHighlight.ranges[0].startOffset,
        betaHighlight.ranges[0].endOffset,
      ),
      "Beta PR #9",
    );

    // Click chip 3 (ID-only, no quote) -> clears excerpt highlight and pulses full message
    chipFull.props.onClick({ stopPropagation() {} });
    queuedFrames.shift()();
    assert.equal(highlightsMap.has(EXCERPT_HIGHLIGHT_NAME), false);
    assert.equal(attrs.get("data-trial-reply-highlight"), "true");
    assert.equal(scrollCalls.length, 3);
  } finally {
    globalThis.CSS = originalCSS;
    globalThis.Highlight = originalHighlight;
    globalThis.requestAnimationFrame = originalRaf;
    globalThis.cancelAnimationFrame = originalCaf;
  }
});

test("extractWidgetDirectives strips pin/unpin directives outside code blocks and validates URL schemes", () => {
  const md = [
    "Pinned the status panel above the composer.",
    '[[pin-widget:id="status-feed" url="https://widgets.example.com/embed/feed" title="Tasks" height=48]]',
    "Inline example stays untouched: `[[pin-widget:id=\"code\" url=\"https://widgets.example.com/code\"]]`",
    "```markdown",
    '[[pin-widget:id="fenced" url="https://widgets.example.com/fenced"]]',
    "```",
    '[[pin-widget:id="xss" url="javascript:alert(1)"]]',
    '[[unpin-widget:id="old-widget"]]',
  ].join("\n");

  const result = extractWidgetDirectives(md, { messageId: "msg-1" });
  assert.equal(result.stripped, true);
  assert.equal(result.directives.length, 2);
  assert.deepEqual(result.directives[0], {
    key: "msg-1:0:pin:status-feed",
    action: "pin",
    payload: {
      widgetId: "status-feed",
      url: "https://widgets.example.com/embed/feed",
      title: "Tasks",
      height: 48,
    },
  });
  assert.deepEqual(result.directives[1], {
    key: "msg-1:1:unpin:old-widget",
    action: "unpin",
    payload: { widgetId: "old-widget" },
  });

  // Raw directives outside code blocks are stripped; code examples remain intact.
  assert.doesNotMatch(result.text, /status-feed/);
  assert.doesNotMatch(result.text, /old-widget/);
  assert.doesNotMatch(result.text, /javascript:alert/);
  assert.match(result.text, /`\[\[pin-widget:id="code"/);
  assert.match(result.text, /\[\[pin-widget:id="fenced"/);
});

test("extractWidgetDirectives suppresses incomplete trailing directive while streaming", () => {
  const partial = 'Working on it.\n[[pin-widget:id="feed" url="https://widgets.example.com/';
  const streaming = extractWidgetDirectives(partial, { isStreaming: true, messageId: "msg-s" });
  assert.equal(streaming.text, "Working on it.");
  assert.deepEqual(streaming.directives, []);

  const settled = extractWidgetDirectives(partial, { isStreaming: false, messageId: "msg-s" });
  assert.equal(settled.text, partial);
  assert.deepEqual(settled.directives, []);
});

test("AssistantReplyBlocks strips directives from markdown and applies chronological directives to pinnedStore", async () => {
  const store = createPinnedWidgetStore({ storage: null, windowImpl: null, documentImpl: null });
  const timeline = [
    {
      kind: "message",
      message: {
        id: "a-1",
        role: "assistant",
        text: 'First update.\n[[pin-widget:id="feed" url="https://widgets.example.com/feed" title="Feed"]]',
      },
    },
    {
      kind: "message",
      message: {
        id: "a-2",
        role: "assistant",
        text: 'Second update.\n[[pin-widget:id="feed" url="https://widgets.example.com/feed?v=2" title="Feed v2"]]',
      },
    },
  ];

  const collected = collectTimelineWidgetDirectives(timeline);
  assert.equal(collected.length, 2);

  let renderedMarkdown = null;
  AssistantReplyBlocks({
    jsx: (type, props) => ({ type, props }),
    text: timeline[1].message.text,
    messageId: "a-2",
    isStreaming: false,
    timelineEntries: timeline,
    chatKey: "env-1:thread-9",
    pinnedStore: store,
    renderMarkdown: (md) => {
      renderedMarkdown = md;
      return { type: "ChatMarkdown", props: { text: md } };
    },
  });

  assert.equal(renderedMarkdown, "Second update.");
  await new Promise((resolve) => queueMicrotask(resolve));

  const pinned = store.getForChat("env-1:thread-9");
  assert.equal(pinned.length, 1);
  assert.equal(pinned[0].widgetId, "feed");
  assert.equal(pinned[0].url, "https://widgets.example.com/feed?v=2");
  assert.equal(pinned[0].title, "Feed v2");

  // User unpins; re-rendering does not re-pin.
  store.unpin("env-1:thread-9", "feed");
  AssistantReplyBlocks({
    jsx: (type, props) => ({ type, props }),
    text: timeline[1].message.text,
    messageId: "a-2",
    isStreaming: false,
    timelineEntries: timeline,
    chatKey: "env-1:thread-9",
    pinnedStore: store,
    renderMarkdown: (md) => ({ type: "ChatMarkdown", props: { text: md } }),
  });
  await new Promise((resolve) => queueMicrotask(resolve));
  assert.equal(store.getForChat("env-1:thread-9").length, 0);
});

test("unwrapBacktickedLinks unwraps valid t3-thread:// and https:// inline backticked links", () => {
  const clusterUrl = "t3-thread://v2/f3837a5f-1d84-4e86-83e2-67f505c42446/mcp:launch:12f96e2b-3c4d-5e6f-7a8b-9c0d1e2f3a4b";
  const hoardUrl = "t3-thread://v2/f3837a5f-1d84-4e86-83e2-67f505c42446/thread%3Adelegated-task%3Acommand%3Amcp%3Aabc";
  const prUrl = "https://github.com/ThomasMcFarlane/t3-infinity/pull/110";

  assert.equal(
    unwrapBacktickedLinks(`\`[.cluster Orchestrator](${clusterUrl})\``),
    `[.cluster Orchestrator](${clusterUrl})`,
  );
  assert.equal(
    unwrapBacktickedLinks(`Check \`[HoardDB Orchestrator](${hoardUrl})\` and \`[PR #110](${prUrl})\`.`),
    `Check [HoardDB Orchestrator](${hoardUrl}) and [PR #110](${prUrl}).`,
  );

  // Trimmed whitespace inside single backticks
  assert.equal(
    unwrapBacktickedLinks(`\` [PR #110](${prUrl}) \``),
    `[PR #110](${prUrl})`,
  );

  // Nested/escaped brackets, balanced parens in URL, optional title
  assert.equal(
    unwrapBacktickedLinks("`[[v2] Report \\[final\\]](https://en.wikipedia.org/wiki/Foo_(bar))`"),
    "[[v2] Report \\[final\\]](https://en.wikipedia.org/wiki/Foo_(bar))",
  );
  assert.equal(
    unwrapBacktickedLinks('`[Docs](https://example.com/docs "Documentation")`'),
    '[Docs](https://example.com/docs "Documentation")',
  );

  // Lists, tables, blockquotes, and CRLF line endings
  const structured = [
    `- \`[PR #110](${prUrl})\``,
    `> \`[.cluster Orchestrator](${clusterUrl})\``,
    `| \`[PR #110](${prUrl})\` | ok |`,
  ].join("\r\n");
  assert.equal(
    unwrapBacktickedLinks(structured),
    [
      `- [PR #110](${prUrl})`,
      `> [.cluster Orchestrator](${clusterUrl})`,
      `| [PR #110](${prUrl}) | ok |`,
    ].join("\r\n"),
  );
});

test("unwrapBacktickedLinks preserves code blocks, multi-backtick spans, surrounding text, templates, and unsafe schemes", () => {
  const validThread = "t3-thread://v2/env-1/thread-123";
  const validHttps = "https://github.com/ThomasMcFarlane/t3-infinity/pull/110";

  const unchangedCases = [
    // Fenced code blocks (backtick, tilde, indented, blockquote)
    ["```markdown", `\`[Title](${validThread})\``, "```"].join("\n"),
    ["~~~md", `\`[PR](${validHttps})\``, "~~~"].join("\n"),
    ["  ```", `\`[PR](${validHttps})\``, "  ```"].join("\n"),
    ["> ```", `> \`[PR](${validHttps})\``, "> ```"].join("\n"),
    // HTML <pre> blocks (multi-line and single-line)
    ["<pre><code>", `\`[PR](${validHttps})\``, "</code></pre>"].join("\n"),
    `<pre><code>\`[PR](${validHttps})\`</code></pre>`,
    // Multi-backtick inline spans
    `\`\` \`[Title](${validThread})\` \`\``,
    `\`\`\` \`[PR](${validHttps})\` \`\`\``,
    // Surrounding text inside backticks
    `\`foo [Title](${validThread}) bar\``,
    `\`[PR](${validHttps}) extra\``,
    // Escaped opening backtick
    `\\\`[PR](${validHttps})\``,
    // Template / placeholder examples
    "`[Title](t3-thread://...)`",
    "`[label](https://...)`",
    "`[Title](t3-thread://v2/<env>/<id>)`",
    "`[Doc](https://example.com/{id})`",
    "`[Doc](https://example.com/a…b)`",
    "`[Doc](https://url)`",
    "`[Bad](t3-thread://mcp/123)`",
    // Unsafe / non-https schemes
    "`[XSS](javascript:alert(1))`",
    "`[Data](data:text/html,hi)`",
    "`[File](file:///etc/passwd)`",
    "`[Insecure](http://example.com/path)`",
    "`[VB](vbscript:msgbox(1))`",
    // Non-links and empty labels
    "`const x = 1`",
    "`[](https://example.com)`",
    "`[   ](https://example.com)`",
    "`[unclosed](https://example.com`",
  ];

  for (const sample of unchangedCases) {
    assert.equal(unwrapBacktickedLinks(sample), sample, `Should stay untouched: ${sample}`);
  }
});

test("unwrapBacktickedLinks handles B1/B2/B3/N2 review regressions", () => {
  const prUrl = "https://github.com/ThomasMcFarlane/t3-infinity/pull/113";
  const imgUrl = "https://ok.com/a.png";

  // B1: list-marker fences open properly and protect inner content without flipping state on close
  const orderedFence = [
    "1. ```md",
    `   \`[PR](${prUrl})\``,
    "   ```",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(orderedFence),
    [
      "1. ```md",
      `   \`[PR](${prUrl})\``,
      "   ```",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  const bulletFence = [
    "- ```sh",
    `  echo \`[PR](${prUrl})\``,
    "  ```",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(bulletFence),
    [
      "- ```sh",
      `  echo \`[PR](${prUrl})\``,
      "  ```",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  for (const prefix of ["* ", "+ ", "1) "]) {
    const fenced = [
      `${prefix}\`\`\`md`,
      `  \`[PR](${prUrl})\``,
      "  ```",
      `After \`[PR](${prUrl})\`.`,
    ].join("\n");
    assert.equal(
      unwrapBacktickedLinks(fenced),
      [
        `${prefix}\`\`\`md`,
        `  \`[PR](${prUrl})\``,
        "  ```",
        `After [PR](${prUrl}).`,
      ].join("\n"),
    );
  }

  // B1: blockquote depth must match when closing a fence
  const depthZeroFence = [
    "```md",
    "> ```",
    `\`[PR](${prUrl})\``,
    "```",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(depthZeroFence),
    [
      "```md",
      "> ```",
      `\`[PR](${prUrl})\``,
      "```",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  const depthOneFence = [
    "> ```md",
    "> > ```",
    `> \`[PR](${prUrl})\``,
    "> ```",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(depthOneFence),
    [
      "> ```md",
      "> > ```",
      `> \`[PR](${prUrl})\``,
      "> ```",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  // B1: multi-line multi-backtick spans inside a paragraph
  const multiLineDoubleTick = [
    "Start ``code",
    `with \`[PR](${prUrl})\` inside`,
    `end\`\` and \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(multiLineDoubleTick),
    [
      "Start ``code",
      `with \`[PR](${prUrl})\` inside`,
      `end\`\` and [PR](${prUrl}).`,
    ].join("\n"),
  );

  // Unclosed multi-backtick span follows CommonMark: literal `` when unmatched, stops at blank line boundary
  const unclosedDoubleTick = [
    "Start ``unclosed",
    `\`[PR](${prUrl})\``,
    "",
    `Next paragraph \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(unclosedDoubleTick),
    [
      "Start ``unclosed",
      `[PR](${prUrl})`,
      "",
      `Next paragraph [PR](${prUrl}).`,
    ].join("\n"),
  );

  // B1: 4-space and tab indented code blocks after a blank line
  const indentedCode = [
    "Intro paragraph.",
    "",
    `    \`[PR](${prUrl})\``,
    `\t\`[PR](${prUrl})\``,
    "",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(indentedCode),
    [
      "Intro paragraph.",
      "",
      `    \`[PR](${prUrl})\``,
      `\t\`[PR](${prUrl})\``,
      "",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  // Indented continuation of a paragraph (no blank line) still unwraps
  const paraContinuation = [
    "Intro paragraph",
    `    \`[PR](${prUrl})\``,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(paraContinuation),
    [
      "Intro paragraph",
      `    [PR](${prUrl})`,
    ].join("\n"),
  );

  // 2-space indented list continuation paragraph after blank line still unwraps
  const listContinuation = [
    "- item 1",
    "",
    `  \`[PR](${prUrl})\``,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(listContinuation),
    [
      "- item 1",
      "",
      `  [PR](${prUrl})`,
    ].join("\n"),
  );

  // B2: inline `<pre>` mention must not disable unwrapping for the rest of the message
  const inlinePreMention = `I fixed \`<pre>\` handling.\n\nSee \`[PR](${prUrl})\`.`;
  assert.equal(
    unwrapBacktickedLinks(inlinePreMention),
    `I fixed \`<pre>\` handling.\n\nSee [PR](${prUrl}).`,
  );

  // Leading-space <pre> block (<=3 spaces) still blocks unwrapping until </pre>
  const leadingSpacePre = [
    "   <pre>",
    `\`[PR](${prUrl})\``,
    "   </pre>",
    `After \`[PR](${prUrl})\`.`,
  ].join("\n");
  assert.equal(
    unwrapBacktickedLinks(leadingSpacePre),
    [
      "   <pre>",
      `\`[PR](${prUrl})\``,
      "   </pre>",
      `After [PR](${prUrl}).`,
    ].join("\n"),
  );

  // B3: unsafe labels containing `](`, `![`, or `<`, and opening backtick after unescaped `!`
  const b3Unchanged = [
    `\`[![p](http://tracker.example/x.png)](${prUrl})\``,
    `\`[[a](javascript:alert(1))](${prUrl})\``,
    `\`[<img src=x onerror=alert(1)>](${prUrl})\``,
    `Look!\`[x](${imgUrl})\``,
    `Look!\\\\!\`[x](${imgUrl})\``,
  ];
  for (const sample of b3Unchanged) {
    assert.equal(unwrapBacktickedLinks(sample), sample, `Should stay untouched: ${sample}`);
  }
  assert.equal(
    unwrapBacktickedLinks(`Look!\\!\`[x](${imgUrl})\``),
    `Look!\\![x](${imgUrl})`,
  );

  // N2: backslash at end of a code span must not escape its closing backtick
  assert.equal(
    unwrapBacktickedLinks(`\`C:\\\` and \`[x](${prUrl})\``),
    `\`C:\\\` and [x](${prUrl})`,
  );
  assert.equal(
    unwrapBacktickedLinks(`\`C:\\\\\` and \`[x](${prUrl})\``),
    `\`C:\\\\\` and [x](${prUrl})`,
  );
  // Escaped opening backtick still stays untouched; double-backslash before opener unwraps
  assert.equal(
    unwrapBacktickedLinks(`\\\`[PR](${prUrl})\``),
    `\\\`[PR](${prUrl})\``,
  );
  assert.equal(
    unwrapBacktickedLinks(`\\\\\`[PR](${prUrl})\``),
    `\\\\[PR](${prUrl})`,
  );
});

test("unwrapBacktickedLinks skips spans containing newlines (R2-B1)", () => {
  const unchangedCases = [
    "See `\n[x](https://ok.com/a)` now.\nNext line.",
    "See `[x](https://ok.com/a)\n` now.\nNext line.",
    "`\n[x](https://ok.com/a)`",
    "See `\r\n[x](https://ok.com/a)` now.\r\nNext line.",
  ];

  for (const sample of unchangedCases) {
    assert.equal(unwrapBacktickedLinks(sample), sample, `Should stay untouched: ${JSON.stringify(sample)}`);
  }
});

test("unwrapBacktickedLinks handles large adversarial inputs in linear time", () => {
  const adversarial = [
    "`".repeat(100_000),
    "[".repeat(50_000) + "](".repeat(25_000),
    "`` `".repeat(15_000),
  ];

  for (const input of adversarial) {
    const start = performance.now();
    const out = unwrapBacktickedLinks(input);
    const elapsedMs = performance.now() - start;
    assert.equal(typeof out, "string");
    assert.ok(elapsedMs < 250, `Expected linear-time execution (<250ms), got ${elapsedMs.toFixed(1)}ms`);
  }
});

test("AssistantReplyBlocks unwraps backticked links before renderMarkdown in single and reply-chip blocks", () => {
  const threadUrl = "t3-thread://v2/env-1/mcp:launch:12f96e2b-3c4d-5e6f-7a8b-9c0d1e2f3a4b";
  const prUrl = "https://github.com/ThomasMcFarlane/t3-infinity/pull/110";

  // Single block (no reply marker)
  let singleRendered = null;
  AssistantReplyBlocks({
    jsx: (type, props) => ({ type, props }),
    text: `See \`[.cluster Orchestrator](${threadUrl})\` and \`[PR #110](${prUrl})\`.`,
    messageId: "a-1",
    renderMarkdown: (md) => {
      singleRendered = md;
      return { type: "ChatMarkdown", props: { text: md } };
    },
  });
  assert.equal(singleRendered, `See [.cluster Orchestrator](${threadUrl}) and [PR #110](${prUrl}).`);

  // Multi-block with reply marker: reply chip quote matching stays untouched, markdown body unwraps
  const renderedBlocks = [];
  AssistantReplyBlocks({
    jsx: (type, props) => ({ type, props }),
    text: `[[reply:id=u-1]]\nFixed in \`[PR #110](${prUrl})\`.\n\`\`\`\n\`[keep](${prUrl})\`\n\`\`\``,
    messageId: "a-2",
    timelineEntries: [{ kind: "message", message: { id: "u-1", role: "user", text: "Fix links" } }],
    renderMarkdown: (md) => {
      renderedBlocks.push(md);
      return { type: "ChatMarkdown", props: { text: md } };
    },
  });
  assert.deepEqual(renderedBlocks, [
    `Fixed in [PR #110](${prUrl}).\n\`\`\`\n\`[keep](${prUrl})\`\n\`\`\``,
  ]);
});

test("parseJevDroppedLine matches grouped and single forms and rejects non-markers (mo-qthgpc)", () => {
  assert.deepEqual(parseJevDroppedLine("[jev dropped 3 calls: Bash ×3]"), {
    kind: "grouped",
    count: 3,
    tool: null,
    detail: "Bash ×3",
    raw: "[jev dropped 3 calls: Bash ×3]",
  });

  assert.deepEqual(
    parseJevDroppedLine("  [jev dropped 4 calls: Bash ×2, mcp__momento__get_issue ×2]  "),
    {
      kind: "grouped",
      count: 4,
      tool: null,
      detail: "Bash ×2, mcp__momento__get_issue ×2",
      raw: "[jev dropped 4 calls: Bash ×2, mcp__momento__get_issue ×2]",
    },
  );

  assert.deepEqual(parseJevDroppedLine("[jev dropped 1 call: Read x1]"), {
    kind: "grouped",
    count: 1,
    tool: null,
    detail: "Read x1",
    raw: "[jev dropped 1 call: Read x1]",
  });

  assert.deepEqual(parseJevDroppedLine("[JEV dropped 2 calls]"), {
    kind: "grouped",
    count: 2,
    tool: null,
    detail: "",
    raw: "[JEV dropped 2 calls]",
  });

  const longPath =
    "cat >> /home/Storage/Projects/repositories/.data/_scratch/opus-takeover-20261231/notes[0].md";
  assert.deepEqual(parseJevDroppedLine(`[jev dropped Bash: ${longPath}]`), {
    kind: "single",
    count: 1,
    tool: "Bash",
    detail: longPath,
    raw: `[jev dropped Bash: ${longPath}]`,
  });

  // Non-matching normal bracketed text and markdown links must be untouched.
  const nonMatches = [
    "[info]",
    "[text](https://example.com)",
    "`[jev dropped 3 calls: Bash ×3]`",
    "Inline mention of [jev dropped 3 calls: Bash ×3] inside prose.",
    "[jev dropped something without colon]",
    "[[reply:id=u-1]]",
    "[TODO: check later]",
    "    [jev dropped 3 calls: Bash ×3]",
    "\t[jev dropped Bash: foo]",
  ];
  for (const sample of nonMatches) {
    assert.equal(parseJevDroppedLine(sample), null, `Must not match: ${sample}`);
  }
});

test("parseJevDroppedLine rejects long whitespace-only inputs in linear time (mo-qthgpc)", () => {
  const pathological = `[jev dropped${" ".repeat(2000)}x]`;
  const start = performance.now();
  const result = parseJevDroppedLine(pathological);
  const elapsedMs = performance.now() - start;
  assert.equal(result, null);
  assert.ok(elapsedMs < 20, `expected < 20ms, got ${elapsedMs.toFixed(2)}ms`);
});

test("extractJevDroppedLines preserves blank lines inside fenced code and <pre> blocks (mo-qthgpc)", () => {
  const input = [
    "[jev dropped 3 calls: Bash ×3]",
    "",
    "Before code.",
    "",
    "```python",
    "a = 1",
    "",
    "",
    "b = 2",
    "```",
    "",
    "<pre>",
    "a = 1",
    "",
    "",
    "b = 2",
    "</pre>",
    "",
    "    [jev dropped 5 calls: IndentedCode ×5]",
    "",
    "After code.",
  ].join("\n");

  const extracted = extractJevDroppedLines(input);
  assert.equal(extracted.items.length, 1);
  assert.equal(extracted.totalCalls, 3);
  assert.equal(
    extracted.text,
    [
      "Before code.",
      "",
      "```python",
      "a = 1",
      "",
      "",
      "b = 2",
      "```",
      "",
      "<pre>",
      "a = 1",
      "",
      "",
      "b = 2",
      "</pre>",
      "",
      "    [jev dropped 5 calls: IndentedCode ×5]",
      "",
      "After code.",
    ].join("\n"),
  );
});

test("extractJevDroppedLines preserves fenced code blocks, <pre>, and collapses blank gaps (mo-qthgpc)", () => {
  const input = [
    "[jev dropped 3 calls: Bash ×3]",
    "",
    "The two session commits are now on the PR branch with no conflicts.",
    "",
    "[jev dropped 4 calls: Bash ×2, mcp__momento__get_issue ×2]",
    "",
    "[jev dropped Bash: cat >> /home/Storage/Projects/repositories/.data/_scratch/opus-takeover-20261231...]",
    "",
    "```text",
    "[jev dropped 99 calls: FakeInsideFence ×99]",
    "```",
    "",
    "<pre>",
    "[jev dropped 88 calls: FakeInsidePre ×88]",
    "</pre>",
    "",
    "See [docs](https://example.com) and [info] for details.",
  ].join("\n");

  const extracted = extractJevDroppedLines(input);
  assert.equal(extracted.items.length, 3);
  assert.equal(extracted.totalCalls, 8);
  assert.equal(
    extracted.text,
    [
      "The two session commits are now on the PR branch with no conflicts.",
      "",
      "```text",
      "[jev dropped 99 calls: FakeInsideFence ×99]",
      "```",
      "",
      "<pre>",
      "[jev dropped 88 calls: FakeInsidePre ×88]",
      "</pre>",
      "",
      "See [docs](https://example.com) and [info] for details.",
    ].join("\n"),
  );
});

test("AssistantReplyBlocks collapses scattered [jev dropped] lines into one disclosure (mo-qthgpc)", () => {
  const makeJsx = () => ({
    jsx: (type, props, key) => ({ type, props: props ?? {}, key }),
    jsxs: (type, props, key) => ({ type, props: props ?? {}, key }),
  });

  // 1. Single dropped line with no prose: renders disclosure directly, skips renderMarkdown("").
  let singleMdCalls = 0;
  const singleOnly = AssistantReplyBlocks({
    jsx: makeJsx(),
    text: "[jev dropped Bash: cat >> /home/Storage/Projects/repositories/.data/_scratch/opus-takeover-20261231...]",
    messageId: "m-single",
    locale: "en-GB",
    renderMarkdown: () => {
      singleMdCalls += 1;
      return { type: "ChatMarkdown", props: {} };
    },
  });
  assert.equal(singleMdCalls, 0);
  assert.equal(singleOnly.type, "details");
  assert.equal(singleOnly.props["data-t3-jev-dropped"], "true");
  assert.equal(singleOnly.props["data-t3-jev-dropped-count"], "1");
  assert.equal(singleOnly.props["data-t3-jev-dropped-entries"], "1");
  assert.equal(singleOnly.props.open, undefined, "must be collapsed by default");
  const singleSummary = singleOnly.props.children[0];
  assert.equal(singleSummary.type, "summary");
  assert.equal(singleSummary.props.children[1].props.children, "1 dropped tool call");

  // 2. Multiple grouped + single lines interleaved with prose.
  const renderedMarkdown = [];
  const multi = AssistantReplyBlocks({
    jsx: makeJsx(),
    text: [
      "[jev dropped 3 calls: Bash ×3]",
      "",
      "Progress note one.",
      "",
      "[jev dropped 4 calls: Bash ×2, mcp__momento__get_issue ×2]",
      "",
      "Progress note two.",
      "",
      "[jev dropped 3 calls: mcp__t3-code__t3_thread_read ×1, mcp__t3-code__t3_thread_list ×1, mcp__t3-code__t3_project_list ×1]",
    ].join("\n"),
    messageId: "m-multi",
    locale: "en-GB",
    renderMarkdown: (md) => {
      renderedMarkdown.push(md);
      return { type: "ChatMarkdown", props: { text: md } };
    },
  });
  assert.equal(multi.type, "div");
  assert.equal(multi.props.children.length, 2, "one collapsed summary + one markdown block");
  const details = multi.props.children[0];
  assert.equal(details.type, "details");
  assert.equal(details.props["data-t3-jev-dropped-count"], "10");
  assert.equal(details.props["data-t3-jev-dropped-entries"], "3");
  assert.equal(details.props.children[0].props.children[1].props.children, "10 dropped tool calls (3 entries)");
  assert.equal(details.props.children[1].props.children.length, 3);
  assert.deepEqual(renderedMarkdown, ["Progress note one.\n\nProgress note two."]);

  // 3. Message with NO [jev dropped] lines and NO reply markers keeps zero wrapper nodes.
  const plain = AssistantReplyBlocks({
    jsx: makeJsx(),
    text: "Normal reply with [info] and [link](https://example.com).",
    messageId: "m-plain",
    renderMarkdown: (md) => ({ type: "ChatMarkdown", props: { text: md } }),
  });
  assert.equal(plain.type, "ChatMarkdown");
  assert.equal(plain.props.text, "Normal reply with [info] and [link](https://example.com).");

  // 4. Reply markers + scattered [jev dropped] lines across blocks collapse into ONE disclosure.
  const withReplies = AssistantReplyBlocks({
    jsx: makeJsx(),
    text: [
      "[[reply:id=u-1]]",
      "[jev dropped 2 calls: Bash ×2]",
      "First answer.",
      "[[reply:id=u-2]]",
      "[jev dropped 3 calls: Read ×3]",
      "Second answer.",
    ].join("\n"),
    messageId: "m-replies",
    locale: "en-GB",
    timelineEntries: makeTimeline(),
    renderMarkdown: (md) => ({ type: "ChatMarkdown", props: { text: md } }),
  });
  const replyDetails = withReplies.props.children.filter((c) => c?.type === "details");
  assert.equal(replyDetails.length, 1);
  assert.equal(replyDetails[0].props["data-t3-jev-dropped-count"], "5");
  assert.equal(replyDetails[0].props["data-t3-jev-dropped-entries"], "2");
});

test("jev dropped disclosure supports en-GB and th locales and prevents horizontal overflow (mo-qthgpc)", () => {
  assert.equal(resolveJevDroppedLocale("en-GB"), "en-GB");
  assert.equal(resolveJevDroppedLocale("en-US"), "en-GB");
  assert.equal(resolveJevDroppedLocale("th"), "th");
  assert.equal(resolveJevDroppedLocale("th-TH"), "th");

  const makeJsx = () => ({
    jsx: (type, props, key) => ({ type, props: props ?? {}, key }),
    jsxs: (type, props, key) => ({ type, props: props ?? {}, key }),
  });
  const dropped = extractJevDroppedLines(
    "[jev dropped 3 calls: Bash ×3]\n[jev dropped 2 calls: Read ×2]",
  );

  const thNode = renderJevDroppedSummary(makeJsx(), dropped, { locale: "th-TH" });
  assert.equal(thNode.props["data-t3-jev-dropped-locale"], "th");
  assert.equal(
    thNode.props.children[0].props.children[1].props.children,
    "การเรียกเครื่องมือที่ถูกตัดออก 5 รายการ (2 บรรทัด)",
  );

  const thSingle = renderJevDroppedSummary(
    makeJsx(),
    extractJevDroppedLines("[jev dropped Read: foo]"),
    { locale: "th" },
  );
  assert.equal(
    thSingle.props.children[0].props.children[1].props.children,
    "การเรียกเครื่องมือที่ถูกตัดออก 1 รายการ",
  );

  const css = readFileSync(new URL("../src/reply-chips.css", import.meta.url), "utf8");
  const start = css.indexOf(".t3-jev-dropped {");
  assert.ok(start >= 0, "reply-chips.css must define .t3-jev-dropped styles");
  const jevCss = css.slice(start);
  assert.ok(jevCss.includes("min-width: 0"), "must include min-width: 0");
  assert.ok(jevCss.includes("overflow-x: hidden"), "must clip horizontal overflow");
  assert.ok(jevCss.includes("text-overflow: ellipsis"), "must ellipsis long summary labels");
  assert.ok(jevCss.includes("overflow-wrap: anywhere"), "must wrap long paths inside expanded items");
  assert.equal(/border-left:\s*[34]px\s+solid/i.test(jevCss), false, "must not use thick left accent borders");
});

test("mo-qti048: sent-message reply marker after tool block renders chip and resolves only prior user messages", () => {
  const sentText = [
    '[[reply:"what is our ETA now?"]]',
    "",
    "- **HQ0 saving again:** about 16:00 ICT (09:00 UK)",
    "- **HQ1 saving again:** about 16:30 ICT (09:30 UK)",
    "- **Both fully copied to D1 and compared:** about 20:00 to 21:00 ICT (13:00 to 14:00 UK)",
  ].join("\n");

  const entries = [
    { kind: "message", message: { id: "u-eta", role: "user", text: "So, with the updated plan, what is our ETA now?" } },
    { kind: "message", message: { id: "a-pre", role: "assistant", text: "CI on the old commit has finished." } },
    { kind: "work", id: "w-1" },
    { kind: "sent-message", id: "sm-eta", text: sentText },
    { kind: "message", message: { id: "u-later", role: "user", text: "Later: what is our ETA now?" } },
  ];

  // Resolves strictly against prior user messages (u-eta, not u-later).
  const blocks = parseReplyBlocks(sentText);
  assert.equal(blocks.length, 1);
  assert.deepEqual(blocks[0].reply, { id: null, quote: "what is our ETA now?" });
  assert.equal(blocks[0].markdown.startsWith("- **HQ0 saving again:**"), true);
  assert.equal(blocks[0].markdown.includes("[[reply:"), false);

  const resolved = resolveReplyTarget(blocks[0].reply, entries, "sm-eta");
  assert.deepEqual(resolved, {
    messageId: "u-eta",
    rowIndex: 0,
    previewText: "what is our ETA now?",
    quote: "what is our ETA now?",
    resolved: true,
  });

  // Unresolved when no prior user message contains the quote.
  const unresolved = resolveReplyTarget(blocks[0].reply, entries.slice(1), "sm-eta");
  assert.equal(unresolved.resolved, false);
  assert.equal(unresolved.messageId, null);
  assert.equal(unresolved.previewText, "what is our ETA now?");

  // AssistantReplyBlocks renders a resolved chip for the streaming and finalized states.
  const makeJsx = (type, props, key) => ({ type, props: props ?? {}, key });
  for (const isStreaming of [true, false]) {
    const renderedMd = [];
    const tree = AssistantReplyBlocks({
      jsx: { jsx: makeJsx, jsxs: makeJsx },
      text: sentText,
      messageId: "sm-eta",
      isStreaming,
      timelineEntries: entries,
      renderMarkdown: (md) => {
        renderedMd.push(md);
        return { type: "ChatMarkdown", props: { text: md } };
      },
    });
    assert.equal(tree.props["data-trial-reply-blocks"], "true");
    const block = tree.props.children[0];
    const [chip, body] = block.props.children;
    assert.equal(chip.type, "button");
    assert.equal(chip.props["data-trial-reply-chip"], "true");
    assert.equal(chip.props["data-trial-reply-resolved"], "true");
    assert.equal(chip.props["data-trial-reply-target-id"], "u-eta");
    assert.equal(chip.props.disabled, false);
    assert.equal(body.type, "ChatMarkdown");
    assert.equal(renderedMd.length, 1);
    assert.equal(renderedMd[0].includes("[[reply:"), false);
    assert.equal(renderedMd[0].includes("HQ0 saving again"), true);
  }
});
