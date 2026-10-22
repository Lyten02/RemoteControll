import { InlineKeyboard, type Bot, type Context } from "grammy";
import type { GeneralChatService } from "../application/generalChat.js";
import type { SessionController } from "../application/sessionController.js";
import type { LifecycleCommands } from "./lifecycleCommands.js";
import { SessionStartupError, type CommandService } from "./commandService.js";
import { errorCard, replyOptions } from "./ui.js";
import { registerTopicDeletionCallbacks } from "./topicDeletionCallbacks.js";
import { registerProjectCallbacks, type ProjectSearchInputs } from "./projectCallbacks.js";
import type { ProcessingIndicator } from "./processingIndicator.js";
export type QueuedMessageRegistry = Map<string, number[]>;
export type ProcessingIndicatorRegistry = Map<string, ProcessingIndicator>;
export type TurnSessionRegistry = Map<string, string>;
export const queuedMessageKey = (chatId: number, threadId: number | null, queueId: string): string =>
  `${chatId}:${threadId === null ? "general" : threadId}:${queueId}`;
function registerCreationCallbacks(bot: Bot, commands: CommandService): void {
  bot.callbackQuery(/^session:retry:(.+)$/, async (context) => {
    await context.answerCallbackQuery({ text: "Повторяю запуск…" }).catch(() => undefined);
    try { const item = await commands.retry(context.match[1]!); await context.reply(item.text, replyOptions(item)); }
    catch (error) { const item = errorCard(error instanceof Error ? error.message : String(error));
      await context.reply(item.text, replyOptions(item)); }
  });
  bot.callbackQuery(/^newchat:(.+)$/, async (context) => {
    const project = commands.project(context.match[1]!);
    if (!project) { await context.answerCallbackQuery({ text: "Проект не найден", show_alert: true }).catch(() => undefined); return; }
    await context.answerCallbackQuery({ text: "Создаю тему…" }).catch(() => undefined);
    try { const item = await commands.newChat(project.id, project.displayName);
      await context.editMessageText(item.text, replyOptions(item)).catch(() => undefined); }
    catch (error) {
      const item = errorCard(error instanceof Error ? error.message : String(error));
      if (error instanceof SessionStartupError)
        item.keyboard = new InlineKeyboard().text("Повторить запуск", `session:retry:${error.logicalSessionId}`);
      await context.reply(item.text, replyOptions(item));
    }
  });
}
function exactSession(context: Context, turnId: string, registry: TurnSessionRegistry): string | undefined {
  if (!context.chat) return undefined;
  const threadId = context.callbackQuery?.message?.message_thread_id;
  return registry.get(`${context.chat.id}:${turnId}`) ?? (threadId ? `${context.chat.id}:${threadId}` : undefined);
}
function registerTurnCallbacks(bot: Bot, sessions: SessionController, queuedMessages: QueuedMessageRegistry,
  indicators: ProcessingIndicatorRegistry, turnSessions: TurnSessionRegistry): void {
  bot.callbackQuery("status:stage", (context) => context.answerCallbackQuery({
    text: "Текущий этап работы агента. Сообщение исчезнет после ответа." }).catch(() => undefined));
  bot.callbackQuery(/^status:refresh:(.+)$/, async (context) => {
    const turnId = context.match[1]!; const sessionId = exactSession(context, turnId, turnSessions);
    const indicator = sessionId ? indicators.get(`${sessionId}:${turnId}`) : undefined;
    if (!indicator) { try { await context.answerCallbackQuery({ text: "Задача уже завершена.", show_alert: true }); } catch { /* ignore */ } return; }
    try { await context.answerCallbackQuery({ text: "Обновляю статус…" }); } catch { /* ignore */ }
    await indicator.refresh();
  });
  bot.callbackQuery(/^queue:stop:(.+)$/, async (context) => {
    const turnId = context.match[1]!; const sessionId = exactSession(context, turnId, turnSessions);
    const active = typeof sessions.activeTurnId === "function" ? sessions.activeTurnId(sessionId ?? "") : turnId;
    if (!sessionId || active !== turnId) {
      await context.answerCallbackQuery({ text: "Ответ уже завершён.", show_alert: true }).catch(() => undefined); return;
    }
    await context.answerCallbackQuery({ text: "Останавливаю ответ…" }).catch(() => undefined);
    if (!await sessions.abortTurn(sessionId, turnId)) await context.reply("Эта кнопка больше не относится к активному ответу.");
  });
  bot.callbackQuery(/^queue:delete:(.+)$/, async (context) => {
    await context.answerCallbackQuery().catch(() => undefined);
    const queueId = context.match[1]!; const sessionId = exactSession(context, queueId, turnSessions);
    const threadId = context.callbackQuery.message?.message_thread_id ?? null;
    const key = context.chat ? queuedMessageKey(context.chat.id, threadId, queueId) : "";
    const messageIds = queuedMessages.get(key);
    if (!context.chat || !sessionId || !messageIds || !sessions.removeQueued(sessionId, queueId)) {
      await context.reply("Сообщение уже покинуло очередь."); return;
    }
    queuedMessages.delete(key); turnSessions.delete(`${context.chat.id}:${queueId}`);
    await Promise.all(messageIds.map((messageId) => context.api.deleteMessage(context.chat!.id, messageId).catch(() => undefined)));
    await context.deleteMessage().catch(() => undefined);
  });
  const forgetTurn = (event: { sessionId?: string; turnId?: string }): void => {
    if (!event.sessionId || !event.turnId) return;
    for (const [key, sessionId] of turnSessions)
      if (sessionId === event.sessionId && key.endsWith(`:${event.turnId}`)) turnSessions.delete(key);
  };
  const forgetDropped = (event: { droppedQueueIds?: string[] }): void => {
    for (const queueId of event.droppedQueueIds ?? []) {
      for (const [key] of queuedMessages) {
        if (!key.endsWith(`:${queueId}`)) continue;
        queuedMessages.delete(key); const [chatId, thread] = key.split(":");
        turnSessions.delete(`${chatId}:${queueId}`);
        void bot.api.sendMessage(chatId!,
          "Сообщение удалено из очереди из-за остановки OMP. Исходное сообщение сохранено — отправьте его повторно.",
          thread === "general" ? {} : { message_thread_id: Number(thread) }).catch(() => undefined);
      }
    }
  };
  if (typeof (sessions as { on?: unknown }).on === "function") {
    sessions.on("response", forgetTurn);
    sessions.on("responseError", (event: { sessionId?: string; turnId?: string; droppedQueueIds?: string[] }) => {
      forgetTurn(event); forgetDropped(event);
    });
    sessions.on("sessionClosed", (event: { sessionId?: string; turnId?: string; droppedQueueIds?: string[] }) => {
      forgetTurn(event); forgetDropped(event);
    });
  }
}
export function registerCallbacks(bot: Bot, commands: CommandService, sessions: SessionController,
  queuedMessages: QueuedMessageRegistry, indicators: ProcessingIndicatorRegistry = new Map(),
  lifecycle?: LifecycleCommands, general?: GeneralChatService,
  turnSessions: TurnSessionRegistry = new Map(),
  inputs?: ProjectSearchInputs): void {
  registerProjectCallbacks(bot, commands, general, inputs); registerCreationCallbacks(bot, commands);
  registerTurnCallbacks(bot, sessions, queuedMessages, indicators, turnSessions); registerTopicDeletionCallbacks(bot, lifecycle);
}
