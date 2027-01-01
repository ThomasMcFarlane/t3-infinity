import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  MAX_TABLE_CELLS,
  MAX_TABLE_COLUMNS,
  computeMobileTableColumnWidths,
  parseInlineMarkdown,
  parseMarkdownBlocks,
  parseTableDelimiterRow,
  splitTableRow,
} from "../overlay/apps/mobile/src/features/infinity/markdown.ts";

const INFINITY_DIR = new URL(
  "../overlay/apps/mobile/src/features/infinity/",
  import.meta.url,
);

test("mo-1cygtj mobile: parseMarkdownBlocks parses GFM pipe table with alignments, inline markdown, and escaped pipes", () => {
  const md = [
    "| Feature | Status | Score |",
    "| :--- | :---: | ---: |",
    "| **Tables** | `ok` | ~~10~~ 95 |",
    "| Escaped \\| pipe | [Docs](https://example.com) | 100 |",
    "| `a\\|b` code | plain | 42 |",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks.length, 1);
  const table = blocks[0];
  assert.equal(table.type, "table");
  assert.deepEqual(table.alignments, ["left", "center", "right"]);
  assert.equal(table.headers.length, 3);
  assert.equal(table.rows.length, 3);

  assert.deepEqual(table.headers[0], [{ type: "text", text: "Feature" }]);
  assert.deepEqual(table.headers[1], [{ type: "text", text: "Status" }]);
  assert.deepEqual(table.headers[2], [{ type: "text", text: "Score" }]);

  assert.deepEqual(table.rows[0][0], [
    { type: "bold", children: [{ type: "text", text: "Tables" }] },
  ]);
  assert.deepEqual(table.rows[0][1], [{ type: "code", text: "ok" }]);
  assert.deepEqual(table.rows[0][2], [
    { type: "strike", children: [{ type: "text", text: "10" }] },
    { type: "text", text: " 95" },
  ]);

  assert.deepEqual(table.rows[1][0], [{ type: "text", text: "Escaped | pipe" }]);
  assert.deepEqual(table.rows[1][1], [
    { type: "link", text: "Docs", href: "https://example.com" },
  ]);
  assert.deepEqual(table.rows[2][0], [
    { type: "code", text: "a|b" },
    { type: "text", text: " code" },
  ]);
});

test("mo-1cygtj mobile: supports tables without outer pipes, uneven columns, and <br> line breaks", () => {
  const md = [
    "Key | Value | Note",
    "--- | :---: | ---:",
    "Alpha | 1",
    "Beta | 2 | line1<br>line2 | extra",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks.length, 1);
  const table = blocks[0];
  assert.equal(table.type, "table");
  assert.deepEqual(table.alignments, ["left", "center", "right"]);
  assert.equal(table.rows.length, 2);
  assert.equal(table.rows[0].length, 3);
  assert.deepEqual(table.rows[0][2], []);
  assert.equal(table.rows[1].length, 3);
  assert.deepEqual(table.rows[1][2], [{ type: "text", text: "line1\nline2" }]);
});

test("mo-1cygtj mobile: malformed pipe lines gracefully fall back to paragraph", () => {
  const mismatch = ["| A | B |", "| --- |", "| 1 | 2 |"].join("\n");
  const blocks1 = parseMarkdownBlocks(mismatch);
  assert.equal(blocks1.length, 1);
  assert.equal(blocks1[0].type, "paragraph");

  const noDelimiter = ["| A | B |", "| 1 | 2 |"].join("\n");
  const blocks2 = parseMarkdownBlocks(noDelimiter);
  assert.equal(blocks2.length, 1);
  assert.equal(blocks2[0].type, "paragraph");

  assert.equal(parseTableDelimiterRow("plain text"), null);
  assert.equal(parseTableDelimiterRow("---"), null);
  assert.deepEqual(parseTableDelimiterRow("| --- |"), ["left"]);
  assert.deepEqual(splitTableRow("| a \\| b | c\\|"), ["a | b", "c|"]);
});

test("mo-1cygtj mobile: paragraph stops cleanly at a following table", () => {
  const md = [
    "Intro paragraph line",
    "| H1 | H2 |",
    "| --- | --- |",
    "| C1 | C2 |",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks.length, 2);
  assert.equal(blocks[0].type, "paragraph");
  assert.equal(blocks[1].type, "table");
});

