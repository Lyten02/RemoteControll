import { InlineKeyboard, type Bot } from "grammy";
import type { LifecycleCommands } from "./lifecycleCommands.js";
import { errorCard, replyOptions } from "./ui.js";

export function registerTopicDeletionCallbacks(bot: Bot, lifecycle?: LifecycleCommands): void {
  bot.callbackQuery("topic:delete:request", async (context) => {
    const threadId = context.callbackQuery.message?.message_thread_id;
    if (!context.chat || !threadId || !lifecycle) {
      await context.answerCallbackQuery({ text: "Удаление недоступно.", show_alert: true }).catch(() => undefined); return;
    }
    await context.answerCallbackQuery().catch(() => undefined);
    const keyboard = new InlineKeyboard()
      .text("Да, удалить топик", "topic:delete:confirm")
      .text("Отмена", "topic:delete:cancel");
    await context.reply("Удалить текущий топик вместе со всей его историей? Это действие нельзя отменить.",
      { message_thread_id: threadId, reply_markup: keyboard });
  });
  bot.callbackQuery("topic:delete:cancel", async (context) => {
    await context.answerCallbackQuery({ text: "Удаление отменено." }).catch(() => undefined);
    await context.deleteMessage().catch(() => undefined);
  });
  bot.callbackQuery("topic:delete:confirm", async (context) => {
    const threadId = context.callbackQuery.message?.message_thread_id;
    if (!context.chat || !threadId || !lifecycle) {
      await context.answerCallbackQuery({ text: "Топик уже недоступен.", show_alert: true }).catch(() => undefined); return;
    }
    await context.answerCallbackQuery({ text: "Удаляю топик…" }).catch(() => undefined);
    try { await lifecycle.stop(BigInt(context.chat.id), threadId); }
    catch (error) {
      const item = errorCard(error instanceof Error ? error.message : String(error));
      await context.reply(item.text, replyOptions(item));
    }
  });
}
