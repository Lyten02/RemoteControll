import type Database from "better-sqlite3";
import type { AppConfig } from "../config/schema.js";

export type SessionState = "new" | "starting" | "idle" | "running" |
  "waiting_input" | "stopped" | "resumable" | "failed" | "archived";
export interface TopicSessionRecord {
  id: string; chatId: string; threadId: number; projectId: string; sessionId: string | null;
  sessionFile: string | null; title: string; state: SessionState; backend: AppConfig["agentBackend"] | null;
  model: string | null; thinking: string; maxTime: number; childPid: number | null;
  lastActivity: number; lastError: string | null;
}

const select = `SELECT id, chat_id AS chatId, thread_id AS threadId, project_id AS projectId,
 session_id AS sessionId, session_file AS sessionFile, title, state, backend, model, thinking,
 max_time AS maxTime, child_pid AS childPid, last_activity AS lastActivity,
 last_error AS lastError FROM topic_sessions`;

export class SessionRepository {
  constructor(private readonly db: Database.Database) {}
  create(row: TopicSessionRecord): void {
    this.db.prepare(`INSERT INTO topic_sessions (id, chat_id, thread_id, project_id, session_id,
      session_file, title, state, backend, model, thinking, approval_mode, max_time, child_pid, last_activity, last_error)
      VALUES (@id,@chatId,@threadId,@projectId,@sessionId,@sessionFile,@title,@state,@backend,@model,@thinking,'yolo',@maxTime,@childPid,@lastActivity,@lastError)`).run(row);
  }
  byTopic(chatId: string, threadId: number): TopicSessionRecord | undefined {
    return this.db.prepare(`${select} WHERE chat_id = ? AND thread_id = ?`).get(chatId, threadId) as TopicSessionRecord | undefined;
  }
  find(id: string): TopicSessionRecord | undefined {
    return this.db.prepare(`${select} WHERE id = ?`).get(id) as TopicSessionRecord | undefined;
  }
  listProject(projectId: string): TopicSessionRecord[] {
    return this.db.prepare(`${select} WHERE project_id = ? ORDER BY last_activity DESC`).all(projectId) as TopicSessionRecord[];
  }
  listChat(chatId: string): TopicSessionRecord[] {
    return this.db.prepare(`${select} WHERE chat_id = ? AND state != 'archived' ORDER BY last_activity DESC`).all(chatId) as TopicSessionRecord[];
  }
  updateIdentity(id: string, sessionId: string, sessionFile: string): void {
    this.db.prepare("UPDATE topic_sessions SET session_id=?, session_file=?, last_activity=? WHERE id=?")
      .run(sessionId, sessionFile, Date.now(), id);
  }
  markStarted(id: string, state: { sessionId: string; sessionFile: string; childPid?: number },
    backend: AppConfig["agentBackend"]): void {
    const result = this.db.prepare(`UPDATE topic_sessions SET session_id=?, session_file=?, child_pid=?,
      backend=?, state='idle', last_error=NULL, last_activity=? WHERE id=?`)
      .run(state.sessionId, state.sessionFile, state.childPid ?? null, backend, Date.now(), id);
    if (result.changes !== 1) throw new Error(`Session ${id} not found`);
  }
  pendingStarts(): TopicSessionRecord[] {
    return this.db.prepare(`${select} WHERE state IN ('new','starting') AND session_file IS NULL`).all() as TopicSessionRecord[];
  }
  updateState(id: string, state: SessionState, childPid: number | null, error: string | null = null): void {
    this.db.prepare("UPDATE topic_sessions SET state=?, child_pid=?, last_error=?, last_activity=? WHERE id=?")
      .run(state, childPid, error, Date.now(), id);
  }
  running(): TopicSessionRecord[] {
    return this.db.prepare(`${select} WHERE child_pid IS NOT NULL OR
      (backend = 'codex' AND state IN ('starting','idle','running','waiting_input'))`).all() as TopicSessionRecord[];
  }
}
