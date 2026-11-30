import type { CreatedWorktree } from "./worktree.js";

export type AgentState =
  | "starting"
  | "running"
  | "idle"
  | "failed"
  | "cancelled"
  | "disconnected"
  | "closed";

export interface PendingPermission {
  requestId: string;
  tool: string;
  description: string;
}

export interface AgentRecord {
  /** The jcode session id. Also what jcode Desktop and the TUI show. */
  id: string;
  label: string;
  workingDir: string;
  worktree?: CreatedWorktree;
  autoApprove: boolean;
  model?: string;
  state: AgentState;
  turns: number;
  cancelRequested: boolean;
  error?: string;
  /** Set when a turn ended without an error but also without any output. */
  warning?: string;
  /** Tool call count when the current turn started, to detect empty turns. */
  turnToolBase: number;
  stopReason?: string;
  /** Final assistant message of the last completed turn. */
  lastText: string;
  /** Tail of the assistant text streamed in the current or last turn. */
  liveText: string;
  toolCalls: number;
  recentTools: string[];
  usage?: { input: number; output: number; cacheReadInput?: number };
  pendingPermissions: PendingPermission[];
  createdAt: number;
  updatedAt: number;
}

/** What tools return to the model: a record without internal fields. */
export interface AgentSummary {
  id: string;
  label: string;
  state: AgentState;
  working_dir: string;
  branch?: string;
  turns: number;
  tool_calls: number;
  recent_tools: string[];
  usage?: AgentRecord["usage"];
  pending_permissions: PendingPermission[];
  error?: string;
  warning?: string;
  stop_reason?: string;
  last_text_preview: string;
  age_seconds: number;
  idle_seconds: number;
}

export const ACTIVE_STATES: ReadonlySet<AgentState> = new Set(["starting", "running"]);
export const LIVE_TEXT_LIMIT = 2000;
export const RECENT_TOOL_LIMIT = 8;

export function summarize(rec: AgentRecord, now: number): AgentSummary {
  return {
    id: rec.id,
    label: rec.label,
    state: rec.state,
    working_dir: rec.workingDir,
    ...(rec.worktree ? { branch: rec.worktree.branch } : {}),
    turns: rec.turns,
    tool_calls: rec.toolCalls,
    recent_tools: rec.recentTools,
    ...(rec.usage ? { usage: rec.usage } : {}),
    pending_permissions: rec.pendingPermissions,
    ...(rec.error ? { error: rec.error } : {}),
    ...(rec.warning ? { warning: rec.warning } : {}),
    ...(rec.stopReason ? { stop_reason: rec.stopReason } : {}),
    last_text_preview: (rec.lastText || rec.liveText).slice(-400),
    age_seconds: Math.round((now - rec.createdAt) / 1000),
    idle_seconds: Math.round((now - rec.updatedAt) / 1000),
  };
}
