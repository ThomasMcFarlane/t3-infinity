import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { maxAssetBytes } from "../src/protocol.mjs";
import {
  checkDependencies, maxBundleAssets, maxBundleBytes, releasePointer, validateManifest, validateName,
} from "../src/bundle-store.mjs";
import { objectStore } from "./bundle-store-fixture.mjs";

test("the index resolves local links and inline entry points from the bundle root", () => {
  const html = [
    '<script type="module" src="/assets/start.js"></script>',
    '<script type="module">import(`./assets/main.js`)</script>',
    '<link rel="stylesheet" href="styles/app.css">',
    '<style>@import "styles/theme.css";</style>',
  ].join("\n");
  const names = ["/assets/start.js", "/assets/main.js", "/styles/app.css", "/styles/theme.css"];
  checkDependencies(new Set(names), "index.html", html);
  for (const omit of names) {
    const assets = new Set(names.filter((name) => name !== omit));
    assert.throws(() => checkDependencies(assets, "index.html", html), /Missing referenced asset/, omit);
  }
});

test("module dependencies include compact declarations and literal dynamic imports", () => {
  for (const statement of [
    'import{a}from"./missing.js"', 'export{a}from"./missing.js"',
    'import*as a from"./missing.js"', 'import"./missing.js"', 'export*from"./missing.js"',
    'import d,{a as b} from "./missing.js"', 'export * as a from "./missing.js"',
    "import d from './missing.js'", 'import("./missing.js")', "import( './missing.js' )",
    'import(`./missing.js`)', 'import("/assets/missing.js?build=2#part")',
    'export{a}from"/assets/missing.js"', 'import {\n a\n} from "./missing.js"',
  ]) {
    assert.throws(() => checkDependencies(new Set(), "assets/app.js", statement), /Missing referenced asset/, statement);
    checkDependencies(new Set(["/assets/missing.js"]), "assets/app.mjs", statement);
  }
  checkDependencies(new Set(), "app.js", [
    'import "package"; import("https://example.org/x"); import("//example.org/y");',
    'import(`./${name}.js`); import("./" + name); import.meta.url;',
  ].join("\n"));
});

test("comments between module tokens still require the referenced asset", () => {
  for (const statement of [
    'import /* c */ "./missing.mjs"',
    'import(/* c */ "./missing.mjs")',
    'export { a } /* c */ from /* c */ "./missing.mjs"',
    'import // line comment\n "./missing.mjs"',
    'import // line comment\n { a } from // another\r\n "./missing.mjs"',
    'import/**/defaultExport/**/from/**/"./missing.mjs"',
    'import /* ( */ (// comment\n`./missing.mjs` /* ) */ )',
    'import(\n/* @vite-ignore */\n`./missing.mjs`)',
  ]) {
    assert.throws(() => checkDependencies(new Set(), "app.js", statement), /Missing referenced asset/, statement);
    checkDependencies(new Set(["/missing.mjs"]), "app.mjs", statement);
  }
  assert.throws(() => checkDependencies(new Set(), "app.js", 'import(/* c */ "../missing.mjs")'), /outside bundle/);
});

test("commented-out dependencies are ignored", () => {
  checkDependencies(new Set(), "app.js", [
    '// import "./not-real.mjs"',
    '/* import "./not-real.mjs" */',
    '/* export { a } from "./not-real.mjs";\nimport(`./not-real.mjs`) */',
  ].join("\n"));
  checkDependencies(new Set(), "app.css", '/* @import "./not-real.css"; */ /* url(not-real.png) */');
});

test("comment markers in literals do not change paths or hide later imports", () => {
  const assets = new Set(["/path/*literal*/chunk.js"]);
  for (const source of [
    'import "./path/*literal*/chunk.js"',
    "import './path/*literal*/chunk.js'",
    'import(`./path/*literal*/chunk.js`)',
  ]) {
    checkDependencies(assets, "app.js", source);
    assert.throws(() => checkDependencies(new Set(), "app.js", source), /Missing referenced asset/);
  }
  checkDependencies(assets, "app.css", 'a{background:url("./path/*literal*/chunk.js")}');
  for (const prefix of [
    'const marker = "escaped \\" //";',
    'const label = `type: ${value ?? `image/*`}`;',
    'function matches(s) { return /["/]/.test(s) } const url = "https://example.org";',
  ]) {
    const code = prefix + 'import /* c */ "./missing.mjs"';
    assert.throws(() => checkDependencies(new Set(), "app.js", code), /Missing referenced asset/, prefix);
  }
});

test("a long named import cannot lose its specifier across store reads", () => {
  const bindings = Array.from({ length: 12000 }, (_, i) => "name" + i);
  const source = `import{${bindings.join(",")}}from"./chunk.js"`;
  assert.throws(() => checkDependencies(new Set(), "entry.js", source), /Missing referenced asset/);
  checkDependencies(new Set(["/chunk.js"]), "entry.js", source);
});

