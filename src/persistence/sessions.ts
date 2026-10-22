import type Database from "better-sqlite3";
import type { ProcessOwnership } from "../application/processControl.js";
import type { AgentRole } from "../omp/port.js";

export type SessionState = "new" | "starting" | "idle" | "running" |
  "waiting_input" | "stopped" | "resumable" | "failed" | "archived";
export type SessionChannelKind = "topic" | "general";

export interface TopicSessionRecord {
  id: string; chatId: string; threadId: number | null; channelKind?: SessionChannelKind; projectId: string; sessionId: string | null; sessionFile: string | null; title: string; state: SessionState; provider?: string | null; model: string | null; thinking: string; agentRole?: AgentRole; maxTime: number;
  childPid: number | null; createdAt?: number; processStartedAt: string | null; processSessionIdentity: string | null; processExecutable: string | null; daemonInstanceId: string | null; lastActivity: number; lastError: string | null;
}

export interface SessionForkRecord {
  forkId: string; parentSessionId: string; sourceOmpSessionId: string; forkedSessionId: string;
  snapshotPath: string; forkedAt: number; sourceTelegramMessageId: number | null;
}

const select = `SELECT id, chat_id AS chatId, thread_id AS threadId, channel_kind AS channelKind, project_id AS projectId, session_id AS sessionId, session_file AS sessionFile, title, state, provider, model, thinking, agent_role AS agentRole, max_time AS maxTime, child_pid AS childPid, created_at AS createdAt,
 process_started_at AS processStartedAt, process_session_identity AS processSessionIdentity, process_executable AS processExecutable, daemon_instance_id AS daemonInstanceId, last_activity AS lastActivity, last_error AS lastError FROM topic_sessions`;

