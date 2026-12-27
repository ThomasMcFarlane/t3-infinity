#!/usr/bin/env node
/**
 * Builds a T3 Infinity mobile workspace from the pinned upstream T3 Code commit.
 *
 *   node mobile/scripts/prepare.mjs --out <dir>
 *
 * Order: fetch upstream, apply patches, copy the overlay and shared modules, then rebrand.
 */

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { applyBrand, readBrand } from "./lib/brand.mjs";
import {
  PrepareError,
  applyOverlay,
  applyPatches,
  checkoutUpstream,
  copyShared,
  readUpstreamPin,
} from "./lib/workspace.mjs";

const MOBILE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = resolve(MOBILE_ROOT, "..");

export function prepare({ out }) {
  const pin = readUpstreamPin(join(MOBILE_ROOT, "upstream.json"));
  const brand = readBrand(join(MOBILE_ROOT, "brand.json"));
  const { shared } = JSON.parse(readFileSync(join(MOBILE_ROOT, "shared.json"), "utf8"));

  checkoutUpstream(pin, out);
  return applyChanges(out, pin, brand, shared);
}

export function applyChanges(out, pin, brand, shared) {
  const patches = applyPatches(out, join(MOBILE_ROOT, "patches"));
  const overlay = applyOverlay(out, join(MOBILE_ROOT, "overlay"));
  const copied = copyShared(REPO_ROOT, out, shared);
  const branded = applyBrand(out, brand);
  writeFileSync(
    join(out, "apps/mobile/src/features/infinity/build-info.json"),
    `${JSON.stringify({ upstreamTag: pin.tag, upstreamCommit: pin.commit }, null, 2)}\n`,
  );
  return { pin, patches, overlay, copied, branded };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({
    options: { out: { type: "string" } },
  });
  if (!values.out) {
    console.error("Usage: node mobile/scripts/prepare.mjs --out <dir>");
    process.exit(2);
  }
  try {
    const result = prepare({ out: resolve(values.out) });
    console.log(`Upstream ${result.pin.tag} (${result.pin.commit})`);
    console.log(`Patches ${result.patches.length}, overlay files ${result.overlay.length}`);
    console.log(`Shared modules ${result.copied.length}, rebranded files ${result.branded.length}`);
  } catch (error) {
    if (!(error instanceof PrepareError)) throw error;
    console.error(`prepare: ${error.message}`);
    process.exit(1);
  }
}