test("stylesheet imports and URLs resolve against the source directory or the bundle root", () => {
  for (const [source, expected] of [
    ['@import "./missing.css";', "/css/missing.css"],
    ['@import /* c */ "./missing.css";', "/css/missing.css"],
    ['a{background:url(/* c */ "./missing.png")}', "/css/missing.png"],
    ['a{background:url(//cdn.example/a),url(/**/missing.png/**/)}', "/css/missing.png"],
    ["@import 'missing.css' screen;", "/css/missing.css"],
    ['@import url("./missing.css");', "/css/missing.css"],
    ["@import url(/missing.css);", "/missing.css"],
    ["a{background:url(missing.png)}", "/css/missing.png"],
    ['a{background:url("missing.png")}', "/css/missing.png"],
    ["a{background:URL( '../img/a%20b.png?v=1#icon' )}", "/img/a b.png"],
    ['a{background:url("/icons/a(b).png")}', "/icons/a(b).png"],
  ]) {
    assert.throws(() => checkDependencies(new Set(), "css/app.css", source), /Missing referenced asset/, source);
    checkDependencies(new Set([expected]), "css/app.css", source);
  }
  checkDependencies(new Set(), "css/app.css", [
    '@import "https://example.org/foo.css"; @import url(//example.org/bar.css);',
    'p{background:url(http://example.org/img),url("data:image/svg+xml,url(x)");filter:url(#id)}',
  ].join("\n"));
});

test("asset references reject parent paths above the root even if the clamped name exists", () => {
  const assets = new Set(["/root.js"]);
  checkDependencies(assets, "assets/app.js", 'import "../root.js"');
  for (const ref of ["../../root.js", "/../root.js", "../%2e%2e/root.js"]) {
    assert.throws(() => checkDependencies(assets, "assets/app.js", `import "${ref}"`), /outside bundle/);
    assert.throws(() => checkDependencies(assets, "assets/app.css", `@import url(${ref})`), /outside bundle/);
  }
});

test("release paths, asset names, metadata and aggregate limits are checked before download", () => {
  for (const version of ["", ".", "..", "a/b", null, 1, ["v1"], "x?y", "%2e%2e"]) {
    assert.throws(() => releasePointer(version));
  }
  for (const name of ["", ".", "..", "a/../b", "a/./b", "a//b", "a\\b", "a\0b", "/b", "%2e%2e/b"]) {
    assert.throws(() => validateName(name));
  }
  const index = { name: "index.html", size: 1, digest: "a".repeat(64) };
  const check = (assets) => validateManifest({ buildVersion: "v1", assets });
  for (const assets of [[], [index, index], [{ ...index, size: -1 }], [{ ...index, digest: "bad" }],
    [{ ...index, size: 1.5 }], [{ ...index, size: maxAssetBytes + 1 }]]) {
    assert.throws(() => check(assets));
  }
  const entries = (count, size) => Array.from({ length: count }, (_, i) => ({ ...index, name: String(i), size }));
  assert.throws(() => check([index, ...entries(maxBundleAssets, 0)]));
  assert.throws(() => check([index, ...entries(maxBundleBytes / maxAssetBytes, maxAssetBytes)]));
});

test("publisher creates immutable releases and guards the last PUT against competing writers", async (t) => {
  const store = await objectStore(t);
  const dir = mkdtempSync(join(tmpdir(), "publish-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await store.publish(dir, "v1", true);
  const pointer = store.objects.get("current.json");
  const puts = store.requests.filter((entry) => entry.method === "PUT");
  assert.deepEqual(puts.slice(-2).map(({ path }) => path), ["releases/release-v1/manifest.json", "current.json"]);
  assert.equal(puts.at(-1).headers["if-none-match"], "*");
  const current = JSON.parse(pointer.toString());
  const manifest = store.objects.get(current.manifest);
  assert.equal(current.assetCount, 2);
  assert.equal(current.manifestSha256, createHash("sha256").update(manifest).digest("hex"));
  await assert.rejects(store.publish(dir, "v1"), /HTTP 412/);
  for (const suffix of ["app.js", "manifest.json"]) {
    store.intercept = ({ path }, res) => path.endsWith(suffix) && res.writeHead(500).end();
    await assert.rejects(store.publish(dir, "failed-" + suffix), /HTTP 500/);
    assert.deepEqual(store.objects.get("current.json"), pointer);
  }
  store.intercept = ({ path, method }, res) => {
    if (method === "PUT" && path === "current.json") return res.writeHead(412).end();
  };
  await assert.rejects(store.publish(dir, "v2"), /HTTP 412/);
  assert.ok(store.requests.at(-1).headers["if-match"]);
  assert.deepEqual(store.objects.get("current.json"), pointer);
});

test("publisher rejects a build directory without assets.json", async (t) => {
  const store = await objectStore(t);
  const dir = mkdtempSync(join(tmpdir(), "publish-missing-manifest-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  mkdirSync(join(dir, "client", "assets"), { recursive: true });
  writeFileSync(join(dir, "client", "index.html"), "<script src=\"/assets/app.js\"></script>");
  writeFileSync(join(dir, "client", "assets", "app.js"), "app");
  await assert.rejects(
    promisify(execFile)(process.execPath, [join(import.meta.dirname, "../src/publish-bundle.mjs")], {
      env: { ...store.env(dir), ASSET_DIR: dir, BUNDLE_VERSION: "release-missing-manifest" },
    }),
    /Command failed|exit code 1/,
  );
  assert.equal(store.objects.has("current.json"), false);
});
