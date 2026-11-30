import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { AgentManager } from "../src/agents.js";
import { createClientProvider } from "../src/client-provider.js";

/**
 * Drives the real jcode binary from @1jehuang/jcode-sdk against throwaway state.
 * Opt in with JCODE_MCP_E2E=1. No model credentials are used, so a turn is
 * expected to fail; this proves session creation, naming, listing and the
 * failure path, not model output.
 */
const enabled = process.env.JCODE_MCP_E2E === "1";

test("connect mode: autostarts the bridge and sessions are listed by the daemon", { skip: !enabled, timeout: 120_000 }, async () => {
  const base = mkdtempSync(path.join(os.tmpdir(), "jcode-mcp-e2e-"));
  Object.assign(process.env, {
    JCODE_HOME: path.join(base, "home"),
    XDG_RUNTIME_DIR: path.join(base, "run"),
    JCODE_NO_TELEMETRY: "1",
  });
  await import("node:fs").then((fs) => fs.mkdirSync(path.join(base, "run"), { recursive: true, mode: 0o700 }));
  let closed = 0;
  const getClient = createClientProvider({
    mode: "connect",
    autostartBridge: true,
    inheritLogins: false,
    clientName: "jcode-mcp-e2e",
    onClose: () => closed++,
  });
  const manager = new AgentManager(getClient, { worktreeRoot: path.join(base, "wt") });
  const work = mkdtempSync(path.join(base, "work-"));
  const spawned = await manager.spawn({ label: "e2e-1", title: "no credentials", prompt: "say hi", workingDir: work });
  const sessions = await manager.listJcodeSessions();
  const mine = sessions.find((s) => s.session_id === spawned.id);
  assert.ok(mine, "session visible through the daemon");
  assert.equal(mine.title, "e2e-1: no credentials");
  const settled = await manager.wait([spawned.id], 40_000);
  assert.equal(settled.timed_out, false);
  console.log("e2e state:", settled.agents[0]!.state, settled.agents[0]!.error);
  assert.ok(["failed", "idle"].includes(settled.agents[0]!.state));
  await manager.close(spawned.id);
  await (await getClient()).close();
  void closed;
});
