import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { assertBranchName, createWorktree, removeWorktree, safeDirName } from "../src/worktree.js";

function makeRepo(): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "jcode-mcp-repo-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: dir });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(path.join(dir, "a.txt"), "a");
  git("add", ".");
  git("commit", "-q", "-m", "init");
  return dir;
}

test("safeDirName flattens slashes and strips junk", () => {
  assert.equal(safeDirName("feat/organ voices!"), "feat-organ-voices");
  assert.equal(safeDirName("///"), "worktree");
});

test("assertBranchName rejects option-like and dotted names", () => {
  for (const bad of ["-rf", "a..b", "x.lock", "a/", "", "has space"]) {
    assert.throws(() => assertBranchName(bad), /invalid branch name/, bad);
  }
  assert.doesNotThrow(() => assertBranchName("feat/organ-1"));
});

test("createWorktree makes a branch checkout; removeWorktree refuses dirty trees", async () => {
  const repo = makeRepo();
  const root = mkdtempSync(path.join(os.tmpdir(), "jcode-mcp-wt-"));
  const wt = await createWorktree({ repo, branch: "feat/x" }, root);
  assert.equal(wt.path, path.join(root, "feat-x"));
  assert.ok(existsSync(path.join(wt.path, "a.txt")));
  assert.equal(execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], { cwd: wt.path }).toString().trim(), "feat/x");

  writeFileSync(path.join(wt.path, "dirty.txt"), "x");
  await assert.rejects(removeWorktree(wt, false), /uncommitted changes/);
  assert.ok(existsSync(wt.path));
  await removeWorktree(wt, true);
  assert.ok(!existsSync(wt.path));
});

test("createWorktree rejects a base ref that looks like an option", async () => {
  const repo = makeRepo();
  await assert.rejects(createWorktree({ repo, branch: "b", base: "--force" }, os.tmpdir()), /invalid base ref/);
});

test("createWorktree fails cleanly when the branch exists", async () => {
  const repo = makeRepo();
  const root = mkdtempSync(path.join(os.tmpdir(), "jcode-mcp-wt-"));
  await createWorktree({ repo, branch: "dup" }, root);
  await assert.rejects(createWorktree({ repo, branch: "dup" }, root));
});
