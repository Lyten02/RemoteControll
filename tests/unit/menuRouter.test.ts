import { MenuRouter } from "../../src/telegram/menuRouter.js";

function harness() {
  const commands = new Map<string, (context: never) => Promise<unknown>>();
  const exact = new Map<string, (context: never) => Promise<unknown>>();
  const patterns: Array<[RegExp, (context: never) => Promise<unknown>]> = [];
  let textHandler: ((context: never, next: () => Promise<void>) => Promise<void>) | undefined;
  const bot = {
    command: (name: string, handler: (context: never) => Promise<unknown>) => commands.set(name, handler),
    callbackQuery: (trigger: string | RegExp, handler: (context: never) => Promise<unknown>) => {
      if (typeof trigger === "string") exact.set(trigger, handler); else patterns.push([trigger, handler]);
    },
    on: (_trigger: string, handler: typeof textHandler) => { textHandler = handler; },
  };
  const services = {
    commands: { create: jest.fn((path: string) => Promise.resolve({ text: `created:${path}` })) },
    lifecycle: { resume: jest.fn(() => Promise.resolve("resumed")) },
    diagnostics: { status: jest.fn(() => Promise.resolve({ text: "topic status" })),
      usage: jest.fn(() => Promise.resolve({ text: "topic usage" })) },
    share: { execute: jest.fn(() => Promise.resolve()) }, hotReload: {},
  };
  new MenuRouter(services as never).register(bot as never);
  return { commands, exact, patterns, services, textHandler: () => textHandler! };
}

it("opens the button menu and navigates without slash commands", async () => {
  const { commands, exact } = harness();
  const replies: Array<[string, unknown]> = [];
  await commands.get("menu")!({ reply: (text: string, options: unknown) => { replies.push([text, options]); return Promise.resolve(); } } as never);
  expect(replies[0]![0]).toContain("Меню управления");
  expect(JSON.stringify(replies[0]![1])).toContain("menu:projects");
  expect(JSON.stringify(replies[0]![1])).toContain("menu:tasks");

  const edits: string[] = [];
  await exact.get("menu:projects")!({ editMessageText: (text: string) => { edits.push(text); return Promise.resolve(); },
    answerCallbackQuery: jest.fn(() => Promise.resolve(undefined)) } as never);
  expect(edits[0]).toContain("Проекты");
});

it("keeps a topic panel while opening actions in new messages", async () => {
  const { exact, services } = harness();
  const panelEdit = jest.fn((text: string, options: unknown) => { void text; void options; return Promise.resolve(); });
  const answer = jest.fn(() => Promise.resolve());
  await exact.get("topic:panel")!({ editMessageText: panelEdit, answerCallbackQuery: answer } as never);
  expect(panelEdit.mock.calls[0]![0]).toContain("Управление темой");
  expect(JSON.stringify(panelEdit.mock.calls[0]![1])).toContain("topic:reset");

  const reply = jest.fn((text: string, options: unknown) => { void text; void options; return Promise.resolve(); });
  const context = { chat: { id: -100 }, callbackQuery: { message: { message_thread_id: 45 } },
    reply, answerCallbackQuery: answer };
  await exact.get("topic:menu")!(context as never);
  await exact.get("topic:reset")!(context as never);
  await exact.get("topic:status")!(context as never);
  expect(reply.mock.calls[0]![0]).toContain("Меню управления");
  expect(reply.mock.calls[1]![0]).toContain("Подтверждение");
  expect(JSON.stringify(reply.mock.calls[1]![1])).toContain("menu:do:reset");
  expect(services.diagnostics.status).toHaveBeenCalledWith(-100n);
  expect(reply.mock.calls[2]![0]).toContain("topic status");
});

it("collects project paths from ordinary replies and runs topic actions", async () => {
  const { patterns, services, textHandler } = harness();
  const input = patterns.find(([pattern]) => pattern.test("menu:input:create"))![1];
  const prompt = { chat: { id: -100 }, from: { id: 7 }, callbackQuery: { message: { message_thread_id: 45 } },
    match: ["menu:input:create", "create"], answerCallbackQuery: jest.fn(() => Promise.resolve(undefined)), reply: jest.fn(() => Promise.resolve(undefined)) };
  await input(prompt as never);
  expect(prompt.reply).toHaveBeenCalledWith("Отправьте путь новой папки.", expect.objectContaining({ message_thread_id: 45 }));

  const reply = jest.fn(() => Promise.resolve(undefined)); const next = jest.fn(() => Promise.resolve(undefined));
  await textHandler()({ chat: { id: -100 }, from: { id: 7 }, message: { message_thread_id: 45, text: "E:/Agents/New" }, reply } as never, next);
  expect(services.commands.create).toHaveBeenCalledWith("E:/Agents/New");
  expect(reply).toHaveBeenCalledWith("created:E:/Agents/New", expect.any(Object)); expect(next).not.toHaveBeenCalled();

  const action = patterns.find(([pattern]) => pattern.test("menu:do:resume"))![1];
  const actionReply = jest.fn((text: string, options: unknown) => { void text; void options; return Promise.resolve(undefined); });
  await action({ chat: { id: -100 }, callbackQuery: { message: { message_thread_id: 45 } }, match: ["menu:do:resume", "resume"],
    reply: actionReply, answerCallbackQuery: jest.fn(() => Promise.resolve(undefined)) } as never);
  expect(services.lifecycle.resume).toHaveBeenCalledWith(-100n, 45);
  expect(actionReply.mock.calls[0]![0]).toContain("resumed");
});
