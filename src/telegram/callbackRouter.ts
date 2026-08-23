import type { Bot } from "grammy";
import type { CommandService } from "./commandService.js";
import type { SessionController } from "../application/sessionController.js";
import { errorCard, replyOptions } from "./ui.js";
import { projectCard } from "./projectCards.js";

import type { ProcessingIndicator } from "./processingIndicator.js";
export type QueuedMessageRegistry = Map<string, number[]>;
export type ProcessingIndicatorRegistry = Map<string, ProcessingIndicator>;
export const queuedMessageKey = (chatId: number, threadId: number, queueId: string): string =>
  `${chatId}:${threadId}:${queueId}`;

export function registerCallbacks(bot: Bot, commands: CommandService, sessions: SessionController,
  queuedMessages: QueuedMessageRegistry, indicators: ProcessingIndicatorRegistry = new Map()): void {
  bot.callbackQuery("projects:list", async (context) => {
    const item = commands.projectsList();
    await context.editMessageText(item.text, replyOptions(item)).catch((error: unknown) => {
      if (!(error instanceof Error) || !error.message.includes("message is not modified")) throw error;
    });
    await context.answerCallbackQuery();
  });
  bot.callbackQuery(/^project:(.+)$/, async (context) => {
    const project = commands.project(context.match[1]!);
    if (!project) { const item = errorCard("Проект больше не существует."); await context.editMessageText(item.text, replyOptions(item)); }
    else { const item = projectCard(project); await context.editMessageText(item.text, replyOptions(item)); }
    await context.answerCallbackQuery();
  });
  bot.callbackQuery(/^newchat:(.+)$/, async (context) => {
    try { const project = commands.project(context.match[1]!); if (!project) throw new Error("Проект не найден");
      await context.answerCallbackQuery({ text: "Создаю тему…" }); const item = await commands.newChat(project.id, project.displayName);
      await context.editMessageText(item.text, replyOptions(item));
    } catch (error) { await context.answerCallbackQuery({ text: error instanceof Error ? error.message : "Ошибка", show_alert: true }); }
  });
  bot.callbackQuery("status:stage", async (context) => {
    await context.answerCallbackQuery({ text: "Текущий этап работы агента. Сообщение исчезнет после ответа." });
  });
  bot.callbackQuery(/^status:refresh:(.+)$/, async (context) => {
    const threadId = context.callbackQuery.message?.message_thread_id;
    const key = context.chat && threadId ? `${context.chat.id}:${threadId}:${context.match[1]}` : "";
    const refreshed = await indicators.get(key)?.refresh() ?? false;
    await context.answerCallbackQuery(refreshed
      ? { text: "Статус обновлён." }
      : { text: "Задача уже завершена.", show_alert: true });
  });
  bot.callbackQuery(/^queue:stop:(.+)$/, async (context) => {
    const threadId = context.callbackQuery.message?.message_thread_id;
    if (!context.chat || !threadId) return context.answerCallbackQuery();
    const stopped = await sessions.abortTurn(`${context.chat.id}:${threadId}`, context.match[1]!);
    await context.answerCallbackQuery(stopped
      ? { text: "Текущая задача остановлена." }
      : { text: "Эта кнопка больше не относится к активной задаче.", show_alert: true });
  });
  bot.callbackQuery(/^queue:delete:(.+)$/, async (context) => {
    const threadId = context.callbackQuery.message?.message_thread_id;
    if (!context.chat || !threadId) return context.answerCallbackQuery();
    const queueId = context.match[1]!;
    const key = queuedMessageKey(context.chat.id, threadId, queueId);
    const messageIds = queuedMessages.get(key);
    if (!messageIds || !sessions.removeQueued(`${context.chat.id}:${threadId}`, queueId)) {
      await context.answerCallbackQuery({ text: "Сообщение уже покинуло очередь.", show_alert: true }); return;
    }
    queuedMessages.delete(key);
    await Promise.all(messageIds.map((messageId) => context.api.deleteMessage(context.chat!.id, messageId).catch(() => undefined)));
    await context.deleteMessage().catch(() => undefined);
    await context.answerCallbackQuery({ text: "Сообщение удалено из очереди." });
  });
}
