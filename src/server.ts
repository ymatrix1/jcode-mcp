import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { AgentManager } from "./agents.js";

type ToolResult = { content: Array<{ type: "text"; text: string }>; isError?: boolean };

function ok(value: unknown): ToolResult {
  return { content: [{ type: "text", text: JSON.stringify(value, null, 2) }] };
}

function fail(error: unknown): ToolResult {
  const message = error instanceof Error ? error.message : String(error);
  return { content: [{ type: "text", text: message }], isError: true };
}

/** Wraps a handler so thrown errors become MCP tool errors instead of protocol errors. */
function tool<A>(handler: (args: A) => Promise<unknown> | unknown): (args: A) => Promise<ToolResult> {
  return async (args) => {
    try {
      return ok(await handler(args));
    } catch (error) {
      return fail(error);
    }
  };
}

const id = z.string().min(1).describe("jcode session id returned by spawn_agent");

export function createServer(manager: AgentManager, version: string): McpServer {
  const server = new McpServer({ name: "jcode-mcp", version });

  server.registerTool(
    "spawn_agent",
    {
      description:
        "Start a jcode agent session on a task and return immediately. The session is a normal jcode session " +
        "(visible in jcode Desktop and the TUI when connected to the user's jcode). Give it a git worktree so " +
        "parallel agents do not edit the same files. Poll with agent_status, or block briefly with wait_agents.",
      inputSchema: {
        label: z.string().min(1).max(60).describe("Short stable name, e.g. a task id. Becomes the session title prefix."),
        prompt: z.string().min(1).describe("The full task for the agent. It has no other context."),
        title: z.string().max(120).optional().describe("Human-readable task title shown in jcode."),
        working_dir: z.string().optional().describe("Absolute directory to work in. Use worktree instead for isolation."),
        worktree: z
          .object({
            repo: z.string().describe("Absolute path of the main git checkout"),
            branch: z.string().describe("New branch to create for this agent"),
            base: z.string().optional().describe("Start point, default current HEAD"),
          })
          .optional()
          .describe("Create a fresh git worktree and branch and run the agent there."),
        model: z.string().optional().describe("jcode model id; omit for the configured default."),
        auto_approve: z
          .boolean()
          .optional()
          .describe("Auto-allow every tool permission request. Default false: requests wait for respond_permission."),
      },
    },
    tool((a) =>
      manager.spawn({
        label: a.label,
        prompt: a.prompt,
        ...(a.title ? { title: a.title } : {}),
        ...(a.working_dir ? { workingDir: a.working_dir } : {}),
        ...(a.worktree
          ? { worktree: { repo: a.worktree.repo, branch: a.worktree.branch, ...(a.worktree.base ? { base: a.worktree.base } : {}) } }
          : {}),
        ...(a.model ? { model: a.model } : {}),
        ...(a.auto_approve !== undefined ? { autoApprove: a.auto_approve } : {}),
      }),
    ),
  );

  server.registerTool(
    "list_agents",
    {
      description: "List agents spawned through this server, with state, tool counts and pending permission requests.",
      inputSchema: { include_closed: z.boolean().optional() },
    },
    tool((a: { include_closed?: boolean }) => manager.list(a.include_closed ?? false)),
  );

  server.registerTool(
    "agent_status",
    { description: "State of one agent: running, idle, failed, cancelled, disconnected.", inputSchema: { id } },
    tool((a: { id: string }) => manager.status(a.id)),
  );

  server.registerTool(
    "agent_output",
    {
      description:
        "The agent's last final message, plus optionally the last N transcript messages. " +
        "Do not treat a worker's claim of success as proof: check its diff and run the tests yourself.",
      inputSchema: { id, tail: z.number().int().min(0).max(50).optional().describe("Transcript messages to include") },
    },
    tool((a: { id: string; tail?: number }) => manager.output(a.id, a.tail ?? 0)),
  );

  server.registerTool(
    "wait_agents",
    {
      description:
        "Block up to timeout_seconds (max 50) until any or all agents stop running or ask for a permission. " +
        "Prefer this over repeated polling.",
      inputSchema: {
        ids: z.array(z.string().min(1)).min(1),
        timeout_seconds: z.number().min(0).max(50).optional(),
        mode: z.enum(["any", "all"]).optional(),
      },
    },
    tool((a: { ids: string[]; timeout_seconds?: number; mode?: "any" | "all" }) =>
      manager.wait(a.ids, (a.timeout_seconds ?? 30) * 1000, a.mode ?? "any"),
    ),
  );

  server.registerTool(
    "message_agent",
    {
      description:
        "Send text to an agent. A running agent gets it as a soft interrupt (urgent=true skips pending tool calls); " +
        "an idle agent starts a new turn with it.",
      inputSchema: { id, text: z.string().min(1), urgent: z.boolean().optional() },
    },
    tool((a: { id: string; text: string; urgent?: boolean }) => manager.message(a.id, a.text, a.urgent ?? false)),
  );

  server.registerTool(
    "respond_permission",
    {
      description: "Answer a pending tool permission request shown in agent_status.pending_permissions.",
      inputSchema: { id, request_id: z.string().min(1), decision: z.enum(["allow", "allow_always", "deny"]) },
    },
    tool((a: { id: string; request_id: string; decision: "allow" | "allow_always" | "deny" }) =>
      manager.respondPermission(a.id, a.request_id, a.decision),
    ),
  );

  server.registerTool(
    "cancel_agent",
    { description: "Interrupt the agent's current turn. The session stays open and can be messaged again.", inputSchema: { id } },
    tool((a: { id: string }) => manager.cancel(a.id)),
  );

  server.registerTool(
    "close_agent",
    {
      description:
        "Stop tracking an agent. Optionally archive the jcode session (hides it in Desktop) and remove its git worktree. " +
        "Removing a worktree with uncommitted changes needs force=true.",
      inputSchema: {
        id,
        archive: z.boolean().optional(),
        remove_worktree: z.boolean().optional(),
        force: z.boolean().optional(),
      },
    },
    tool((a: { id: string; archive?: boolean; remove_worktree?: boolean; force?: boolean }) =>
      manager.close(a.id, {
        ...(a.archive !== undefined ? { archive: a.archive } : {}),
        ...(a.remove_worktree !== undefined ? { removeWorktree: a.remove_worktree } : {}),
        ...(a.force !== undefined ? { force: a.force } : {}),
      }),
    ),
  );

  server.registerTool(
    "list_jcode_sessions",
    {
      description: "List sessions known to the connected jcode daemon, including ones this server did not spawn.",
      inputSchema: { limit: z.number().int().min(1).max(200).optional() },
    },
    tool((a: { limit?: number }) => manager.listJcodeSessions(a.limit ?? 50)),
  );

  server.registerTool(
    "restore_jcode_session",
    {
      description: "Unhide a jcode session that close_agent archived (archive=true), so it shows in Desktop again.",
      inputSchema: { id: z.string().min(1).describe("jcode session id") },
    },
    tool((a: { id: string }) => manager.restoreJcodeSession(a.id)),
  );

  return server;
}
