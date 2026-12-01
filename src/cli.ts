#!/usr/bin/env node
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AgentManager } from "./agents.js";
import { createAgentClientFactory, createClientProvider } from "./client-provider.js";
import { loadConfig } from "./config.js";
import { createServer } from "./server.js";
import { readVersion } from "./version.js";

const HELP = `jcode-mcp: MCP server that orchestrates jcode agent sessions (stdio).

Usage: jcode-mcp [--help | --version]
Run with no arguments to serve MCP over stdin/stdout. Configuration is by
JCODE_MCP_* environment variables; see the README.`;

async function main(): Promise<void> {
  const VERSION = readVersion();
  const arg = process.argv[2];
  if (arg === "--version" || arg === "-v") return void console.log(VERSION);
  if (arg === "--help" || arg === "-h") return void console.log(HELP);
  const config = loadConfig();
  // stdout belongs to the MCP protocol; every diagnostic goes to stderr.
  let manager: AgentManager | undefined;
  const providerOptions = { ...config.provider, onClose: () => manager?.handleDisconnect() };
  const getClient = createClientProvider(providerOptions);
  const openAgentClient = createAgentClientFactory(providerOptions);
  manager = new AgentManager(getClient, {
    worktreeRoot: config.worktreeRoot,
    allowedRoots: config.allowedRoots,
    ...(openAgentClient ? { openAgentClient } : {}),
  });
  const server = createServer(manager, VERSION);
  await server.connect(new StdioServerTransport());
  console.error(`jcode-mcp ${VERSION} ready (mode=${config.provider.mode})`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
