import type { Bot, Context } from "grammy";
import type { AppConfig } from "../config/schema.js";
import { authorizeUpdate } from "../security/ownerPolicy.js";
import type { SessionController } from "../application/sessionController.js";
import type { CommandService } from "./commandService.js";
import type { LifecycleCommands } from "./lifecycleCommands.js";
import type { DiagnosticCommands } from "./diagnosticCommands.js";
import type { ShareCommand } from "./shareCommand.js";
import { registerCommands } from "./commandRouter.js";
import { registerCallbacks } from "./callbackRouter.js";
import { card, replyOptions } from "./ui.js";
import { ProcessingIndicator } from "./processingIndicator.js";
import { normalizeInbound, type InboundEnvelope } from "./inboundEnvelope.js";
import { AlbumAggregator } from "./albumAggregator.js";

export interface HandlerServices { commands: CommandService; lifecycle: LifecycleCommands; diagnostics: DiagnosticCommands; share: ShareCommand }
export const commandMenu = [
  { command: "projects", description: "Список проектов" }, { command: "create", description: "Создать проект" },
  { command: "open", description: "Открыть проект" }, { command: "clone", description: "Клонировать Git-проект" },
  { command: "newchat", description: "Создать тему и OMP-сессию" }, { command: "resume", description: "Возобновить сессию" },
  { command: "reset", description: "Новый контекст" }, { command: "clear", description: "Очистить чат и контекст" },
  { command: "stop", description: "Удалить текущий топик" },
  { command: "stop_all", description: "Удалить все топики (главный чат)" },
  { command: "archive", description: "Архивировать тему" }, { command: "export", description: "Экспорт HTML" },
  { command: "share", description: "Поделиться живым OMP-чатом" },
  { command: "models", description: "Модели OMP" }, { command: "usage", description: "Использование" },
  { command: "stats", description: "Статистика" }, { command: "update", description: "Проверить обновления" },
  { command: "status", description: "Статус" }, { command: "doctor", description: "Диагностика группы" },
  { command: "help", description: "Справка" },
];
export function registerHandlers(bot: Bot, config: AppConfig, sessions: SessionController, services: HandlerServices): void {
  bot.use(async (context, next) => {
    const authorization = authorizeUpdate(config.ownerUserId, context.from ? BigInt(context.from.id) : undefined);
    if (!authorization.authorized) { if (context.callbackQuery) await context.answerCallbackQuery(); return; }
    if (BigInt(context.chat?.id ?? 0) !== config.telegramChatId) return; await next();
  });
  registerCommands(bot, services.commands, services.lifecycle, services.diagnostics, services.share);
  registerCallbacks(bot, services.commands);
  bot.command("doctor", async (context) => {
    const chat = await context.api.getChat(config.telegramChatId.toString());
    const valid = chat.type === "supergroup" && chat.is_forum;
    const item = card("Диагностика Telegram", [
      `Тип чата: <b>${chat.type}</b>`, `Темы: <b>${chat.type === "supergroup" && chat.is_forum ? "включены" : "выключены"}</b>`,
      `Результат: <b>${valid ? "всё готово" : "нужна настройка"}</b>`,
    ]);
    await context.reply(item.text, replyOptions(item));
  });
  type MessageContext = Context & { message: NonNullable<Context["message"]>; chat: NonNullable<Context["chat"]> };
  const contexts = new Map<string, MessageContext>();
  const contextKey = (envelope: InboundEnvelope) => `${envelope.chatId}:${envelope.messageId}`;
  const dispatch = async (context: MessageContext, envelopes: InboundEnvelope[]): Promise<void> => {
    const threadId = context.message.message_thread_id;
    if (!threadId) return;
    const indicator = new ProcessingIndicator(context, threadId);
    try {
      await indicator.start();
      const sessionId = `${context.chat.id}:${threadId}`;
      const row = services.commands.current(BigInt(context.chat.id), threadId);
      const project = services.commands.project(row.projectId);
      if (!project) throw new Error("Проект не найден");
      const result = await sessions.accept(sessionId, envelopes,
        { cwd: project.canonicalPath, thinking: row.thinking, maxTimeMs: row.maxTime,
          ...(row.model ? { model: row.model } : {}),
          ...(config.ompProfile ? { profile: config.ompProfile } : {}),
          ...(row.sessionFile && (config.agentBackend !== "codex" || row.sessionFile.startsWith("codex:"))
            ? { resumeFile: row.sessionFile } : {}),
          ...(row.sessionFile && config.agentBackend === "codex" && !row.sessionFile.startsWith("codex:")
            ? { replaceSaved: true } : {}) });
      if (result === "queued") await indicator.queued(); else await indicator.finish();
    } catch (error) {
      await indicator.finish("OMP не смог обработать сообщение.");
      const item = card("OMP не ответил", [
        error instanceof Error ? error.message : String(error),
      ]);
      await context.reply(item.text, replyOptions(item));
    }
  };
  const albums = new AlbumAggregator(800, (envelopes) => {
    const context = contexts.get(contextKey(envelopes[0]!));
    for (const envelope of envelopes) contexts.delete(contextKey(envelope));
    if (context) void dispatch(context, envelopes);
  });
  bot.on(["message:text", "message:photo", "message:document", "message:audio", "message:video", "message:voice", "message:animation", "message:sticker"], (context) => {
    if (!context.message.message_thread_id || context.message.text?.startsWith("/")) return;
    const envelope = normalizeInbound(context.message, config.ownerUserId);
    contexts.set(contextKey(envelope), context);
    if (albums.accept(envelope) === "overflow") contexts.delete(contextKey(envelope));
  });
}
