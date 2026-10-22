import { InputFile, type Context } from "grammy";
import type { ExportFormat } from "../application/sessionExport.js";
import type { MenuServices } from "./menuRouter.js";
import type { GeneralButtonAction, TopicButtonAction } from "./replyKeyboards.js";
import { card, errorCard, replyOptions, type UiCard } from "./ui.js";
import { confirmationMenu, exportMenu, mainMenu } from "./menuCards.js";

const threadId = (context: Context): number | undefined =>
  context.callbackQuery?.message?.message_thread_id ?? context.message?.message_thread_id;

export class MenuActions {
  constructor(private readonly services: MenuServices) {}

  async handleGeneral(context: Context, action: GeneralButtonAction): Promise<boolean> {
    if (action !== "reset") return false;
    try {
      const row = await this.services.general.reset(String(context.chat!.id));
      await this.reply(context, card("Новый контекст", [
        "Новый контекст создан. История Общего чата сохранена.",
        row.sessionId ? `Сессия: ${row.sessionId.slice(0, 12)}` : "Сессия готова к первому сообщению.",
      ]));
    } catch (error) {
      await this.reply(context, errorCard(error instanceof Error ? error.message : String(error)));
    }
    return true;
  }

  async handleTopic(context: Context, topic: number, action: TopicButtonAction): Promise<void> {
    try {
      this.services.commands.current(BigInt(context.chat!.id), topic);
      if (action === "reset") await this.reply(context, confirmationMenu("reset", topic));
      else if (action === "export") await this.reply(context, exportMenu());
      else if (action === "menu") await this.reply(context, mainMenu());
      else await this.runAction(context, action);
    } catch (error) {
      await this.reply(context, errorCard(error instanceof Error ? error.message : String(error)));
    }
  }

  async execute(context: Context, action: string): Promise<void> {
    try { await context.answerCallbackQuery(); } catch { /* ignore */ }
    try {
      await this.runAction(context, action);
    } catch (error) {
      await this.reply(context, errorCard(error instanceof Error ? error.message : String(error)));
    }
  }

  private async runAction(context: Context, action: string): Promise<void> {
    if (await this.runSessionAction(context, action)) return;
    if (await this.runDiagnosticAction(context, action)) return;
    if (action === "hot_reload") {
      await this.reply(context, card("Hot reload", ["Собираю актуальную версию."]));
      await this.services.hotReload.build();
      await this.reply(context, card("Hot reload", ["Сборка готова. Перезапускаю daemon…"]));
      this.services.hotReload.restart();
      return;
    }
    throw new Error("Действие меню больше не поддерживается.");
  }

  private async runSessionAction(context: Context, action: string): Promise<boolean> {
    const chatId = BigInt(context.chat!.id);
    const topic = threadId(context);
    if (action === "resume") {
      await this.reply(context, card("Сессия", [await this.services.lifecycle.resume(chatId, topic)]));
      return true;
    }
    if (action === "reset") {
      await this.reply(context, card("Новый контекст", [await this.services.lifecycle.reset(chatId, topic)]));
      return true;
    }
    if (action === "clear") {
      const result = await this.services.lifecycle.clear(chatId, topic);
      await context.api.sendMessage(context.chat!.id,
        `Чат и контекст очищены.${result.sessionId ? ` Новая сессия: ${result.sessionId.slice(0, 12)}` : " Новый контекст будет создан при первом запросе."}`,
        { message_thread_id: result.threadId });
      return true;
    }
    if (action === "stop") {
      await this.services.lifecycle.stop(chatId, topic);
      return true;
    }
    if (action === "archive") {
      await this.services.lifecycle.archive(chatId, topic);
      return true;
    }
    if (action === "stop_all") {
      if (topic) throw new Error("Откройте меню в главном чате группы.");
      const result = await this.services.lifecycle.stopAll(chatId);
      await context.api.sendMessage(context.chat!.id,
        `Удалено OMP-топиков: ${result.deleted}. Ошибок: ${result.failed}.`);
      return true;
    }
    if (action === "share" || action === "unshare") {
      await this.services.share.execute(context, action === "share" ? "" : "stop");
      return true;
    }
    if (action.startsWith("export:")) {
      await this.export(context, action.slice(7) as ExportFormat);
      return true;
    }
    return false;
  }

  private async runDiagnosticAction(context: Context, action: string): Promise<boolean> {
    const diagnostics = this.services.diagnostics;
    const chatId = BigInt(context.chat!.id);
    if (action === "status") { await this.reply(context, await diagnostics.status(chatId)); return true; }
    if (action === "models") { await this.reply(context, await diagnostics.models()); return true; }
    if (action === "usage") { await this.reply(context, await diagnostics.usage()); return true; }
    if (action === "stats") { await this.reply(context, await diagnostics.stats()); return true; }
    if (action === "update") { await this.reply(context, await diagnostics.update()); return true; }
    if (action === "doctor") {
      const chat = await context.api.getChat(context.chat!.id);
      await this.reply(context, await diagnostics.doctor(chat.type,
        chat.type === "supergroup" && Boolean(chat.is_forum)));
      return true;
    }
    return false;
  }

  private async export(context: Context, format: ExportFormat): Promise<void> {
    const topic = threadId(context);
    const result = await this.services.diagnostics.export(BigInt(context.chat!.id), topic, format);
    await context.api.sendDocument(context.chat!.id, new InputFile(result.path, result.filename), {
      ...(topic ? { message_thread_id: topic } : {}),
      caption: `Экспорт OMP · ${result.format}`,
    });
  }

  private async reply(context: Context, item: UiCard): Promise<void> {
    await context.reply(item.text, replyOptions(item));
  }
}
