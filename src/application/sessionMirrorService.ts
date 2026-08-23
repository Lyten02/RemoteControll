import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import { SessionMirror } from "../persistence/sessionMirror.js";
import type { MirrorSource } from "../persistence/sessionMirrorTypes.js";

export interface MirrorFailure { operation: "sync" | "backfill" | "close"; logicalSessionId?: string }
export type MirrorFailureLogger = (failure: MirrorFailure) => void;

export class SessionMirrorService {
  constructor(private readonly mirror: SessionMirror, private readonly sessions: SessionRepository,
    private readonly projects: ProjectRepository, private readonly logFailure: MirrorFailureLogger = () => undefined) {}
  async sync(sessionId: string, cwd?: string): Promise<void> {
    const row = this.sessions.find(sessionId); if (!row) return;
    await this.safe("sync", row, cwd);
  }
  async backfill(): Promise<void> {
    for (const row of this.sessions.mirrorCandidates()) await this.safe("backfill", row);
  }
  async close(): Promise<void> {
    try { await this.mirror.close(); } catch { this.logFailure({ operation: "close" }); }
  }
  private async safe(operation: "sync" | "backfill", row: TopicSessionRecord, cwd?: string): Promise<void> {
    const canonicalCwd = cwd ?? this.projects.find(row.projectId)?.canonicalPath;
    if (!canonicalCwd) { this.logFailure({ operation, logicalSessionId: row.id }); return; }
    try { await this.mirror.sync(this.source(row, canonicalCwd)); }
    catch { this.logFailure({ operation, logicalSessionId: row.id }); }
  }
  private source(row: TopicSessionRecord, canonicalCwd: string): MirrorSource {
    return { logicalSessionId: row.id, chatId: row.chatId, threadId: row.threadId,
      projectId: row.projectId, canonicalCwd, title: row.title, ompSessionId: row.sessionId,
      ompSessionFile: row.sessionFile, lifecycleState: row.state, createdAt: row.createdAt ?? row.lastActivity,
      lastActivity: row.lastActivity };
  }
}