test("mo-1cygtj mobile: parses task lists, strikethrough, headings, code blocks, blockquote, and hr", () => {
  const md = [
    "# Heading One",
    "",
    "> Quoted ~~old~~ **new** text",
    "",
    "- [x] Done item",
    "- [ ] Open item",
    "- Plain item",
    "",
    "```ts",
    "const x = 1 | 2;",
    "```",
    "",
    "---",
  ].join("\n");

  const blocks = parseMarkdownBlocks(md);
  assert.deepEqual(
    blocks.map((b) => b.type),
    ["heading", "blockquote", "list", "code_block", "hr"],
  );
  assert.equal(blocks[0].level, 1);
  assert.equal(blocks[2].ordered, false);
  assert.equal(blocks[2].items[0].checked, true);
  assert.equal(blocks[2].items[0].marker, "☑");
  assert.equal(blocks[2].items[1].checked, false);
  assert.equal(blocks[2].items[1].marker, "☐");
  assert.equal(blocks[2].items[2].checked, undefined);
  assert.equal(blocks[2].items[2].marker, "•");
  assert.equal(blocks[3].lang, "ts");
  assert.equal(blocks[3].code, "const x = 1 | 2;");

  const inline = parseInlineMarkdown("keep ~~gone~~ and **bold**");
  assert.ok(inline.some((n) => n.type === "strike"));
  assert.ok(inline.some((n) => n.type === "bold"));
});

test("mo-1cygtj mobile: table parsing resists ReDoS on long adversarial delimiter lines", () => {
  const longDashes = `|${"-".repeat(5000)}|${":".repeat(5000)}|`;
  const start = Date.now();
  assert.equal(parseTableDelimiterRow(longDashes), null);
  assert.equal(parseMarkdownBlocks(`| a | b |\n${longDashes}`)[0].type, "paragraph");
  const elapsedMs = Date.now() - start;
  assert.ok(elapsedMs < 200, `Expected fast parse (<200ms), got ${elapsedMs}ms`);
});

