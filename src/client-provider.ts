import { JcodeClient } from "@1jehuang/jcode-sdk";
import { startBridge } from "./bridge.js";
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
  /** connect mode: start the harness API bridge when nothing is listening. */
  autostartBridge: boolean;
  /** launch mode: copy the user's provider logins into the private instance. */
  inheritLogins: boolean;
  binary?: string;
  /** connect mode: bridge executable to autostart (JCODE_MCP_BRIDGE_BINARY). */
  bridgeBinary?: string;
  clientName: string;
  onClose: () => void;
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
          "Open jcode Desktop, start the harness API bridge (jcode-harness-api-bridge), or set JCODE_MCP_AUTOSTART_BRIDGE=1.",
      );
    }
    return startBridge(
      {
        ...(options.socketPath ? { socketPath: options.socketPath } : {}),
        ...(options.binary ? { binary: options.binary } : {}),
        ...(options.bridgeBinary ? { bridgeBinary: options.bridgeBinary } : {}),
      },
      () => connectOnce(options),
    );
  }
}

/**
 * Opens a fresh, dedicated connection on each call, for one agent. The daemon's
 * `create_session` returns the connection's current session when it already has
 * one, so agents that must be distinct sessions need distinct connections.
 * Returns undefined in launch mode, where every connection would start its own
 * private jcode instance.
 */
export function createAgentClientFactory(
  options: ProviderOptions,
): ((onClose: () => void) => Promise<JcodeLike>) | undefined {
  if (options.mode !== "connect") return undefined;
  return async (onClose) => {
    const client = await open(options);
    client.on("close", onClose);
    return client;
  };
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
