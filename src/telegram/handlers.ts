import type { Bot, Context } from "grammy";
import type { AppConfig } from "../config/schema.js";
import { authorizeUpdate } from "../security/ownerPolicy.js";
import type { SessionController } from "../application/sessionController.js";
import type { InboundFileLoader } from "./inboundFileLoader.js";
import { queuedMessageKey, registerTelegramUi, type TelegramRouterServices } from "./telegramRouter.js";
import { card, replyOptions } from "./ui.js";
import { ProcessingIndicator } from "./processingIndicator.js";
import { normalizeInbound, type InboundEnvelope } from "./inboundEnvelope.js";
import { AlbumAggregator } from "./albumAggregator.js";

export interface HandlerServices extends TelegramRouterServices { inboundFiles: InboundFileLoader }
export const commandMenu = [
  { command: "menu", description: "Открыть кнопочное меню" },
];
function isSessionEvent(payload: unknown, sessionId: string): boolean {
  return Boolean(payload && typeof payload === "object" && "sessionId" in payload && payload.sessionId === sessionId);
}
function sessionEvent(payload: unknown, sessionId: string): unknown {
  if (!isSessionEvent(payload, sessionId) || !payload || typeof payload !== "object" || !("event" in payload)) return undefined;
  return payload.event;
}
export function registerHandlers(bot: Bot, config: AppConfig, sessions: SessionController, services: HandlerServices): void {
  bot.use(async (context, next) => {
    const authorization = authorizeUpdate(config.ownerUserId, context.from ? BigInt(context.from.id) : undefined);
    if (!authorization.authorized) { if (context.callbackQuery) await context.answerCallbackQuery(); return; }
    if (BigInt(context.chat?.id ?? 0) !== config.telegramChatId) return; await next();
  });
  const { queuedMessages, indicators } = registerTelegramUi(bot, sessions, services);
  type MessageContext = Context & { message: NonNullable<Context["message"]>; chat: NonNullable<Context["chat"]> };
  const contexts = new Map<string, MessageContext>();
  const contextKey = (envelope: InboundEnvelope) => `${envelope.chatId}:${envelope.messageId}`;
  const dispatch = async (context: MessageContext, envelopes: InboundEnvelope[]): Promise<void> => {
    const threadId = context.message.message_thread_id;
    if (!threadId) return;
    const sessionId = `${context.chat.id}:${threadId}`;
    const queueId = String(context.message.message_id);
    const indicator = new ProcessingIndicator(context, threadId, config.statusEditIntervalMs); indicator.turn(queueId);
    const indicatorKey = `${sessionId}:${queueId}`;
    indicators.set(indicatorKey, indicator);
    const onAgentEvent = (payload: unknown) => indicator.progress(sessionEvent(payload, sessionId));
    sessions.on("agentEvent", onAgentEvent);
    try {
      await indicator.start();
      const row = services.commands.current(BigInt(context.chat.id), threadId);
      const project = services.commands.project(row.projectId);
      if (!project) throw new Error("Проект не найден");
      const prepared = await Promise.all(envelopes.map((envelope) =>
        services.inboundFiles.load(envelope, project.canonicalPath, sessionId)));
      const result = await sessions.accept(sessionId, prepared,
        { cwd: project.canonicalPath, thinking: row.thinking, maxTimeMs: row.maxTime, queueId,
          ...(row.agentRole ? { agentRole: row.agentRole } : {}),
          ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
          ...(config.ompProfile ? { profile: config.ompProfile } : {}),
          ...(row.sessionFile ? { resumeFile: row.sessionFile } : {}) });
      if (result === "queued") {
        queuedMessages.set(queuedMessageKey(context.chat.id, threadId, queueId), envelopes.map((item) => item.messageId));
        await indicator.queued(queueId, sessions.activeTurnId(sessionId) ?? "");
      } else await indicator.finish();
    } catch (error) {
      await indicator.finish("Агент не смог обработать сообщение.");
      const item = card("Агент не ответил", [
        error instanceof Error ? error.message : String(error),
      ]);
      await context.reply(item.text, replyOptions(item));
    } finally {
      sessions.off("agentEvent", onAgentEvent);
      if (indicators.get(indicatorKey) === indicator) indicators.delete(indicatorKey);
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
