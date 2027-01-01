import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isAllowedAttachmentMimeType,
  isMarkdownOrMdxAttachment,
  isMdxAttachment,
} from "../src/momento-api-client.mjs";
import {
  isMdxDocument,
  parseMdxFrontmatter,
  parseMdxJsxAttributes,
  renderQuestionMarkdown,
  stripMdxJsxComments,
} from "../src/native-bottom-pill.mjs";

function jsx(type, props = {}, key = undefined) {
  const { children, ...rest } = props ?? {};
  const normalizedChildren = children === undefined
    ? []
    : (Array.isArray(children) ? children : [children]);
  return { type, props: rest, key, children: normalizedChildren };
}

function findAll(node, predicate, out = []) {
  if (!node || typeof node !== "object") return out;
  if (predicate(node)) out.push(node);
  if (Array.isArray(node.children)) {
    for (const child of node.children) findAll(child, predicate, out);
  }
  return out;
}

function collectText(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(collectText).join("");
  if (typeof node === "object" && Array.isArray(node.children)) {
    return node.children.map(collectText).join("");
  }
  return "";
}

test("MDX MIME and filename helpers recognise text/mdx, application/mdx, text/x-mdx, and .mdx", () => {
  assert.equal(isAllowedAttachmentMimeType("text/mdx", "mdx"), true);
  assert.equal(isAllowedAttachmentMimeType("text/mdx; charset=utf-8", "mdx"), true);
  assert.equal(isAllowedAttachmentMimeType("application/mdx", "mdx"), true);
  assert.equal(isAllowedAttachmentMimeType("text/x-mdx", "mdx"), true);
  assert.equal(isAllowedAttachmentMimeType("text/mdx", "markdown"), true);
  assert.equal(isAllowedAttachmentMimeType("text/html", "mdx"), false);

  assert.equal(isMdxAttachment({ content_type: "text/mdx" }), true);
  assert.equal(isMdxAttachment({ filename: "guide.mdx" }), true);
  assert.equal(isMdxAttachment({ url: "/api/v1/attachments/abc.mdx?download=1" }), true);
  assert.equal(isMdxAttachment({ content_type: "text/markdown", filename: "notes.md" }), false);

  assert.equal(isMarkdownOrMdxAttachment({ content_type: "text/mdx" }), true);
  assert.equal(isMarkdownOrMdxAttachment({ content_type: "text/markdown" }), true);
  assert.equal(isMarkdownOrMdxAttachment({ filename: "README.md" }), true);
  assert.equal(isMarkdownOrMdxAttachment({ content_type: "image/png", filename: "a.png" }), false);
});

test("parseMdxFrontmatter extracts YAML metadata and preserves list items without misparsing leading HR", () => {
  const input = [
    "---",
    "title: \"Release Plan\"",
    "owner: Thomas",
    "tags:",
    "  - alpha",
    "  - beta",
    "status: draft",
    "---",
    "",
    "# Heading",
  ].join("\n");

  const parsed = parseMdxFrontmatter(input);
  assert.deepEqual(parsed.entries, [
    { key: "title", value: "Release Plan" },
    { key: "owner", value: "Thomas" },
    { key: "tags", value: "- alpha\n- beta" },
    { key: "status", value: "draft" },
  ]);
  assert.equal(parsed.body.trim(), "# Heading");
  assert.equal(isMdxDocument(input), true);
  assert.equal(isMdxDocument("Plain text", "doc.mdx"), true);

  // Ordinary leading horizontal rule followed by prose must NOT be parsed as frontmatter
  const hrDoc = "---\nJust some prose with no metadata.\n---\nMore text";
  const hrParsed = parseMdxFrontmatter(hrDoc);
  assert.equal(hrParsed.entries.length, 0);
  assert.equal(hrParsed.body, hrDoc);
  assert.equal(isMdxDocument(hrDoc), false);
});

test("stripMdxJsxComments strips closed MDX comments and never eats to EOF on unclosed comment", () => {
  const input = [
    "Before {/* secret comment */} after",
    "```mdx",
    "{/* keep inside code */}",
    "```",
    "`{/* keep inline */}`",
  ].join("\n");

  const cleaned = stripMdxJsxComments(input);
  assert.doesNotMatch(cleaned, /secret comment/);
  assert.match(cleaned, /keep inside code/);
  assert.match(cleaned, /keep inline/);

  const unclosed = "Start {/* unclosed comment and important trailing text";
  const unclosedOut = stripMdxJsxComments(unclosed);
  assert.match(unclosedOut, /important trailing text/);
});

