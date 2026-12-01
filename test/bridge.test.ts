import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveBridgeCommand, waitUntilReachable } from "../src/bridge.js";
import { loadConfig } from "../src/config.js";

const win = { platform: "win32" as const };
const posix = { platform: "linux" as const };

test("an explicit bridge binary wins and gets the socket as its positional argument", () => {
  const cmd = resolveBridgeCommand({ bridgeBinary: "/x/bridge", socketPath: "/s.sock", binary: "/y/jcode" }, { ...posix, exists: () => true });
  assert.deepEqual(cmd, { command: "/x/bridge", args: ["/s.sock"] });
});

test("without a socket override the standalone bridge gets no arguments", () => {
  const cmd = resolveBridgeCommand({ bridgeBinary: "/x/bridge" }, posix);
  assert.deepEqual(cmd, { command: "/x/bridge", args: [] });
});

test("finds jcode-harness-api-bridge.exe next to the jcode binary on Windows", () => {
  const expected = String.raw`C:\jcode\jcode-harness-api-bridge.exe`;
  const cmd = resolveBridgeCommand({ binary: String.raw`C:\jcode\jcode.exe` }, { ...win, pathEnv: "", exists: (f) => f === expected });
  assert.equal(cmd.command, expected);
  assert.deepEqual(cmd.args, []);
});

test("finds the standalone bridge on PATH", () => {
  const found = "/opt/bin/jcode-harness-api-bridge";
  const cmd = resolveBridgeCommand({}, { ...posix, pathEnv: ["/usr/bin", "/opt/bin"].join(":"), exists: (f) => f === found });
  assert.equal(cmd.command, found);
});

test("falls back to the api-bridge subcommand when no standalone bridge exists", () => {
  const cmd = resolveBridgeCommand({ binary: "/b/jcode", socketPath: "/s.sock" }, { ...posix, pathEnv: "/usr/bin", exists: () => false });
  assert.deepEqual(cmd, { command: "/b/jcode", args: ["api-bridge", "--api-socket", "/s.sock"] });
  assert.deepEqual(resolveBridgeCommand({}, { ...posix, pathEnv: "", exists: () => false, bundled: () => undefined }), { command: "jcode", args: ["api-bridge"] });
});

test("the fallback uses the SDK's bundled jcode when no binary is configured", () => {
  const cmd = resolveBridgeCommand({}, { ...posix, pathEnv: "", exists: () => false, bundled: () => "/sdk/bin/jcode" });
  assert.deepEqual(cmd, { command: "/sdk/bin/jcode", args: ["api-bridge"] });
  const configured = resolveBridgeCommand({ binary: "/mine/jcode" }, { ...posix, pathEnv: "", exists: () => false, bundled: () => "/sdk/bin/jcode" });
  assert.equal(configured.command, "/mine/jcode");
});

test("waitUntilReachable retries until connect succeeds", async () => {
  let calls = 0;
  const value = await waitUntilReachable(
    async () => {
      if (++calls < 3) throw new Error("ENOENT");
      return "client";
    },
    { timeoutMs: 1000, sleep: async () => undefined },
  );
  assert.equal(value, "client");
  assert.equal(calls, 3);
});

test("waitUntilReachable gives up with the last error after the timeout", async () => {
  let t = 0;
  await assert.rejects(
    waitUntilReachable(async () => { throw new Error("ENOENT pipe"); }, {
      timeoutMs: 1000,
      now: () => t,
      sleep: async (ms) => { t += ms; },
    }),
    /within 1s; last connect error: ENOENT pipe/,
  );
});

test("waitUntilReachable stops at once when the bridge process is dead", async () => {
  let calls = 0;
  await assert.rejects(
    waitUntilReachable(async () => { calls++; throw new Error("ENOENT"); }, {
      timeoutMs: 60_000,
      isDead: () => "exited (code 2)",
      sleep: async () => { throw new Error("must not sleep"); },
    }),
    /bridge process exited \(code 2\); last connect error: ENOENT/,
  );
  assert.equal(calls, 1);
});

test("JCODE_MCP_BRIDGE_BINARY is read from the environment", () => {
  assert.equal(loadConfig({ JCODE_MCP_BRIDGE_BINARY: "/b" }).provider.bridgeBinary, "/b");
  assert.equal(loadConfig({}).provider.bridgeBinary, undefined);
});
