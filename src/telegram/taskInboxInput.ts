import type { Context } from "grammy";
import type { ProjectRepository } from "../persistence/projects.js";
import type { TaskInboxRepository } from "../persistence/taskInbox.js";
import { batchCard, projectChoice } from "./taskInboxCards.js";
import { parseTaskBatch, pendingParseKey } from "./taskInboxParsing.js";
import { errorCard, replyOptions } from "./ui.js";

type Pending = { kind: "parse"; paragraphs: boolean } | { kind: "project"; taskId: string };

export class TaskInboxInput {
  private readonly pending = new Map<string, Pending>();
  constructor(private readonly tasks: TaskInboxRepository, private readonly projects: ProjectRepository) {}
  async beginParse(context: Context, paragraphs: boolean): Promise<void> {
    this.pending.set(pendingParseKey(context), { kind: "parse", paragraphs });
    await this.forceReply(context, "Отправьте список задач одним сообщением.");
  }
  async beginProjectSearch(context: Context, taskId: string): Promise<void> {
    this.pending.set(pendingParseKey(context), { kind: "project", taskId });
    await this.forceReply(context, "Введите часть названия или пути проекта.");
  }
  async consume(context: Context): Promise<boolean> {
    const key = pendingParseKey(context); const pending = this.pending.get(key);
    if (!pending || context.message?.text?.startsWith("/")) return false;
    this.pending.delete(key); const text = context.message!.text!;
    if (pending.kind === "project") {
      const item = projectChoice(this.projects, pending.taskId, 0, text);
      await context.reply(item.text, replyOptions(item)); return true;
    }
    const parsed = parseTaskBatch(text, pending.paragraphs, { chatId: String(context.chat!.id),
      threadId: context.message!.message_thread_id ?? null, messageId: context.message!.message_id });
    if (!parsed) { const item = errorCard("Не найдено ни одной непустой задачи.");
      await context.reply(item.text, replyOptions(item)); return true; }
    this.tasks.createBatch(parsed.batch, parsed.tasks); const item = batchCard(parsed.batch.id, parsed.tasks);
    await context.reply(item.text, replyOptions(item)); return true;
  }
  private async forceReply(context: Context, text: string): Promise<void> {
    await context.reply(text, { reply_markup: { force_reply: true, selective: true },
      ...(context.callbackQuery?.message?.message_thread_id ?
        { message_thread_id: context.callbackQuery.message.message_thread_id } : {}) });
  }
}
