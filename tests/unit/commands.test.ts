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
  const service = new CommandService(config, { find: () => ({ id: "p", canonicalPath: cwd, archivedAt: null }) } as never,
    {} as never, { create: (row: unknown) => created.push(row) } as never,
    { start: (...values: unknown[]) => { started.push(values); return Promise.resolve({ sessionId: "s", sessionFile: "f" }); } } as never,
    { create: () => Promise.resolve(7), controls: (threadId: number) => { controls.push(threadId); return Promise.resolve(); },
      close: () => Promise.resolve(), delete: () => Promise.resolve(), status: () => Promise.resolve() });
  const result = await service.newChat("p", "Work");
  expect(result.text).toContain("OMP-чат создан");
  expect(created).toHaveLength(1); expect(started).toHaveLength(1); expect(controls).toEqual([7]);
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
  const service = new CommandService(config, { list: () => [project], find: () => undefined } as never,
    {} as never, {} as never, {} as never, { create: () => Promise.resolve(1), controls: () => Promise.resolve(),
      close: () => Promise.resolve(), delete: () => Promise.resolve(), status: () => Promise.resolve() });
  expect(service.projectsList().text).toContain("Demo");
  expect(service.project("Demo")).toEqual(project);
  expect(service.project("p123")).toEqual(project);
  await expect(service.newChat("missing", "Work")).rejects.toThrow("Проект не найден");
});
