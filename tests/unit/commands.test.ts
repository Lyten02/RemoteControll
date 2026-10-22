import { join } from "node:path";
import { CommandService } from "../../src/telegram/commandService.js";
import { commandMenu } from "../../src/telegram/handlers.js";

const cwd = process.cwd();
const config = { telegramChatId: -1001n, workspaceRoots: [cwd], defaultThinking: "medium",
  defaultMaxTime: 1000, maxActiveSessions: 4, maxQueuedPromptsPerTopic: 10 } as never;

it("publishes one entry command and directs users to the button menu", () => {
  const service = new CommandService(config, { list: () => [] } as never, {} as never, {} as never, {} as never, {} as never);
  expect(commandMenu).toEqual([{ command: "menu", description: "Открыть кнопочное меню" }]);
  expect(service.help().text).toContain("/menu");
  expect(service.help().text).toContain("без slash-команд");
});

it("creates a forum topic, session row, and starts OMP", async () => {
  const created: unknown[] = []; const started: unknown[] = []; const controls: number[] = [];
  const service = new CommandService(config, { find: () => ({ id: "p-canonical", displayName: "<Demo> &", canonicalPath: cwd, archivedAt: null }) } as never,
    {} as never, { create: (row: unknown) => created.push(row) } as never,
    { start: (...values: unknown[]) => { started.push(values); return Promise.resolve({ sessionId: "s", sessionFile: "f" }); } } as never,
    { create: () => Promise.resolve(7), controls: (threadId: number) => { controls.push(threadId); return Promise.resolve(); },
      close: () => Promise.resolve(), delete: () => Promise.resolve(), status: () => Promise.resolve() });
  const result = await service.newChat("p-short", "<Work> &");
  expect(result.text).toContain("OMP-чат создан");
  expect(result.text).toContain("&lt;Demo&gt; &amp;");
  expect(result.text).toContain("&lt;Work&gt; &amp;");
  expect(result.text).not.toContain("<Demo>");
  expect(result.text).not.toContain("<Work>");
  expect(created).toHaveLength(1);
  expect(created[0]).toMatchObject({ projectId: "p-canonical", title: "<Work> &" });
  expect(started).toHaveLength(1); expect(controls).toEqual([7]);
});

it("notifies a prepared scheduled topic before OMP startup", async () => {
  const order: string[] = [];
  const service = new CommandService(config, { find: () => ({ id: "p", canonicalPath: cwd, archivedAt: null }) } as never,
    {} as never, { create: () => undefined } as never,
    { start: () => { order.push("start"); return Promise.reject(new Error("startup failed")); } } as never,
    { create: () => Promise.resolve(7), controls: () => Promise.resolve(),
      close: () => Promise.resolve(), delete: () => Promise.resolve(), status: () => Promise.resolve() });
  await expect(service.createChat("p", "Work", (row) => {
    order.push(`prepared:${row.threadId}`); return Promise.resolve();
  })).rejects.toThrow("OMP не запустился");
  expect(order).toEqual(["prepared:7", "start"]);
});

it("rolls back a prepared topic and session when the task claim loses its race", async () => {
  const deleted: number[] = []; const rows = { create: jest.fn(), delete: jest.fn(() => true) };
  const controller = { start: jest.fn() };
  const service = new CommandService(config,
    { find: () => ({ id: "p", canonicalPath: cwd, archivedAt: null }) } as never, {} as never,
    rows as never, controller as never, { create: () => Promise.resolve(7), controls: () => Promise.resolve(),
      close: () => Promise.resolve(), delete: (id: number) => { deleted.push(id); return Promise.resolve(); },
      status: () => Promise.resolve() });
  await expect(service.createChat("p", "Work", () => Promise.reject(new Error("task was cancelled"))))
    .rejects.toThrow("task was cancelled");
  expect(deleted).toEqual([7]); expect(rows.delete).toHaveBeenCalledWith("-1001:7");
  expect(controller.start).not.toHaveBeenCalled();
});

it("rejects a missing project directory before creating a topic", async () => {
  const topics = { create: jest.fn(() => Promise.resolve(7)), controls: jest.fn(),
    close: jest.fn(), delete: jest.fn(), status: jest.fn() };
  const service = new CommandService(config, {
    find: () => ({ id: "p", canonicalPath: join(cwd, `missing-project-${Date.now()}`), archivedAt: null }),
  } as never, {} as never, {} as never, {} as never, topics);
  await expect(service.createChat("p", "Work")).rejects.toThrow("Каталог проекта недоступен");
  expect(topics.create).not.toHaveBeenCalled();
});

