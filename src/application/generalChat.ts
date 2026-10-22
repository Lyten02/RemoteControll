import type { AppConfig } from "../config/schema.js";
import type { GeneralChatRepository } from "../persistence/generalChats.js";
import type { ProjectRecord, ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import { resolveAllowedExistingDirectory } from "../security/pathPolicy.js";
import type { SessionController } from "./sessionController.js";

export class GeneralChatService {
  constructor(private readonly config: AppConfig, private readonly settings: GeneralChatRepository,
    private readonly projects: ProjectRepository, private readonly sessions: SessionRepository,
    private readonly controller: SessionController) {}

  activeProject(chatId: string): ProjectRecord | undefined {
    const projectId = this.settings.getActiveProject(chatId);
    return projectId ? this.projects.find(projectId) : undefined;
  }

  current(chatId: string): TopicSessionRecord | undefined {
    const project = this.activeProject(chatId);
    return project ? this.sessions.byGeneral(chatId, project.id) : undefined;
  }

  selectProject(chatId: string, projectId: string): { project: ProjectRecord; session: TopicSessionRecord } {
    const project = this.projects.find(projectId);
    if (!project || project.archivedAt !== null) throw new Error("Проект не найден");
    this.settings.setActiveProject(chatId, project.id, Date.now());
    const existing = this.sessions.byGeneral(chatId, project.id);
    return { project, session: existing ?? this.createSession(chatId, project) };
  }

  async reset(chatId: string): Promise<TopicSessionRecord> {
    const row = this.current(chatId);
    if (!row) throw new Error("Сначала выберите текущий проект");
    if (!this.controller.isActive(row.id)) {
      const project = this.projects.find(row.projectId);
      if (!project) throw new Error("Проект не найден");
      const cwd = await resolveAllowedExistingDirectory(project.canonicalPath, this.config.workspaceRoots);
      if (row.sessionFile) {
        const options = this.options(row, cwd);
        await this.controller.resumeExisting(row, { ...options, resumeFile: row.sessionFile });
      }
      else await this.controller.start(row, this.options(row, cwd));
    }
    await this.controller.reset(row.id);
    return this.sessions.find(row.id) ?? row;
  }

  private createSession(chatId: string, project: ProjectRecord): TopicSessionRecord {
    const now = Date.now();
    const row: TopicSessionRecord = {
      id: `${chatId}:general:${project.id}`, chatId, threadId: null, channelKind: "general",
      projectId: project.id, sessionId: null, sessionFile: null, title: `Общий чат · ${project.displayName}`,
      state: "new", provider: null, model: this.config.defaultModel ?? null,
      thinking: this.config.defaultThinking, agentRole: "default", maxTime: this.config.defaultMaxTime,
      childPid: null, createdAt: now, processStartedAt: null, processSessionIdentity: null,
      processExecutable: null, daemonInstanceId: null, lastActivity: now, lastError: null,
    };
    this.sessions.create(row);
    return row;
  }

  private options(row: TopicSessionRecord, cwd: string, resumeFile?: string) {
    return { cwd, thinking: row.thinking, maxTimeMs: row.maxTime,
      ...(row.agentRole ? { agentRole: row.agentRole } : {}),
      ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
      ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}), ...(resumeFile ? { resumeFile } : {}) };
  }
}
