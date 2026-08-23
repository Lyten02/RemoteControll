import { InputFile, type Bot, type Context, type NextFunction } from "grammy";
import type { CommandService } from "./commandService.js";
import type { LifecycleCommands } from "./lifecycleCommands.js";
import type { DiagnosticCommands } from "./diagnosticCommands.js";
import type { ShareCommand } from "./shareCommand.js";
import type { HotReloadService } from "../application/hotReload.js";
import { card, errorCard, replyOptions, type UiCard } from "./ui.js";
import { confirmationMenu, daemonMenu, diagnosticsMenu, exportMenu, mainMenu, projectsMenu,
  sessionMenu, topicControlPanel } from "./menuCards.js";
import type { ExportFormat } from "../application/sessionExport.js";

type InputAction = "create" | "open" | "clone";
interface PendingInput { action: InputAction }
export interface MenuServices {
  commands: CommandService; lifecycle: LifecycleCommands; diagnostics: DiagnosticCommands;
  share: ShareCommand; hotReload: HotReloadService;
}

const inputKey = (context: Context): string => `${context.chat?.id}:${context.message?.message_thread_id ?? 0}:${context.from?.id}`;
const threadId = (context: Context): number | undefined => context.callbackQuery?.message?.message_thread_id;

export class MenuRouter {
  private readonly pending = new Map<string, PendingInput>();
  constructor(private readonly services: MenuServices) {}

  register(bot: Bot): void {
    bot.command("menu", (context) => context.reply(mainMenu().text, replyOptions(mainMenu())));
    bot.callbackQuery("menu:main", (context) => this.render(context, mainMenu()));
    bot.callbackQuery("menu:projects", (context) => this.render(context, projectsMenu()));
    bot.callbackQuery("menu:session", (context) => this.render(context, sessionMenu()));
    bot.callbackQuery("menu:diagnostics", (context) => this.render(context, diagnosticsMenu()));
    bot.callbackQuery("menu:daemon", (context) => this.render(context, daemonMenu()));
    bot.callbackQuery("menu:export", (context) => this.render(context, exportMenu()));
    bot.callbackQuery(/^menu:confirm:(.+)$/, (context) => this.render(context, confirmationMenu(context.match[1]!, threadId(context))));
    bot.callbackQuery(/^menu:input:(create|open|clone)$/, (context) => this.requestInput(context, context.match[1] as InputAction));
    bot.callbackQuery(/^menu:do:(.+)$/, (context) => this.execute(context, context.match[1]!));
    bot.callbackQuery("topic:panel", (context) => this.render(context, topicControlPanel()));
    bot.callbackQuery("topic:status", (context) => this.execute(context, "status"));
    bot.callbackQuery("topic:usage", (context) => this.execute(context, "usage"));
    bot.callbackQuery("topic:share", (context) => this.execute(context, "share"));
    bot.callbackQuery("topic:reset", (context) => this.open(context, confirmationMenu("reset", threadId(context))));
    bot.callbackQuery("topic:export", (context) => this.open(context, exportMenu()));
    bot.callbackQuery("topic:menu", (context) => this.open(context, mainMenu()));
    bot.on("message:text", (context, next) => this.consumeInput(context, next));
  }

  private async render(context: Context, item: UiCard): Promise<void> {
    await context.editMessageText(item.text, replyOptions(item)).catch((error: unknown) => {
      if (!(error instanceof Error) || !error.message.includes("message is not modified")) throw error;
    });
    await context.answerCallbackQuery();
  }

  private async open(context: Context, item: UiCard): Promise<void> {
    await this.reply(context, item);
    await context.answerCallbackQuery();
  }

  private async requestInput(context: Context, action: InputAction): Promise<void> {
    const prompts = { create: "Отправьте путь новой папки.", open: "Отправьте путь существующей папки.",
      clone: "Отправьте URL репозитория и путь через пробел." };
    const topic = threadId(context);
    const key = `${context.chat!.id}:${topic ?? 0}:${context.from!.id}`;
    this.pending.set(key, { action });
    await context.answerCallbackQuery();
    await context.reply(prompts[action], { reply_markup: { force_reply: true, selective: true },
      ...(topic ? { message_thread_id: topic } : {}) });
  }

