import type { Bot, Context, NextFunction } from "grammy";
import type { ScheduledTaskService } from "../application/scheduledTaskService.js";
import type { ScheduleKind } from "../persistence/scheduledTasks.js";
import { describeSchedule } from "../application/scheduleTime.js";
import { card, errorCard, escapeHtml, replyOptions, type UiCard } from "./ui.js";
import { catchUpCard, deleteTaskConfirmation, duplicateTaskConfirmation, projectSelectionCard, promptModeCard,
  scheduleKindCard, taskCard, taskConfirmation, tasksMenu } from "./scheduledTaskCards.js";
import { completeDraft, duplicateDraft, newDraft, parseSchedule, schedulePrompt,
  type ScheduledTaskDraft } from "./scheduledTaskDraft.js";

const key = (context: Context): string => `${context.chat?.id}:${context.callbackQuery?.message?.message_thread_id ?? context.message?.message_thread_id ?? 0}:${context.from?.id}`;
export class ScheduledTaskRouter {
  private readonly drafts = new Map<string, ScheduledTaskDraft>();
  constructor(private readonly tasks: ScheduledTaskService) {}
  register(bot: Bot): void {
    bot.callbackQuery("menu:tasks", (context) => this.showList(context));
    bot.callbackQuery("tasks:create", (context) => this.begin(context));
    bot.callbackQuery(/^tasks:view:(.+)$/, (context) => this.showTask(context, context.match[1]!));
    bot.callbackQuery(/^tasks:edit:(.+)$/, (context) => this.begin(context, context.match[1]));
    bot.callbackQuery(/^tasks:duplicate:(.+)$/, (context) => this.duplicate(context, context.match[1]!));
    bot.callbackQuery("tasks:duplicate-edit", (context) => this.editDuplicate(context));
    bot.callbackQuery(/^tasks:project:(.+)$/, (context) => this.toggleProject(context, context.match[1]!));
    bot.callbackQuery("tasks:projects:done", (context) => this.projectsDone(context));
    bot.callbackQuery(/^tasks:kind:(once|daily|weekly|monthly)$/, (context) => this.chooseKind(context, context.match[1] as ScheduleKind));
    bot.callbackQuery(/^tasks:catchup:(on|off)$/, (context) => this.chooseCatchUp(context, context.match[1] === "on"));
    bot.callbackQuery("tasks:kind:keep", (context) => this.keepSchedule(context));
    bot.callbackQuery(/^tasks:prompts:(common|separate)$/, (context) => this.choosePrompts(context, context.match[1] as "common" | "separate"));
    bot.callbackQuery("tasks:save", (context) => this.save(context));
    bot.callbackQuery(/^tasks:toggle:(.+)$/, (context) => this.toggle(context, context.match[1]!));
    bot.callbackQuery(/^tasks:run:(.+)$/, (context) => this.runNow(context, context.match[1]!));
    bot.callbackQuery(/^tasks:delete:(.+)$/, (context) => this.confirmDelete(context, context.match[1]!));
    bot.callbackQuery(/^tasks:delete-confirm:(.+)$/, (context) => this.remove(context, context.match[1]!));
    bot.on("message:text", (context, next) => this.consume(context, next));
  }
  private async showList(context: Context): Promise<void> { this.drafts.delete(key(context)); await this.render(context, tasksMenu(this.tasks.list())); }
  private async showTask(context: Context, id: string): Promise<void> {
    const details = this.tasks.details(id); if (!details) return this.alert(context, "Задача не найдена");
    await this.render(context, taskCard(details, (projectId) => this.tasks.availableProjects().find((item) => item.id === projectId)?.displayName ?? projectId));
  }
  private async begin(context: Context, id?: string): Promise<void> {
    const details = id ? this.tasks.details(id) : undefined; if (id && !details) return this.alert(context, "Задача не найдена");
    const draft = newDraft(details); this.drafts.set(key(context), draft); await context.answerCallbackQuery().catch(() => undefined);
    await this.request(context, draft, "name", details ? `Отправьте новое название или точку, чтобы оставить «${details.task.name}».` : "Отправьте название задачи.");
  }
  private async toggleProject(context: Context, projectId: string): Promise<void> {
    const draft = this.requireDraft(context); if (draft.selected.has(projectId)) { draft.selected.delete(projectId); draft.prompts.delete(projectId); }
    else draft.selected.add(projectId); await this.render(context, projectSelectionCard(draft.selected, this.tasks.availableProjects()));
  }
  private async projectsDone(context: Context): Promise<void> {
    const draft = this.requireDraft(context); if (!draft.selected.size) return this.alert(context, "Выберите хотя бы один проект");
    await this.render(context, scheduleKindCard(Boolean(draft.schedule?.localTime)));
  }
  private async chooseKind(context: Context, kind: ScheduleKind): Promise<void> {
    const draft = this.requireDraft(context); draft.schedule = { kind, localTime: "" }; await context.answerCallbackQuery().catch(() => undefined);
    await this.request(context, draft, "schedule", schedulePrompt(kind));
  }
  private async chooseCatchUp(context: Context, catchUp: boolean): Promise<void> {
    const draft = this.requireDraft(context); draft.catchUp = catchUp; await context.answerCallbackQuery().catch(() => undefined);
    await this.request(context, draft, "timezone", "Введите часовой пояс IANA или точку для Europe/Moscow. Пример: Europe/Moscow");
  }
  private async keepSchedule(context: Context): Promise<void> {
    const draft = this.requireDraft(context); if (!draft.schedule?.localTime) return this.alert(context, "Текущее расписание недоступно");
    await this.render(context, catchUpCard());
  }
  private async choosePrompts(context: Context, mode: "common" | "separate"): Promise<void> {
    const draft = this.requireDraft(context); draft.promptMode = mode; draft.promptProjectIds = [...draft.selected]; await context.answerCallbackQuery().catch(() => undefined);
    if (mode === "common") await this.request(context, draft, "commonPrompt", "Отправьте промпт для всех выбранных проектов.");
    else await this.requestSeparatePrompt(context, draft);
  }
  private async consume(context: Context, next: NextFunction): Promise<void> {
    const text = context.message?.text; const draft = this.drafts.get(key(context));
    if (!draft || !text || text.startsWith("/")) { await next(); return; }
    const value = text.trim(); if (!value) return this.reply(context, errorCard("Введите непустое значение"));
    try { await this.consumeValue(context, draft, value); }
    catch (error) { await this.reply(context, errorCard(error instanceof Error ? error.message : String(error))); }
  }
  private async consumeValue(context: Context, draft: ScheduledTaskDraft, value: string): Promise<void> {
    if (draft.step === "name") { draft.name = value === "." && draft.name ? draft.name : value; await this.reply(context, projectSelectionCard(draft.selected, this.tasks.availableProjects())); return; }
    if (draft.step === "schedule") { draft.schedule = parseSchedule(draft.schedule!.kind, value); await this.reply(context, catchUpCard()); return; }
    if (draft.step === "timezone") { draft.timezone = value === "." ? (draft.timezone ?? "Europe/Moscow") : value; await this.request(context, draft, "title", "Введите шаблон названия темы или точку для {task} — {date} {time}."); return; }
    await this.consumePrompt(context, draft, value);
  }
  private async consumePrompt(context: Context, draft: ScheduledTaskDraft, value: string): Promise<void> {
    if (draft.step === "title") { draft.titleTemplate = value === "." ? (draft.titleTemplate ?? "{task} — {date} {time}") : value; await this.reply(context, promptModeCard()); return; }
    if (draft.step === "commonPrompt") { for (const id of draft.selected) draft.prompts.set(id, value === "." ? (draft.prompts.get(id) ?? "") : value); await this.reply(context, this.confirmation(draft)); return; }
    const id = draft.promptProjectIds.shift()!; draft.prompts.set(id, value === "." ? (draft.prompts.get(id) ?? "") : value);
    if (draft.promptProjectIds.length) await this.requestSeparatePrompt(context, draft); else await this.reply(context, this.confirmation(draft));
  }
  private async save(context: Context): Promise<void> {
    try { const draft = this.requireDraft(context); const task = this.tasks.save(completeDraft(draft), draft.id); this.drafts.delete(key(context)); await this.render(context, taskCard(this.tasks.details(task.id)!, (id) => this.tasks.availableProjects().find((item) => item.id === id)?.displayName ?? id)); }
    catch (error) { await this.alert(context, error instanceof Error ? error.message : String(error)); }
  }
  private async duplicate(context: Context, id: string): Promise<void> {
    const details = this.tasks.details(id); if (!details) return this.alert(context, "Задача не найдена");
    const draft = duplicateDraft(details); this.drafts.set(key(context), draft);
    await this.render(context, duplicateTaskConfirmation(this.summary(draft)));
  }
  private async editDuplicate(context: Context): Promise<void> {
    const draft = this.requireDraft(context); await context.answerCallbackQuery().catch(() => undefined);
    await this.request(context, draft, "name", `Отправьте название копии или точку, чтобы оставить «${draft.name}».`);
  }
  private async toggle(context: Context, id: string): Promise<void> { try { this.tasks.toggle(id); await this.showTask(context, id); } catch (error) { await this.alert(context, String(error)); } }
  private async runNow(context: Context, id: string): Promise<void> { try { await context.answerCallbackQuery({ text: "Запускаю задачу…" }).catch(() => undefined); await this.tasks.runNow(id); await this.reply(context, card("Задача запущена", ["Для каждого выбранного проекта создан новый чат."])); } catch (error) { await this.reply(context, errorCard(error instanceof Error ? error.message : String(error))); } }
  private async confirmDelete(context: Context, id: string): Promise<void> { const details = this.tasks.details(id); if (!details) return this.alert(context, "Задача не найдена"); await this.render(context, deleteTaskConfirmation(details.task)); }
  private async remove(context: Context, id: string): Promise<void> { try { this.tasks.remove(id); await this.render(context, tasksMenu(this.tasks.list())); } catch (error) { await this.alert(context, String(error)); } }
  private summary(draft: ScheduledTaskDraft): string[] { const input = completeDraft(draft); return [`Название: <b>${escapeHtml(input.name)}</b>`, `Расписание: ${escapeHtml(describeSchedule(input.schedule))}`, `Проверка пропуска: <b>${input.catchUp ? "включена" : "выключена"}</b>`, `Часовой пояс: <code>${escapeHtml(input.timezone)}</code>`, `Проектов: ${input.targets.length}`, `Шаблон: <code>${escapeHtml(input.titleTemplate)}</code>`]; }
  private confirmation(draft: ScheduledTaskDraft): UiCard { return taskConfirmation(this.summary(draft)); }
  private async requestSeparatePrompt(context: Context, draft: ScheduledTaskDraft): Promise<void> { const id = draft.promptProjectIds[0]!; const name = this.tasks.availableProjects().find((item) => item.id === id)?.displayName ?? id; await this.request(context, draft, "separatePrompt", `Отправьте промпт для проекта «${name}».`); }
  private async request(context: Context, draft: ScheduledTaskDraft, step: ScheduledTaskDraft["step"], text: string): Promise<void> { draft.step = step; const topic = context.message?.message_thread_id ?? context.callbackQuery?.message?.message_thread_id; await context.reply(text, { reply_markup: { force_reply: true, selective: true }, ...(topic ? { message_thread_id: topic } : {}) }); }
  private requireDraft(context: Context): ScheduledTaskDraft { const draft = this.drafts.get(key(context)); if (!draft) throw new Error("Черновик устарел. Начните создание заново."); return draft; }
  private async render(context: Context, item: UiCard): Promise<void> { await context.answerCallbackQuery().catch(() => undefined); await context.editMessageText(item.text, replyOptions(item)).catch((error: unknown) => { if (!(error instanceof Error) || !error.message.includes("message is not modified")) throw error; }); }
  private async reply(context: Context, item: UiCard): Promise<void> { await context.reply(item.text, replyOptions(item)); }
  private async alert(context: Context, message: string): Promise<void> { await context.answerCallbackQuery({ text: message.slice(0, 190), show_alert: true }).catch(() => undefined); }
}
