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
  assert.match(detailSrc, /mdx=\{isMdxDocument\(prompt\.prompt\)\}/);

  const adrSrc = readFileSync(new URL("AdrDetail.tsx", INFINITY_DIR), "utf8");
  assert.match(adrSrc, /mdx=\{isMdxDocument\(/);
});

test("R2-1: mobile text after a closed blocked tag renders once and preserves headings", () => {
  const paragraphs = Array.from({ length: 20 }, (_, i) => `Paragraph ${i + 1}.`).join("\n\n");
  const input = `<script>x()</script>\n\n## Next\n\n${paragraphs}`;
  const blocks = parseMarkdownBlocks(input, { mdx: true });
  const json = JSON.stringify(blocks);
  assert.match(json, /"type":"mdx_blocked"/);
  assert.equal(blocks.filter((b) => b.type === "heading").length, 1);
  for (let i = 1; i <= 20; i += 1) {
    const matches = json.match(new RegExp(`Paragraph ${i}\\.`, "g")) || [];
    assert.equal(matches.length, 1, `Paragraph ${i} should render exactly once`);
  }
});

test("R2-2: mobile PascalCase <Link>/<Form> stay components; lowercase <link>/<form> emit blocked markers", () => {
  const linkBlocks = parseMarkdownBlocks('<Link href="https://a.com">Read the guide</Link>', { mdx: true });
  assert.equal(linkBlocks[0]?.type, "mdx_component");
  assert.equal(linkBlocks[0]?.tagName, "Link");
  assert.equal(linkBlocks[0]?.href, "https://a.com/");

  const formBlocks = parseMarkdownBlocks('<Form title="Survey">Fields</Form>', { mdx: true });
  assert.equal(formBlocks[0]?.type, "mdx_component");
  assert.equal(formBlocks[0]?.tagName, "Form");

  const lowerBlocked = parseMarkdownBlocks('<link rel="stylesheet" href="x" />\n<form action="/x">bad</form>\n<script>alert(1)</script>', { mdx: true });
  const blockedCount = lowerBlocked.filter((b) => b.type === "paragraph" && b.children.some((c) => c.type === "mdx_blocked")).length;
  assert.equal(blockedCount, 3);
});

test("R2-3: mobile 64 KB hostile inputs finish well under 500ms in isMdxDocument and parseMarkdownBlocks", () => {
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
    parseMarkdownBlocks(input, { mdx: true });
    const tParse = performance.now() - t1;
    assert.ok(tDetect < 500, `${label} isMdxDocument took ${tDetect.toFixed(1)}ms`);
    assert.ok(tParse < 500, `${label} parseMarkdownBlocks took ${tParse.toFixed(1)}ms`);
  }
});

test("R2-4, R2-5 & R2-6: English export prose, multi-line []/() exports, default+named imports, and backticked </Callout>", () => {
  assert.equal(isMdxDocument("export default behaviour is off. Should we turn it on?"), false);
  assert.equal(isMdxDocument("export type checks to CI before merge"), false);
  assert.equal(isMdxDocument("export default function App() { return null; }"), true);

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

  const blocks = parseMarkdownBlocks(mdx, { mdx: true });
  const imports = blocks.find((b) => b.type === "mdx_imports");
  assert.ok(imports);
  assert.equal(imports.lines.length, 3);
  const callout = blocks.find((b) => b.type === "mdx_component" && b.tagName === "Callout");
  assert.ok(callout);
  assert.match(JSON.stringify(callout), /Still inside callout\./);
  assert.match(JSON.stringify(blocks), /Outside paragraph\./);
});

test("R3-1: mobile 64 KB hostile patterns finish under 250ms in isMdxDocument and parseMarkdownBlocks", () => {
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
    parseMarkdownBlocks(input, { mdx: true });
    const tParse = performance.now() - t1;
    assert.ok(tDetect < 250, `${label} isMdxDocument took ${tDetect.toFixed(1)}ms`);
    assert.ok(tParse < 250, `${label} parseMarkdownBlocks took ${tParse.toFixed(1)}ms`);
  }
});

