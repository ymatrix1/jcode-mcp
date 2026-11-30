import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";

test("defaults to connect mode with no autostart and unrestricted roots", () => {
  const c = loadConfig({});
  assert.equal(c.provider.mode, "connect");
  assert.equal(c.provider.autostartBridge, false);
  assert.equal(c.provider.inheritLogins, true);
  assert.deepEqual(c.allowedRoots, []);
  assert.match(c.worktreeRoot, /\.jcode-mcp[\\/]worktrees$/);
});

test("reads overrides from the environment", () => {
  const c = loadConfig({
    JCODE_MCP_MODE: "launch",
    JCODE_MCP_AUTOSTART_BRIDGE: "1",
    JCODE_MCP_INHERIT_LOGINS: "0",
    JCODE_MCP_SOCKET: "/tmp/s.sock",
    JCODE_MCP_ALLOWED_ROOTS: ["/a", "/b"].join(path.delimiter),
    JCODE_MCP_WORKTREE_ROOT: "/w",
  });
  assert.equal(c.provider.mode, "launch");
  assert.equal(c.provider.autostartBridge, true);
  assert.equal(c.provider.inheritLogins, false);
  assert.equal(c.provider.socketPath, "/tmp/s.sock");
  assert.deepEqual(c.allowedRoots, ["/a", "/b"]);
  assert.equal(c.worktreeRoot, "/w");
});

test("rejects an unknown mode", () => {
  assert.throws(() => loadConfig({ JCODE_MCP_MODE: "fast" }), /must be "connect" or "launch"/);
});

test("a set but empty or degenerate allowed-roots value is an error, not unrestricted", () => {
  for (const bad of ["", "   ", path.delimiter, ` ${path.delimiter} `]) {
    assert.throws(() => loadConfig({ JCODE_MCP_ALLOWED_ROOTS: bad }), /lists no directories/, JSON.stringify(bad));
  }
});

test("relative allowed roots are rejected", () => {
  assert.throws(() => loadConfig({ JCODE_MCP_ALLOWED_ROOTS: "projects" }), /must be absolute/);
});

test("surrounding whitespace in roots is trimmed", () => {
  const c = loadConfig({ JCODE_MCP_ALLOWED_ROOTS: ` /a ${path.delimiter} /b ` });
  assert.deepEqual(c.allowedRoots, ["/a", "/b"]);
});
