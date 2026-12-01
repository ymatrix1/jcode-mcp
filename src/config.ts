import os from "node:os";
import path from "node:path";
import type { ProviderOptions } from "./client-provider.js";

export interface Config {
  provider: Omit<ProviderOptions, "onClose">;
  worktreeRoot: string;
  allowedRoots: string[];
}

function parseRoots(raw: string | undefined): string[] {
  if (raw === undefined) return [];
  const roots = raw.split(path.delimiter).map((r) => r.trim()).filter(Boolean);
  // A set-but-empty value must not silently mean "unrestricted".
  if (roots.length === 0) {
    throw new Error("JCODE_MCP_ALLOWED_ROOTS is set but lists no directories; unset it or give absolute paths");
  }
  const relative = roots.find((r) => !path.isAbsolute(r));
  if (relative) throw new Error(`JCODE_MCP_ALLOWED_ROOTS entries must be absolute paths, got ${JSON.stringify(relative)}`);
  return roots;
}

const truthy = (value: string | undefined) => value === "1" || value === "true";

/**
 * Reads configuration from the environment.
 *   JCODE_MCP_MODE              connect (default) | launch
 *   JCODE_MCP_AUTOSTART_BRIDGE  1 to start the harness API bridge when it is not running
 *   JCODE_MCP_INHERIT_LOGINS    launch mode only, default 1; set 0 to start without the user's logins
 *   JCODE_MCP_SOCKET            harness API socket path override
 *   JCODE_MCP_BINARY            jcode binary path override
 *   JCODE_MCP_BRIDGE_BINARY     bridge executable to autostart (default: jcode-harness-api-bridge next to the jcode binary or on PATH, else `jcode api-bridge`)
 *   JCODE_MCP_WORKTREE_ROOT     where spawn_agent creates worktrees (default ~/.jcode-mcp/worktrees)
 *   JCODE_MCP_ALLOWED_ROOTS     directories agents may work in, separated by the platform path delimiter (default: unrestricted)
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const mode = env.JCODE_MCP_MODE ?? "connect";
  if (mode !== "connect" && mode !== "launch") {
    throw new Error(`JCODE_MCP_MODE must be "connect" or "launch", got ${JSON.stringify(mode)}`);
  }
  return {
    provider: {
      mode,
      ...(env.JCODE_MCP_SOCKET ? { socketPath: env.JCODE_MCP_SOCKET } : {}),
      autostartBridge: truthy(env.JCODE_MCP_AUTOSTART_BRIDGE),
      inheritLogins: env.JCODE_MCP_INHERIT_LOGINS !== "0",
      ...(env.JCODE_MCP_BINARY ? { binary: env.JCODE_MCP_BINARY } : {}),
      ...(env.JCODE_MCP_BRIDGE_BINARY ? { bridgeBinary: env.JCODE_MCP_BRIDGE_BINARY } : {}),
      clientName: "jcode-mcp",
    },
    worktreeRoot: env.JCODE_MCP_WORKTREE_ROOT ?? path.join(os.homedir(), ".jcode-mcp", "worktrees"),
    allowedRoots: parseRoots(env.JCODE_MCP_ALLOWED_ROOTS),
  };
}
