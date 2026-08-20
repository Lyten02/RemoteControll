import { CommandService } from "../../src/telegram/commandService.js";
import { commandMenu } from "../../src/telegram/handlers.js";

const config = { telegramChatId: -1001n, defaultThinking: "medium",
  defaultMaxTime: 1000, maxActiveSessions: 4, maxQueuedPromptsPerTopic: 10 } as never;

it("exposes every supported command in help and Telegram menu", () => {
  const service = new CommandService(config, { list: () => [] } as never, {} as never, {} as never, {} as never, {} as never);
  const names = commandMenu.map((entry) => entry.command);
  for (const name of ["projects","create","open","clone","newchat","resume","reset","clear","stop","stop_all","archive","export","models","usage","stats","update","status","doctor","help"]) expect(names).toContain(name);
  expect(service.help().text).toContain("/newchat");
});

it("creates a forum topic, session row, and starts OMP", async () => {
  const created: unknown[] = []; const started: unknown[] = [];
  const service = new CommandService(config, { find: () => ({ id: "p", canonicalPath: "C:/project" }) } as never,
    {} as never, { create: (row: unknown) => created.push(row) } as never,
    { start: (...values: unknown[]) => { started.push(values); return Promise.resolve({ sessionId: "s", sessionFile: "f" }); } } as never,
    { create: () => Promise.resolve(7), close: () => Promise.resolve(), delete: () => Promise.resolve() });
  const result = await service.newChat("p", "Work");
  expect(result.text).toContain("OMP-чат создан");
  expect(created).toHaveLength(1); expect(started).toHaveLength(1);
});

it("lists projects and rejects unknown project", async () => {
  const project = { id: "p12345678", displayName: "Demo", canonicalPath: "C:/Demo", origin: "existing", createdAt: 1, updatedAt: 1, archivedAt: null };
  const service = new CommandService(config, { list: () => [project], find: () => undefined } as never,
    {} as never, {} as never, {} as never, { create: () => Promise.resolve(1), close: () => Promise.resolve(), delete: () => Promise.resolve() });
  expect(service.projectsList().text).toContain("Demo");
  expect(service.project("Demo")).toEqual(project);
  expect(service.project("p123")).toEqual(project);
  await expect(service.newChat("missing", "Work")).rejects.toThrow("Проект не найден");
});
