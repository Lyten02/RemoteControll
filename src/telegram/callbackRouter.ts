import type { Bot } from "grammy";
import type { CommandService } from "./commandService.js";
import type { SessionController } from "../application/sessionController.js";
import type { LifecycleCommands } from "./lifecycleCommands.js";
import { errorCard, replyOptions } from "./ui.js";
import { registerTopicDeletionCallbacks } from "./topicDeletionCallbacks.js";
import { projectCard } from "./projectCards.js";

import type { ProcessingIndicator } from "./processingIndicator.js";
export type QueuedMessageRegistry = Map<string, number[]>;
export type ProcessingIndicatorRegistry = Map<string, ProcessingIndicator>;
export const queuedMessageKey = (chatId: number, threadId: number, queueId: string): string =>
  `${chatId}:${threadId}:${queueId}`;

export function registerCallbacks(bot: Bot, commands: CommandService, sessions: SessionController,
  queuedMessages: QueuedMessageRegistry, indicators: ProcessingIndicatorRegistry = new Map(), lifecycle?: LifecycleCommands): void {
  bot.callbackQuery("projects:list", async (context) => {
    const item = commands.projectsList();
    await context.answerCallbackQuery();
    await context.editMessageText(item.text, replyOptions(item)).catch((error: unknown) => {
      if (!(error instanceof Error) || !error.message.includes("message is not modified")) throw error;
    });
  });
  bot.callbackQuery(/^project:(.+)$/, async (context) => {
    const project = commands.project(context.match[1]!);
    const item = project ? projectCard(project) : errorCard("Проект больше не существует.");
    await context.answerCallbackQuery(); await context.editMessageText(item.text, replyOptions(item));
  });
  bot.callbackQuery(/^newchat:(.+)$/, async (context) => {
    const project = commands.project(context.match[1]!);
    if (!project) { await context.answerCallbackQuery({ text: "Проект не найден", show_alert: true }); return; }
    await context.answerCallbackQuery({ text: "Создаю тему…" });
    try {
      const item = await commands.newChat(project.id, project.displayName);
      await context.editMessageText(item.text, replyOptions(item));
    } catch (error) {
      const item = errorCard(error instanceof Error ? error.message : String(error));
      await context.reply(item.text, replyOptions(item));
    }
  });
  bot.callbackQuery("status:stage", async (context) => {
    await context.answerCallbackQuery({ text: "Текущий этап работы агента. Сообщение исчезнет после ответа." });
  });
  bot.callbackQuery(/^status:refresh:(.+)$/, async (context) => {
    const threadId = context.callbackQuery.message?.message_thread_id;
    const key = context.chat && threadId ? `${context.chat.id}:${threadId}:${context.match[1]}` : "";
    const indicator = indicators.get(key);
    if (!indicator) { await context.answerCallbackQuery({ text: "Задача уже завершена.", show_alert: true }); return; }
    await context.answerCallbackQuery({ text: "Обновляю статус…" });
    await indicator.refresh();
  });
  bot.callbackQuery(/^queue:stop:(.+)$/, async (context) => {
    const threadId = context.callbackQuery.message?.message_thread_id;
    if (!context.chat || !threadId) return context.answerCallbackQuery();
    await context.answerCallbackQuery({ text: "Останавливаю задачу…" });
    const stopped = await sessions.abortTurn(`${context.chat.id}:${threadId}`, context.match[1]!);
    if (!stopped) await context.reply("Эта кнопка больше не относится к активной задаче.");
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
    await context.answerCallbackQuery({ text: "Сообщение удалено из очереди." });
    await Promise.all(messageIds.map((messageId) => context.api.deleteMessage(context.chat!.id, messageId).catch(() => undefined)));
    await context.deleteMessage().catch(() => undefined);
  });
  registerTopicDeletionCallbacks(bot, lifecycle);
}
