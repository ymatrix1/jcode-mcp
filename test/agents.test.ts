import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AgentManager, isInside } from "../src/agents.js";
import { FakeClient } from "./fake-client.js";

function setup(allowedRoots: string[] = []) {
  const client = new FakeClient();
  const manager = new AgentManager(async () => client, {
    worktreeRoot: mkdtempSync(path.join(os.tmpdir(), "jcode-mcp-wt-")),
    allowedRoots,
  });
  return { client, manager };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

test("isInside handles equality, children and escapes", () => {
  assert.ok(isInside("/a/b", "/a/b"));
  assert.ok(isInside("/a/b", "/a/b/c"));
  assert.ok(!isInside("/a/b", "/a/bc"));
  assert.ok(!isInside("/a/b", "/a/b/../c"));
  assert.ok(!isInside("/a/b", "/a"));
});

test("isInside accepts children whose names start with two dots", () => {
  assert.ok(isInside("/a/b", "/a/b/..cache"));
  assert.ok(isInside("/a/b", "/a/b/..cache/x"));
  assert.ok(!isInside("/a/b", "/a/b/../x"));
});

test("spawn creates, titles and starts a turn, then reports idle with the final text", async () => {
  const { client, manager } = setup();
  const summary = await manager.spawn({ label: "ns4-1", title: "organ voices", prompt: "do it", workingDir: "/tmp", model: "m1" });
  assert.equal(summary.state, "running");
  assert.deepEqual(client.names(), ["createSession", "renameSession", "setModel", "run"]);
  assert.deepEqual(client.calls[1], ["renameSession", summary.id, "ns4-1: organ voices"]);
  const run = client.runs[0]!;
  run.emit({ ev: "tool_start", name: "bash" });
  run.emit({ ev: "text_delta", text: "hello" });
  run.emit({ ev: "token_usage", input: 10, output: 3 });
  assert.deepEqual(manager.status(summary.id).recent_tools, ["bash"]);
  run.finish({ finalText: "all done", text: "all done" });
  await manager.wait([summary.id], 1000);
  const done = manager.status(summary.id);
  assert.equal(done.state, "idle");
  assert.equal(done.tool_calls, 1);
  assert.deepEqual(done.usage, { input: 10, output: 3 });
  assert.equal((await manager.output(summary.id)).final_text, "all done");
});

test("a stop reason or thrown error marks the agent failed", async () => {
  const { client, manager } = setup();
  const a = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  const b = await manager.spawn({ label: "b", prompt: "p", workingDir: "/tmp" });
  client.runs[0]!.finish({ stopReason: "failure", stopMessage: "provider said no" });
  client.runs[1]!.fail(new Error("socket reset"));
  await manager.wait([a.id, b.id], 1000, "all");
  assert.equal(manager.status(a.id).state, "failed");
  assert.equal(manager.status(a.id).error, "provider said no");
  assert.equal(manager.status(b.id).state, "failed");
  assert.equal(manager.status(b.id).error, "socket reset");
});

test("message soft-interrupts a running agent and starts a new turn on an idle one", async () => {
  const { client, manager } = setup();
  const { id } = await manager.spawn({ label: "a", prompt: "first", workingDir: "/tmp" });
  await manager.message(id, "change course", true);
  assert.deepEqual(client.calls.at(-1), ["softInterrupt", id, "change course", true]);
  client.runs[0]!.finish({ finalText: "ok" });
  await manager.wait([id], 1000);
  await manager.message(id, "second");
  assert.equal(client.runs.length, 2);
  assert.equal(client.runs[1]!.prompt, "second");
  assert.equal(manager.status(id).turns, 2);
  assert.equal(manager.status(id).state, "running");
});

test("cancel marks the turn cancelled instead of failed", async () => {
  const { client, manager } = setup();
  const { id } = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  await manager.cancel(id);
  client.runs[0]!.finish({ stopReason: "interrupted" });
  await manager.wait([id], 1000);
  assert.equal(manager.status(id).state, "cancelled");
});

test("permission requests surface, unblock wait, and are answered once", async () => {
  const { client, manager } = setup();
  const { id } = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  client.runs[0]!.emit({ ev: "permission_request", request_id: "r1", tool_name: "bash", description: "rm -rf x" });
  const waited = await manager.wait([id], 1000);
  assert.equal(waited.timed_out, false);
  assert.equal(waited.agents[0]!.pending_permissions[0]!.requestId, "r1");
  await manager.respondPermission(id, "r1", "deny");
  assert.deepEqual(client.calls.at(-1), ["respondToPermission", id, "r1", "deny"]);
  assert.equal(manager.status(id).pending_permissions.length, 0);
  await assert.rejects(manager.respondPermission(id, "r1", "allow"), /no pending permission/);
});

test("auto_approve passes through to run and records no pending permissions", async () => {
  const { client, manager } = setup();
  const { id } = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp", autoApprove: true });
  assert.equal(client.calls.at(-1)![3], true);
  client.runs[0]!.emit({ ev: "permission_request", request_id: "r1", tool_name: "bash", description: "" });
  assert.equal(manager.status(id).pending_permissions.length, 0);
});

test("wait times out when nothing settles, and is capped", async () => {
  const { manager } = setup();
  const { id } = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  const result = await manager.wait([id], 20);
  assert.equal(result.timed_out, true);
  assert.equal(result.agents[0]!.state, "running");
});

test("disconnect marks active agents, and a later message re-attaches and restarts", async () => {
  const { client, manager } = setup();
  const { id } = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  manager.handleDisconnect();
  client.runs[0]!.fail(new Error("harness connection closed"));
  await tick();
  assert.equal(manager.status(id).state, "disconnected");
  await manager.message(id, "resume");
  assert.ok(client.names().includes("attachSession"));
  assert.equal(manager.status(id).state, "running");
});

test("allowed roots reject directories outside them and relative paths", async () => {
  const { manager } = setup(["/work"]);
  await assert.rejects(manager.spawn({ label: "a", prompt: "p", workingDir: "/etc" }), /outside JCODE_MCP_ALLOWED_ROOTS/);
  await assert.rejects(manager.spawn({ label: "a", prompt: "p", workingDir: "rel" }), /must be absolute/);
  await assert.rejects(manager.spawn({ label: "a", prompt: "p" }), /working_dir or worktree/);
  const ok = await manager.spawn({ label: "a", prompt: "p", workingDir: "/work/x" });
  assert.equal(ok.state, "running");
});

test("spawn with a worktree creates it, and a failed session create removes it again", async () => {
  const repo = mkdtempSync(path.join(os.tmpdir(), "jcode-mcp-repo-"));
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(path.join(repo, "f"), "x");
  git("add", ".");
  git("commit", "-q", "-m", "i");

  const { client, manager } = setup();
  const { id, working_dir, branch } = await manager.spawn({ label: "w", prompt: "p", worktree: { repo, branch: "feat/w" } });
  assert.equal(branch, "feat/w");
  assert.ok(existsSync(working_dir));
  assert.equal(client.sessions.get(id)!.working_dir, working_dir);

  client.createSession = async () => {
    throw new Error("daemon down");
  };
  await assert.rejects(manager.spawn({ label: "x", prompt: "p", worktree: { repo, branch: "feat/x" } }), /daemon down/);
  assert.ok(!existsSync(path.join(path.dirname(working_dir), "feat-x")));
});

test("close cancels active work, archives on request, and forgets the agent", async () => {
  const { client, manager } = setup();
  const { id } = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  await manager.close(id, { archive: true });
  assert.ok(client.names().includes("cancel"));
  assert.ok(client.names().includes("archiveSession"));
  assert.throws(() => manager.status(id), /unknown agent/);
  assert.equal(manager.list().length, 0);
});

test("output with tail reads and truncates transcript history", async () => {
  const { client, manager } = setup();
  const { id } = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  client.history = [{ role: "assistant", content: "x".repeat(5000) }];
  const out = await manager.output(id, 3);
  assert.equal(out.history[0]!.content.length, 4000);
  assert.deepEqual(client.calls.at(-1), ["peekSession", id, 3]);
});

test("an empty turn with no tool calls is flagged instead of looking like success", async () => {
  const { client, manager } = setup();
  const { id } = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  client.runs[0]!.finish({ finalText: "", text: "" });
  await manager.wait([id], 1000);
  const s = manager.status(id);
  assert.equal(s.state, "idle");
  assert.match(s.warning ?? "", /no output and no tool calls/);

  await manager.message(id, "again");
  assert.equal(manager.status(id).warning, undefined);
  client.runs[1]!.emit({ ev: "tool_start", name: "read" });
  client.runs[1]!.finish({ finalText: "" });
  await manager.wait([id], 1000);
  assert.equal(manager.status(id).warning, undefined);
});

function realRepo(parent: string, name: string): string {
  const repo = path.join(parent, name);
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  writeFileSync(path.join(repo, "f"), "x");
  git("add", ".");
  git("commit", "-q", "-m", "i");
  return repo;
}

test("a symlink inside an allowed root that points outside is rejected", async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), "jcode-mcp-sym-"));
  const root = path.join(base, "root");
  const outside = path.join(base, "outside");
  mkdirSync(root);
  mkdirSync(outside);
  symlinkSync(outside, path.join(root, "link"));
  const { manager } = setup([root]);
  await assert.rejects(manager.spawn({ label: "a", prompt: "p", workingDir: path.join(root, "link") }), /outside JCODE_MCP_ALLOWED_ROOTS/);
  const inside = path.join(root, "ok");
  mkdirSync(inside);
  assert.equal((await manager.spawn({ label: "b", prompt: "p", workingDir: inside })).state, "running");
});

