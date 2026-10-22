import { randomUUID } from "node:crypto";
import { InlineKeyboard } from "grammy";
import type { ProjectRepository } from "../persistence/projects.js";
import type { ScheduledRunClaim, ScheduledTaskRecord, ScheduledTaskRepository, ScheduledTaskTarget,
  ScheduleSpec } from "../persistence/scheduledTasks.js";
import type { SessionController } from "./sessionController.js";
import type { CommandService } from "../telegram/commandService.js";
import { buildScheduledPrompt } from "./promptEnvelope.js";
import { nextScheduledAt, validateTimezone } from "./scheduleTime.js";

import { submitScheduled } from "./sessionScheduled.js";
export interface ScheduledTaskInput {
  name: string; schedule: ScheduleSpec; timezone: string; titleTemplate: string; catchUp: boolean;
  targets: Array<{ projectId: string; prompt: string }>;
}
export interface ScheduledTaskDetails { task: ScheduledTaskRecord; targets: ScheduledTaskTarget[] }
export interface ScheduledTaskProgress {
  turn(id: string): void; start(): Promise<void>; progress(event?: unknown): void;
  finish(text?: string, keyboard?: InlineKeyboard): Promise<void>;
}
export class ScheduledTaskService {
  private changed?: () => void;
  constructor(private readonly repository: ScheduledTaskRepository, private readonly projects: ProjectRepository,
    private readonly commands: CommandService, private readonly sessions: SessionController,
    private readonly createProgress?: (threadId: number) => ScheduledTaskProgress,
    private readonly deleteSession?: (sessionId: string) => Promise<boolean>) {}
  onChanged(listener: () => void): void { this.changed = listener; }
  list(): ScheduledTaskRecord[] { return this.repository.list(); }
  details(id: string): ScheduledTaskDetails | undefined {
    const task = this.repository.find(id); return task ? { task, targets: this.repository.targets(id) } : undefined;
  }
  availableProjects(): Array<{ id: string; displayName: string }> {
    return this.projects.list(1000, 0).map(({ id, displayName }) => ({ id, displayName }));
  }
  save(input: ScheduledTaskInput, id?: string): ScheduledTaskRecord {
    const normalized = this.validate(input); const now = Date.now(); const previous = id ? this.repository.find(id) : undefined;
    if (id && !previous) throw new Error("Задача не найдена");
    const task: ScheduledTaskRecord = { id: previous?.id ?? randomUUID(), name: normalized.name,
      schedule: normalized.schedule, timezone: normalized.timezone, titleTemplate: normalized.titleTemplate,
      enabled: true, catchUp: normalized.catchUp,
      nextRunAt: nextScheduledAt(normalized.schedule, normalized.timezone, now - 1),
      createdAt: previous?.createdAt ?? now, updatedAt: now };
    if (task.nextRunAt === null) throw new Error("Время однократного запуска уже прошло");
    const targets = normalized.targets.map((target) => ({ taskId: task.id, ...target }));
    if (previous) this.repository.update(task, targets); else this.repository.create(task, targets);
    this.changed?.(); return task;
  }
  toggle(id: string): ScheduledTaskRecord {
    const task = this.require(id); const enabled = !task.enabled; const now = Date.now();
    const nextRunAt = enabled ? nextScheduledAt(task.schedule, task.timezone, now - 1) : null;
    if (enabled && nextRunAt === null) throw new Error("Однократная задача уже выполнена");
    this.repository.setEnabled(id, enabled, nextRunAt, now); this.changed?.(); return { ...task, enabled, nextRunAt, updatedAt: now };
  }
  remove(id: string): void { this.require(id); this.repository.remove(id); this.changed?.(); }
  async runNow(id: string): Promise<void> {
    const task = this.require(id); await this.execute({ task, targets: this.repository.targets(id), dueAt: Date.now() });
  }
  async execute(claim: ScheduledRunClaim): Promise<void> {
    const results = await Promise.allSettled(claim.targets.map((target) => this.executeTarget(claim, target)));
    const failures = results.filter((result): result is PromiseRejectedResult => result.status === "rejected");
    if (!failures.length) return;
    const errors = failures.map(({ reason }) => reason instanceof Error ? reason : new Error(String(reason)));
    throw new AggregateError(errors, `Не выполнено проектов: ${errors.length}. Первая ошибка: ${errors[0]!.message}`);
  }
  private async executeTarget(claim: ScheduledRunClaim, target: ScheduledTaskTarget): Promise<void> {
    let sessionId: string | null = null; let progress: ScheduledTaskProgress | undefined;
    let onEvent: ((payload: unknown) => void) | undefined; const turnId = randomUUID();
    try {
      const title = this.title(claim.task, claim.dueAt);
      const created = await this.commands.createChat(target.projectId, title, async (row) => {
        sessionId = row.id;
        if (row.threadId === null) throw new Error("Scheduled task created a General session");
        progress = this.createProgress?.(row.threadId);
        if (!progress) return;
        progress.turn(turnId); onEvent = (payload) => progress?.progress(this.progressEvent(payload, sessionId!));
        this.sessions.on("agentEvent", onEvent); await progress.start().catch(() => undefined);
      }, "scheduled");
      const targetSessionId = created.row.id; sessionId = targetSessionId;
      await this.deletePreviousTopics(claim.task.id, target.projectId, targetSessionId);
      await submitScheduled(this.sessions, targetSessionId, turnId,
        () => this.sessions.acceptScheduled(targetSessionId, buildScheduledPrompt(target.prompt, claim.task.name), turnId));
      await progress?.finish("Задача по времени выполнена.", this.deleteKeyboard()).catch(() => undefined);
      this.repository.recordResult(claim.task.id, target.projectId, claim.dueAt, "completed", sessionId, null);
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      await progress?.finish(`Агент не смог обработать задачу:\n${reason}`.slice(0, 4_000), this.deleteKeyboard()).catch(() => undefined);
      this.repository.recordResult(claim.task.id, target.projectId, claim.dueAt, "failed", sessionId, reason);
      throw error;
    } finally {
      if (onEvent) this.sessions.off("agentEvent", onEvent);
    }
  }
  private progressEvent(payload: unknown, sessionId: string): unknown {
    if (!payload || typeof payload !== "object" || !("sessionId" in payload) || payload.sessionId !== sessionId) return undefined;
    return "event" in payload ? payload.event : undefined;
  }
  private deleteKeyboard(): InlineKeyboard {
    return new InlineKeyboard().text("Удалить этот топик", "topic:delete:request");
  }
  private async deletePreviousTopics(taskId: string, projectId: string, currentSessionId: string): Promise<void> {
    if (!this.deleteSession) return;
    const previous = this.repository.previousTopicSessionIds(taskId, projectId)
      .filter((sessionId) => sessionId !== currentSessionId);
    await Promise.allSettled(previous.map((sessionId) => this.deleteSession!(sessionId)));
  }
  private title(task: ScheduledTaskRecord, dueAt: number): string {
    const date = new Intl.DateTimeFormat("ru-RU", { timeZone: task.timezone, day: "2-digit", month: "2-digit", year: "numeric" }).format(dueAt);
    const time = new Intl.DateTimeFormat("ru-RU", { timeZone: task.timezone, hour: "2-digit", minute: "2-digit" }).format(dueAt);
    return task.titleTemplate.replaceAll("{task}", task.name).replaceAll("{date}", date).replaceAll("{time}", time).slice(0, 128);
  }
  private require(id: string): ScheduledTaskRecord { const task = this.repository.find(id); if (!task) throw new Error("Задача не найдена"); return task; }
  private validate(input: ScheduledTaskInput): ScheduledTaskInput {
    const name = input.name.trim(); const timezone = input.timezone.trim(); const titleTemplate = input.titleTemplate.trim();
    if (!name || name.length > 100) throw new Error("Название задачи должно содержать от 1 до 100 символов");
    validateTimezone(timezone); if (!titleTemplate) throw new Error("Укажите шаблон названия чата");
    if (!input.targets.length) throw new Error("Выберите хотя бы один проект");
    const ids = new Set<string>(); const targets = input.targets.map((target) => {
      const project = this.projects.find(target.projectId); if (!project || project.archivedAt !== null) throw new Error("Один из проектов недоступен");
      if (ids.has(target.projectId)) throw new Error("Проект выбран дважды"); ids.add(target.projectId);
      const prompt = target.prompt.trim(); if (!prompt) throw new Error("Промпт не может быть пустым"); return { projectId: target.projectId, prompt };
    });
    return { ...input, name, timezone, titleTemplate, targets };
  }
}
