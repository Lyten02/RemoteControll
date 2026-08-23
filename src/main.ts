import { Bot } from "grammy";
import { run } from "@grammyjs/runner";
import { autoRetry } from "@grammyjs/auto-retry";
import pino from "pino";
import { join, resolve } from "node:path";
import { randomUUID } from "node:crypto";
import { loadConfig } from "./config/load.js";
import { openDatabase } from "./persistence/database.js";
import { SessionRepository } from "./persistence/sessions.js";
import { ProjectRepository } from "./persistence/projects.js";
import { ScheduledTaskRepository } from "./persistence/scheduledTasks.js";
import { CapabilityRepository } from "./persistence/capabilities.js";
import { AuditRepository } from "./persistence/audit.js";
import { RpcOmpAdapter } from "./omp/rpcAdapter.js";
import { SessionController } from "./application/sessionController.js";
import { ProjectService } from "./application/projectService.js";
import { expireCapabilities, reconcileSessions } from "./application/recovery.js";
import { notifyInterruptedSessions, recoverPendingSessions } from "./application/sessionRecovery.js";
import { registerHandlers } from "./telegram/handlers.js";
import { CommandService } from "./telegram/commandService.js";
import { LifecycleCommands } from "./telegram/lifecycleCommands.js";
import { DiagnosticCommands } from "./telegram/diagnosticCommands.js";
import { commandMenu } from "./telegram/handlers.js";
import { registerResponseForwarder } from "./telegram/responseForwarder.js";
import { OutboundAttachmentSender } from "./telegram/outboundAttachment.js";
import { CollabService } from "./application/collabService.js";
import { ShareCommand } from "./telegram/shareCommand.js";
import { pollingOptions } from "./telegram/pollingOptions.js";
import { DaemonAlreadyRunningError, DaemonLock } from "./application/daemonLock.js";
import { HOT_RELOAD_EXIT_CODE, HotReloadService } from "./application/hotReload.js";
import { SessionMirror } from "./persistence/sessionMirror.js";
import { SessionMirrorService } from "./application/sessionMirrorService.js";
import { TelegramFileGateway } from "./telegram/fileGateway.js";
import { InboundFileLoader } from "./telegram/inboundFileLoader.js";
import type { AppConfig } from "./config/schema.js";
import { ScheduledTaskService } from "./application/scheduledTaskService.js";
import { ScheduledTaskScheduler } from "./application/scheduledTaskScheduler.js";
import { ProcessingIndicator } from "./telegram/processingIndicator.js";
import { topicReplyKeyboard } from "./telegram/replyKeyboards.js";

const logger = pino({ redact: ["telegramBotToken", "token", "*.token", "*.body", "*.image", "*.account"] });
function createMirror(config: AppConfig, sessions: SessionRepository, projects: ProjectRepository): SessionMirrorService {
  return new SessionMirrorService(new SessionMirror(resolve(config.dataDir, "..", ".sessions")), sessions, projects,
    (failure) => logger.error(failure, "Session mirror operation failed"));
}
function topicFactory(bot: Bot, chatId: bigint) {
  const id = String(chatId);
  return {
    create: async (title: string) => (await bot.api.createForumTopic(id, title)).message_thread_id,
    controls: async (threadId: number) => {
      await bot.api.sendMessage(id, "Тема готова. Используйте кнопки под полем ввода.", {
        reply_markup: topicReplyKeyboard(), message_thread_id: threadId,
      });
    },
    close: async (threadId: number) => { await bot.api.closeForumTopic(id, threadId); },
    delete: async (threadId: number) => { await bot.api.deleteForumTopic(id, threadId); },
  };
}
function taskRuntime(repository: ScheduledTaskRepository, projects: ProjectRepository, commands: CommandService,
  sessions: SessionController, bot: Bot, config: AppConfig) {
  const tasks = new ScheduledTaskService(repository, projects, commands, sessions, (threadId) =>
    new ProcessingIndicator({ directApi: true, api: bot.api, chatId: config.telegramChatId.toString() }, threadId,
      config.statusEditIntervalMs, Date.now, false));
  const scheduler = new ScheduledTaskScheduler(repository, tasks, (error) => {
    logger.error({ err: error }, "Scheduled task execution failed");
    const reason = error instanceof Error ? error.message : String(error);
    void bot.api.sendMessage(config.telegramChatId.toString(),
      `Не удалось выполнить задачу по времени. ${reason}\nОткройте /menu → Задачи по времени.`.slice(0, 4_000)).catch(() => undefined);
  });
  return { tasks, scheduler };
}


