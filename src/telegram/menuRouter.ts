import { InputFile, type Bot, type Context, type NextFunction } from "grammy";
import type { CommandService } from "./commandService.js";
import type { LifecycleCommands } from "./lifecycleCommands.js";
import type { DiagnosticCommands } from "./diagnosticCommands.js";
import type { ShareCommand } from "./shareCommand.js";
import type { HotReloadService } from "../application/hotReload.js";
import type { AgentSettings } from "./agentSettings.js";
import { AgentSettingsRouter } from "./agentSettingsRouter.js";
import { card, errorCard, replyOptions, type UiCard } from "./ui.js";
import { confirmationMenu, daemonMenu, diagnosticsMenu, exportMenu, mainMenu, projectsMenu, sessionMenu } from "./menuCards.js";
import { generalReplyKeyboard, MENU_BUTTON, topicButtonAction, topicReplyKeyboard } from "./replyKeyboards.js";
import type { ExportFormat } from "../application/sessionExport.js";
type InputAction = "create" | "open" | "clone";
interface PendingInput { action: InputAction }
export interface MenuServices {
  commands: CommandService; lifecycle: LifecycleCommands; diagnostics: DiagnosticCommands;
  share: ShareCommand; hotReload: HotReloadService; agentSettings: AgentSettings;
}
const inputKey = (context: Context): string => `${context.chat?.id}:${context.message?.message_thread_id ?? 0}:${context.from?.id}`;
const threadId = (context: Context): number | undefined => context.callbackQuery?.message?.message_thread_id ?? context.message?.message_thread_id;
export class MenuRouter {
  private readonly pending = new Map<string, PendingInput>();
  constructor(private readonly services: MenuServices) {}
  register(bot: Bot): void {
    new AgentSettingsRouter(this.services.agentSettings).register(bot);
    bot.command("menu", (context) => this.openMenu(context));
    bot.callbackQuery("menu:main", (context) => this.render(context, mainMenu()));
    bot.callbackQuery("menu:projects", (context) => this.render(context, projectsMenu()));
    bot.callbackQuery("menu:session", (context) => this.render(context, sessionMenu()));
    bot.callbackQuery("menu:diagnostics", (context) => this.render(context, diagnosticsMenu()));
    bot.callbackQuery("menu:daemon", (context) => this.render(context, daemonMenu()));
    bot.callbackQuery("menu:export", (context) => this.render(context, exportMenu()));
    bot.callbackQuery(/^menu:confirm:(.+)$/, (context) => this.render(context, confirmationMenu(context.match[1]!, threadId(context))));
    bot.callbackQuery(/^menu:input:(create|open|clone)$/, (context) => this.requestInput(context, context.match[1] as InputAction));
    bot.callbackQuery(/^menu:do:(.+)$/, (context) => this.execute(context, context.match[1]!));
    bot.on("message:text", (context, next) => this.consumeInput(context, next));
  }
  private async render(context: Context, item: UiCard): Promise<void> {
    await context.answerCallbackQuery();
    await context.editMessageText(item.text, replyOptions(item)).catch((error: unknown) => {
      if (!(error instanceof Error) || !error.message.includes("message is not modified")) throw error;
    });
  }
  private async open(context: Context, item: UiCard): Promise<void> {
    await context.answerCallbackQuery();
    await this.reply(context, item);
  }
  private async openMenu(context: Context): Promise<void> {
    const keyboard = threadId(context) ? topicReplyKeyboard() : generalReplyKeyboard();
    await context.reply("Клавиатура управления включена.", { reply_markup: keyboard });
    await this.reply(context, mainMenu());
  }
  private async requestInput(context: Context, action: InputAction): Promise<void> {
    const prompts = { create: "Отправьте путь новой папки.", open: "Отправьте путь существующей папки.",
      clone: "Отправьте URL репозитория и путь через пробел." };
    const topic = threadId(context); this.pending.set(`${context.chat!.id}:${topic ?? 0}:${context.from!.id}`, { action });
    await context.answerCallbackQuery();
    await context.reply(prompts[action], { reply_markup: { force_reply: true, selective: true },
      ...(topic ? { message_thread_id: topic } : {}) });
  }
  private async consumeInput(context: Context, next: NextFunction): Promise<void> {
    const pending = this.pending.get(inputKey(context));
    if (pending && !context.message?.text?.startsWith("/")) {
      this.pending.delete(inputKey(context)); await this.consumePending(context, pending); return;
    }
    const text = context.message?.text?.trim() ?? "";
    if (text === MENU_BUTTON) { await this.reply(context, mainMenu()); return; }
    const action = topicButtonAction(text); if (!action) { await next(); return; }
    try {
      this.services.commands.current(BigInt(context.chat!.id), threadId(context));
      if (action === "reset") await this.reply(context, confirmationMenu("reset", threadId(context)));
      else if (action === "export") await this.reply(context, exportMenu());
      else if (action === "menu") await this.reply(context, mainMenu());
      else await this.runAction(context, action);
    } catch (error) { await this.reply(context, errorCard(error instanceof Error ? error.message : String(error))); }
  }
  private async consumePending(context: Context, pending: PendingInput): Promise<void> {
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
    await context.answerCallbackQuery();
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
