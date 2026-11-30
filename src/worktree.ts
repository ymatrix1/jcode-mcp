import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir } from "node:fs/promises";
import path from "node:path";

const exec = promisify(execFile);

export interface WorktreeSpec {
  /** Path of the main checkout the worktree is created from. */
  repo: string;
  /** New branch to create for the worker. */
  branch: string;
  /** Start point for the branch. Defaults to the repo's current HEAD. */
  base?: string;
}

export interface CreatedWorktree {
  repo: string;
  branch: string;
  path: string;
}

/** Branch names become directory names, so keep them filesystem-safe. */
export function safeDirName(branch: string): string {
  const cleaned = branch.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
  return cleaned || "worktree";
}

/** Reject branch names git would treat as options or refs it cannot create. */
export function assertBranchName(branch: string): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(branch) || branch.includes("..") || branch.endsWith("/") || branch.endsWith(".lock")) {
    throw new Error(`invalid branch name: ${JSON.stringify(branch)}`);
  }
}

async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await exec("git", args, { cwd, maxBuffer: 4 * 1024 * 1024 });
  return stdout.trim();
}

/** Top-level directory of the git checkout containing `dir`. */
export async function repoToplevel(dir: string): Promise<string> {
  return git(dir, ["rev-parse", "--show-toplevel"]);
}

export async function createWorktree(spec: WorktreeSpec, root: string): Promise<CreatedWorktree> {
  assertBranchName(spec.branch);
  if (spec.base !== undefined && spec.base.startsWith("-")) {
    throw new Error(`invalid base ref: ${JSON.stringify(spec.base)}`);
  }
  const repo = await repoToplevel(spec.repo);
  await mkdir(root, { recursive: true });
  const target = path.join(root, safeDirName(spec.branch));
  const args = ["worktree", "add", "-b", spec.branch, target];
  if (spec.base) args.push(spec.base);
  await git(repo, args);
  return { repo, branch: spec.branch, path: target };
}

export async function worktreeIsClean(worktreePath: string): Promise<boolean> {
  return (await git(worktreePath, ["status", "--porcelain"])) === "";
}

/** Removes a worktree. Refuses a dirty one unless `force` is set. */
export async function removeWorktree(wt: CreatedWorktree, force: boolean): Promise<void> {
  if (!force && !(await worktreeIsClean(wt.path))) {
    throw new Error(`worktree ${wt.path} has uncommitted changes; pass force to remove it`);
  }
  const args = ["worktree", "remove", wt.path];
  if (force) args.push("--force");
  await git(wt.repo, args);
}
