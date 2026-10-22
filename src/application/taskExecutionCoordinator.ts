import type { AppConfig } from "../config/schema.js";
import type { ProjectRepository } from "../persistence/projects.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import type { TaskInboxRepository, InboxTaskRecord } from "../persistence/taskInbox.js";
import { resolveAllowedExistingDirectory } from "../security/pathPolicy.js";
import type { SessionController } from "./sessionController.js";
import type { TurnFailureKind } from "./sessionTurn.js";
import { SessionActivationDeferredError } from "./sessionControllerActivation.js";
interface TurnEvent {
  sessionId: string;
  turnId?: string;
  error?: unknown;
  failureKind?: TurnFailureKind;
  reason?: "user_stop" | "daemon_shutdown";
  droppedQueueIds?: string[];
}
export class TaskExecutionCoordinator {
  private pumping: Promise<void> | undefined; private rerunRequested = false;
  private readonly submitted = new Set<string>();
  constructor(private readonly config: AppConfig, private readonly tasks: TaskInboxRepository,
    private readonly projects: ProjectRepository, private readonly sessionRows: SessionRepository,
    private readonly sessions: SessionController,
    private readonly onError: (error: unknown) => void = () => undefined) {
    sessions.on("turnStarted", (event: TurnEvent) => this.started(event));
    sessions.on("response", (event: TurnEvent) => this.completed(event));
    sessions.on("responseError", (event: TurnEvent) => this.failed(event));
    sessions.on("sessionClosed", (event: TurnEvent) => this.closed(event));
  }
  dispatch(): Promise<void> {
    if (this.pumping) { this.rerunRequested = true; return this.pumping; }
    this.pumping = this.pumpUntilSettled().finally(() => { this.pumping = undefined; });
    return this.pumping;
  }
  kick(): void { void this.dispatch().catch(this.onError); }
  async cancel(taskId: string): Promise<void> {
    const task = this.tasks.find(taskId); if (!task) throw new Error("Задача больше не существует");
    if (task.status === "running") {
      if (!task.targetSessionId || !await this.sessions.abortTurn(task.targetSessionId, task.id))
        throw new Error("Задача уже не выполняется");
      this.submitted.delete(task.id); this.tasks.cancel(task.id, Date.now());
      return;
    }
    if (!["inbox", "queued", "failed"].includes(task.status)) throw new Error("Задачу уже нельзя отменить");
    if (task.status === "queued" && task.targetSessionId)
      this.sessions.removeQueued(task.targetSessionId, task.id);
    this.submitted.delete(task.id); this.tasks.cancel(task.id, Date.now());
  }
  private started(event: TurnEvent): void {
    if (!event.turnId) return;
    this.submitted.delete(event.turnId);
    const task = this.tasks.find(event.turnId);
    if (!task || task.status !== "queued" || task.targetSessionId !== event.sessionId) return;
    try { this.tasks.start(task.id, Date.now()); } catch (error) { this.onError(error); }
  }
  private completed(event: TurnEvent): void {
    if (event.turnId) {
      this.submitted.delete(event.turnId);
      const task = this.tasks.find(event.turnId);
      if (event.error !== undefined) { this.failed(event); return; }
      if (task?.status === "running") {
        try { this.tasks.complete(task.id, Date.now()); } catch (error) { this.onError(error); }
      }
    }
    this.kick();
  }
  private failed(event: TurnEvent): void {
    for (const id of event.droppedQueueIds ?? []) this.submitted.delete(id);
    if (event.turnId) {
      this.submitted.delete(event.turnId);
      const task = this.tasks.find(event.turnId);
      if (task?.status === "running") {
        try {
          if (event.failureKind === "cancelled") this.tasks.cancel(task.id, Date.now());
          else this.tasks.fail(task.id, this.failureMessage(event), Date.now());
        } catch (error) { this.onError(error); }
      }
    }
    this.kick();
  }
  private closed(event: TurnEvent): void {
    for (const id of event.droppedQueueIds ?? []) this.submitted.delete(id);
    if (event.reason === "user_stop") {
      const affected: InboxTaskRecord[] = [];
      for (let offset = 0; ; offset += 100) {
        const page = this.tasks.listTasks({ statuses: ["queued", "running"], limit: 100, offset });
        affected.push(...page.filter((item) => item.targetSessionId === event.sessionId));
        if (page.length < 100) break;
      }
      for (const task of affected) {
        this.submitted.delete(task.id);
        try {
          if (task.status === "queued") {
            this.tasks.start(task.id, Date.now()); this.tasks.fail(task.id, "target_session_closed", Date.now());
          } else this.tasks.fail(task.id, "target_session_closed", Date.now());
        } catch (error) { this.onError(error); }
      }
    }
    this.kick();
  }
  private async pumpUntilSettled(): Promise<void> {
    do { this.rerunRequested = false; await this.pump(); } while (this.rerunRequested);
  }
  private async pump(): Promise<void> {
    if (this.submitted.size > 0 ||
      this.tasks.listTasks({ statuses: ["running"], limit: 1, offset: 0 }).length > 0) return;
    const task = this.tasks.listTasks({ statuses: ["queued"], limit: 1, offset: 0 })[0];
    if (!task) return;
    this.submitted.add(task.id);
    try { await this.dispatchTask(task); }
    catch (error) {
      this.submitted.delete(task.id);
      if (error instanceof SessionActivationDeferredError) return;
      const current = this.tasks.find(task.id);
      if (current?.status === "running") this.tasks.fail(task.id, this.message(error), Date.now());
      else if (current?.status === "queued") {
        this.tasks.start(task.id, Date.now()); this.tasks.fail(task.id, this.message(error), Date.now());
      }
      this.onError(error); this.rerunRequested = true;
    }
  }
  private async dispatchTask(task: InboxTaskRecord): Promise<void> {
    if (!task.targetSessionId) throw new Error("У задачи не выбрана целевая сессия");
    const row = this.sessionRows.find(task.targetSessionId);
    if (!row || row.state === "archived") throw new Error("Целевая сессия задачи недоступна");
    await this.ensureActive(row);
    if (this.sessions.isBusy(row.id)) throw new SessionActivationDeferredError("Target session is busy");
    if (this.tasks.find(task.id)?.status !== "queued") { this.submitted.delete(task.id); return; }
    await this.sessions.acceptScheduled(row.id, task.body, task.id);
  }
  private async ensureActive(row: TopicSessionRecord): Promise<void> {
    if (this.sessions.isActive(row.id)) return;
    const project = this.projects.find(row.projectId);
    if (!project) throw new Error("Проект задачи не найден");
    const cwd = await resolveAllowedExistingDirectory(project.canonicalPath, this.config.workspaceRoots);
    const options = { cwd, thinking: row.thinking, maxTimeMs: row.maxTime,
      ...(row.agentRole ? { agentRole: row.agentRole } : {}),
      ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
      ...(this.config.ompProfile ? { profile: this.config.ompProfile } : {}) };
    if (row.sessionFile) await this.sessions.resumeExisting(row, { ...options, resumeFile: row.sessionFile });
    else await this.sessions.start(row, options);
  }
  private failureMessage(event: TurnEvent): string {
    return `${event.failureKind ?? "prompt_or_transport_unknown"}: ${this.message(event.error)}`;
  }
  private message(error: unknown): string { return error instanceof Error ? error.message : String(error); }
}