test("R3-2: mobile stray opener followed by valid component of same name (block Callout and inline Badge)", () => {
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
  const blocks = parseMarkdownBlocks(blockMdx, { mdx: true });
  const callouts = blocks.filter((b) => b.type === "mdx_component" && b.tagName === "Callout");
  assert.equal(callouts.length, 1);
  assert.equal(callouts[0].title, "Risk");
  assert.equal(callouts[0].variant, "warning");
  assert.match(JSON.stringify(callouts[0]), /This deletes prod\./);
  const nonCallout = JSON.stringify(blocks.filter((b) => b.type !== "mdx_component"));
  assert.match(nonCallout, /<Callout>/);
  assert.match(nonCallout, /stray/);

  const inlineBlocks = parseMarkdownBlocks("a <Badge> b <Badge>New</Badge> c", { mdx: true });
  assert.equal(inlineBlocks.length, 1);
  const children = inlineBlocks[0].children;
  const badges = children.filter((c) => c.type === "mdx_badge");
  assert.equal(badges.length, 1);
  assert.equal(badges[0].label, "New");
  const plainText = children.filter((c) => c.type === "text").map((c) => c.text).join("");
  assert.match(plainText, /a\s*<Badge>\s*b/);
  assert.match(plainText, /c/);
});

test("R3-3: mobile unclosed [, (, or { in export/import consumes only the first line", () => {
  const cases = [
    "export const list = [\n  'item'\n\nDelete prod?",
    "export const fn = (\n  'arg'\n\nDelete prod?",
    "export const obj = {\n  a: 1\n\nDelete prod?",
    "import {\n  Foo\n\nDelete prod?",
  ];
  for (const input of cases) {
    const blocks = parseMarkdownBlocks(input, { mdx: true });
    const imports = blocks.filter((b) => b.type === "mdx_imports");
    assert.doesNotMatch(JSON.stringify(imports), /Delete prod\?/, `Delete prod? swallowed in imports for: ${input}`);
    const nonImports = blocks.filter((b) => b.type !== "mdx_imports");
    assert.match(JSON.stringify(nonImports), /Delete prod\?/, `Delete prod? missing outside imports for: ${input}`);
  }
});

test("R4-1 & R4-2: mobile 64 KB repeated import/export and unpaired JSX patterns stay linear (<200ms)", () => {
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
    parseMarkdownBlocks(input, { mdx: true });
    const elapsed = performance.now() - t0;
    assert.ok(elapsed < 200, `Mobile R4 ${label} took ${elapsed.toFixed(1)}ms`);
  }
});

test("R4-2: mobile balanced import without from does not hide subsequent prompt", () => {
  const input = "import {A}\n\nDelete prod?";
  const blocks = parseMarkdownBlocks(input, { mdx: true });
  const imports = blocks.filter((b) => b.type === "mdx_imports");
  assert.doesNotMatch(JSON.stringify(imports), /Delete prod\?/);
  const nonImports = blocks.filter((b) => b.type !== "mdx_imports");
  assert.match(JSON.stringify(nonImports), /Delete prod\?/);
});

test("R4-4: mobile malformed earlier openers do not prevent later Callout or blocked style tag", () => {
  const openers = [
    "Use <Foo bar",
    "<Foo x={",
    '<Callout title="oops>',
    "Is <Foo isn't ok?",
  ];
  for (const opener of openers) {
    const input = `${opener}\n\n<Callout type="warning" title="Risk">Details</Callout>`;
    const blocks = parseMarkdownBlocks(input, { mdx: true });
    const callouts = blocks.filter((b) => b.type === "mdx_component" && b.tagName === "Callout");
    assert.equal(callouts.length, 1, `Expected Callout after malformed opener: ${opener}`);
    assert.equal(callouts[0].title, "Risk");
    assert.match(JSON.stringify(callouts[0]), /Details/);
  }

  for (const sep of ["\n\n", " "]) {
    const input = `<script isn't${sep}<style>b{}</style>`;
    const blocks = parseMarkdownBlocks(input, { mdx: true });
    const json = JSON.stringify(blocks);
    assert.match(json, /"type":"mdx_blocked","tag":"style"/, `Expected style blocked for sep=${JSON.stringify(sep)}`);
    assert.doesNotMatch(json, />b\{\}<\/style>/);
  }
});