test("Blocker 1: MDX is opt-in (default false) and unclosed <script> never drops trailing text", () => {
  const mdxSample = "<Callout type=\"warning\" title=\"Alert\">Body</Callout>";

  // Default (mdx: false) must NOT interpret MDX tags (used on approval cards)
  const defaultTree = renderQuestionMarkdown(jsx, mdxSample);
  assert.equal(findAll(defaultTree, (n) => n.props?.["data-t3-mdx-component"]).length, 0);

  // Opt-in (mdx: true) renders MDX components
  const mdxTree = renderQuestionMarkdown(jsx, mdxSample, { mdx: true });
  assert.equal(findAll(mdxTree, (n) => n.props?.["data-t3-mdx-component"] === "Callout").length, 1);

  // Unclosed <script> strips only the opening tag token, renders visible marker, keeps subsequent text
  const unclosedScript = "<script>Important text after unclosed script\n\nSecond paragraph";
  const scriptTree = renderQuestionMarkdown(jsx, unclosedScript, { mdx: true });
  const scriptText = collectText(scriptTree);
  assert.match(scriptText, /\[Blocked HTML element\]/);
  assert.match(scriptText, /Important text after unclosed script/);
  assert.match(scriptText, /Second paragraph/);
  assert.equal(findAll(scriptTree, (n) => n.type === "script").length, 0);

  // Check approval card call sites do NOT pass mdx: true
  const pillSrc = readFileSync(new URL("../src/native-bottom-pill.mjs", import.meta.url), "utf8");
  const approvalSectionStart = pillSrc.indexOf("mo-ap-summary");
  assert.ok(approvalSectionStart > 0);
  const approvalSlice = pillSrc.slice(approvalSectionStart, approvalSectionStart + 1200);
  assert.doesNotMatch(approvalSlice, /mdx\s*:\s*true/);
});

test("Blocker 2: one-line JSX tags never swallow trailing text or sibling tags", () => {
  const selfClosingWithTail = "<Badge label=\"Beta\" /> Release notes\n\nNext paragraph.";
  const t1 = renderQuestionMarkdown(jsx, selfClosingWithTail, { mdx: true });
  assert.equal(findAll(t1, (n) => n.props?.["data-t3-mdx-component"] === "Badge").length, 1);
  assert.match(collectText(t1), /Beta/);
  assert.match(collectText(t1), /Release notes/);
  assert.match(collectText(t1), /Next paragraph\./);

  const siblingBadges = "<Badge label=\"A\" /> <Badge label=\"B\" />\n\nAfter badges.";
  const t2 = renderQuestionMarkdown(jsx, siblingBadges, { mdx: true });
  assert.equal(findAll(t2, (n) => n.props?.["data-t3-mdx-component"] === "Badge").length, 2);
  assert.match(collectText(t2), /A/);
  assert.match(collectText(t2), /B/);
  assert.match(collectText(t2), /After badges\./);

  const pairedWithTail = "<Badge>New</Badge> Release notes";
  const t3 = renderQuestionMarkdown(jsx, pairedWithTail, { mdx: true });
  const badges = findAll(t3, (n) => n.props?.["data-t3-mdx-component"] === "Badge");
  assert.equal(badges.length, 1);
  assert.equal(collectText(badges[0]), "New");
  assert.match(collectText(t3), /Release notes/);
});

test("Blocker 3: nesting depth > 6 renders inner text instead of dropping it", () => {
  let nested = "Deepest inner text";
  for (let d = 0; d < 8; d += 1) {
    nested = `<Callout title="L${d}">\n${nested}\n</Callout>`;
  }
  const tree = renderQuestionMarkdown(jsx, nested, { mdx: true });
  assert.match(collectText(tree), /Deepest inner text/);
});

test("Blocker 4: ReDoS regression tests finish in under 50ms", () => {
  const inputs = [
    `import${" ".repeat(5000)}!`,
    "\n".repeat(65536),
    "{/*".repeat(2000),
    `export${" ".repeat(5000)}nothing`,
  ];
  for (const input of inputs) {
    const start = performance.now();
    isMdxDocument(input);
    stripMdxJsxComments(input);
    const elapsed = performance.now() - start;
    assert.ok(elapsed < 50, `Expected < 50ms, got ${elapsed.toFixed(2)}ms`);
  }
});

test("Blocker 5: multi-line opening tags, arrow functions in attrs, multi-line imports, and fenced closing tags", () => {
  const mdx = [
    "import {",
    "  Callout,",
    "  Badge,",
    "} from './ui'",
    "export const meta = {",
    "  draft: true,",
    "}",
    "",
    "<Callout",
    "  type=\"warning\"",
    "  title=\"Heads up\"",
    "  onClick={() => alert(1)}",
    ">",
    "Before fence.",
    "```mdx",
    "</Callout>",
    "```",
    "Still inside callout.",
    "</Callout>",
    "",
    "After callout.",
  ].join("\n");

  const tree = renderQuestionMarkdown(jsx, mdx, { mdx: true });
  const callouts = findAll(tree, (n) => n.props?.["data-t3-mdx-component"] === "Callout");
  assert.equal(callouts.length, 1);
  assert.equal(findAll(tree, (n) => n.type === "blockquote").length, 0, "Multi-line > must not leak as blockquote");
  assert.equal(findAll(tree, (n) => n.props?.["data-t3-mdx-imports"] === "true").length, 1);
  assert.match(collectText(callouts[0]), /Still inside callout\./);
  assert.match(collectText(tree), /After callout\./);
});

