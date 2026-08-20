import { Bot } from "grammy";
import { run } from "@grammyjs/runner";
import pino from "pino";
import { join } from "node:path";
import { loadConfig } from "./config/load.js";
import { openDatabase } from "./persistence/database.js";
import { SessionRepository } from "./persistence/sessions.js";
import { ProjectRepository } from "./persistence/projects.js";
import { CapabilityRepository } from "./persistence/capabilities.js";
import { AuditRepository } from "./persistence/audit.js";
import { RpcOmpAdapter } from "./omp/rpcAdapter.js";
import { CodexAdapter } from "./codex/adapter.js";
import { SessionController } from "./application/sessionController.js";
import { ProjectService } from "./application/projectService.js";
import { expireCapabilities, reconcileSessions } from "./application/recovery.js";
import { recoverPendingSessions } from "./application/sessionRecovery.js";
import { registerHandlers } from "./telegram/handlers.js";
import { CommandService } from "./telegram/commandService.js";
import { LifecycleCommands } from "./telegram/lifecycleCommands.js";
import { DiagnosticCommands } from "./telegram/diagnosticCommands.js";
import { commandMenu } from "./telegram/handlers.js";
import { registerResponseForwarder } from "./telegram/responseForwarder.js";
import { OutboundAttachmentSender } from "./telegram/outboundAttachment.js";
import { CollabService } from "./application/collabService.js";
import { ShareCommand } from "./telegram/shareCommand.js";

const logger = pino({ redact: ["telegramBotToken", "token", "*.token", "*.body", "*.image", "*.account"] });

async function main(): Promise<void> {
  const config = await loadConfig();
  const db = openDatabase(join(config.dataDir, "control.db"));
  const sessionsRepository = new SessionRepository(db);
  const projectsRepository = new ProjectRepository(db);
  const admin = new CapabilityRepository(db, "admin_requests");
  const audit = new AuditRepository(db);
  reconcileSessions(sessionsRepository); expireCapabilities([admin]);
  const bot = new Bot(config.telegramBotToken);
  const attachments = new OutboundAttachmentSender(bot.api);
  const createAgent = () => config.agentBackend === "codex" ? new CodexAdapter(config.codexExecutable) :
    new RpcOmpAdapter(config.ompExecutable, undefined, config.rpcInactivityTimeoutMs);
  const sessions = new SessionController(sessionsRepository, createAgent,
    config.maxActiveSessions, config.maxQueuedPromptsPerTopic,
    (record, cwd, input) => attachments.send(input, cwd, record.chatId, record.threadId));
  const collab = new CollabService(sessions);
  const projectService = new ProjectService(projectsRepository, config.workspaceRoots);
  const topics = {
    create: async (title: string) => (await bot.api.createForumTopic(String(config.telegramChatId), title)).message_thread_id,
    close: async (threadId: number) => { await bot.api.closeForumTopic(String(config.telegramChatId), threadId); },
    delete: async (threadId: number) => { await bot.api.deleteForumTopic(String(config.telegramChatId), threadId); },
  };
  const commands = new CommandService(config, projectsRepository, projectService, sessionsRepository, sessions, topics);
  const lifecycle = new LifecycleCommands(config, projectsRepository, sessionsRepository, sessions, topics);
  const diagnostics = new DiagnosticCommands(config, projectsRepository, sessionsRepository);
  const share = new ShareCommand(collab);
  registerHandlers(bot, config, sessions, { commands, lifecycle, diagnostics, share });
  registerResponseForwarder(sessions, sessionsRepository, bot.api);
  bot.catch((error) => logger.error({ error: error.error, updateId: error.ctx.update.update_id }, "Telegram update failed"));
  await bot.init();
  const me = bot.botInfo; const chat = await bot.api.getChat(config.telegramChatId.toString());
  await bot.api.setMyCommands(commandMenu);
  if (chat.type !== "supergroup" || !chat.is_forum) throw new Error("Configured Telegram chat is not a forum supergroup");
  audit.record("daemon_start", null, { botId: me.id, chatType: chat.type });
  await recoverPendingSessions(config, projectsRepository, sessionsRepository, sessions, bot.api);
  const runner = run(bot, { sink: { concurrency: config.maxConcurrentUpdates } });
  logger.info({ username: me.username, concurrency: config.maxConcurrentUpdates }, "Telegram control started");
  let closing = false;
  const shutdown = async (signal: string, fatal?: unknown): Promise<void> => {
    if (closing) return; closing = true; logger.info({ signal, fatal }, "Stopping daemon");
    await runner.stop().catch(() => undefined); await collab.close(); db.close();
    if (fatal) process.exitCode = 1;
  };
  process.once("SIGINT", () => void shutdown("SIGINT")); process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("uncaughtException", (error) => void shutdown("uncaughtException", error));
  process.once("unhandledRejection", (error) => void shutdown("unhandledRejection", error));
  await runner.task();
}

main().catch((error) => { logger.fatal({ err: error }, "Startup failed"); process.exitCode = 1; });
