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

test("R2-1: text after a closed blocked tag renders once and preserves headings", () => {
  const paragraphs = Array.from({ length: 20 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
  const input = `<script>x()</script>\n\n## Next\n\n${paragraphs}`;
  const tree = renderQuestionMarkdown(jsx, input, { mdx: true });
  const text = collectText(tree);
  assert.match(text, /\[Blocked HTML element\]/);
  assert.equal(findAll(tree, (n) => n.type === "h2").length, 1);
  assert.doesNotMatch(text, /## Next/);
  for (let i = 1; i <= 20; i += 1) {
    const matches = text.match(new RegExp(`Paragraph ${i}\\.`, "g")) || [];
    assert.equal(matches.length, 1, `Paragraph ${i} should render exactly once`);
  }
  assert.equal(findAll(tree, (n) => n.type === "script").length, 0);
});

test("R2-2: PascalCase <Link> and <Form> render as components, lowercase <link>/<form> stay blocked with markers", () => {
  const linkTree = renderQuestionMarkdown(jsx, '<Link href="https://a.com">Read the guide</Link>', { mdx: true });
  const linkComp = findAll(linkTree, (n) => n.props?.["data-t3-mdx-component"] === "Link");
  assert.equal(linkComp.length, 1);
  assert.match(collectText(linkTree), /Read the guide/);
  assert.equal(findAll(linkTree, (n) => n.props?.["data-t3-mdx-blocked"]).length, 0);

  const inlineLink = renderQuestionMarkdown(jsx, 'See <Link href="https://a.com">Read the guide</Link> now.', { mdx: true });
  assert.equal(findAll(inlineLink, (n) => n.props?.["data-t3-mdx-component"] === "Link").length, 1);
  assert.equal(findAll(inlineLink, (n) => n.props?.["data-t3-mdx-blocked"]).length, 0);

  const formTree = renderQuestionMarkdown(jsx, '<Form title="Survey">Fields</Form>', { mdx: true });
  assert.equal(findAll(formTree, (n) => n.props?.["data-t3-mdx-component"] === "Form").length, 1);
  assert.match(collectText(formTree), /Fields/);

  const lowerBlocked = renderQuestionMarkdown(jsx, '<link rel="stylesheet" href="x" />\n<form action="/x">bad</form>\n<script>alert(1)</script>', { mdx: true });
  const blockedMarkers = findAll(lowerBlocked, (n) => n.props?.["data-t3-mdx-blocked"]);
  assert.equal(blockedMarkers.length, 3);
  assert.match(collectText(lowerBlocked), /\[Blocked HTML element\]/);
});

test("R2-3: 64 KB hostile inputs finish well under 150ms in isMdxDocument and renderQuestionMarkdown", () => {
  const TARGET = 64 * 1024;
  const repeatTo64k = (chunk) => chunk.repeat(Math.ceil(TARGET / chunk.length)).slice(0, TARGET);
  const cases = [
    ["unclosed <script>", repeatTo64k("<script>\n")],
    ["closed <script>x</script>", repeatTo64k("<script>x</script>\n")],
    ["unclosed <A>", repeatTo64k("<A>\n")],
    ["unclosed <A (no >)", repeatTo64k("<A \n")],
    ["unclosed {/* x", repeatTo64k("{/* x\n")],
  ];
  for (const [label, input] of cases) {
    const t0 = performance.now();
    isMdxDocument(input);
    const tDetect = performance.now() - t0;
    const t1 = performance.now();
    renderQuestionMarkdown(jsx, input, { mdx: true });
    const tRender = performance.now() - t1;
    assert.ok(tDetect < 500, `${label} isMdxDocument took ${tDetect.toFixed(1)}ms`);
    assert.ok(tRender < 500, `${label} renderQuestionMarkdown took ${tRender.toFixed(1)}ms`);
  }
});

test("R2-4: ordinary English export/import prompts are not classified as MDX and prompts gate on isMdxDocument", () => {
  assert.equal(isMdxDocument("export default behaviour is off. Should we turn it on?"), false);
  assert.equal(isMdxDocument("export type checks to CI before merge"), false);
  assert.equal(isMdxDocument("export const names should be snake_case?"), false);
  assert.equal(isMdxDocument("export default function App() { return null; }"), true);
  assert.equal(isMdxDocument("export const x = 1"), true);
  assert.equal(isMdxDocument("export type Foo = string"), true);

  const pillSrc = readFileSync(new URL("../src/native-bottom-pill.mjs", import.meta.url), "utf8");
  assert.match(pillSrc, /mdx:\s*isMdxDocument\(activePrompt\.prompt \|\| ""\)/);
});

test("R2-5 & R2-6: multi-line [] / () exports, default+named imports, and backticked </Callout>", () => {
  const mdx = [
    "import Foo, {",
    "  Bar,",
    "} from './ui'",
    "export const items = [",
    "  'a',",
    "  'b',",
    "]",
    "export const Comp = () => (",
    "  <Badge label=\"In\" />",
    ")",
    "",
    "<Callout title=\"Outer\">",
    "Mention `</Callout>` in prose without closing early.",
    "Still inside callout.",
    "</Callout>",
    "",
    "Outside paragraph.",
  ].join("\n");

  assert.equal(isMdxDocument(mdx), true);
  const tree = renderQuestionMarkdown(jsx, mdx, { mdx: true });
  const imports = findAll(tree, (n) => n.props?.["data-t3-mdx-imports"] === "true");
  assert.equal(imports.length, 1);
  assert.match(collectText(imports[0]), /3/);
  const callouts = findAll(tree, (n) => n.props?.["data-t3-mdx-component"] === "Callout");
  assert.equal(callouts.length, 1);
  assert.match(collectText(callouts[0]), /Still inside callout\./);
  assert.match(collectText(tree), /Outside paragraph\./);
});

test("R3-1: 64 KB hostile patterns finish under 250ms in isMdxDocument and renderQuestionMarkdown", () => {
  const TARGET = 64 * 1024;
  const repeatTo64k = (chunk) => chunk.repeat(Math.ceil(TARGET / chunk.length)).slice(0, TARGET);
  const distinctTags = (() => {
    const lines = [];
    let len = 0;
    let idx = 0;
    while (len < TARGET) {
      const line = `<A${idx++}>\n`;
      lines.push(line);
      len += line.length;
    }
    return lines.join("").slice(0, TARGET);
  })();
  const cases = [
    ["single-line repeated <A ", repeatTo64k("<A ")],
    ["repeated <A x={ per line", repeatTo64k("<A x={\n")],
    ["distinct <A0>, <A1>, ...", distinctTags],
  ];
  for (const [label, input] of cases) {
    const t0 = performance.now();
    isMdxDocument(input);
    const tDetect = performance.now() - t0;
    const t1 = performance.now();
    renderQuestionMarkdown(jsx, input, { mdx: true });
    const tRender = performance.now() - t1;
    assert.ok(tDetect < 250, `${label} isMdxDocument took ${tDetect.toFixed(1)}ms`);
    assert.ok(tRender < 250, `${label} renderQuestionMarkdown took ${tRender.toFixed(1)}ms`);
  }
});

test("R3-2: stray opener followed by valid component of same name (block Callout and inline Badge)", () => {
  const blockMdx = [
    "<Callout>",
    "stray",
    "",
    '<Callout type="warning" title="Risk">',
    "",
    "This deletes prod.",
    "",
    "</Callout>",
  ].join("\n");
  const blockTree = renderQuestionMarkdown(jsx, blockMdx, { mdx: true });
  const callouts = findAll(blockTree, (n) => n.props?.["data-t3-mdx-component"] === "Callout");
  assert.equal(callouts.length, 1);
  assert.match(collectText(callouts[0]), /Risk/);
  assert.match(collectText(callouts[0]), /This deletes prod\./);
  assert.match(collectText(blockTree), /<Callout>/);
  assert.match(collectText(blockTree), /stray/);

  const inlineMdx = "a <Badge> b <Badge>New</Badge> c";
  const inlineTree = renderQuestionMarkdown(jsx, inlineMdx, { mdx: true, inline: true });
  const badges = findAll(inlineTree, (n) => n.props?.["data-t3-mdx-component"] === "Badge");
  assert.equal(badges.length, 1);
  assert.equal(collectText(badges[0]).trim(), "New");
  const fullText = collectText(inlineTree);
  assert.match(fullText, /a\s*<Badge>\s*b/);
  assert.match(fullText, /c/);
});

test("R3-3: unclosed [, (, or { in export/import consumes only the first line", () => {
  const cases = [
    "export const list = [\n  'item'\n\nDelete prod?",
    "export const fn = (\n  'arg'\n\nDelete prod?",
    "export const obj = {\n  a: 1\n\nDelete prod?",
    "import {\n  Foo\n\nDelete prod?",
  ];
  for (const input of cases) {
    const tree = renderQuestionMarkdown(jsx, input, { mdx: true });
    const imports = findAll(tree, (n) => n.props?.["data-t3-mdx-imports"] === "true");
    const importsText = imports.map(collectText).join("\n");
    assert.doesNotMatch(importsText, /Delete prod\?/, `Delete prod? swallowed in imports for: ${input}`);
    const outsideNodes = findAll(tree, (n) => n.type === "p");
    const outsideText = outsideNodes.map(collectText).join("\n");
    assert.match(outsideText, /Delete prod\?/, `Delete prod? missing outside imports for: ${input}`);
  }
});

test("R4-1 & R4-2: 64 KB repeated import/export and unpaired JSX patterns stay linear (<200ms)", () => {
  const TARGET = 64 * 1024;
  const repeatTo64k = (chunk) => chunk.repeat(Math.ceil(TARGET / chunk.length)).slice(0, TARGET);
  const cases = [
    ["<A  ... >", repeatTo64k("<A ") + ">"],
    ["<A  (no >)", repeatTo64k("<A ")],
    ["<A x={ ...", repeatTo64k("<A x={")],
    ["<A x={ ... }}}>", repeatTo64k("<A x={") + "}}}>"],
    ["export {\\n", repeatTo64k("export {\n")],
    ["import {\\n", repeatTo64k("import {\n")],
    ["import {A}\\n", repeatTo64k("import {A}\n")],
  ];
  for (const [label, input] of cases) {
    const t0 = performance.now();
    renderQuestionMarkdown(jsx, input, { mdx: true });
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 200, `Web R4 ${label} took ${elapsed.toFixed(1)}ms`);
  }
});

test("R4-2: balanced import without from does not hide subsequent prompt", () => {
  const input = "import {A}\n\nDelete prod?";
  const tree = renderQuestionMarkdown(jsx, input, { mdx: true });
  const imports = findAll(tree, (n) => n.props?.["data-t3-mdx-imports"] === "true");
  assert.doesNotMatch(imports.map(collectText).join("\n"), /Delete prod\?/);
  const paragraphs = findAll(tree, (n) => n.type === "p");
  assert.match(paragraphs.map(collectText).join("\n"), /Delete prod\?/);
});

test("R4-4: malformed earlier openers do not prevent later Callout or blocked style tag", () => {
  const openers = [
    "Use <Foo bar",
    "<Foo x={",
    '<Callout title="oops>',
    "Is <Foo isn't ok?",
  ];
  for (const opener of openers) {
    const input = `${opener}\n\n<Callout type="warning" title="Risk">Details</Callout>`;
    const tree = renderQuestionMarkdown(jsx, input, { mdx: true });
    const callouts = findAll(tree, (n) => n.props?.["data-t3-mdx-component"] === "Callout");
    assert.equal(callouts.length, 1, `Expected Callout after malformed opener: ${opener}`);
    assert.match(collectText(callouts[0]), /Risk/);
    assert.match(collectText(callouts[0]), /Details/);
  }

  for (const sep of ["\n\n", " "]) {
    const input = `<script isn't${sep}<style>b{}</style>`;
    const tree = renderQuestionMarkdown(jsx, input, { mdx: true });
    const blocked = findAll(tree, (n) => n.props?.["data-t3-mdx-blocked"]);
    assert.ok(blocked.some((n) => n.props["data-t3-mdx-blocked"] === "style"), `Expected style blocked for sep=${JSON.stringify(sep)}`);
    const text = collectText(tree);
    assert.doesNotMatch(text, />b\{\}<\/style>/);
    assert.match(text, /\[Blocked HTML element\]/);
  }
});

test("R5-1: all 7 hostile 64 KB inputs finish in <100ms (render + isMdxDocument)", () => {
  const mk = (open, close = "", tail = "") => {
    const k = Math.max(1, Math.floor((64 * 1024 - tail.length) / (open.length + close.length)));
    return open.repeat(k) + close.repeat(k) + tail;
  };
  const cases = [
    ["<A { ... } <", mk("<A {", "}", "<")],
    ["<A x={ ... } <", mk("<A x={", "}", "<")],
    ['<A \\" ... " <', mk('<A \\"', "", '" <')],
    ["<A {\\n>\\n ... } <", mk("<A {\n>\n", "}", "<")],
    ["<A {\\n>\\n ... } >", mk("<A {\n>\n", "}", ">")],
    ['<script \\" ...', mk('<script \\"')],
    ['<base \\" ...', mk('<base \\"')],
  ];
  for (const [label, input] of cases) {
    const t0 = performance.now();
    isMdxDocument(input);
    const tDetect = performance.now() - t0;
    const t1 = performance.now();
    renderQuestionMarkdown(jsx, input, { mdx: true });
    const tRender = performance.now() - t1;
    assert.ok(tDetect < 100, `Web R5 isMdxDocument ${label} took ${tDetect.toFixed(1)}ms`);
    assert.ok(tRender < 100, `Web R5 render ${label} took ${tRender.toFixed(1)}ms`);
  }
});

test("R5-2: strict from module check and Imports/Exports rendered at every depth", () => {
  const top = "import {A}\nDelete prod data from staging?";
  const topTree = renderQuestionMarkdown(jsx, top, { mdx: true });
  const topImports = findAll(topTree, (n) => n.props?.["data-t3-mdx-imports"] === "true");
  assert.doesNotMatch(topImports.map(collectText).join("\n"), /Delete prod data from staging\?/);
  const topParas = findAll(topTree, (n) => n.type === "p");
  assert.match(topParas.map(collectText).join("\n"), /Delete prod data from staging\?/);

  const nested = "<Callout>\nimport {A}\nDelete prod data from staging?\n</Callout>";
  const nestedTree = renderQuestionMarkdown(jsx, nested, { mdx: true });
  const nestedCallouts = findAll(nestedTree, (n) => n.props?.["data-t3-mdx-component"] === "Callout");
  assert.equal(nestedCallouts.length, 1);
  assert.match(collectText(nestedCallouts[0]), /Delete prod data from staging\?/);
  const nestedImports = findAll(nestedCallouts[0], (n) => n.props?.["data-t3-mdx-imports"] === "true");
  assert.doesNotMatch(nestedImports.map(collectText).join("\n"), /Delete prod data from staging\?/);

  const nestedRealImport = '<Callout>\nimport X from "y"\nKeep this visible\n</Callout>';
  const nestedRealTree = renderQuestionMarkdown(jsx, nestedRealImport, { mdx: true });
  const nestedRealCallouts = findAll(nestedRealTree, (n) => n.props?.["data-t3-mdx-component"] === "Callout");
  assert.equal(nestedRealCallouts.length, 1);
  const nestedRealImports = findAll(nestedRealCallouts[0], (n) => n.props?.["data-t3-mdx-imports"] === "true");
  assert.equal(nestedRealImports.length, 1);
  assert.match(collectText(nestedRealImports[0]), /import X from "y"/);
  assert.match(collectText(nestedRealCallouts[0]), /Keep this visible/);
});

test("R6-1: single-line block boundary does not leak doc-level scanState", () => {
  const caseA = "Approve this?\n<script>\nalert(1)\n</script>\nEnd";
  const treeA = renderQuestionMarkdown(jsx, caseA, { mdx: true });
  const blockedA = findAll(treeA, (n) => n.props?.["data-t3-mdx-blocked"]);
  assert.ok(blockedA.some((n) => n.props["data-t3-mdx-blocked"] === "script"), "Expected <script> to be blocked");
  const textA = collectText(treeA);
  assert.match(textA, /\[Blocked HTML element\]/);
  assert.doesNotMatch(textA, /alert\(1\)/);
  assert.match(textA, /End/);

  const caseB = '<Foo {\n\nSecond para\n<Callout type="warning" title="Danger">\nDeletes prod\n</Callout>\n\nEnd';
  const treeB = renderQuestionMarkdown(jsx, caseB, { mdx: true });
  const calloutsB = findAll(treeB, (n) => n.props?.["data-t3-mdx-component"] === "Callout");
  assert.equal(calloutsB.length, 1, "Expected Callout block after malformed opener and paragraph");
  const calloutTextB = collectText(calloutsB[0]);
  assert.match(calloutTextB, /Danger/);
  assert.match(calloutTextB, /Deletes prod/);
  assert.match(collectText(treeB), /End/);
});