export class SessionRepository {
  constructor(private readonly db: Database.Database) {}
  create(row: TopicSessionRecord): void {
    this.db.prepare(`INSERT INTO topic_sessions (id, chat_id, thread_id, channel_kind, project_id,
      session_id, session_file, title, state, provider, model, thinking, agent_role, approval_mode,
      max_time, child_pid, created_at, process_started_at, process_session_identity,
      process_executable, daemon_instance_id, last_activity, last_error)
      VALUES (@id,@chatId,@threadId,@channelKind,@projectId,
      @sessionId,@sessionFile,@title,@state,@provider,@model,@thinking,@agentRole,'yolo',@maxTime,
      @childPid,@createdAt,@processStartedAt,@processSessionIdentity,@processExecutable,
      @daemonInstanceId,@lastActivity,@lastError)`)
      .run({ ...row, channelKind: row.channelKind ?? "topic", provider: row.provider ?? null,
        agentRole: row.agentRole ?? "default", createdAt: row.createdAt ?? row.lastActivity });
  }
  byTopic(chatId: string, threadId: number): TopicSessionRecord | undefined {
    return this.db.prepare(`${select} WHERE chat_id = ? AND thread_id = ?
      AND channel_kind = 'topic' AND state != 'archived'`)
      .get(chatId, threadId) as TopicSessionRecord | undefined;
  }
  byGeneral(chatId: string, projectId: string): TopicSessionRecord | undefined {
    return this.db.prepare(`${select} WHERE chat_id = ? AND project_id = ?
      AND channel_kind = 'general' AND state != 'archived'`)
      .get(chatId, projectId) as TopicSessionRecord | undefined;
  }
  find(id: string): TopicSessionRecord | undefined {
    return this.db.prepare(`${select} WHERE id = ?`).get(id) as TopicSessionRecord | undefined;
  }
  listProject(projectId: string): TopicSessionRecord[] {
    return this.db.prepare(`${select} WHERE project_id = ? ORDER BY last_activity DESC`).all(projectId) as TopicSessionRecord[];
  }
  listChat(chatId: string): TopicSessionRecord[] {
    return this.db.prepare(`${select} WHERE chat_id = ? AND channel_kind = 'topic'
      AND state != 'archived' ORDER BY last_activity DESC`).all(chatId) as TopicSessionRecord[];
  }
  listGeneralChat(chatId: string): TopicSessionRecord[] {
    return this.db.prepare(`${select} WHERE chat_id = ? AND channel_kind = 'general'
      AND state != 'archived' ORDER BY last_activity DESC`).all(chatId) as TopicSessionRecord[];
  }
  mirrorCandidates(): TopicSessionRecord[] {
    return this.db.prepare(`${select} WHERE (session_id IS NOT NULL OR state = 'archived')
      AND (session_file IS NULL OR session_file NOT LIKE 'codex:%') ORDER BY created_at`).all() as TopicSessionRecord[];
  }
  updateModel(id: string, provider: string, model: string): void {
    const result = this.db.prepare(`UPDATE topic_sessions SET provider=?, model=?, agent_role='custom',
      last_activity=? WHERE id=? AND state != 'archived'`).run(provider, model, Date.now(), id);
    if (result.changes !== 1) throw new Error(`Session ${id} not found`);
  }
  updateThinking(id: string, thinking: string): void {
    const result = this.db.prepare(`UPDATE topic_sessions SET thinking=?, last_activity=?
      WHERE id=? AND state != 'archived'`).run(thinking, Date.now(), id);
    if (result.changes !== 1) throw new Error(`Session ${id} not found`);
  }
  updateAgentRole(id: string, agentRole: AgentRole): void {
    const result = this.db.prepare(`UPDATE topic_sessions SET agent_role=?, provider=NULL, model=NULL,
      last_activity=? WHERE id=? AND state != 'archived'`).run(agentRole, Date.now(), id);
    if (result.changes !== 1) throw new Error(`Session ${id} not found`);
  }
  updateIdentity(id: string, sessionId: string, sessionFile: string): void {
    this.db.prepare(`UPDATE topic_sessions SET session_id=?, session_file=?,
      process_session_identity=CASE WHEN child_pid IS NULL THEN process_session_identity ELSE ? END,
      last_activity=? WHERE id=?`).run(sessionId, sessionFile, sessionId, Date.now(), id);
  }
  markStarted(id: string, state: { sessionId: string; sessionFile: string; childPid?: number }): void {
    const result = this.db.prepare(`UPDATE topic_sessions SET session_id=?, session_file=?, child_pid=?,
      process_session_identity=CASE WHEN ? IS NULL THEN process_session_identity ELSE ? END,
      state='idle', last_error=NULL, last_activity=? WHERE id=? AND state != 'archived'`)
      .run(state.sessionId, state.sessionFile, state.childPid ?? null, state.childPid ?? null,
        state.sessionId, Date.now(), id);
    if (result.changes !== 1) throw new Error(`Session ${id} not found`);
  }
  markStarting(id: string, childPid: number | null): void {
    const result = this.db.prepare(`UPDATE topic_sessions SET session_id=NULL, session_file=NULL,
      child_pid=?, state='starting', last_error=NULL, last_activity=?,
      process_started_at=CASE WHEN ? IS NULL THEN NULL ELSE process_started_at END,
      process_session_identity=CASE WHEN ? IS NULL THEN NULL ELSE process_session_identity END,
      process_executable=CASE WHEN ? IS NULL THEN NULL ELSE process_executable END,
      daemon_instance_id=CASE WHEN ? IS NULL THEN NULL ELSE daemon_instance_id END
      WHERE id=? AND state != 'archived'`)
      .run(childPid, Date.now(), childPid, childPid, childPid, childPid, id);
    if (result.changes !== 1) throw new Error(`Session ${id} not found`);
  }
  pendingStarts(): TopicSessionRecord[] { return this.db.prepare(`${select} WHERE session_file IS NULL AND ((channel_kind='topic' AND state IN ('new','starting')) OR (channel_kind='general' AND state='starting'))`).all() as TopicSessionRecord[]; }
  interrupted(): TopicSessionRecord[] {
    return this.db.prepare(`${select} WHERE state = 'resumable' AND session_id IS NOT NULL
      AND session_file IS NOT NULL AND last_error IS NOT NULL ORDER BY last_activity`).all() as TopicSessionRecord[];
  }
  clearInterruption(id: string): void {
    this.db.prepare(`UPDATE topic_sessions SET last_error=NULL WHERE id=? AND state='resumable'`).run(id);
  }
  updateState(id: string, state: SessionState, childPid: number | null, error: string | null = null): void {
    this.db.prepare(`UPDATE topic_sessions SET state=?, child_pid=?, last_error=?, last_activity=?,
      process_started_at=CASE WHEN ? IS NULL THEN NULL ELSE process_started_at END,
      process_session_identity=CASE WHEN ? IS NULL THEN NULL ELSE process_session_identity END,
      process_executable=CASE WHEN ? IS NULL THEN NULL ELSE process_executable END,
      daemon_instance_id=CASE WHEN ? IS NULL THEN NULL ELSE daemon_instance_id END
      WHERE id=? AND (state != 'archived' OR ? = 'archived')`)
      .run(state, childPid, error, Date.now(), childPid, childPid, childPid, childPid, id, state);
  }
  claimProcess(id: string, ownership: ProcessOwnership): void {
    this.db.prepare(`UPDATE topic_sessions SET child_pid=@pid, process_started_at=@startedAt,
      process_session_identity=@sessionIdentity, process_executable=@executable,
      daemon_instance_id=@daemonInstanceId, last_activity=@now WHERE id=@id AND state != 'archived'`)
      .run({ id, ...ownership, now: Date.now() });
  }
  clearProcess(id: string, pid: number): void {
    this.db.prepare(`UPDATE topic_sessions SET child_pid=NULL, process_started_at=NULL,
      process_session_identity=NULL, process_executable=NULL, daemon_instance_id=NULL,
      last_activity=? WHERE id=? AND child_pid=?`).run(Date.now(), id, pid);
  }
  running(): TopicSessionRecord[] { return this.db.prepare(`${select} WHERE child_pid IS NOT NULL`).all() as TopicSessionRecord[]; }
  active(): TopicSessionRecord[] { return this.running(); }
  recordFork(row: SessionForkRecord): void {
    this.db.prepare(`INSERT INTO session_forks (fork_id, parent_session_id, source_omp_session_id,
      forked_session_id, snapshot_path, forked_at, source_telegram_message_id) VALUES
      (@forkId,@parentSessionId,@sourceOmpSessionId,@forkedSessionId,@snapshotPath,@forkedAt,
      @sourceTelegramMessageId)`).run(row);
  }
  findFork(forkId: string): SessionForkRecord | undefined {
    return this.db.prepare(`SELECT fork_id AS forkId, parent_session_id AS parentSessionId,
      source_omp_session_id AS sourceOmpSessionId, forked_session_id AS forkedSessionId,
      snapshot_path AS snapshotPath, forked_at AS forkedAt,
      source_telegram_message_id AS sourceTelegramMessageId FROM session_forks WHERE fork_id=?`)
      .get(forkId) as SessionForkRecord | undefined;
  }
  deleteFork(forkId: string): void { this.db.prepare("DELETE FROM session_forks WHERE fork_id=?").run(forkId); }
  delete(id: string): boolean { return this.db.prepare("DELETE FROM topic_sessions WHERE id=? AND state != 'running'").run(id).changes === 1; }
}
