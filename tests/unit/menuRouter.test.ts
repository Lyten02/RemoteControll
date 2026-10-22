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
    commands: { create: jest.fn((path: string) => Promise.resolve({ text: `created:${path}` })),
      current: jest.fn(() => ({ id: "-100:45" })) },
    lifecycle: { resume: jest.fn(() => Promise.resolve("resumed")) },
    diagnostics: { status: jest.fn(() => Promise.resolve({ text: "topic status" })),
      usage: jest.fn(() => Promise.resolve({ text: "topic usage" })) },
    agentSettings: { overview: jest.fn(() => Promise.resolve({ text: "agent settings" })),
      providers: jest.fn(() => Promise.resolve({ text: "providers" })),
      provider: jest.fn(() => Promise.resolve({ text: "models" })),
      selectModel: jest.fn(() => Promise.resolve({ text: "selected model" })),
      thinking: jest.fn(() => ({ text: "thinking" })),
      selectThinking: jest.fn(() => Promise.resolve({ text: "selected thinking" })),
      roleMenu: jest.fn(() => ({ text: "roles" })),
      selectRole: jest.fn(() => Promise.resolve({ text: "selected role" })) },
    share: { execute: jest.fn(() => Promise.resolve()) }, hotReload: {},
  };
  new MenuRouter(services as never).register(bot as never);
  return { commands, exact, patterns, services, textHandler: () => textHandler! };
}

it("opens the button menu and navigates without slash commands", async () => {
  const { commands, exact } = harness();
  const replies: Array<[string, unknown]> = [];
  await commands.get("menu")!({ reply: (text: string, options: unknown) => { replies.push([text, options]); return Promise.resolve(); } } as never);
  expect(replies[0]![0]).toContain("Клавиатура управления");
  expect(JSON.stringify(replies[0]![1])).toContain("Меню");
  expect(replies[1]![0]).toContain("Меню управления");
  expect(JSON.stringify(replies[1]![1])).toContain("menu:projects");
  expect(JSON.stringify(replies[1]![1])).toContain("menu:tasks");

  const order: string[] = [];
  let finishEdit!: () => void;
  const editFinished = new Promise<void>((resolve) => { finishEdit = resolve; });
  const navigation = exact.get("menu:projects")!({
    editMessageText: (text: string) => { order.push(text); return editFinished; },
    answerCallbackQuery: jest.fn(() => { order.push("ack"); return Promise.resolve(undefined); }),
  } as never);
  await Promise.resolve();
  expect(order).toEqual(["ack", expect.stringContaining("Проекты")]);
  finishEdit();
  await navigation;
});

it("runs reply-keyboard actions only for a registered topic", async () => {
  const { services, textHandler } = harness();
  const reply = jest.fn((text: string, options: unknown) => { void text; void options; return Promise.resolve(); });
  const next = jest.fn(() => Promise.resolve());
  const context = (text: string) => ({ chat: { id: -100 }, from: { id: 7 },
    message: { message_thread_id: 45, text }, reply });

  await textHandler()(context("Меню") as never, next);
  await textHandler()(context("Новый контекст") as never, next);
  await textHandler()(context("Состояние") as never, next);

  expect(reply.mock.calls[0]![0]).toContain("Меню управления");
  expect(reply.mock.calls[1]![0]).toContain("Подтверждение");
  expect(JSON.stringify(reply.mock.calls[1]![1])).toContain("menu:do:reset");
  expect(services.commands.current).toHaveBeenCalledWith(-100n, 45);
  expect(services.diagnostics.status).toHaveBeenCalledWith(-100n);
  expect(reply.mock.calls[2]![0]).toContain("topic status");
  expect(next).not.toHaveBeenCalled();
});