test("mo-1cygtj mobile: computeMobileTableColumnWidths produces shared deterministic widths across header and rows", () => {
  const md = [
    "| ID | Description | Notes |",
    "| --- | --- | --- |",
    "| 1 | Short | ok |",
    "| 2 | **This is a much longer description** | line1<br>longest line in notes column<br>end |",
    "| 3 | x | [Docs](https://example.com) |",
  ].join("\n");
  const blocks = parseMarkdownBlocks(md);
  assert.equal(blocks.length, 1);
  const table = blocks[0];
  assert.equal(table.type, "table");

  const widths = computeMobileTableColumnWidths(table.headers, table.rows);
  assert.equal(widths.length, 3);
  // Short column clamps to minimum 88.
  assert.equal(widths[0], 88);
  // Longer columns scale beyond 88 and clamp at 240.
  assert.ok(widths[1] > widths[0], `expected col 1 (${widths[1]}) > col 0 (${widths[0]})`);
  assert.ok(widths[1] <= 240, `expected col 1 (${widths[1]}) <= 240`);
  assert.ok(widths[2] > widths[0], `expected col 2 (${widths[2]}) > col 0 (${widths[0]})`);
  assert.ok(widths[2] <= 240, `expected col 2 (${widths[2]}) <= 240`);

  // Verify very long single-line content clamps at 240.
  const longWidths = computeMobileTableColumnWidths(
    [[{ type: "text", text: "a".repeat(200) }]],
    [[[{ type: "text", text: "b" }]]],
  );
  assert.deepEqual(longWidths, [240]);

  const src = readFileSync(new URL("QuestionText.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /computeMobileTableColumnWidths\(block\.headers,\s*block\.rows\)/);
  assert.match(src, /width:\s*colWidths\[ci\]\s*\?\?\s*88/);
  assert.doesNotMatch(src, /minWidth:\s*88,\s*maxWidth:\s*220/);
});

test("mo-1cygtj mobile: adversarial wide table is bounded and rejected cleanly without OOM", () => {
  const header = `|${Array.from({ length: 400 }, () => "a").join("|")}|`;
  const delim = `|${Array.from({ length: 400 }, () => "---").join("|")}|`;
  const rows = Array.from({ length: 1000 }, () => "|").join("\n");
  const adversarial = `${header}\n${delim}\n${rows}`;
  assert.ok(adversarial.length > 4000);
  const start = Date.now();
  const blocks = parseMarkdownBlocks(adversarial);
  const elapsedMs = Date.now() - start;
  assert.ok(elapsedMs < 50, `Expected fast parse (<50ms), got ${elapsedMs}ms`);
  assert.ok(blocks.every((b) => b.type !== "table"), "must reject adversarial wide table");

  // Cell-count bound with valid column count (<= MAX_TABLE_COLUMNS)
  const cols = 40;
  const okHeader = `|${Array.from({ length: cols }, (_, idx) => `H${idx}`).join("|")}|`;
  const okDelim = `|${Array.from({ length: cols }, () => "---").join("|")}|`;
  const manyRows = Array.from({ length: Math.ceil(MAX_TABLE_CELLS / cols) + 5 }, () => "|").join("\n");
  const cellBounded = `${okHeader}\n${okDelim}\n${manyRows}`;
  assert.ok(MAX_TABLE_COLUMNS >= cols);
  const t2 = Date.now();
  const blocks2 = parseMarkdownBlocks(cellBounded);
  const elapsed2 = Date.now() - t2;
  assert.ok(elapsed2 < 50, `Expected fast cell-bounded parse (<50ms), got ${elapsed2}ms`);
  assert.ok(blocks2.every((b) => b.type !== "table"), "must reject table exceeding MAX_TABLE_CELLS");
});

test("mo-1cygtj mobile: preserves backslashes in paths and handles unmatched backticks in table cells", () => {
  assert.deepEqual(splitTableRow("| \\\\server\\share | a \\| b |"), [
    "\\\\server\\share",
    "a | b",
  ]);
  assert.deepEqual(splitTableRow("| 5` tall | b | c |"), ["5` tall", "b", "c"]);
  assert.deepEqual(splitTableRow("| `a | b` | c |"), ["`a | b`", "c"]);
});

test("mo-1cygtj mobile: QuestionText renders tables horizontally scrollable and blockquotes without thick left borders", () => {
  const src = readFileSync(new URL("QuestionText.tsx", INFINITY_DIR), "utf8");
  assert.match(src, /case "table":/);
  assert.match(src, /<ScrollView[\s\S]*?horizontal[\s\S]*?showsHorizontalScrollIndicator/);
  assert.match(src, /rounded-xl border border-input-border\/70 bg-subtle\/40/);
  assert.match(src, /bg-subtle\/90/);
  assert.match(src, /accessibilityRole="checkbox"/);
  assert.match(src, /rounded-lg border border-input-border\/60 bg-subtle\/40 px-3 py-2/);
  assert.doesNotMatch(src, /border-l-[234]/);
  assert.doesNotMatch(src, /borderLeftWidth/);

  const detailSrc = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");
  assert.match(detailSrc, /<QuestionText[^>]*className="text-sm leading-5 text-foreground"[^>]*>\s*\{currentContent\}\s*<\/QuestionText>/);

  const adrSrc = readFileSync(new URL("AdrDetail.tsx", INFINITY_DIR), "utf8");
  assert.match(adrSrc, /<QuestionText mdx=\{isMdxDocument\(editedMarkdown \|\| active\.summary \|\| ""\)\}>\s*\{editedMarkdown \|\| active\.summary \|\| copy\.mdrEmptyPreview\}\s*<\/QuestionText>/);
});

test("mo-1cygtj mobile: enforces per-document MAX_TABLE_CELLS budget across repeated tables", () => {
  const cols = 40;
  const rows = 99;
  const header = `|${Array.from({ length: cols }, (_, idx) => `H${idx}`).join("|")}|`;
  const delim = `|${Array.from({ length: cols }, () => "---").join("|")}|`;
  const body = Array.from({ length: rows }, (_, r) => `|${Array.from({ length: cols }, (_, c) => `r${r}c${c}`).join("|")}|`).join("\n");
  const singleTable = `${header}\n${delim}\n${body}`;
  const md = Array.from({ length: 11 }, () => singleTable).join("\n\n");

  const start = Date.now();
  const blocks = parseMarkdownBlocks(md);
  const elapsedMs = Date.now() - start;

  const tables = blocks.filter((b) => b.type === "table");
  const totalCells = tables.reduce((sum, t) => sum + t.headers.length + t.rows.reduce((rSum, r) => rSum + r.length, 0), 0);

  assert.equal(tables.length, 1, "only the first 40x100 table (4000 cells) fits in the per-document budget");
  assert.ok(totalCells <= MAX_TABLE_CELLS, `total table cells (${totalCells}) must not exceed MAX_TABLE_CELLS (${MAX_TABLE_CELLS})`);
  assert.equal(blocks.filter((b) => b.type === "paragraph").length, 10, "rejected tables must fall back to paragraphs");
  assert.ok(elapsedMs < 500, `Expected fast parse (<500ms), got ${elapsedMs}ms`);
});

test("mo-1cygtj mobile: rejected pipe-delimiter flood parses in linear time as paragraph", () => {
  const flood = "|-|\n".repeat(25000);
  const start = Date.now();
  const blocks = parseMarkdownBlocks(flood);
  const elapsedMs = Date.now() - start;

  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].type, "paragraph");
  assert.ok(elapsedMs < 500, `Expected linear-time parse (<500ms), got ${elapsedMs}ms`);
});
