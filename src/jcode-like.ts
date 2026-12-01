/**
 * The slice of `JcodeClient` (@1jehuang/jcode-sdk) this server uses.
 * Keeping it narrow lets tests drive the manager with an in-memory fake and
 * documents exactly which SDK calls the integration depends on.
 */
export type PermissionDecision = "allow" | "allow_always" | "deny";

export interface EventLike {
  ev: string;
  [key: string]: unknown;
}

export interface TurnResultLike {
  text: string;
  finalText: string;
  stopReason?: string;
  stopMessage?: string;
  toolCalls: Array<{ name: string; error?: string }>;
  usage?: { input: number; output: number; cacheReadInput?: number };
}

export interface SessionInfoLike {
  session_id: string;
  title?: string;
  status: string;
  working_dir?: string;
  parent_session_id?: string;
  agent_label?: string;
  swarm_status?: string;
  archived?: boolean;
}

export interface HistoryMessageLike {
  role: string;
  content: string;
}

export interface JcodeLike {
  createSession(options: { workingDir?: string }): Promise<SessionInfoLike>;
  renameSession(sessionId: string, title?: string): Promise<void>;
  setModel(sessionId: string, model: string): Promise<void>;
  run(
    sessionId: string,
    content: string,
    options?: { onEvent?: (event: EventLike) => void; autoApprove?: boolean },
  ): Promise<TurnResultLike>;
  softInterrupt(sessionId: string, content: string, urgent?: boolean): Promise<void>;
  cancel(sessionId: string): Promise<void>;
  respondToPermission(sessionId: string, requestId: string, decision: PermissionDecision): Promise<void>;
  peekSession(sessionId: string, limit?: number): Promise<HistoryMessageLike[]>;
  attachSession(sessionId: string): Promise<SessionInfoLike>;
  archiveSession(sessionId: string): Promise<void>;
  restoreSession(sessionId: string): Promise<void>;
  listSessions(options?: { includeArchived?: boolean; limit?: number }): Promise<SessionInfoLike[]>;
  close(): Promise<void>;
  on(event: "close", listener: (error?: Error) => void): unknown;
}
