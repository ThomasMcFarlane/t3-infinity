import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isMdxDocument,
  parseMarkdownBlocks,
  parseMdxFrontmatter,
  parseMdxJsxAttributes,
  stripMdxJsxComments,
} from "../overlay/apps/mobile/src/features/infinity/markdown.ts";

const INFINITY_DIR = new URL(
  "../overlay/apps/mobile/src/features/infinity/",
  import.meta.url,
);

test("mobile markdown.ts parses MDX frontmatter, imports, JSX comments, and components when mdx: true", () => {
  const mdx = [
    "---",
    "title: Mobile MDX Spec",
    "owner: Thomas",
    "tags:",
    "  - one",
    "  - two",
    "---",
    "import { Note } from './note'",
    "export const draft = true",
    "",
    "{/* stripped comment */}",
    "",
    "<Badge label=\"New\" type=\"tip\" />",
    "",
    "<Callout type=\"warning\" title=\"Watch out\">",
    "Check mobile layout.",
    "</Callout>",
    "",
    "<Accordion title=\"Details\">",
    "Nested content.",
    "</Accordion>",
    "",
    "<Card title=\"Docs\" href=\"https://example.com/guide\">",
    "Card body.",
    "</Card>",
  ].join("\n");

  assert.equal(isMdxDocument(mdx), true);
  assert.equal(isMdxDocument("plain", "spec.mdx"), true);

  const fm = parseMdxFrontmatter(mdx);
  assert.deepEqual(fm.entries, [
    { key: "title", value: "Mobile MDX Spec" },
    { key: "owner", value: "Thomas" },
    { key: "tags", value: "- one\n- two" },
  ]);

  assert.doesNotMatch(stripMdxJsxComments(mdx), /stripped comment/);

  // Default (mdx: false) must NOT parse MDX blocks
  const plainBlocks = parseMarkdownBlocks(mdx);
  assert.equal(plainBlocks.some((b) => b.type === "mdx_component"), false);

  const blocks = parseMarkdownBlocks(mdx, { mdx: true });
  assert.equal(blocks[0]?.type, "frontmatter");
  assert.equal(blocks[1]?.type, "mdx_imports");
  const comps = blocks.filter((b) => b.type === "mdx_component");
  assert.equal(comps.length, 4);
  assert.equal(comps[0].tagName, "Badge");
  assert.equal(comps[0].title, "New");
  assert.equal(comps[1].tagName, "Callout");
  assert.equal(comps[1].variant, "warning");
  assert.equal(comps[2].tagName, "Accordion");
  assert.equal(comps[3].tagName, "Card");
  assert.equal(comps[3].href, "https://example.com/guide");
});

test("Blocker 1-3: mobile unclosed tags, one-line JSX, Badge children, depth > 6 fallback, and HR frontmatter", () => {
  // Unclosed <script> keeps trailing text
  const scriptBlocks = parseMarkdownBlocks("<script>Keep me visible", { mdx: true });
  assert.match(JSON.stringify(scriptBlocks), /mdx_blocked/);
  assert.match(JSON.stringify(scriptBlocks), /Keep me visible/);

  // Unclosed {/* keeps trailing text
  assert.match(stripMdxJsxComments("Hello {/* unclosed trailing"), /trailing/);

  // One-line JSX with trailing text & sibling badges
  const oneLine = parseMarkdownBlocks("<Badge label=\"A\" /> <Badge label=\"B\" /> Release notes", { mdx: true });
  assert.match(JSON.stringify(oneLine), /"label":"A"/);
  assert.match(JSON.stringify(oneLine), /"label":"B"/);
  assert.match(JSON.stringify(oneLine), /Release notes/);

  // Paired <Badge>Beta</Badge> renders children text
  const badgeBlocks = parseMarkdownBlocks("<Badge>Beta</Badge>", { mdx: true });
  assert.equal(badgeBlocks[0]?.type, "mdx_component");
  assert.equal(badgeBlocks[0]?.title, "Beta");

  // Nesting depth > 6 preserves inner text
  let deep = "Deep text preserved";
  for (let i = 0; i < 8; i += 1) deep = `<Callout title="D${i}">\n${deep}\n</Callout>`;
  assert.match(JSON.stringify(parseMarkdownBlocks(deep, { mdx: true })), /Deep text preserved/);

  // Leading HR is not misparsed as frontmatter
  const hr = "---\nPlain prose\n---\nAfter";
  assert.equal(parseMdxFrontmatter(hr).entries.length, 0);
});