it("lists projects and rejects unknown project", async () => {
  const project = { id: "p12345678", displayName: "Demo", canonicalPath: "C:/Demo", origin: "existing", createdAt: 1, updatedAt: 1, archivedAt: null };
  const service = new CommandService(config, { list: () => [project], count: () => 1, find: () => undefined } as never,
    {} as never, {} as never, {} as never, { create: () => Promise.resolve(1), controls: () => Promise.resolve(),
      close: () => Promise.resolve(), delete: () => Promise.resolve(), status: () => Promise.resolve() });
  expect(service.projectsList().text).toContain("Demo");
  expect(service.project("Demo")).toEqual(project);
  expect(service.project("p123")).toEqual(project);
  await expect(service.newChat("missing", "Work")).rejects.toThrow("Проект не найден");
});

it("retries failed session and preserves all launch specifications and role", async () => {
  const started: unknown[][] = [];
  const row = {
    id: "-1001:42", chatId: "-1001", threadId: 42, channelKind: "topic",
    projectId: "p1", title: "Task Topic", state: "failed", sessionId: null,
    sessionFile: null, provider: "anthropic", model: "claude-3-7-sonnet",
    thinking: "high", agentRole: "plan", maxTime: 45_000,
  };
  const project = { id: "p1", displayName: "Project 1", canonicalPath: cwd, archivedAt: null };
  const service = new CommandService({ ...(config as object), ompProfile: "custom-profile" } as never,
    { find: () => project, list: () => [project] } as never, {} as never,
    { find: (id: string) => (id === row.id ? row : undefined) } as never,
    { start: (...args: unknown[]) => { started.push(args); return Promise.resolve({ sessionId: "sess-abc-123456" }); } } as never,
    {} as never);

  const reply = await service.retry(row.id);
  expect(started).toHaveLength(1);
  expect(started[0]![1]).toMatchObject({
    cwd,
    thinking: "high",
    maxTimeMs: 45_000,
    agentRole: "plan",
    provider: "anthropic",
    model: "claude-3-7-sonnet",
    profile: "custom-profile",
  });
  expect(reply.text).toContain("OMP запущен");
  expect(reply.text).toContain("Модель: <b>anthropic / claude-3-7-sonnet</b>");
  expect(reply.text).toContain("Thinking: <b>high</b>");
  expect(reply.text).toContain("Роль: <b>plan</b>");
  expect(reply.text).toContain("Время: <b>45 сек.</b>");
});

it("preserves search query across projectsList pagination with queryId", () => {
  const projectList = Array.from({ length: 25 }, (_, i) => ({
    id: `proj-${i}`, displayName: `SearchTarget ${i}`, canonicalPath: `${cwd}/dir-${i}`, origin: "existing",
    createdAt: 1, updatedAt: 1, archivedAt: null,
  }));
  const service = new CommandService(config, {
    search: (query: string, limit: number, offset: number) =>
      projectList.filter((p) => p.displayName.includes(query)).slice(offset, offset + limit),
    count: (query: string) => projectList.filter((p) => p.displayName.includes(query)).length,
    list: () => [],
    find: () => undefined,
  } as never, {} as never, {} as never, {} as never, {} as never);

  const firstPage = service.projectsList(0, "SearchTarget");
  expect(firstPage.text).toContain("Проекты · 25 · «SearchTarget»");
  const rawKeyboard = JSON.stringify(firstPage.keyboard);
  const queryIdMatch = rawKeyboard.match(/projects:page:1:([a-f0-9]{8})/);
  expect(queryIdMatch).not.toBeNull();
  const queryId = queryIdMatch![1]!;

  expect(service.resolveSearchQuery(queryId)).toBe("SearchTarget");

  const secondPage = service.projectsList(1, "SearchTarget", false, queryId);
  expect(secondPage.text).toContain("SearchTarget 11");
  const secondRawKeyboard = JSON.stringify(secondPage.keyboard);
  expect(secondRawKeyboard).toContain(`projects:page:0:${queryId}`);
  expect(secondRawKeyboard).toContain(`projects:page:2:${queryId}`);
});