test("R5-1: mobile all 7 hostile 64 KB inputs finish in <100ms (parse + isMdxDocument)", () => {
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
    parseMarkdownBlocks(input, { mdx: true });
    const tRender = performance.now() - t1;
    assert.ok(tDetect < 100, `Mobile R5 isMdxDocument ${label} took ${tDetect.toFixed(1)}ms`);
    assert.ok(tRender < 100, `Mobile R5 parse ${label} took ${tRender.toFixed(1)}ms`);
  }
});

test("R5-2: mobile strict from module check and Imports/Exports rendered at every depth", () => {
  const top = "import {A}\nDelete prod data from staging?";
  const topBlocks = parseMarkdownBlocks(top, { mdx: true });
  const topImports = topBlocks.filter((b) => b.type === "mdx_imports");
  assert.doesNotMatch(JSON.stringify(topImports), /Delete prod data from staging\?/);
  const topNonImports = topBlocks.filter((b) => b.type !== "mdx_imports");
  assert.match(JSON.stringify(topNonImports), /Delete prod data from staging\?/);

  const nested = "<Callout>\nimport {A}\nDelete prod data from staging?\n</Callout>";
  const nestedBlocks = parseMarkdownBlocks(nested, { mdx: true });
  const nestedCallouts = nestedBlocks.filter((b) => b.type === "mdx_component" && b.tagName === "Callout");
  assert.equal(nestedCallouts.length, 1);
  const nestedJson = JSON.stringify(nestedCallouts[0]);
  assert.match(nestedJson, /Delete prod data from staging\?/);
  const nestedImports = nestedCallouts[0].children.filter((b) => b.type === "mdx_imports");
  assert.doesNotMatch(JSON.stringify(nestedImports), /Delete prod data from staging\?/);

  const nestedRealImport = '<Callout>\nimport X from "y"\nKeep this visible\n</Callout>';
  const nestedRealBlocks = parseMarkdownBlocks(nestedRealImport, { mdx: true });
  const nestedRealCallouts = nestedRealBlocks.filter((b) => b.type === "mdx_component" && b.tagName === "Callout");
  assert.equal(nestedRealCallouts.length, 1);
  const nestedRealImports = nestedRealCallouts[0].children.filter((b) => b.type === "mdx_imports");
  assert.equal(nestedRealImports.length, 1);
  assert.match(JSON.stringify(nestedRealImports[0]), /import X from \\"y\\"/);
  assert.match(JSON.stringify(nestedRealCallouts[0]), /Keep this visible/);
});

test("R6-1: mobile single-line block boundary does not leak doc-level scanState", () => {
  const caseA = "Approve this?\n<script>\nalert(1)\n</script>\nEnd";
  const blocksA = parseMarkdownBlocks(caseA, { mdx: true });
  const jsonA = JSON.stringify(blocksA);
  assert.match(jsonA, /"type":"mdx_blocked","tag":"script"/, "Expected <script> to be blocked");
  assert.doesNotMatch(jsonA, /alert\(1\)/);
  assert.match(jsonA, /End/);

  const caseB = '<Foo {\n\nSecond para\n<Callout type="warning" title="Danger">\nDeletes prod\n</Callout>\n\nEnd';
  const blocksB = parseMarkdownBlocks(caseB, { mdx: true });
  const calloutsB = blocksB.filter((b) => b.type === "mdx_component" && b.tagName === "Callout");
  assert.equal(calloutsB.length, 1, "Expected Callout block after malformed opener and paragraph");
  assert.equal(calloutsB[0].title, "Danger");
  assert.match(JSON.stringify(calloutsB[0]), /Deletes prod/);
  assert.match(JSON.stringify(blocksB), /End/);
});