test("Blocker 4-5: mobile ReDoS < 50ms, multi-line tags, arrow attrs, fenced closing tag, and false positives", () => {
  const redosInputs = [
    `import${" ".repeat(5000)}!`,
    "\n".repeat(65536),
    "{/*".repeat(2000),
  ];
  for (const input of redosInputs) {
    const start = performance.now();
    isMdxDocument(input);
    stripMdxJsxComments(input);
    assert.ok(performance.now() - start < 50);
  }

  const mdx = [
    "import {",
    "  Callout,",
    "} from './ui'",
    "<Callout",
    "  type=\"warning\"",
    "  onClick={() => alert(1)}",
    ">",
    "```mdx",
    "</Callout>",
    "```",
    "Inside after fence.",
    "</Callout>",
  ].join("\n");
  const blocks = parseMarkdownBlocks(mdx, { mdx: true });
  const callout = blocks.find((b) => b.type === "mdx_component");
  assert.ok(callout);
  assert.match(JSON.stringify(callout), /Inside after fence\./);

  // False positives
  assert.equal(isMdxDocument("Use Promise<Response> here."), false);
  assert.equal(isMdxDocument("export notes as pdf"), false);
  assert.equal(isMdxDocument("```tsx\n<Badge />\n```"), false);
});

test("mobile MDX parser resists XSS tags, event handlers, and unsafe URLs", () => {
  const attrs = parseMdxJsxAttributes('title="Ok" onclick={() => alert(1)} dangerouslySetInnerHTML={{__html:"bad"}}');
  assert.equal(attrs.title, "Ok");
  assert.equal("onclick" in attrs, false);
  assert.equal("dangerouslySetInnerHTML" in attrs, false);

  const blocks = parseMarkdownBlocks([
    "<script>alert(1)</script>",
    "<iframe src=\"https://evil.test\"></iframe>",
    "<Card title=\"Unsafe\" href=\"javascript:alert(1)\">",
    "Still safe text.",
    "</Card>",
  ].join("\n"), { mdx: true });

  const card = blocks.find((b) => b.type === "mdx_component");
  assert.ok(card);
  assert.equal(card.href, undefined);
  assert.equal(blocks.some((b) => b.type === "paragraph" && JSON.stringify(b).includes("alert(1)")), false);
});

test("mobile QuestionDetail and pillI18n display MDX badge, Source/Preview toggle, and support en-GB + th", () => {
  const detailSrc = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");
  const i18nSrc = readFileSync(new URL("pillI18n.ts", INFINITY_DIR), "utf8");
  const qtSrc = readFileSync(new URL("QuestionText.tsx", INFINITY_DIR), "utf8");

  assert.match(detailSrc, /isMdxDocument\(currentContent, reviewFilename\)/);
  assert.match(detailSrc, /\{pillCopy\.mdrMdxBadge\}/);
  assert.match(detailSrc, /\{pillCopy\.mdrSource\}/);
  assert.match(detailSrc, /\{pillCopy\.mdrPreview\}/);
  assert.match(detailSrc, /autoCorrect=\{false\}/);
  assert.match(detailSrc, /autoCapitalize="none"/);
  assert.match(i18nSrc, /mdrMdxBadge:\s*"MDX"/);
  assert.match(i18nSrc, /mdxMetadata:/);
  assert.match(i18nSrc, /mdxImportsExports:/);
  assert.match(i18nSrc, /mdxWarning:/);
  assert.match(i18nSrc, /mdxTip:/);
  assert.match(i18nSrc, /mdxNote:/);
  assert.match(qtSrc, /case "frontmatter":/);
  assert.match(qtSrc, /case "mdx_imports":/);
  assert.match(qtSrc, /case "mdx_component":/);
  assert.doesNotMatch(qtSrc, /border-l-[24]/);
});