async function main(): Promise<void> {
  const config = await loadConfig(); const daemonInstanceId = randomUUID();
  const lock = await DaemonLock.acquire(config.dataDir);
  try {
  const db = openDatabase(join(config.dataDir, "control.db")); const sessionsRepository = new SessionRepository(db);
  const projectsRepository = new ProjectRepository(db); const scheduledRepository = new ScheduledTaskRepository(db);
  const admin = new CapabilityRepository(db, "admin_requests"); const audit = new AuditRepository(db);
  await reconcileSessions(sessionsRepository, daemonInstanceId); expireCapabilities([admin]);
  const mirror = createMirror(config, sessionsRepository, projectsRepository); await mirror.backfill();
  const bot = new Bot(config.telegramBotToken); bot.api.config.use(autoRetry({ maxRetryAttempts: 10, maxDelaySeconds: 300 }));
  const attachments = new OutboundAttachmentSender(bot.api, config.maxOutboundBytes);
  const inboundFiles = new InboundFileLoader(bot.api,
    new TelegramFileGateway(config.telegramBotToken, config.maxInboundBytes), config.workspaceRoots);
  const createAgent = () => new RpcOmpAdapter(config.ompExecutable, undefined, config.rpcInactivityTimeoutMs);
  const sessions = new SessionController(sessionsRepository, createAgent,
    config.maxActiveSessions, config.maxQueuedPromptsPerTopic,
    (record, cwd, input) => attachments.send(input, cwd, record.chatId, record.threadId),
    daemonInstanceId, undefined, 5_000, mirror);
  const collab = new CollabService(sessions);
  const projectService = new ProjectService(projectsRepository, config.workspaceRoots);
  const topics = topicFactory(bot, config.telegramChatId);
  const commands = new CommandService(config, projectsRepository, projectService, sessionsRepository, sessions, topics);
  const { tasks: scheduledTasks, scheduler } = taskRuntime(scheduledRepository, projectsRepository, commands, sessions, bot, config);
  const lifecycle = new LifecycleCommands(config, projectsRepository, sessionsRepository, sessions, topics, mirror);
  const diagnostics = new DiagnosticCommands(config, projectsRepository, sessionsRepository); const share = new ShareCommand(collab);
  let requestHotReload = (): void => { throw new Error("Daemon ещё не готов к перезапуску"); };
  const hotReload = new HotReloadService(process.cwd(), () => requestHotReload());
  registerHandlers(bot, config, sessions, { commands, lifecycle, diagnostics, share, hotReload, inboundFiles, scheduledTasks });
  registerResponseForwarder(sessions, sessionsRepository, bot.api,
    (error) => logger.error({ error }, "Telegram response forwarding failed"));
  bot.catch((error) => logger.error({ error: error.error, updateId: error.ctx.update.update_id }, "Telegram update failed")); await bot.init();
  const me = bot.botInfo; const chat = await bot.api.getChat(config.telegramChatId.toString());
  await bot.api.setMyCommands(commandMenu);
  if (chat.type !== "supergroup" || !chat.is_forum) throw new Error("Configured Telegram chat is not a forum supergroup");
  audit.record("daemon_start", null, { botId: me.id, chatType: chat.type }); await notifyInterruptedSessions(sessionsRepository, bot.api);
  await recoverPendingSessions(config, projectsRepository, sessionsRepository, sessions, bot.api);
  scheduler.start();
  const runner = run(bot, pollingOptions(config.maxConcurrentUpdates));
  logger.info({ username: me.username, concurrency: config.maxConcurrentUpdates }, "Telegram control started");
  let shutdownPromise: Promise<void> | undefined;
  const shutdown = (signal: string, fatal?: unknown): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    logger.info({ signal, fatal }, "Stopping daemon");
    shutdownPromise = (async () => {
      await runner.stop().catch(() => undefined); await scheduler.stop().catch(() => undefined);
      await collab.close().catch(() => undefined);
      let shutdownError: unknown;
      try { await sessions.shutdown(); } catch (error) { shutdownError = error; logger.error({ error }, "Agent shutdown failed"); }
      finally { db.close(); }
      if (fatal || shutdownError) process.exitCode = 1;
    })();
    return shutdownPromise;
  };
  requestHotReload = () => { process.exitCode = HOT_RELOAD_EXIT_CODE; void shutdown("hot_reload"); };
  process.once("SIGINT", () => void shutdown("SIGINT")); process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("uncaughtException", (error) => void shutdown("uncaughtException", error));
  process.once("unhandledRejection", (error) => void shutdown("unhandledRejection", error));
  await runner.task(); await shutdown("runner_complete");
  } finally { await lock.release(); }
}

main().catch((error) => {
  if (error instanceof DaemonAlreadyRunningError) {
    logger.info({ pid: error.pid }, error.message);
    return;
  }
  logger.fatal({ err: error }, "Startup failed"); process.exitCode = 1;
});