test("a subdirectory of a repo outside the roots cannot be used to create a worktree", async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), "jcode-mcp-top-"));
  const repo = realRepo(base, "repo");
  const sub = path.join(repo, "packages", "app");
  mkdirSync(sub, { recursive: true });
  const { manager } = setup([sub]);
  await assert.rejects(
    manager.spawn({ label: "a", prompt: "p", worktree: { repo: sub, branch: "feat/z" } }),
    /outside JCODE_MCP_ALLOWED_ROOTS/,
  );
});

function setupPerAgent() {
  const shared = new FakeClient(true);
  const opened: FakeClient[] = [];
  const closes: string[] = [];
  const manager = new AgentManager(async () => shared, {
    worktreeRoot: mkdtempSync(path.join(os.tmpdir(), "jcode-mcp-wt-")),
    openAgentClient: async (onClose) => {
      const client = new FakeClient(true);
      client.on("close", onClose);
      client.on("close", () => closes.push(`c${opened.length}`));
      opened.push(client);
      return client;
    },
  });
  return { shared, opened, manager, closes };
}

test("without per-agent connections the daemon quirk makes two agents share one session", async () => {
  const client = new FakeClient(true);
  const manager = new AgentManager(async () => client, { worktreeRoot: mkdtempSync(path.join(os.tmpdir(), "jcode-mcp-wt-")) });
  const a = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  const b = await manager.spawn({ label: "b", prompt: "p", workingDir: "/tmp" });
  assert.equal(a.id, b.id);
});

