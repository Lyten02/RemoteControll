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
import { GeneralChatRepository } from "./persistence/generalChats.js";
import { TaskInboxRepository } from "./persistence/taskInbox.js";
import { ScheduledTaskRepository } from "./persistence/scheduledTasks.js";
import { CapabilityRepository } from "./persistence/capabilities.js";
import { AuditRepository } from "./persistence/audit.js";
import { RpcOmpAdapter } from "./omp/rpcAdapter.js";
import { SessionController } from "./application/sessionController.js";
import { GeneralChatService } from "./application/generalChat.js";
import { createSessionForkRuntime } from "./application/sessionForkRuntime.js";
import { TaskExecutionCoordinator } from "./application/taskExecutionCoordinator.js";
import { createTaskForkHandler } from "./application/taskForkHandler.js";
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
import { HotReloadService } from "./application/hotReload.js";
import { SessionMirror } from "./persistence/sessionMirror.js";
import { SessionMirrorService } from "./application/sessionMirrorService.js";
import { resolveAllowedExistingDirectory } from "./security/pathPolicy.js";
import { TelegramFileGateway } from "./telegram/fileGateway.js";
import { InboundFileLoader } from "./telegram/inboundFileLoader.js";
import type { AppConfig } from "./config/schema.js";
import { ScheduledTaskService } from "./application/scheduledTaskService.js";
import { ScheduledTaskScheduler } from "./application/scheduledTaskScheduler.js";
import { ProcessingIndicator } from "./telegram/processingIndicator.js";
import { AgentSettings } from "./telegram/agentSettings.js";
import { registerTopicStatusForwarder } from "./telegram/topicStatusForwarder.js";
import { createTopicFactory } from "./telegram/topicFactory.js";
import { runDaemon } from "./application/daemonLifecycle.js";

