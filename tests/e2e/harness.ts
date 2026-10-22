import { Bot } from "grammy";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { appendFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import type { AppConfig } from "../../src/config/schema.js";
import { openDatabase } from "../../src/persistence/database.js";
import { ProjectRepository } from "../../src/persistence/projects.js";
import { SessionRepository } from "../../src/persistence/sessions.js";
import { GeneralChatRepository } from "../../src/persistence/generalChats.js";
import { TaskInboxRepository } from "../../src/persistence/taskInbox.js";
import { RpcOmpAdapter } from "../../src/omp/rpcAdapter.js";
import { OmpSupervisor } from "../../src/omp/supervisor.js";
import { SessionController } from "../../src/application/sessionController.js";
import { GeneralChatService } from "../../src/application/generalChat.js";
import { TaskExecutionCoordinator } from "../../src/application/taskExecutionCoordinator.js";
import { SessionMirror } from "../../src/persistence/sessionMirror.js";
import { SessionMirrorService } from "../../src/application/sessionMirrorService.js";
import { ProjectService } from "../../src/application/projectService.js";
import { CommandService } from "../../src/telegram/commandService.js";
import { LifecycleCommands } from "../../src/telegram/lifecycleCommands.js";
import { DiagnosticCommands } from "../../src/telegram/diagnosticCommands.js";
import { registerHandlers } from "../../src/telegram/handlers.js";
import { reconcileSessions } from "../../src/application/recovery.js";
import { registerResponseForwarder } from "../../src/telegram/responseForwarder.js";
import { CollabService } from "../../src/application/collabService.js";
import { OutboundAttachmentSender } from "../../src/telegram/outboundAttachment.js";
import { ShareCommand } from "../../src/telegram/shareCommand.js";
import { topicReplyKeyboard } from "../../src/telegram/replyKeyboards.js";
import { AgentSettings } from "../../src/telegram/agentSettings.js";

const fixture = resolve("tests/fixtures/fake-omp-e2e.mjs");
export interface ApiCall { method: string; payload: Record<string, unknown> }
class FakeTelegramApi {
  calls: ApiCall[] = []; nextMessage = 100; nextThread = 50; fail = new Set<string>();
  handle(method: string, payload: Record<string, unknown>): Promise<unknown> {
    if (this.fail.has(method)) return Promise.reject(new Error("https://api.telegram.org/bottest-token/private"));
    this.calls.push({ method, payload }); const messageId = this.nextMessage++;
    if (method === "createForumTopic") return Promise.resolve({ ok: true, result: { message_thread_id: this.nextThread++, name: payload.name } });
    if (method === "getChat") return Promise.resolve({ ok: true, result: { id: -1001, type: "supergroup", is_forum: true, title: "Test" } });
    if (method === "getFile") return Promise.resolve({ ok: true, result: { file_id: payload.file_id, file_unique_id: "u", file_path: "files/test.bin" } });
    if (["sendMessage", "editMessageText"].includes(method)) return Promise.resolve({ ok: true, result: { message_id: messageId, date: 1,
      chat: { id: Number(payload.chat_id), type: "supergroup", is_forum: true }, text: payload.text,
      ...(payload.message_thread_id ? { message_thread_id: payload.message_thread_id } : {}) } });
    return Promise.resolve({ ok: true, result: true });
  }
}
class FixtureSupervisor extends OmpSupervisor {
  constructor(private readonly env: () => NodeJS.ProcessEnv, private readonly children: Set<number>) { super(); }
  override spawn(_executable: string, options: Parameters<OmpSupervisor["spawn"]>[1]): Promise<ChildProcessWithoutNullStreams> {
    const child = spawn(process.execPath, [fixture, ...(options.resumeFile ? ["--resume", options.resumeFile] : [])], {
      cwd: options.cwd, env: { ...process.env, ...this.env() }, shell: false, windowsHide: true,
      detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child; if (child.pid) this.children.add(child.pid);
    child.once("exit", (code, signal) => { if (child.pid) this.children.delete(child.pid); this.emit("exit", { code, signal }); });
    child.stderr.on("data", (data) => this.emit("stderr", String(data)));
    return Promise.resolve(child);
  }
}
export interface E2eRuntime {
  root: string; project: string; mirrorRoot: string; bot: Bot; api: FakeTelegramApi;
  sessions: SessionRepository; projects: ProjectRepository; inbox: TaskInboxRepository;
  controller: SessionController; children: Set<number>;
  scenario: string; close(): Promise<void>; update(text: string, options?: { user?: number; chat?: number; thread?: number }): Promise<void>;
  callback(data: string, thread?: number, user?: number): Promise<void>; release(instance?: number): Promise<void>;
  attachment(kind: "document" | "photo", fileId: string, thread?: number): Promise<void>; hostToolArgs: string;
  waitFor(predicate: () => boolean): Promise<void>; waitForAsync(predicate: () => Promise<boolean>): Promise<void>;
}
export async function createE2eRuntime(existingRoot?: string): Promise<E2eRuntime> {
  const root = existingRoot ?? await mkdtemp(join(tmpdir(), "remoat-e2e-")); const project = join(root, "project");
  const dataDir = join(root, ".data"); const mirrorRoot = join(root, ".sessions");
  await mkdir(project, { recursive: true }); await mkdir(dataDir, { recursive: true });
  await writeFile(join(project, "inbound.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  await writeFile(join(root, "outside.png"), Buffer.from("89504e470d0a1a0a", "hex"));
  const config: AppConfig = { telegramBotToken: "test-token", ownerUserId: 1n, telegramChatId: -1001n,
    workspaceRoots: [root], dataDir, ompExecutable: process.execPath, defaultThinking: "medium",
    defaultMaxTime: 10_000, maxActiveSessions: 20, maxConcurrentUpdates: 10, maxQueuedPromptsPerTopic: 20,
    rpcInactivityTimeoutMs: 200, maxInboundBytes: 1024 * 1024, maxOutboundBytes: 1024 * 1024,
    attachmentRetentionDays: 1, statusEditIntervalMs: 60_000, albumCollectWindowMs: 10 };
  const db = openDatabase(join(dataDir, "control.db")); const projects = new ProjectRepository(db);
  const sessions = new SessionRepository(db); const generalRepository = new GeneralChatRepository(db);
  const inbox = new TaskInboxRepository(db); const now = Date.now();
  await reconcileSessions(sessions, "e2e");
  if (!projects.find("p")) projects.create({ id: "p", displayName: "Project", canonicalPath: project, origin: "existing", createdAt: now, updatedAt: now, archivedAt: null });
  const mirror = new SessionMirrorService(new SessionMirror(mirrorRoot), sessions, projects);
  await mirror.backfill();
  const children = new Set<number>(); const api = new FakeTelegramApi(); let scenario = "normal"; let hostToolArgs = "{}"; let instance = 0;
  const bot = new Bot("test-token", { botInfo: { id: 99, is_bot: true, first_name: "Test", username: "test_bot", can_join_groups: true,
    can_read_all_group_messages: true, supports_inline_queries: false } as never });
  const transport = ((_previous: unknown, method: string, payload: Record<string, unknown>) =>
    api.handle(method, payload)) as Parameters<typeof bot.api.config.use>[0];
  bot.api.config.use(transport);
  const createPort = () => { instance += 1; const file = join(project, `session-${instance}.jsonl`); const log = join(root, `omp-${instance}.log`);
    const release = join(root, `release-${instance}`); writeFileSync(release, "");
    return new RpcOmpAdapter(process.execPath, new FixtureSupervisor(() => ({ FAKE_OMP_SCENARIO: scenario,
      FAKE_OMP_SESSION_FILE: file, FAKE_OMP_SESSION_ID: `omp-${instance}`, FAKE_OMP_LOG: log,
      FAKE_OMP_RELEASE_FILE: release, FAKE_HOST_TOOL_ARGS: hostToolArgs }), children), config.rpcInactivityTimeoutMs); };
  const outbound = new OutboundAttachmentSender(bot.api, config.maxOutboundBytes);
  const controller = new SessionController(sessions, createPort, config.maxActiveSessions,
    config.maxQueuedPromptsPerTopic, (record, cwd, input) => outbound.send(input, cwd, record.chatId, record.threadId),
    "e2e", undefined, 100, mirror);
  const topics = { create: async (title: string) => (await bot.api.createForumTopic(-1001, title)).message_thread_id,
    controls: async (threadId: number) => {
      await bot.api.sendMessage(-1001, "Тема готова. Используйте кнопки под полем ввода.",
        { reply_markup: topicReplyKeyboard(), message_thread_id: threadId });
    },
    close: async (threadId: number) => { await bot.api.closeForumTopic(-1001, threadId); },
    delete: async (threadId: number) => { await bot.api.deleteForumTopic(-1001, threadId); },
    status: () => Promise.resolve() };
  const projectService = new ProjectService(projects, config.workspaceRoots);
  const commands = new CommandService(config, projects, projectService, sessions, controller, topics);
  const general = new GeneralChatService(config, generalRepository, projects, sessions, controller);
  const executor = new TaskExecutionCoordinator(config, inbox, projects, sessions, controller);
  const lifecycle = new LifecycleCommands(config, projects, sessions, controller, topics, mirror);
  const diagnostics = new DiagnosticCommands(config, projects, sessions); const collab = new CollabService(controller);
  registerHandlers(bot, config, controller, { commands, lifecycle, diagnostics, share: new ShareCommand(collab),
    agentSettings: new AgentSettings(sessions, controller),
    hotReload: { build: () => Promise.resolve(), restart: () => undefined } as never,
    inboundFiles: { load: (envelope: { attachments: Record<string, unknown>[] }, cwd: string) => Promise.resolve({
      ...envelope, attachments: envelope.attachments.map((attachment) => ({ ...attachment,
        ...(attachment.kind === "photo" ? { mime: "image/png" } : {}),
        localPath: attachment.fileId === "traversal" ? join(root, "outside.png") : join(cwd, "inbound.png") })) }) } as never,
    scheduledTasks: { list: () => [], details: () => undefined, availableProjects: () => [] } as never,
    general, turnSessions: new Map(), taskInbox: { tasks: inbox, projects, sessionRows: sessions,
      sessions: controller, commands, general, executor,
      forkTask: () => Promise.reject(new Error("Fork fixture not configured")) } });
  registerResponseForwarder(controller, sessions, bot.api, () => undefined);
  let updateId = 1; let messageId = 1;
  const runtime: E2eRuntime = { root, project, mirrorRoot, bot, api, sessions, projects, inbox,
    controller, children, scenario, hostToolArgs,
    async update(text, options = {}) { const user = options.user ?? 1; const chat = options.chat ?? -1001; const thread = options.thread;
      await bot.handleUpdate({ update_id: updateId++, message: { message_id: messageId++, date: 1,
        chat: { id: chat, type: "supergroup", is_forum: true, title: "Test" }, from: { id: user, is_bot: false, first_name: "Owner" }, text,
        ...(thread ? { message_thread_id: thread, is_topic_message: true } : {}),
        ...(text.startsWith("/") ? { entities: [{ type: "bot_command", offset: 0, length: text.split(" ")[0]!.length }] } : {}) } }); },
    async callback(data, thread, user = 1) { await bot.handleUpdate({ update_id: updateId++, callback_query: { id: `cb-${updateId}`,
      chat_instance: "test", from: { id: user, is_bot: false, first_name: "Owner" }, data,
      message: { message_id: messageId++, date: 1,
        ...(thread ? { message_thread_id: thread, is_topic_message: true } : {}),
        chat: { id: -1001, type: "supergroup", is_forum: true, title: "Test" }, text: "control" } } }); },
    async attachment(kind, fileId, thread) {
      const common = { file_id: fileId, file_unique_id: `u-${fileId}`, file_size: 8 };
      await bot.handleUpdate({ update_id: updateId++, message: { message_id: messageId++, date: 1,
        ...(thread ? { message_thread_id: thread, is_topic_message: true } : {}),
        chat: { id: -1001, type: "supergroup", is_forum: true, title: "Test" },
        from: { id: 1, is_bot: false, first_name: "Owner" }, caption: "inspect",
        ...(kind === "photo" ? { photo: [{ ...common, width: 1, height: 1 }] }
          : { document: { ...common, file_name: "input.txt", mime_type: "text/plain" } }) } });
    },
    async release(number = 1) { await appendFile(join(root, `release-${number}`), "release"); },
    async waitFor(predicate) { for (let count = 0; count < 600; count += 1) { if (predicate()) return; await new Promise<void>((resolve) => setTimeout(resolve, 10)); }
      throw new Error("Observable E2E barrier timed out"); },
    async waitForAsync(predicate) { for (let count = 0; count < 600; count += 1) { if (await predicate()) return; await new Promise<void>((resolve) => setTimeout(resolve, 10)); }
      throw new Error("Observable async E2E barrier timed out"); },
    async close() {
      await collab.close();
      await controller.shutdown();
      db.close();
      if (children.size) throw new Error(`Leaked fake OMP children: ${[...children].join(",")}`);
    },
  };
  Object.defineProperty(runtime, "scenario", { get: () => scenario, set: (value: string) => { scenario = value; } });
  Object.defineProperty(runtime, "hostToolArgs", { get: () => hostToolArgs, set: (value: string) => { hostToolArgs = value; } });
  return runtime;
}
