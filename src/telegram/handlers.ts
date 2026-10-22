import type { Bot, Context } from "grammy";
import type { AppConfig } from "../config/schema.js";
import type { SessionController } from "../application/sessionController.js";
import { authorizeUpdate } from "../security/ownerPolicy.js";
import { resolveAllowedExistingDirectory } from "../security/pathPolicy.js";
import type { InboundFileLoader } from "./inboundFileLoader.js";
import { queuedMessageKey, registerTelegramUi, type TelegramRouterServices,
  type TelegramUiRegistries } from "./telegramRouter.js";
import { card, replyOptions } from "./ui.js";
import { ProcessingIndicator } from "./processingIndicator.js";
import { normalizeInbound, type InboundEnvelope } from "./inboundEnvelope.js";
import { AlbumAggregator } from "./albumAggregator.js";

export interface HandlerServices extends TelegramRouterServices { inboundFiles: InboundFileLoader }
export const commandMenu = [{ command: "menu", description: "Открыть кнопочное меню" }];
type MessageContext = Context & { message: NonNullable<Context["message"]>; chat: NonNullable<Context["chat"]> };

function sessionEvent(payload: unknown, sessionId: string): unknown {
  if (!payload || typeof payload !== "object" || !("sessionId" in payload) || payload.sessionId !== sessionId ||
    !("event" in payload)) return undefined;
  return payload.event;
}
async function reportInboundFailure(context: MessageContext, error: unknown): Promise<void> {
  const item = card("Агент не ответил", [error instanceof Error ? error.message : String(error)]);
  await context.reply(item.text, replyOptions(item));
}
function inboundSession(context: MessageContext, services: HandlerServices) {
  const threadId = context.message.message_thread_id ?? null;
  if (threadId === null) return services.general.current(String(context.chat.id));
  try { return services.commands.current(BigInt(context.chat.id), threadId); }
  catch { return undefined; }
}



async function dispatchInbound(context: MessageContext, envelopes: InboundEnvelope[], config: AppConfig,
  sessions: SessionController, services: HandlerServices, registries: TelegramUiRegistries): Promise<void> {
  const [threadId, row] = [context.message.message_thread_id ?? null, inboundSession(context, services)];
  if (!row) {
    if (threadId === null) { const item = services.commands.projectsList(0, "", true);
      await context.reply(item.text, replyOptions(item)); }
    return;
  }
  const [sessionId, queueId] = [row.id, String(context.message.message_id)];
  const indicator = new ProcessingIndicator(context, threadId, config.statusEditIntervalMs); indicator.turn(queueId);
  const indicatorKey = `${sessionId}:${queueId}`; registries.indicators.set(indicatorKey, indicator);
  services.turnSessions?.set(`${context.chat.id}:${queueId}`, sessionId);
  const onAgentEvent = (payload: unknown) => indicator.progress(sessionEvent(payload, sessionId));
  sessions.on("agentEvent", onAgentEvent);
  try {
    await indicator.start(); const project = services.commands.project(row.projectId);
    if (!project) throw new Error("Проект не найден");
    const cwd = await resolveAllowedExistingDirectory(project.canonicalPath, config.workspaceRoots);
    const prepared = await Promise.all(envelopes.map((envelope) => services.inboundFiles.load(envelope, cwd, sessionId)));
    const result = await sessions.accept(sessionId, prepared, { cwd, thinking: row.thinking, maxTimeMs: row.maxTime,
      queueId, ...(row.agentRole ? { agentRole: row.agentRole } : {}),
      ...(row.provider ? { provider: row.provider } : {}), ...(row.model ? { model: row.model } : {}),
      ...(config.ompProfile ? { profile: config.ompProfile } : {}), ...(row.sessionFile ? { resumeFile: row.sessionFile } : {}) });
    if (result === "queued") {
      const activeTurnId = sessions.activeTurnId(sessionId) ?? "";
      if (activeTurnId) services.turnSessions.set(`${context.chat.id}:${activeTurnId}`, sessionId);
      registries.queuedMessages.set(queuedMessageKey(context.chat.id, threadId, queueId), envelopes.map((item) => item.messageId));
      await indicator.queued(queueId, activeTurnId);
    } else await indicator.finish();
  } catch (error) {
    await indicator.finish("Агент не смог обработать сообщение.");
    await reportInboundFailure(context, error);
  } finally {
    sessions.off("agentEvent", onAgentEvent);
    if (registries.indicators.get(indicatorKey) === indicator) registries.indicators.delete(indicatorKey);
  }
}

export function registerHandlers(bot: Bot, config: AppConfig, sessions: SessionController, services: HandlerServices): void {
  bot.use(async (context, next) => {
    const authorization = authorizeUpdate(config.ownerUserId, context.from ? BigInt(context.from.id) : undefined);
    if (!authorization.authorized) { if (context.callbackQuery) try { await context.answerCallbackQuery(); } catch { /* ignore */ } return; }
    if (BigInt(context.chat?.id ?? 0) !== config.telegramChatId) return; await next();
  });
  const registries = registerTelegramUi(bot, sessions, services); const contexts = new Map<string, MessageContext>();
  const contextKey = (envelope: InboundEnvelope) => `${envelope.chatId}:${envelope.messageId}`;
  const albums = new AlbumAggregator(config.albumCollectWindowMs ?? 800, (envelopes) => {
    const context = contexts.get(contextKey(envelopes[0]!));
    for (const envelope of envelopes) contexts.delete(contextKey(envelope));
    if (context) void dispatchInbound(context, envelopes, config, sessions, services, registries);
  });
  bot.on(["message:text", "message:photo", "message:document", "message:audio", "message:video", "message:voice",
    "message:animation", "message:sticker"], (context) => {
    if (context.message.text?.startsWith("/")) return;
    const envelope = normalizeInbound(context.message, config.ownerUserId); contexts.set(contextKey(envelope), context);
    if (albums.accept(envelope) === "overflow") contexts.delete(contextKey(envelope));
  });
}