const logger = pino({ redact: ["telegramBotToken", "token", "*.token", "*.body", "*.image", "*.account"] });
function createMirror(config: AppConfig, sessions: SessionRepository, projects: ProjectRepository): SessionMirrorService {
  return new SessionMirrorService(new SessionMirror(resolve(config.dataDir, "..", ".sessions")), sessions, projects,
    (failure) => logger.error(failure, "Session mirror operation failed"));
}
function taskRuntime(repository: ScheduledTaskRepository, projects: ProjectRepository, commands: CommandService,
  sessions: SessionController, bot: Bot, config: AppConfig, lifecycle: LifecycleCommands) {
  const tasks = new ScheduledTaskService(repository, projects, commands, sessions, (threadId) =>
    new ProcessingIndicator({ directApi: true, api: bot.api, chatId: config.telegramChatId.toString() }, threadId,
      config.statusEditIntervalMs, Date.now, false), (sessionId) => lifecycle.stopSession(sessionId));
  const scheduler = new ScheduledTaskScheduler(repository, tasks, (error) => {
    logger.error({ err: error }, "Scheduled task execution failed");
    const reason = error instanceof Error ? error.message : String(error);
    void bot.api.sendMessage(config.telegramChatId.toString(),
      `Не удалось выполнить задачу по времени. ${reason}\nОткройте /menu → Задачи по времени.`.slice(0, 4_000)).catch(() => undefined);
  });
  return { tasks, scheduler };
}
async function initialize(config: AppConfig, daemonInstanceId: string) {
  const db = openDatabase(join(config.dataDir, "control.db")); const sessionRows = new SessionRepository(db);
  const projects = new ProjectRepository(db); const scheduledRepository = new ScheduledTaskRepository(db);
  const generalRepository = new GeneralChatRepository(db); const inbox = new TaskInboxRepository(db);
  const admin = new CapabilityRepository(db, "admin_requests"); const audit = new AuditRepository(db);
  await reconcileSessions(sessionRows, daemonInstanceId); expireCapabilities([admin]);
  const mirror = createMirror(config, sessionRows, projects); await mirror.backfill();
  const bot = new Bot(config.telegramBotToken);
  bot.api.config.use(autoRetry({ maxRetryAttempts: 10, maxDelaySeconds: 300 }));
  const attachments = new OutboundAttachmentSender(bot.api, config.maxOutboundBytes);
  const inboundFiles = new InboundFileLoader(bot.api,
    new TelegramFileGateway(config.telegramBotToken, config.maxInboundBytes), config.workspaceRoots);
  const sessions = new SessionController(sessionRows,
    () => new RpcOmpAdapter(config.ompExecutable, undefined, config.rpcInactivityTimeoutMs,
      (cwd) => resolveAllowedExistingDirectory(cwd, config.workspaceRoots)),
    config.maxActiveSessions, config.maxQueuedPromptsPerTopic,
    (record, cwd, input) => attachments.send(input, cwd, record.chatId, record.threadId),
    daemonInstanceId, undefined, 5_000, mirror);
  const collab = new CollabService(sessions); const projectService = new ProjectService(projects, config.workspaceRoots);
  const topics = createTopicFactory(bot, config.telegramChatId);
  const commands = new CommandService(config, projects, projectService, sessionRows, sessions, topics);
  const general = new GeneralChatService(config, generalRepository, projects, sessionRows, sessions);
  const { service: forks, snapshotRoot } = await createSessionForkRuntime(config, sessionRows, projects, sessions, topics);
  const executor = new TaskExecutionCoordinator(config, inbox, projects, sessionRows, sessions,
    (error) => logger.error({ error }, "Task Inbox dispatch failed"));
  const lifecycle = new LifecycleCommands(config, projects, sessionRows, sessions, topics, mirror);
  const { tasks: scheduledTasks, scheduler } =
    taskRuntime(scheduledRepository, projects, commands, sessions, bot, config, lifecycle);
  registerTopicStatusForwarder(sessions, sessionRows, topics, (error, sessionId, status) =>
    logger.warn({ error, sessionId, status }, "Forum topic icon update failed"));
  const diagnostics = new DiagnosticCommands(config, projects, sessionRows), share = new ShareCommand(collab);
  let reload = (): void => { throw new Error("Daemon ещё не готов к перезапуску"); };
  const hotReload = new HotReloadService(process.cwd(), () => reload());
  registerHandlers(bot, config, sessions, { commands, lifecycle, diagnostics, share,
    agentSettings: new AgentSettings(sessionRows, sessions), hotReload, inboundFiles, scheduledTasks,
    general, turnSessions: new Map(), taskInbox: { tasks: inbox, projects, sessionRows, sessions, commands,
      general, executor, forkTask: createTaskForkHandler(forks, snapshotRoot, sessionRows) } });
  registerResponseForwarder(sessions, sessionRows, bot.api,
    (error) => logger.error({ error }, "Telegram response forwarding failed"));
  bot.catch((error) => logger.error({ error: error.error, updateId: error.ctx.update.update_id }, "Telegram update failed"));
  await bot.init(); const me = bot.botInfo; const chat = await bot.api.getChat(config.telegramChatId.toString());
  await bot.api.setMyCommands(commandMenu);
  if (chat.type !== "supergroup" || !chat.is_forum) throw new Error("Configured Telegram chat is not a forum supergroup");
  audit.record("daemon_start", null, { botId: me.id, chatType: chat.type }); inbox.recoverInterrupted(Date.now());
  await notifyInterruptedSessions(sessionRows, bot.api);
  await recoverPendingSessions(config, projects, sessionRows, sessions, bot.api);
  const runner = run(bot, pollingOptions(config.maxConcurrentUpdates));
  logger.info({ username: me.username, concurrency: config.maxConcurrentUpdates }, "Telegram control started");
  return { db, sessions, collab, scheduler, runner, setReload: (handler: () => void) => { reload = handler; },
    startBackground: () => { scheduler.start(); void executor.dispatch().catch((error) =>
      logger.error({ error }, "Recovered Task Inbox dispatch failed")); } };
}



async function main(): Promise<void> {
  const config = await loadConfig(); const daemonInstanceId = randomUUID();
  const lock = await DaemonLock.acquire(config.dataDir);
  try {
    const runtime = await initialize(config, daemonInstanceId);
    await runDaemon(runtime, logger);
  } finally { await lock.release(); }
}

main().catch((error) => {
  if (error instanceof DaemonAlreadyRunningError) {
    logger.info({ pid: error.pid }, error.message);
    return;
  }
  logger.fatal({ err: error }, "Startup failed"); process.exitCode = 1;
});
