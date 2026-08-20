import type { Api } from "grammy";
import type { AppConfig } from "../config/schema.js";
import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository } from "../persistence/sessions.js";
import type { SessionController } from "./sessionController.js";

export async function recoverPendingSessions(config: AppConfig, projects: ProjectRepository,
  sessions: SessionRepository, controller: SessionController, api: Api): Promise<void> {
  for (const row of sessions.pendingStarts()) {
    const project = projects.find(row.projectId);
    if (!project) { sessions.updateState(row.id, "failed", null, "Project not found during startup recovery"); continue; }
    try {
      const state = await controller.start(row, { cwd: project.canonicalPath, thinking: row.thinking,
        maxTimeMs: row.maxTime, ...(row.model ? { model: row.model } : {}),
        ...(config.ompProfile ? { profile: config.ompProfile } : {}) });
      await api.sendMessage(row.chatId, `OMP запущен. Сессия: ${state.sessionId.slice(0, 12)}`,
        { message_thread_id: row.threadId });
    } catch (error) {
      await api.sendMessage(row.chatId, `Не удалось запустить OMP: ${error instanceof Error ? error.message : String(error)}`,
        { message_thread_id: row.threadId }).catch(() => undefined);
    }
  }
}
