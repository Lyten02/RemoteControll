import type { Bot, Context, NextFunction } from "grammy";
import type { TopicSessionRecord } from "../persistence/sessions.js";
import type { InboxTaskRecord, TaskInboxRepository } from "../persistence/taskInbox.js";
import type { TaskInboxRouterServices } from "./taskInboxRouterTypes.js";
export type { TaskInboxRouterServices } from "./taskInboxRouterTypes.js";
import { GENERAL_BUTTONS, TOPIC_BUTTONS } from "./replyKeyboards.js";
import { currentProjectCard, inboxCard, parseMenuCard, projectChoice, queueCard,
  taskCard, taskErrorMessage } from "./taskInboxCards.js";
import { registerTaskInboxCallbacks } from "./taskInboxCallbacks.js";
import { createForkInboxTask, loadTaskBatch } from "./taskInboxParsing.js";
import { TaskInboxInput } from "./taskInboxInput.js";
import { errorCard, replyOptions, type UiCard } from "./ui.js";
function requireTask(tasks: TaskInboxRepository, id: string): InboxTaskRecord { const task = tasks.find(id); if (!task) throw new Error("Задача больше не существует."); return task; }
export class TaskInboxRouter {
  private readonly input: TaskInboxInput;
  constructor(private readonly service: TaskInboxRouterServices) { this.input = new TaskInboxInput(service.tasks, service.projects); }
  register(bot: Bot): void {
    registerTaskInboxCallbacks(bot, {
      filter: (context, filter, page) => this.render(context, inboxCard(this.service.tasks, filter, page)),
      openParse: (context) => this.reply(context, parseMenuCard()),
      beginParse: (context, paragraphs) => this.input.beginParse(context, paragraphs),
      batch: (context, action, batchId) => this.batchAction(context, action, batchId),
      task: (context, action, taskId) => this.taskAction(context, action, taskId),
      chooseProject: (context, taskId, page) => this.render(context, projectChoice(this.service.projects, taskId, page)),
      searchProject: (context, taskId) => this.input.beginProjectSearch(context, taskId),
      assignProject: (context, taskId, projectId) => this.assignProject(context, taskId, projectId),
      queue: (context, page) => this.render(context, queueCard(this.service.tasks, page)),
      reorder: (context) => this.reorder(context),
      cancelRunning: (context, taskId) => this.cancelRunning(context, taskId),
      consume: (context, next) => this.consume(context, next),
    });
  }
  private async consume(context: Context, next: NextFunction): Promise<void> {
    if (await this.input.consume(context)) return;
    const text = context.message?.text?.trim(); const topic = context.message?.message_thread_id;
    if (text === GENERAL_BUTTONS.currentProject && !topic) { await this.currentProject(context); return; }
    if (text === GENERAL_BUTTONS.queue || text === TOPIC_BUTTONS.queue) { await this.reply(context, queueCard(this.service.tasks)); return; }
    if (text === GENERAL_BUTTONS.activeTasks) { await this.reply(context, inboxCard(this.service.tasks, "queued")); return; }
    if (text === TOPIC_BUTTONS.fork && topic) { await this.forkCurrent(context, topic); return; }
    await next();
  }
  private async batchAction(context: Context, action: string, batchId: string): Promise<void> {
    const tasks = loadTaskBatch(this.service.tasks, batchId);
    if (!this.service.tasks.findBatch(batchId) || !tasks.length) return this.alert(context, "Пакет больше не существует.");
    if (action !== "cancel" && tasks.some((task) => task.status !== "inbox"))
      return this.alert(context, "Пакет уже был обработан. Обновите Task Inbox.");
    try {
      if (action === "cancel") for (const task of tasks.filter((item) => item.status === "inbox"))
        await this.service.executor.cancel(task.id);
      else if (action === "distribute") {
        await this.render(context, taskCard(this.service, tasks[0]!)); return;
      } else if (action === "new") {
        const project = this.projectFor(tasks[0]!); if (!project) { await this.render(context, projectChoice(this.service.projects, tasks[0]!.id)); return; }
        await this.service.commands.createChat(project.id, `Задачи · ${tasks[0]!.title.slice(0, 40)}`, (row) => {
          this.service.tasks.assignBatchAndEnqueue(batchId,
            { projectId: project.id, route: "new_topic", targetSessionId: row.id }, Date.now());
          return Promise.resolve();
        });
      } else this.queueBatchInCurrent(tasks[0]!, batchId);
      this.service.executor.kick();
      await this.render(context, inboxCard(this.service.tasks, action === "cancel" ? "unassigned" : "queued"));
    } catch (error) { this.service.executor.kick(); await this.reply(context, errorCard(taskErrorMessage(error))); }
  }
  private async taskAction(context: Context, action: string, taskId: string): Promise<void> {
    try {
      const task = requireTask(this.service.tasks, taskId);
      if (action === "open") { await this.render(context, taskCard(this.service, task)); return; }
      if (action === "cancel") await this.service.executor.cancel(task.id);
      else if (action === "defer") { await this.render(context, inboxCard(this.service.tasks, "unassigned")); return; }
      else if (action === "retry") this.service.tasks.retry(task.id, Date.now());
      else {
        if (task.status !== "inbox") throw new Error("Задача уже была обработана. Обновите Task Inbox.");
        if (action === "general") {
          const current = this.service.general.current(task.sourceChatId);
          const project = this.service.general.activeProject(task.sourceChatId);
          if (!current || !project) { await this.render(context, projectChoice(this.service.projects, task.id)); return; }
          this.assignAndQueue(task, project.id, "general_context", current.id);
        } else if (action === "topic") {
          if (task.sourceThreadId === null) throw new Error("Маршрут доступен только из привязанной темы");
          const row = this.service.sessionRows.byTopic(task.sourceChatId, task.sourceThreadId);
          if (!row) throw new Error("Исходная тема больше не привязана к сессии");
          this.assignAndQueue(task, row.projectId, "current_topic", row.id);
        } else if (action === "new") await this.newTaskChat(context, task);
        else if (action === "fork") await this.forkTask(task);
      }
      this.service.executor.kick();
      await this.render(context, taskCard(this.service, this.service.tasks.find(task.id) ?? task));
    } catch (error) { this.service.executor.kick(); await this.reply(context, errorCard(taskErrorMessage(error))); }
  }
  private async newTaskChat(context: Context, task: InboxTaskRecord): Promise<void> {
    const project = this.projectFor(task);
    if (!project) { await this.render(context, projectChoice(this.service.projects, task.id)); return; }
    await this.service.commands.createChat(project.id, task.title.slice(0, 90), (row) => {
      this.assignAndQueue(task, project.id, "new_topic", row.id); return Promise.resolve();
    });
  }
  private async forkTask(task: InboxTaskRecord): Promise<void> {
    const source = this.sourceSession(task);
    if (!source?.sessionId || !source.sessionFile) throw new Error("Стабильный исходный контекст недоступен");
    await this.service.forkTask(task, source, (row) => {
      this.assignAndQueue(task, row.projectId, "fork", row.id); return Promise.resolve();
    });
  }
  private async assignProject(context: Context, taskId: string, projectId: string): Promise<void> {
    const task = this.service.tasks.find(taskId); const project = this.service.projects.find(projectId);
    if (!task || !project) return this.alert(context, "Задача или проект больше не существует.");
    const now = Date.now(); if (task.status === "failed") this.service.tasks.reopen(task.id, now);
    this.service.tasks.assign(task.id, { projectId, route: "unassigned", targetSessionId: null }, now);
    await this.render(context, taskCard(this.service, this.service.tasks.find(task.id)!));
  }
  private queueInCurrent(task: InboxTaskRecord): void {
    const source = this.sourceSession(task); const project = source ? this.service.projects.find(source.projectId) : this.service.general.activeProject(task.sourceChatId);
    const target = source ?? this.service.general.current(task.sourceChatId);
    if (!project || !target) throw new Error("Сначала выберите проект или привязанную тему");
    this.assignAndQueue(task, project.id, source?.channelKind === "topic" ? "current_topic" : "general_context", target.id);
  }
  private assignAndQueue(task: InboxTaskRecord, projectId: string, route: "general_context" | "current_topic" | "new_topic" | "fork", targetSessionId: string): void {
    this.service.tasks.assignAndEnqueue(task.id, { projectId, route, targetSessionId }, Date.now());
  }
  private queueBatchInCurrent(task: InboxTaskRecord, batchId: string): void {
    const source = this.sourceSession(task); const project = source ? this.service.projects.find(source.projectId) : this.service.general.activeProject(task.sourceChatId);
    const target = source ?? this.service.general.current(task.sourceChatId);
    if (!project || !target) throw new Error("Сначала выберите проект или привязанную тему");
    this.service.tasks.assignBatchAndEnqueue(batchId, { projectId: project.id,
      route: source?.channelKind === "topic" ? "current_topic" : "general_context", targetSessionId: target.id }, Date.now());
  }
  private sourceSession(task: InboxTaskRecord): TopicSessionRecord | undefined { return task.sourceThreadId === null
    ? this.service.general.current(task.sourceChatId) : this.service.sessionRows.byTopic(task.sourceChatId, task.sourceThreadId); }
  private projectFor(task: InboxTaskRecord) { return task.projectId ? this.service.projects.find(task.projectId)
    : this.sourceSession(task) ? this.service.projects.find(this.sourceSession(task)!.projectId) : this.service.general.activeProject(task.sourceChatId); }
  private async currentProject(context: Context): Promise<void> { const project = this.service.general.activeProject(String(context.chat!.id));
    await this.reply(context, project ? currentProjectCard(project) : this.service.commands.projectsList(0, "", true)); }
  private async forkCurrent(context: Context, threadId: number): Promise<void> {
    const source = this.service.sessionRows.byTopic(String(context.chat!.id), threadId);
    if (!source?.sessionId || !source.sessionFile) { await this.reply(context, errorCard("Стабильный исходный контекст недоступен.")); return; }
    const task = createForkInboxTask(String(context.chat!.id), threadId, context.message?.message_id ?? null, source);
    this.service.tasks.createTask(task); await this.taskAction(context, "fork", task.id);
  }
  private async reorder(context: Context): Promise<void> { const rows = this.service.tasks.listTasks({ statuses: ["queued"], limit: 2, offset: 0 });
    if (rows.length < 2) return this.alert(context, "Для изменения порядка нужны две ожидающие задачи.");
    this.service.tasks.reorder(rows[0]!.id, rows[1]!.position, rows[1]!.priority, Date.now());
    this.service.tasks.reorder(rows[1]!.id, rows[0]!.position, rows[0]!.priority, Date.now()); await this.render(context, queueCard(this.service.tasks)); }
  private async cancelRunning(context: Context, taskId: string): Promise<void> {
    await this.service.executor.cancel(taskId); await this.render(context, queueCard(this.service.tasks));
  }
  private async render(context: Context, item: UiCard): Promise<void> { await context.editMessageText(item.text, replyOptions(item)); }
  private async reply(context: Context, item: UiCard): Promise<void> { await context.reply(item.text, replyOptions(item)); }
  private async alert(context: Context, text: string): Promise<void> { await context.reply(text); }
}