it("collects project paths from ordinary replies and runs topic actions", async () => {
  const { patterns, services, textHandler } = harness();
  const input = patterns.find(([pattern]) => pattern.test("menu:input:create"))![1];
  const prompt = { chat: { id: -100 }, from: { id: 7 }, callbackQuery: { message: { message_thread_id: 45 } },
    match: ["menu:input:create", "create"], answerCallbackQuery: jest.fn(() => Promise.resolve(undefined)),
    reply: jest.fn(() => Promise.resolve({ message_id: 555 })) };
  await input(prompt as never);
  expect(prompt.reply).toHaveBeenCalledWith(expect.stringContaining("Отправьте путь новой папки"), expect.objectContaining({ message_thread_id: 45 }));

  const reply = jest.fn(() => Promise.resolve(undefined)); const next = jest.fn(() => Promise.resolve(undefined));
  await textHandler()({
    chat: { id: -100 },
    from: { id: 7 },
    message: { message_thread_id: 45, text: "E:/Agents/New", reply_to_message: { message_id: 555 } },
    reply,
  } as never, next);
  expect(services.commands.create).toHaveBeenCalledWith("E:/Agents/New");
  expect(reply).toHaveBeenCalledWith("created:E:/Agents/New", expect.any(Object)); expect(next).not.toHaveBeenCalled();

  const action = patterns.find(([pattern]) => pattern.test("menu:do:resume"))![1];
  const actionReply = jest.fn((text: string, options: unknown) => { void text; void options; return Promise.resolve(undefined); });
  await action({ chat: { id: -100 }, callbackQuery: { message: { message_thread_id: 45 } }, match: ["menu:do:resume", "resume"],
    reply: actionReply, answerCallbackQuery: jest.fn(() => Promise.resolve(undefined)) } as never);
  expect(services.lifecycle.resume).toHaveBeenCalledWith(-100n, 45);
  expect(actionReply.mock.calls[0]![0]).toContain("resumed");
});
it("acknowledges menu actions before awaiting their work", async () => {
  const { patterns, services } = harness();
  let finish!: (value: string) => void;
  services.lifecycle.resume.mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const action = patterns.find(([pattern]) => pattern.test("menu:do:resume"))![1];
  const answer = jest.fn(() => Promise.resolve(undefined));
  const reply = jest.fn(() => Promise.resolve(undefined));
  const pending = action({ chat: { id: -100 }, callbackQuery: { message: { message_thread_id: 45 } },
    match: ["menu:do:resume", "resume"], reply, answerCallbackQuery: answer } as never);

  await Promise.resolve();
  expect(answer).toHaveBeenCalledTimes(1);
  expect(reply).not.toHaveBeenCalled();
  finish("resumed");
  await pending;
  expect(reply).toHaveBeenCalled();
});

it("changes agent settings through acknowledged topic callbacks", async () => {
  const { exact, patterns, services } = harness();
  const editMessageText = jest.fn(() => Promise.resolve(undefined));
  const answerCallbackQuery = jest.fn(() => Promise.resolve(undefined));
  await exact.get("settings:open")!({ chat: { id: -100 },
    callbackQuery: { message: { message_thread_id: 45 } }, editMessageText, answerCallbackQuery } as never);
  expect(answerCallbackQuery).toHaveBeenCalledTimes(1);
  expect(services.agentSettings.overview).toHaveBeenCalledWith(-100n, 45);
  expect(editMessageText).toHaveBeenCalledWith("agent settings", expect.any(Object));

  const choose = patterns.find(([pattern]) => pattern.test("settings:model:1:2"))![1];
  await choose({ chat: { id: -100 }, callbackQuery: { message: { message_thread_id: 45 } },
    match: ["settings:model:1:2", "1", "2"], editMessageText, answerCallbackQuery } as never);
  expect(services.agentSettings.selectModel).toHaveBeenCalledWith(-100n, 45, 1, 2);
  expect(answerCallbackQuery).toHaveBeenCalledTimes(2);
});

it("cancels pending input when the user opens the menu or navigates", async () => {
  const { exact, patterns, services, textHandler } = harness();
  const input = patterns.find(([pattern]) => pattern.test("menu:input:create"))![1];
  await input({
    chat: { id: -100 },
    from: { id: 7 },
    callbackQuery: { message: { message_thread_id: 45 } },
    match: ["menu:input:create", "create"],
    answerCallbackQuery: jest.fn(() => Promise.resolve(undefined)),
    reply: jest.fn(() => Promise.resolve({ message_id: 777 })),
  } as never);

  await exact.get("menu:main")!({
    chat: { id: -100 },
    from: { id: 7 },
    callbackQuery: { message: { message_thread_id: 45 } },
    answerCallbackQuery: jest.fn(() => Promise.resolve(undefined)),
    editMessageText: jest.fn(() => Promise.resolve(undefined)),
  } as never);

  const next = jest.fn(() => Promise.resolve(undefined));
  await textHandler()({
    chat: { id: -100 },
    from: { id: 7 },
    message: { message_thread_id: 45, text: "E:/Agents/Ignored", reply_to_message: { message_id: 777 } },
    reply: jest.fn(() => Promise.resolve(undefined)),
  } as never, next);

  expect(services.commands.create).not.toHaveBeenCalled();
  expect(next).toHaveBeenCalledTimes(1);
});