  private async consumeInput(context: Context, next: NextFunction): Promise<void> {
    const pending = this.pending.get(inputKey(context));
    if (!pending || context.message?.text?.startsWith("/")) { await next(); return; }
    this.pending.delete(inputKey(context));
    try {
      const text = context.message?.text?.trim(); if (!text) throw new Error("Введите значение.");
      let item: UiCard;
      if (pending.action === "create") item = await this.services.commands.create(text);
      else if (pending.action === "open") item = await this.services.commands.open(text);
      else {
        const match = text.match(/^(\S+)\s+(.+)$/); if (!match) throw new Error("Отправьте URL и путь через пробел.");
        item = await this.services.commands.clone(match[1]!, match[2]!);
      }
      await context.reply(item.text, replyOptions(item));
    } catch (error) {
      const item = errorCard(error instanceof Error ? error.message : String(error));
      await context.reply(item.text, replyOptions(item));
    }
  }

  private async execute(context: Context, action: string): Promise<void> {
    try {
      await this.runAction(context, action);
      await context.answerCallbackQuery();
    } catch (error) {
      await context.answerCallbackQuery({ text: (error instanceof Error ? error.message : String(error)).slice(0, 190), show_alert: true });
    }
  }

  private async runAction(context: Context, action: string): Promise<void> {
    if (await this.runSessionAction(context, action)) return;
    if (await this.runDiagnosticAction(context, action)) return;
    if (action === "hot_reload") {
      await this.reply(context, card("Hot reload", ["Собираю актуальную версию."]));
      await this.services.hotReload.build();
      await this.reply(context, card("Hot reload", ["Сборка готова. Перезапускаю daemon…"]));
      this.services.hotReload.restart(); return;
    }
    throw new Error("Действие меню больше не поддерживается.");
  }

  private async runSessionAction(context: Context, action: string): Promise<boolean> {
    const chatId = BigInt(context.chat!.id); const topic = threadId(context);
    if (action === "resume") { await this.reply(context, card("Сессия", [await this.services.lifecycle.resume(chatId, topic)])); return true; }
    if (action === "reset") { await this.reply(context, card("Новый контекст", [await this.services.lifecycle.reset(chatId, topic)])); return true; }
    if (action === "clear") { const result = await this.services.lifecycle.clear(chatId, topic); await context.api.sendMessage(context.chat!.id,
      `Чат и контекст очищены.${result.sessionId ? ` Новая сессия: ${result.sessionId.slice(0, 12)}` : " Новый контекст будет создан при первом запросе."}`,
      { message_thread_id: result.threadId }); return true; }
    if (action === "stop") { await this.services.lifecycle.stop(chatId, topic); return true; }
    if (action === "archive") { await this.services.lifecycle.archive(chatId, topic); return true; }
    if (action === "stop_all") { if (topic) throw new Error("Откройте меню в главном чате группы."); const result = await this.services.lifecycle.stopAll(chatId);
      await context.api.sendMessage(context.chat!.id, `Удалено OMP-топиков: ${result.deleted}. Ошибок: ${result.failed}.`); return true; }
    if (action === "share" || action === "unshare") { await this.services.share.execute(context, action === "share" ? "" : "stop"); return true; }
    if (action.startsWith("export:")) { await this.export(context, action.slice(7) as ExportFormat); return true; }
    return false;
  }

  private async runDiagnosticAction(context: Context, action: string): Promise<boolean> {
    const diagnostics = this.services.diagnostics; const chatId = BigInt(context.chat!.id);
    if (action === "status") { await this.reply(context, await diagnostics.status(chatId)); return true; }
    if (action === "models") { await this.reply(context, await diagnostics.models()); return true; }
    if (action === "usage") { await this.reply(context, await diagnostics.usage()); return true; }
    if (action === "stats") { await this.reply(context, await diagnostics.stats()); return true; }
    if (action === "update") { await this.reply(context, await diagnostics.update()); return true; }
    if (action === "doctor") { const chat = await context.api.getChat(context.chat!.id);
      await this.reply(context, await diagnostics.doctor(chat.type, chat.type === "supergroup" && Boolean(chat.is_forum))); return true; }
    return false;
  }

  private async export(context: Context, format: ExportFormat): Promise<void> {
    const topic = threadId(context);
    const result = await this.services.diagnostics.export(BigInt(context.chat!.id), topic, format);
    await context.api.sendDocument(context.chat!.id, new InputFile(result.path, result.filename), {
      ...(topic ? { message_thread_id: topic } : {}), caption: `Экспорт OMP · ${result.format}` });
  }
  private async reply(context: Context, item: UiCard): Promise<void> { await context.reply(item.text, replyOptions(item)); }
}
