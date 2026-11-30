import { realpath } from "node:fs/promises";
import path from "node:path";
import {
  ACTIVE_STATES,
  LIVE_TEXT_LIMIT,
  RECENT_TOOL_LIMIT,
  summarize,
  type AgentRecord,
  type AgentSummary,
} from "./agent-types.js";
import type { EventLike, HistoryMessageLike, JcodeLike, PermissionDecision, SessionInfoLike } from "./jcode-like.js";
import { createWorktree, removeWorktree, repoToplevel, type WorktreeSpec } from "./worktree.js";

export interface SpawnInput {
  /** Short stable name, such as a task or bean id. Shown in the jcode session title. */
  label: string;
  prompt: string;
  title?: string;
  workingDir?: string;
  worktree?: WorktreeSpec;
  model?: string;
  autoApprove?: boolean;
}

export interface CloseInput {
  archive?: boolean;
  removeWorktree?: boolean;
  force?: boolean;
}

export interface ManagerOptions {
  /** Directory new worktrees are created under. */
  worktreeRoot: string;
  /** When set, every working dir and repo must be inside one of these. */
  allowedRoots?: string[];
  now?: () => number;
}

const MAX_WAIT_MS = 50_000;
const MAX_OUTPUT_CHARS = 20_000;

export function isInside(root: string, target: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  // A child named "..foo" is inside; only ".." itself or "../x" escapes.
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

/** Resolves symlinks when the path exists, else falls back to lexical resolution. */
async function canonical(target: string): Promise<string> {
  try {
    return await realpath(target);
  } catch {
    return path.resolve(target);
  }
}

export class AgentManager {
  private readonly agents = new Map<string, AgentRecord>();
  private readonly waiters = new Set<() => void>();
  private readonly now: () => number;

  constructor(
    private readonly getClient: () => Promise<JcodeLike>,
    private readonly options: ManagerOptions,
  ) {
    this.now = options.now ?? Date.now;
  }

  /**
   * Checks that `dir` is absolute and, when roots are configured, inside one of
   * them after resolving symlinks. This limits where an agent STARTS. It does not
   * confine what a running agent can read or write.
   */
  private async assertAllowed(dir: string): Promise<string> {
    if (!path.isAbsolute(dir)) throw new Error(`path must be absolute: ${dir}`);
    const roots = this.options.allowedRoots;
    const real = await canonical(dir);
    if (roots && roots.length > 0) {
      const realRoots = await Promise.all(roots.map(canonical));
      if (!realRoots.some((root) => isInside(root, real))) {
        throw new Error(`${dir} is outside JCODE_MCP_ALLOWED_ROOTS`);
      }
    }
    return real;
  }

  private get(id: string): AgentRecord {
    const rec = this.agents.get(id);
    if (!rec) throw new Error(`unknown agent ${id}; call list_agents`);
    return rec;
  }

  private touch(rec: AgentRecord): void {
    rec.updatedAt = this.now();
    for (const wake of [...this.waiters]) wake();
  }

  async spawn(input: SpawnInput): Promise<AgentSummary> {
    if (!input.worktree && !input.workingDir) {
      throw new Error("provide working_dir or worktree");
    }
    if (input.worktree) {
      await this.assertAllowed(input.worktree.repo);
      // The repo may be a subdirectory of a larger checkout that lies outside the roots.
      await this.assertAllowed(await repoToplevel(input.worktree.repo));
    }
    if (input.workingDir) await this.assertAllowed(input.workingDir);
    const client = await this.getClient();
    const worktree = input.worktree
      ? await createWorktree(input.worktree, this.options.worktreeRoot)
      : undefined;
    const workingDir = worktree?.path ?? (input.workingDir as string);
    let session: SessionInfoLike;
    try {
      session = await client.createSession({ workingDir });
      const title = input.title ? `${input.label}: ${input.title}` : input.label;
      await client.renameSession(session.session_id, title);
      if (input.model) await client.setModel(session.session_id, input.model);
    } catch (error) {
      if (worktree) await removeWorktree(worktree, true).catch(() => undefined);
      throw error;
    }
    const t = this.now();
    const rec: AgentRecord = {
      id: session.session_id,
      label: input.label,
      workingDir,
      ...(worktree ? { worktree } : {}),
      autoApprove: input.autoApprove ?? false,
      ...(input.model ? { model: input.model } : {}),
      state: "starting",
      turns: 0,
      cancelRequested: false,
      turnToolBase: 0,
      lastText: "",
      liveText: "",
      toolCalls: 0,
      recentTools: [],
      pendingPermissions: [],
      createdAt: t,
      updatedAt: t,
    };
    this.agents.set(rec.id, rec);
    this.startTurn(rec, client, input.prompt);
    return summarize(rec, this.now());
  }

  private startTurn(rec: AgentRecord, client: JcodeLike, prompt: string): void {
    rec.state = "running";
    rec.turns += 1;
    rec.cancelRequested = false;
    delete rec.error;
    delete rec.warning;
    delete rec.stopReason;
    rec.turnToolBase = rec.toolCalls;
    rec.liveText = "";
    this.touch(rec);
    client
      .run(rec.id, prompt, { autoApprove: rec.autoApprove, onEvent: (event) => this.onEvent(rec, event) })
      .then((result) => {
        if (rec.state === "closed" || rec.state === "disconnected") return;
        rec.lastText = result.finalText || result.text;
        rec.usage = result.usage ?? rec.usage;
        rec.pendingPermissions = [];
        if (rec.cancelRequested) {
          rec.state = "cancelled";
        } else if (result.stopReason) {
          rec.state = "failed";
          rec.stopReason = result.stopReason;
          rec.error = result.stopMessage ?? result.stopReason;
        } else {
          rec.state = "idle";
          if (!rec.lastText.trim() && rec.toolCalls === rec.turnToolBase) {
            rec.warning =
              "turn finished with no output and no tool calls; jcode may have no working provider login (check `jcode auth` / the Desktop login)";
          }
        }
      })
      .catch((error: unknown) => {
        if (rec.state === "closed" || rec.state === "disconnected") return;
        rec.state = rec.cancelRequested ? "cancelled" : "failed";
        rec.error = error instanceof Error ? error.message : String(error);
      })
      .finally(() => this.touch(rec));
  }

  private onEvent(rec: AgentRecord, event: EventLike): void {
    switch (event.ev) {
      case "text_delta":
        rec.liveText = (rec.liveText + String(event.text ?? "")).slice(-LIVE_TEXT_LIMIT);
        break;
      case "tool_start":
        rec.toolCalls += 1;
        rec.recentTools = [...rec.recentTools, String(event.name ?? "tool")].slice(-RECENT_TOOL_LIMIT);
        break;
      case "token_usage":
        rec.usage = {
          input: Number(event.input ?? 0),
          output: Number(event.output ?? 0),
          ...(typeof event.cache_read_input === "number" ? { cacheReadInput: event.cache_read_input } : {}),
        };
        break;
      case "permission_request":
        if (!rec.autoApprove) {
          rec.pendingPermissions.push({
            requestId: String(event.request_id),
            tool: String(event.tool_name ?? ""),
            description: String(event.description ?? ""),
          });
        }
        break;
    }
    this.touch(rec);
  }

  list(includeClosed = false): AgentSummary[] {
    const now = this.now();
    return [...this.agents.values()]
      .filter((rec) => includeClosed || rec.state !== "closed")
      .map((rec) => summarize(rec, now));
  }

  status(id: string): AgentSummary {
    return summarize(this.get(id), this.now());
  }

  async output(id: string, tail = 0): Promise<{ summary: AgentSummary; final_text: string; history: HistoryMessageLike[] }> {
    const rec = this.get(id);
    let history: HistoryMessageLike[] = [];
    if (tail > 0) {
      const client = await this.getClient();
      const raw = await client.peekSession(id, Math.min(tail, 50));
      history = raw.map((m) => ({ role: m.role, content: m.content.slice(-4000) }));
    }
    return {
      summary: summarize(rec, this.now()),
      final_text: (rec.lastText || rec.liveText).slice(-MAX_OUTPUT_CHARS),
      history,
    };
  }

  /** Steers a running agent (soft interrupt) or starts a new turn on an idle one. */
  async message(id: string, text: string, urgent = false): Promise<AgentSummary> {
    const rec = this.get(id);
    if (rec.state === "closed") throw new Error(`agent ${id} is closed`);
    const client = await this.getClient();
    if (ACTIVE_STATES.has(rec.state)) {
      await client.softInterrupt(id, text, urgent);
    } else {
      if (rec.state === "disconnected") await client.attachSession(id);
      this.startTurn(rec, client, text);
    }
    return summarize(rec, this.now());
  }

  async cancel(id: string): Promise<AgentSummary> {
    const rec = this.get(id);
    if (!ACTIVE_STATES.has(rec.state)) return summarize(rec, this.now());
    rec.cancelRequested = true;
    const client = await this.getClient();
    await client.cancel(id);
    this.touch(rec);
    return summarize(rec, this.now());
  }

  async respondPermission(id: string, requestId: string, decision: PermissionDecision): Promise<AgentSummary> {
    const rec = this.get(id);
    if (!rec.pendingPermissions.some((p) => p.requestId === requestId)) {
      throw new Error(`no pending permission ${requestId} on agent ${id}`);
    }
    const client = await this.getClient();
    await client.respondToPermission(id, requestId, decision);
    rec.pendingPermissions = rec.pendingPermissions.filter((p) => p.requestId !== requestId);
    this.touch(rec);
    return summarize(rec, this.now());
  }

  /** Waits until any (default) or all of the agents stop being active, or the timeout passes. */
  async wait(ids: string[], timeoutMs: number, mode: "any" | "all" = "any"): Promise<{ timed_out: boolean; agents: AgentSummary[] }> {
    const recs = ids.map((id) => this.get(id));
    const settled = (rec: AgentRecord) => !ACTIVE_STATES.has(rec.state) || rec.pendingPermissions.length > 0;
    const satisfied = () => (mode === "all" ? recs.every(settled) : recs.some(settled));
    const limit = Math.min(Math.max(timeoutMs, 0), MAX_WAIT_MS);
    let timedOut = false;
    if (!satisfied()) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          timedOut = true;
          done();
        }, limit);
        const wake = () => {
          if (satisfied()) done();
        };
        const done = () => {
          clearTimeout(timer);
          this.waiters.delete(wake);
          resolve();
        };
        this.waiters.add(wake);
      });
    }
    return { timed_out: timedOut, agents: recs.map((rec) => summarize(rec, this.now())) };
  }

  async close(id: string, input: CloseInput = {}): Promise<AgentSummary> {
    const rec = this.get(id);
    const client = await this.getClient().catch(() => undefined);
    if (client && ACTIVE_STATES.has(rec.state)) {
      rec.cancelRequested = true;
      await client.cancel(id).catch(() => undefined);
    }
    if (input.removeWorktree && rec.worktree) {
      await removeWorktree(rec.worktree, input.force ?? false);
    }
    if (input.archive && client) await client.archiveSession(id);
    rec.state = "closed";
    this.touch(rec);
    this.agents.delete(id);
    return summarize(rec, this.now());
  }

  /** Called when the jcode connection drops (daemon reload or restart). */
  handleDisconnect(): void {
    for (const rec of this.agents.values()) {
      if (ACTIVE_STATES.has(rec.state)) {
        rec.state = "disconnected";
        rec.error = "jcode connection closed; the session may still be running in the daemon";
        this.touch(rec);
      }
    }
  }

  async listJcodeSessions(limit = 50): Promise<SessionInfoLike[]> {
    const client = await this.getClient();
    return client.listSessions({ limit });
  }
}
