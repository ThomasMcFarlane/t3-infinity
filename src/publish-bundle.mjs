import { hash } from "node:crypto";
import { lstat, readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  embeddedVersion, maxBundleAssets, maxBundleBytes, maxManifestBytes, maxPointerBytes, readToken,
  releasePointer, storeRequest, validateManifest, validateName,
} from "./bundle-store.mjs";
import { maxAssetBytes } from "./protocol.mjs";

async function* files(directory, prefix = "") {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const name = prefix + entry.name;
    validateName(name);
    if (entry.isDirectory()) yield* files(join(directory, entry.name), name + "/");
    else if (entry.isFile()) yield name;
    else throw new Error("Expected a regular file");
  }
}

async function publish() {
  const { ASSET_DIR, BUNDLE_VERSION, BUNDLE_AUTH_TOKEN } = process.env;
  const pointer = releasePointer(BUNDLE_VERSION);
  const token = await readToken() ?? BUNDLE_AUTH_TOKEN?.trim();
  if (!token || !ASSET_DIR) throw new Error("Missing publication settings");
  const root = join(ASSET_DIR, "client");
  if (!(await lstat(root)).isDirectory()) throw new Error("Expected a client directory");
  // A partial copy of a build must not produce a valid but incomplete release.
  let expected;
  try {
    const entries = JSON.parse(await readFile(join(ASSET_DIR, "assets.json"), "utf8"));
    expected = validateManifest({
      buildVersion: pointer.version,
      assets: entries.map(([name, size, digest]) => ({ name, size, digest })),
    });
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }

  // Capture the precondition before uploading so concurrent publishers cannot
  // replace a newer pointer that appeared while this release was in flight.
  const current = await storeRequest("current.json", { token });
  await current.body?.cancel();
  const etag = current.headers.get("etag");
  const create = { "If-None-Match": "*" };
  let condition = create;
  if (current.status !== 404) {
    if (current.status !== 200 || !etag || !/^"[^"]*"$/.test(etag)) throw new Error("Missing strong ETag");
    condition = { "If-Match": etag };
  }

  async function put(path, body, precondition = create) {
    const headers = {
      ...precondition,
      "Content-Type": Buffer.isBuffer(body) ? "application/octet-stream" : "application/json",
    };
    const response = await storeRequest(path, { method: "PUT", body, headers, token });
    await response.body?.cancel();
    if (![200, 201, 204].includes(response.status)) throw new Error(`PUT failed with HTTP ${response.status}`);
  }

  let total = 0;
  let buildVersion;
  const assets = [];
  for await (const name of files(root)) {
    const file = join(root, name);
    const { size } = await lstat(file);
    total += size;
    if (size > maxAssetBytes || total > maxBundleBytes || assets.length >= maxBundleAssets) {
      throw new Error("Bundle exceeds relay limits");
    }
    const bytes = await readFile(file);
    if (size !== bytes.length) throw new Error("Asset changed during publication");
    if (name === "index.html") buildVersion = embeddedVersion(bytes.toString());
    const digest = hash("sha256", bytes);
    if (expected && expected.get("/" + name)?.digest !== digest) throw new Error("Unexpected asset");
    expected?.delete("/" + name);
    assets.push({ name, size, digest });
    await put(`releases/${pointer.version}/client/${name}`, bytes);
  }
  if (expected?.size) throw new Error("Missing assets");
  const manifest = { buildVersion: buildVersion ?? pointer.version, assets };
  validateManifest(manifest);
  const encoded = JSON.stringify(manifest);
  if (Buffer.byteLength(encoded) > maxManifestBytes) throw new Error("Manifest too large");
  const currentPointer = JSON.stringify({
    ...pointer,
    manifestSha256: hash("sha256", encoded),
    assetCount: assets.length,
  });
  if (Buffer.byteLength(currentPointer) > maxPointerBytes) throw new Error("Bundle pointer too large");
  await put(pointer.manifest, encoded);
  await put("current.json", currentPointer, condition);
  console.log(`Published ${pointer.version} with ${assets.length} assets`);
}

try {
  await publish();
} catch (error) {
  // Never echo request arguments, invalid headers or secret file contents.
  const reason = /^PUT failed with HTTP \d{3}$/.test(error.message) ? error.message : "check settings, input and store";
  console.error(`Bundle publication failed: ${reason}`);
  process.exitCode = 1;
}
