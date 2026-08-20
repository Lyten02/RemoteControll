import type { Bot } from "grammy";
import type { CommandService } from "./commandService.js";
import { errorCard, replyOptions } from "./ui.js";
import { projectCard } from "./projectCards.js";

export function registerCallbacks(bot: Bot, commands: CommandService): void {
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
}