test("each agent gets its own connection and therefore its own session", async () => {
  const { opened, manager } = setupPerAgent();
  const a = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  const b = await manager.spawn({ label: "b", prompt: "p", workingDir: "/tmp" });
  assert.notEqual(a.id, b.id);
  assert.equal(opened.length, 2);
  assert.deepEqual(opened[0]!.names(), ["createSession", "renameSession", "run"]);
  assert.deepEqual(opened[1]!.names(), ["createSession", "renameSession", "run"]);
});

test("message, cancel and permissions go through the agent's own connection", async () => {
  const { opened, shared, manager } = setupPerAgent();
  const a = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  const b = await manager.spawn({ label: "b", prompt: "p", workingDir: "/tmp" });
  await manager.message(b.id, "steer");
  await manager.cancel(a.id);
  assert.ok(opened[1]!.names().includes("softInterrupt"));
  assert.ok(opened[0]!.names().includes("cancel"));
  assert.ok(!opened[0]!.names().includes("softInterrupt"));
  assert.deepEqual(shared.names(), []);
});

test("one agent's connection dropping disconnects only that agent", async () => {
  const { opened, manager } = setupPerAgent();
  const a = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  const b = await manager.spawn({ label: "b", prompt: "p", workingDir: "/tmp" });
  await opened[0]!.close();
  assert.equal(manager.status(a.id).state, "disconnected");
  assert.equal(manager.status(b.id).state, "running");
});

test("the shared connection dropping leaves agents with their own connection running", async () => {
  const { manager } = setupPerAgent();
  const a = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  manager.handleDisconnect();
  assert.equal(manager.status(a.id).state, "running");
});

test("messaging a disconnected agent opens a new connection and re-attaches", async () => {
  const { opened, manager } = setupPerAgent();
  const a = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  await opened[0]!.close();
  const summary = await manager.message(a.id, "again");
  assert.equal(summary.state, "running");
  assert.equal(opened.length, 2);
  assert.deepEqual(opened[1]!.names(), ["attachSession", "run"]);
});

test("closing an agent closes its connection and archive hides only its session", async () => {
  const { opened, shared, manager } = setupPerAgent();
  const a = await manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" });
  const b = await manager.spawn({ label: "b", prompt: "p", workingDir: "/tmp" });
  let closed = 0;
  opened[0]!.on("close", () => (closed += 1));
  await manager.close(a.id, { archive: true });
  assert.equal(closed, 1);
  assert.deepEqual(opened[0]!.calls.filter((c) => c[0] === "archiveSession"), [["archiveSession", a.id]]);
  assert.equal(manager.status(b.id).state, "running");
  assert.deepEqual(shared.names(), []);
});

test("a failed spawn closes the connection it opened", async () => {
  const { opened, manager, closes } = setupPerAgent();
  const original = FakeClient.prototype.renameSession;
  FakeClient.prototype.renameSession = async () => {
    throw new Error("rename failed");
  };
  try {
    await assert.rejects(manager.spawn({ label: "a", prompt: "p", workingDir: "/tmp" }), /rename failed/);
  } finally {
    FakeClient.prototype.renameSession = original;
  }
  assert.equal(opened.length, 1);
  assert.deepEqual(closes, ["c1"]);
});

test("restoreJcodeSession asks the daemon to unarchive the session", async () => {
  const { shared, manager } = setupPerAgent();
  assert.deepEqual(await manager.restoreJcodeSession("session_x"), { restored: "session_x" });
  assert.deepEqual(shared.calls, [["restoreSession", "session_x"]]);
});
