#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AgentManager } from "./agents.js";
import { createClientProvider } from "./client-provider.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";

const VERSION = "0.1.0";

async function main(): Promise<void> {
  const config = loadConfig();
  // stdout belongs to the MCP protocol; every diagnostic goes to stderr.
  let manager: AgentManager | undefined;
  const getClient = createClientProvider({ ...config.provider, onClose: () => manager?.handleDisconnect() });
  manager = new AgentManager(getClient, { worktreeRoot: config.worktreeRoot, allowedRoots: config.allowedRoots });
  const server = createServer(manager, VERSION);
  await server.connect(new StdioServerTransport());
  console.error(`jcode-mcp ${VERSION} ready (mode=${config.provider.mode})`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
