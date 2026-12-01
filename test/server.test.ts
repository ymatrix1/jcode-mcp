import assert from "node:assert/strict";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { AgentManager } from "../src/agents.js";
import { createServer } from "../src/server.js";
import { FakeClient } from "./fake-client.js";

async function connect() {
  const fake = new FakeClient();
  const manager = new AgentManager(async () => fake, { worktreeRoot: "/tmp/wt-unused" });
  const server = createServer(manager, "test");
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "0" });
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name: string, args: Record<string, unknown>) => {
    const res = (await client.callTool({ name, arguments: args })) as { isError?: boolean; content: Array<{ text: string }> };
    return { isError: res.isError === true, text: res.content[0]!.text };
  };
  return { fake, call, client };
}

test("exposes the expected tools", async () => {
  const { client } = await connect();
  const names = (await client.listTools()).tools.map((t) => t.name).sort();
  assert.deepEqual(names, [
    "agent_output",
    "agent_status",
    "cancel_agent",
    "close_agent",
    "list_agents",
    "list_jcode_sessions",
    "message_agent",
    "respond_permission",
    "restore_jcode_session",
    "spawn_agent",
    "wait_agents",
  ]);
});

test("spawn_agent, agent_status and wait_agents round-trip as JSON", async () => {
  const { fake, call } = await connect();
  const spawned = await call("spawn_agent", { label: "t1", prompt: "go", working_dir: "/tmp", title: "demo" });
  assert.equal(spawned.isError, false);
  const { id, state } = JSON.parse(spawned.text);
  assert.equal(state, "running");

  const pending = call("wait_agents", { ids: [id], timeout_seconds: 5 });
  fake.runs[0]!.finish({ finalText: "done" });
  const waited = JSON.parse((await pending).text);
  assert.equal(waited.timed_out, false);
  assert.equal(waited.agents[0].state, "idle");

  const out = JSON.parse((await call("agent_output", { id })).text);
  assert.equal(out.final_text, "done");
  assert.equal(JSON.parse((await call("list_agents", {})).text).length, 1);
});

test("errors come back as tool errors, not protocol errors", async () => {
  const { call } = await connect();
  const unknown = await call("agent_status", { id: "nope" });
  assert.equal(unknown.isError, true);
  assert.match(unknown.text, /unknown agent/);
  const noDir = await call("spawn_agent", { label: "x", prompt: "p" });
  assert.equal(noDir.isError, true);
  assert.match(noDir.text, /working_dir or worktree/);
});

test("input validation rejects empty prompts and out-of-range waits", async () => {
  const { client } = await connect();
  const bad = await client.callTool({ name: "spawn_agent", arguments: { label: "x", prompt: "" } }).catch((e: Error) => e);
  assert.ok(bad instanceof Error || (bad as { isError?: boolean }).isError === true);
  const wait = await client.callTool({ name: "wait_agents", arguments: { ids: ["a"], timeout_seconds: 500 } }).catch((e: Error) => e);
  assert.ok(wait instanceof Error || (wait as { isError?: boolean }).isError === true);
});

test("list_jcode_sessions returns daemon sessions this server did not spawn", async () => {
  const { fake, call } = await connect();
  fake.sessions.set("other", { session_id: "other", status: "idle", title: "mine" });
  const res = JSON.parse((await call("list_jcode_sessions", {})).text);
  assert.equal(res[0].session_id, "other");
});
