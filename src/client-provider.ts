import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { JcodeClient, apiSocketPath, bundledJcodeBinary } from "@1jehuang/jcode-sdk";
import type { JcodeLike } from "./jcode-like.js";

export interface ProviderOptions {
  /**
   * connect: attach to the user's own jcode through the harness API bridge, so
   *   sessions show up in jcode Desktop and the TUI (default).
   * launch: start a private, isolated jcode instance. Sessions are invisible to
   *   the user's own clients and die with this process.
   */
  mode: "connect" | "launch";
  socketPath?: string;
  /** connect mode: start `jcode api-bridge` when nothing is listening. */
  autostartBridge: boolean;
  /** launch mode: copy the user's provider logins into the private instance. */
  inheritLogins: boolean;
  binary?: string;
  clientName: string;
  onClose: () => void;
}

const BRIDGE_WAIT_MS = 15_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function startBridge(options: ProviderOptions): Promise<void> {
  const socket = options.socketPath ?? apiSocketPath();
  const binary = options.binary ?? bundledJcodeBinary() ?? "jcode";
  const args = ["api-bridge", ...(options.socketPath ? ["--api-socket", options.socketPath] : [])];
  const child = spawn(binary, args, { detached: true, stdio: "ignore" });
  child.on("error", () => undefined);
  child.unref();
  const deadline = Date.now() + BRIDGE_WAIT_MS;
  while (Date.now() < deadline) {
    if (existsSync(socket)) return;
    await sleep(200);
  }
  throw new Error(`jcode api-bridge did not create ${socket} within ${BRIDGE_WAIT_MS / 1000}s`);
}

async function connectOnce(options: ProviderOptions): Promise<JcodeClient> {
  return JcodeClient.connect({
    clientName: options.clientName,
    ...(options.socketPath ? { socketPath: options.socketPath } : {}),
  });
}

async function open(options: ProviderOptions): Promise<JcodeClient> {
  if (options.mode === "launch") {
    return JcodeClient.launch({
      inheritLogins: options.inheritLogins,
      clientName: options.clientName,
      ...(options.binary ? { binary: options.binary } : {}),
    });
  }
  try {
    return await connectOnce(options);
  } catch (error) {
    if (!options.autostartBridge) {
      throw new Error(
        `cannot reach the jcode harness API (${error instanceof Error ? error.message : String(error)}). ` +
          "Open jcode Desktop, run `jcode api-bridge`, or set JCODE_MCP_AUTOSTART_BRIDGE=1.",
      );
    }
    await startBridge(options);
    return connectOnce(options);
  }
}

/**
 * Returns a function that yields a live client, reconnecting after the daemon
 * reloads or restarts. Concurrent callers share one in-flight connection.
 */
export function createClientProvider(options: ProviderOptions): () => Promise<JcodeLike> {
  let current: Promise<JcodeClient> | undefined;
  return () => {
    if (!current) {
      const attempt = open(options).then((client) => {
        client.on("close", () => {
          if (current === attempt) current = undefined;
          options.onClose();
        });
        return client;
      });
      attempt.catch(() => {
        if (current === attempt) current = undefined;
      });
      current = attempt;
    }
    return current as Promise<JcodeLike>;
  };
}
