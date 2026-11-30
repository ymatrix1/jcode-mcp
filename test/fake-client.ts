import { EventEmitter } from "node:events";
import type {
  EventLike,
  HistoryMessageLike,
  JcodeLike,
  PermissionDecision,
  SessionInfoLike,
  TurnResultLike,
} from "../src/jcode-like.js";

export interface PendingRun {
  sessionId: string;
  prompt: string;
  emit: (event: EventLike) => void;
  finish: (result?: Partial<TurnResultLike>) => void;
  fail: (error: Error) => void;
}

/** In-memory JcodeLike. Turns stay open until the test finishes or fails them. */
export class FakeClient extends EventEmitter implements JcodeLike {
  readonly calls: Array<[string, ...unknown[]]> = [];
  readonly runs: PendingRun[] = [];
  readonly sessions = new Map<string, SessionInfoLike>();
  history: HistoryMessageLike[] = [];
  private counter = 0;

  async createSession(options: { workingDir?: string }): Promise<SessionInfoLike> {
    const id = `session_${++this.counter}`;
    const info: SessionInfoLike = { session_id: id, status: "idle", ...(options.workingDir ? { working_dir: options.workingDir } : {}) };
    this.sessions.set(id, info);
    this.calls.push(["createSession", options]);
    return info;
  }
  async renameSession(id: string, title?: string): Promise<void> {
    this.calls.push(["renameSession", id, title]);
    const s = this.sessions.get(id);
    if (s && title) s.title = title;
  }
  async setModel(id: string, model: string): Promise<void> {
    this.calls.push(["setModel", id, model]);
  }
  run(sessionId: string, prompt: string, options: { onEvent?: (e: EventLike) => void; autoApprove?: boolean } = {}): Promise<TurnResultLike> {
    this.calls.push(["run", sessionId, prompt, options.autoApprove]);
    return new Promise((resolve, reject) => {
      this.runs.push({
        sessionId,
        prompt,
        emit: (event) => options.onEvent?.(event),
        finish: (result = {}) => resolve({ text: "", finalText: "", toolCalls: [], ...result }),
        fail: reject,
      });
    });
  }
  async softInterrupt(id: string, text: string, urgent?: boolean): Promise<void> {
    this.calls.push(["softInterrupt", id, text, urgent]);
  }
  async cancel(id: string): Promise<void> {
    this.calls.push(["cancel", id]);
  }
  async respondToPermission(id: string, requestId: string, decision: PermissionDecision): Promise<void> {
    this.calls.push(["respondToPermission", id, requestId, decision]);
  }
  async peekSession(id: string, limit?: number): Promise<HistoryMessageLike[]> {
    this.calls.push(["peekSession", id, limit]);
    return this.history;
  }
  async attachSession(id: string): Promise<SessionInfoLike> {
    this.calls.push(["attachSession", id]);
    return this.sessions.get(id) ?? { session_id: id, status: "idle" };
  }
  async archiveSession(id: string): Promise<void> {
    this.calls.push(["archiveSession", id]);
  }
  async listSessions(): Promise<SessionInfoLike[]> {
    return [...this.sessions.values()];
  }
  async close(): Promise<void> {
    this.emit("close");
  }
  names(): string[] {
    return this.calls.map((c) => c[0]);
  }
}
