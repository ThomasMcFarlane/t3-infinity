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

test("mobile markdown.ts parses MDX frontmatter, imports, JSX comments, and components", () => {
  const mdx = [
    "---",
    "title: Mobile MDX Spec",
    "owner: Thomas",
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
  ]);

  assert.doesNotMatch(stripMdxJsxComments(mdx), /stripped comment/);

  const blocks = parseMarkdownBlocks(mdx);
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

test("mobile MDX parser resists XSS tags, event handlers, and unsafe URLs", () => {
  const attrs = parseMdxJsxAttributes('title="Ok" onclick={alert(1)} dangerouslySetInnerHTML={{__html:"bad"}}');
  assert.equal(attrs.title, "Ok");
  assert.equal("onclick" in attrs, false);
  assert.equal("dangerouslySetInnerHTML" in attrs, false);

  const blocks = parseMarkdownBlocks([
    "<script>alert(1)</script>",
    "<iframe src=\"https://evil.test\"></iframe>",
    "<Card title=\"Unsafe\" href=\"javascript:alert(1)\">",
    "Still safe text.",
    "</Card>",
  ].join("\n"));

  const card = blocks.find((b) => b.type === "mdx_component");
  assert.ok(card);
  assert.equal(card.href, undefined);
  assert.equal(blocks.some((b) => b.type === "paragraph" && JSON.stringify(b).includes("alert(1)")), false);
});

test("mobile QuestionDetail and pillI18n display MDX badge and support en-GB + th", () => {
  const detailSrc = readFileSync(new URL("QuestionDetail.tsx", INFINITY_DIR), "utf8");
  const i18nSrc = readFileSync(new URL("pillI18n.ts", INFINITY_DIR), "utf8");
  const qtSrc = readFileSync(new URL("QuestionText.tsx", INFINITY_DIR), "utf8");

  assert.match(detailSrc, /isMdxDocument\(currentContent, reviewFilename\)/);
  assert.match(detailSrc, /\{pillCopy\.mdrMdxBadge\}/);
  assert.match(i18nSrc, /mdrMdxBadge:\s*"MDX"/);
  assert.match(qtSrc, /case "frontmatter":/);
  assert.match(qtSrc, /case "mdx_imports":/);
  assert.match(qtSrc, /case "mdx_component":/);
  assert.doesNotMatch(qtSrc, /border-l-[24]/);
});
