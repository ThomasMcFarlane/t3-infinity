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

test("parseMdxFrontmatter extracts YAML metadata entries cleanly without broken horizontal rules", () => {
  const input = [
    "---",
    "title: \"Release Plan\"",
    "owner: Thomas",
    "status: draft",
    "---",
    "",
    "# Heading",
  ].join("\n");

  const parsed = parseMdxFrontmatter(input);
  assert.deepEqual(parsed.entries, [
    { key: "title", value: "Release Plan" },
    { key: "owner", value: "Thomas" },
    { key: "status", value: "draft" },
  ]);
  assert.equal(parsed.body.trim(), "# Heading");
  assert.equal(isMdxDocument(input), true);
  assert.equal(isMdxDocument("Plain text", "doc.mdx"), true);
});

test("stripMdxJsxComments strips MDX comments outside code blocks and preserves fenced code", () => {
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

  const tree = renderQuestionMarkdown(jsx, mdx);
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
  const attrs = parseMdxJsxAttributes('title="Safe" onClick={alert(1)} dangerouslySetInnerHTML={{__html:"x"}} count={42}');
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

  const tree = renderQuestionMarkdown(jsx, hostile);
  const text = collectText(tree);
  assert.doesNotMatch(text, /alert\(1\)/);
  assert.equal(findAll(tree, (n) => n.type === "script").length, 0);
  assert.equal(findAll(tree, (n) => n.type === "iframe").length, 0);
  assert.equal(findAll(tree, (n) => n.type === "a").length, 0, "Unsafe hrefs must not render anchor elements");
});

test("MDX CSS has zero thick left accent borders (border-left: 3px/4px solid)", () => {
  const css = readFileSync(new URL("../src/native-bottom-pill.css", import.meta.url), "utf8");
  const mdxStart = css.indexOf("/* MDX preview blocks");
  assert.ok(mdxStart >= 0, "Expected MDX preview CSS section");
  const mdxCss = css.slice(mdxStart, mdxStart + 4000);
  assert.doesNotMatch(mdxCss, /border-left\s*:\s*[2345]px\s+solid/i);
});
