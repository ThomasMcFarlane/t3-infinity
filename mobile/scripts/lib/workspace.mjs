/**
 * Helpers that turn the pinned upstream T3 Code commit into a T3 Infinity workspace.
 *
 * The rules match `src/build-assets.py`: every patch and anchor must match exactly once.
 * Anything that does not match stops the build, so upstream drift can never ship silently.
 */

import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

const COMMIT_RE = /^[0-9a-f]{40}$/;
const UPSTREAM_REPOSITORY = "https://github.com/pingdotgg/t3code.git";

export class PrepareError extends Error {
  constructor(message) {
    super(message);
    this.name = "PrepareError";
  }
}

export function readUpstreamPin(path) {
  const pin = JSON.parse(readFileSync(path, "utf8"));
  if (pin.repository !== UPSTREAM_REPOSITORY) {
    throw new PrepareError(`Unexpected upstream repository: ${pin.repository}`);
  }
  if (!COMMIT_RE.test(pin.commit ?? "")) {
    throw new PrepareError("upstream.json must pin a full 40-character commit");
  }
  if (!/^v[0-9][a-zA-Z0-9.-]+$/.test(pin.tag)) throw new PrepareError("Invalid upstream tag");
  if (!Array.isArray(pin.sparse) || pin.sparse.length === 0) {
    throw new PrepareError("upstream.json must list the sparse paths to fetch");
  }
  return pin;
}

export function git(cwd, args, options = {}) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", options.quiet ? "ignore" : "inherit"],
    maxBuffer: 64 * 1024 * 1024,
    ...options.exec,
  }).trim();
}

/** Lists files under `root` as sorted, forward-slash relative paths. */
export function listFiles(root) {
  if (!existsSync(root)) return [];
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) out.push(relative(root, full).split(sep).join("/"));
      else throw new PrepareError(`Overlay may only hold regular files: ${full}`);
    }
  };
  walk(root);
  return out.sort();
}

/** Use a fresh output directory. Never clean or reset a caller's existing work. */
export function checkoutUpstream(pin, out) {
  if (existsSync(out) && readdirSync(out).length) {
    throw new PrepareError(`${out} is not empty. Choose a fresh output directory.`);
  }
  mkdirSync(out, { recursive: true });
  git(out, ["init", "--quiet"]);
  git(out, ["remote", "add", "origin", pin.repository]);
  git(out, ["sparse-checkout", "set", "--cone", "--", ...pin.sparse]);
  git(out, ["fetch", "--quiet", "--depth=1", "--filter=blob:none", "origin", pin.commit]);
  const head = git(out, ["rev-parse", "FETCH_HEAD"]);
  if (head !== pin.commit) throw new PrepareError(`Fetched ${head}, expected ${pin.commit}`);
  git(out, ["update-ref", "HEAD", head]);
  git(out, ["read-tree", "-mu", head]);
}

export function listPatches(dir) {
  return listFiles(dir).filter((name) => name.endsWith(".patch"));
}

/** Applies every patch in name order. `git apply` rejects any hunk whose context moved. */
export function applyPatches(out, patchesDir) {
  const applied = [];
  for (const name of listPatches(patchesDir)) {
    const path = resolve(patchesDir, name);
    try {
      git(out, ["apply", "--whitespace=nowarn", path]);
    } catch {
      throw new PrepareError(`Patch ${name} no longer applies to the pinned upstream commit`);
    }
    applied.push(name);
  }
  return applied;
}

/** Copies overlay files. An overlay file must be new: changes to upstream files belong in a patch. */
export function applyOverlay(out, overlayDir) {
  const files = listFiles(overlayDir);
  const tracked = new Set(
    git(out, ["ls-files", "--", ...new Set(files)])
      .split("\n")
      .filter(Boolean),
  );
  const clash = files.filter((file) => tracked.has(file));
  if (clash.length > 0) {
    throw new PrepareError(
      `Overlay would replace upstream files, use a patch: ${clash.join(", ")}`,
    );
  }
  for (const file of files) {
    const target = join(out, file);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(join(overlayDir, file), target);
  }
  return files;
}

/** Copies modules that web, desktop and mobile share, so there is one implementation. */
export function copyShared(repoRoot, out, shared) {
  const copied = [];
  for (const { from, to } of shared) {
    const source = join(repoRoot, from);
    if (!existsSync(source) || !statSync(source).isFile()) {
      throw new PrepareError(`Shared module is missing: ${from}`);
    }
    const target = join(out, to);
    if (existsSync(target)) throw new PrepareError(`Shared module would replace ${to}`);
    mkdirSync(dirname(target), { recursive: true });
    cpSync(source, target);
    copied.push(to);
  }
  return copied;
}

/** Replaces one anchor. The anchor must occur exactly once. */
export function replaceOnce(text, anchor, replacement, label) {
  const first = text.indexOf(anchor);
  if (first === -1) throw new PrepareError(`Anchor not found: ${label}`);
  if (text.indexOf(anchor, first + anchor.length) !== -1) {
    throw new PrepareError(`Anchor is not unique: ${label}`);
  }
  return text.slice(0, first) + replacement + text.slice(first + anchor.length);
}