test("isMdxDocument avoids false positives on fenced code, generics, and prose export", () => {
  assert.equal(isMdxDocument("Use Promise<Response> for async fetches."), false);
  assert.equal(isMdxDocument("export data to CSV manually"), false);
  assert.equal(isMdxDocument("```tsx\nimport React from 'react'\n<Badge />\n```"), false);
  assert.equal(isMdxDocument("export const x = 1"), true);
});

test("renderQuestionMarkdown renders MDX frontmatter, imports, callouts, cards, accordions, and badges safely", () => {
  const mdx = [
    "---",
    "title: ADR Preview",
    "priority: P1",
    "---",
    "import { Callout } from './components'",
    "export const version = 2",
    "",
    "{/* hidden note */}",
    "",
    "<Badge label=\"Beta\" type=\"info\" />",
    "",
    "<Callout type=\"warning\" title=\"Check carefully\">",
    "Review **all** invariants.",
    "</Callout>",
    "",
    "<Accordion title=\"More details\">",
    "Inside accordion body.",
    "</Accordion>",
    "",
    "<Card title=\"Docs\" href=\"https://example.com/docs\">",
    "Safe card link.",
    "</Card>",
  ].join("\n");

  const tree = renderQuestionMarkdown(jsx, mdx, { mdx: true });
  assert.ok(tree, "Rendered tree exists");
  assert.equal(findAll(tree, (n) => n.props?.["data-t3-mdx-frontmatter"] === "true").length, 1);
  assert.equal(findAll(tree, (n) => n.props?.["data-t3-mdx-imports"] === "true").length, 1);
  assert.equal(findAll(tree, (n) => n.props?.["data-t3-mdx-component"] === "Badge").length, 1);
  assert.equal(findAll(tree, (n) => n.props?.["data-t3-mdx-component"] === "Callout").length, 1);
  assert.equal(findAll(tree, (n) => n.props?.["data-t3-mdx-component"] === "Accordion").length, 1);
  assert.equal(findAll(tree, (n) => n.props?.["data-t3-mdx-component"] === "Card").length, 1);

  const text = collectText(tree);
  assert.doesNotMatch(text, /hidden note/);
  assert.match(text, /ADR Preview/);
  assert.match(text, /Check carefully/);
  assert.match(text, /Beta/);
  assert.match(text, /Inside accordion body\./);

  const cardLinks = findAll(tree, (n) => n.type === "a");
  assert.equal(cardLinks.length, 1);
  assert.equal(cardLinks[0].props.href, "https://example.com/docs");
});

test("MDX parser blocks XSS tags, event handlers, javascript:/data: URLs, and never evaluates expressions", () => {
  const attrs = parseMdxJsxAttributes('title="Safe" onClick={() => alert(1)} dangerouslySetInnerHTML={{__html:"x"}} count={42}');
  assert.equal(attrs.title, "Safe");
  assert.equal(attrs.count, 42);
  assert.equal("onClick" in attrs, false);
  assert.equal("dangerouslySetInnerHTML" in attrs, false);

  const hostile = [
    "<script>alert(1)</script>",
    "<iframe src=\"https://evil.example\"></iframe>",
    "<Card title=\"Bad\" href=\"javascript:alert(1)\" onClick={alert(2)}>",
    "Body text",
    "</Card>",
    "<Card title=\"BadData\" href=\"data:text/html,<script>alert(1)</script>\">",
    "Data body",
    "</Card>",
  ].join("\n");

  const tree = renderQuestionMarkdown(jsx, hostile, { mdx: true });
  const text = collectText(tree);
  assert.doesNotMatch(text, /alert\(1\)/);
  assert.equal(findAll(tree, (n) => n.type === "script").length, 0);
  assert.equal(findAll(tree, (n) => n.type === "iframe").length, 0);
  assert.equal(findAll(tree, (n) => n.type === "a").length, 0, "Unsafe hrefs must not render anchor elements");
});

test("Blocker 6: web edit modal has Source/Preview toggle, i18n keys, chrome attr, and zero thick left borders", () => {
  const pillSrc = readFileSync(new URL("../src/native-bottom-pill.mjs", import.meta.url), "utf8");
  assert.match(pillSrc, /data-t3-pill-mdr-edit-view": "source"/);
  assert.match(pillSrc, /data-t3-pill-mdr-edit-view": "preview"/);
  assert.match(pillSrc, /data-t3-pill-mdr-modal-preview": "true"/);
  assert.match(pillSrc, /mdxMetadata:/);
  assert.match(pillSrc, /mdxImportsExports:/);
  assert.match(pillSrc, /mdxWarning:/);
  assert.match(pillSrc, /mdxTip:/);
  assert.match(pillSrc, /mdxNote:/);
  assert.match(pillSrc, /"data-t3-pill-md-chrome": "true"/);

  const css = readFileSync(new URL("../src/native-bottom-pill.css", import.meta.url), "utf8");
  const mdxStart = css.indexOf("/* MDX preview blocks");
  assert.ok(mdxStart >= 0, "Expected MDX preview CSS section");
  const mdxCss = css.slice(mdxStart, mdxStart + 4000);
  assert.doesNotMatch(mdxCss, /border-left\s*:\s*[2345]px\s+solid/i);
});
