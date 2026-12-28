import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

const script = resolve("mobile/scripts/select-apk.sh");

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "select-apk-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  function commit(...paths) {
    for (const path of paths) {
      mkdirSync(dirname(join(root, path)), { recursive: true });
      writeFileSync(join(root, path), path);
    }
    git("add", "-A");
    git("commit", "-qm", "fixture");
    return git("rev-parse", "HEAD");
  }
  function select(base, tip, event = "pull_request", ref = "branch") {
    return execFileSync("bash", [script], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        BASE: base,
        TIP: tip,
        GITHUB_EVENT_NAME: event,
        GITHUB_REF_TYPE: ref,
        RUNNER_TEMP: root,
      },
    }).trim();
  }
  return { root, git, commit, select };
}

const skip = "mobile=false\nreact=false";
const build = "mobile=true\nreact=false";
const react = "mobile=true\nreact=true";

test("PR selection ignores base-only changes and checkout HEAD, pushes include rollbacks", (t) => {
  const { git, commit, select } = fixture(t);
  const start = commit("README.md");
  const base = commit("mobile/base.tsx");
  const tip = git("commit-tree", start + "^{tree}", "-p", start, "-m", "empty PR");
  commit("mobile/unrelated.patch");
  assert.equal(select(base, tip), skip);
  assert.equal(select(base, start, "push"), react);
  assert.equal(select("", "", "workflow_dispatch"), build);
  assert.equal(select(start, tip, "push", "tag"), build);
  assert.equal(select("0".repeat(40), tip, "push"), build);
});

test("quoted paths and moves out of mobile trigger the build and React check", (t) => {
  const { root, commit, select } = fixture(t);
  const before = commit("README.md");
  const path = 'é\n"a".tsx';
  const added = commit("mobile/" + path);
  assert.equal(select(before, added), react);
  renameSync(join(root, "mobile", path), join(root, path));
  assert.equal(select(added, commit()), react);
});

test("the workflow and each shared input match exactly", (t) => {
  const { commit, select } = fixture(t);
  const { shared } = JSON.parse(readFileSync("mobile/shared.json", "utf8"));
  let base = commit("README.md");
  for (const path of [".github/workflows/android-apk.yml", ...shared.map(({ from }) => from)]) {
    const backup = commit(path + ".bak");
    assert.equal(select(base, backup), skip, path);
    base = commit(path);
    assert.equal(select(backup, base), build, path);
  }
});
