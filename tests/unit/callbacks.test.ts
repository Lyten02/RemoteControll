import { EventEmitter } from "node:events";
import { registerCallbacks } from "../../src/telegram/callbackRouter.js";

it("registers project callbacks and renders project cards", async () => {
  const exact = new Map<string, (context: never) => Promise<void>>(); const patterns: Array<[RegExp, (context: never) => Promise<void>]> = [];
  const bot = { callbackQuery: (trigger: string | RegExp, handler: (context: never) => Promise<void>) => {
    if (typeof trigger === "string") exact.set(trigger, handler); else patterns.push([trigger, handler]); } };
  const project = { id: "project-id", displayName: "Demo <App>", canonicalPath: "C:/Demo", origin: "existing", createdAt: 1, updatedAt: 1, archivedAt: null };
  const commands = { projectsList: () => ({ text: "projects" }), project: () => project,
    newChat: () => Promise.resolve({ text: "created" }) };
  registerCallbacks(bot as never, commands as never, {} as never, new Map());
  const edits: string[] = []; let answered = 0;
  const context = { match: ["project:project-id", "project-id"], editMessageText: (text: string) => { edits.push(text); return Promise.resolve(); },
    answerCallbackQuery: () => { answered += 1; return Promise.resolve(); } };
  await patterns[0]![1](context as never);
  expect(edits[0]).toContain("Demo &lt;App&gt;"); expect(answered).toBe(1); expect(exact.has("projects:list")).toBe(true);
});

it("refreshes the processing indicator selected by its turn id", async () => {
  const patterns: Array<[RegExp, (context: never) => Promise<void>]> = [];
  const bot = { callbackQuery: (trigger: string | RegExp, handler: (context: never) => Promise<void>) => {
    if (trigger instanceof RegExp) patterns.push([trigger, handler]);
  } };
  let finishRefresh!: (value: boolean) => void;
  const refresh = jest.fn(() => new Promise<boolean>((resolve) => { finishRefresh = resolve; }));
  const indicators = new Map([["-100:45:77", { refresh }]]);
  registerCallbacks(bot as never, {} as never, {} as never, new Map(), indicators as never);
  const answerCallbackQuery = jest.fn(() => Promise.resolve());
  const handler = patterns.find(([pattern]) => pattern.test("status:refresh:77"))![1];
  const pending = handler({ chat: { id: -100 }, callbackQuery: { message: { message_thread_id: 45 } },
    match: ["status:refresh:77", "77"], answerCallbackQuery } as never);
  await Promise.resolve();
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(answerCallbackQuery).toHaveBeenCalledWith({ text: "Обновляю статус…" });
  finishRefresh(true);
  await pending;
});

it("stops the active turn and deletes a queued user/agent message pair", async () => {
  const exact = new Map<string, (context: never) => Promise<void>>();
  const patterns: Array<[RegExp, (context: never) => Promise<void>]> = [];
  const bot = { callbackQuery: (trigger: string | RegExp, handler: (context: never) => Promise<void>) => {
    if (typeof trigger === "string") exact.set(trigger, handler); else patterns.push([trigger, handler]);
  } };
  const sessions = { abortTurn: jest.fn(() => Promise.resolve(true)), removeQueued: jest.fn(() => true) };
  const queued = new Map([["-100:45:77", [77, 78]]]);
  registerCallbacks(bot as never, {} as never, sessions as never, queued);
  const deleted: number[] = []; let noticeDeleted = 0;
  const context = { chat: { id: -100 }, callbackQuery: { message: { message_thread_id: 45 } },
    match: ["queue:delete:77", "77"], answerCallbackQuery: jest.fn(() => Promise.resolve()),
    api: { deleteMessage: (_chat: number, id: number) => { deleted.push(id); return Promise.resolve(); } },
    deleteMessage: () => { noticeDeleted += 1; return Promise.resolve(); } };
  const stop = patterns.find(([pattern]) => pattern.test("queue:stop:active"))![1];
  await stop({ ...context, match: ["queue:stop:active", "active"] } as never);
  expect(sessions.abortTurn).toHaveBeenCalledWith("-100:45", "active");
  const remove = patterns.find(([pattern]) => pattern.test("queue:delete:77"))![1];
  await remove(context as never);
  expect(sessions.removeQueued).toHaveBeenCalledWith("-100:45", "77");
  expect(deleted).toEqual([77, 78]); expect(noticeDeleted).toBe(1); expect(queued.size).toBe(0);
});

it("cleans queued Telegram bindings when a stopped session drops normal prompts", async () => {
  const sessions = new EventEmitter(); const sent: unknown[] = [];
  const bot = { callbackQuery: jest.fn(), api: { sendMessage: (...args: unknown[]) => {
    sent.push(args); return Promise.resolve(); } } };
  const queued = new Map([["-100:45:77", [77]]]); const turns = new Map([["-100:77", "-100:45"]]);
  registerCallbacks(bot as never, {} as never, sessions as never, queued, new Map(), undefined, undefined, turns);
  sessions.emit("sessionClosed", { sessionId: "-100:45", turnId: "active",
    droppedQueueIds: ["77"], reason: "user_stop" });
  await new Promise((resolve) => setImmediate(resolve));
  expect(queued.size).toBe(0); expect(turns.size).toBe(0);
  expect(sent).toEqual([["-100", expect.stringContaining("Исходное сообщение сохранено"),
    { message_thread_id: 45 }]]);
});

it("requires explicit confirmation before deleting the current topic", async () => {
  const exact = new Map<string, (context: never) => Promise<void>>();
  const bot = { callbackQuery: (trigger: string | RegExp, handler: (context: never) => Promise<void>) => {
    if (typeof trigger === "string") exact.set(trigger, handler);
  } };
  const stop = jest.fn(() => Promise.resolve());
  registerCallbacks(bot as never, {} as never, {} as never, new Map(), new Map(),
    { stop } as never);
  const replies: Array<{ text: string; options: unknown }> = [];
  const base = { chat: { id: -100 }, callbackQuery: { message: { message_thread_id: 45 } },
    answerCallbackQuery: jest.fn(() => Promise.resolve()), deleteMessage: jest.fn(() => Promise.resolve()),
    reply: (text: string, options: unknown) => { replies.push({ text, options }); return Promise.resolve(); } };
  await exact.get("topic:delete:request")!(base as never);
  expect(stop).not.toHaveBeenCalled();
  expect(replies[0]?.text).toContain("нельзя отменить");
  expect(JSON.stringify(replies[0]?.options)).toContain("topic:delete:confirm");
  await exact.get("topic:delete:confirm")!(base as never);
  expect(stop).toHaveBeenCalledWith(-100n, 45);
});

it("isolates project search input to the requesting thread and reply message", async () => {
  const patterns: Array<[RegExp, (context: never) => Promise<void>]> = [];
  let textHandler: ((context: never, next: () => Promise<void>) => Promise<void>) | undefined;
  const bot = {
    callbackQuery: (trigger: string | RegExp, handler: (context: never) => Promise<void>) => {
      if (trigger instanceof RegExp) patterns.push([trigger, handler]);
    },
    on: (_trigger: string, handler: typeof textHandler) => { textHandler = handler; },
  };
  const projectsList = jest.fn(() => ({ text: "filtered projects" }));
  registerCallbacks(bot as never, { projectsList } as never, {} as never, new Map());
  const searchTrigger = patterns.find(([pattern]) => pattern.test("projects:search"))![1];
  await searchTrigger({
    chat: { id: -100 },
    from: { id: 7 },
    callbackQuery: { message: { message_thread_id: 45 } },
    match: ["projects:search", undefined],
    answerCallbackQuery: jest.fn(() => Promise.resolve(undefined)),
    reply: jest.fn(() => Promise.resolve({ message_id: 901 })),
  } as never);

  const replies: string[] = [];
  const next = jest.fn(() => Promise.resolve());
  await textHandler!({
    chat: { id: -100 },
    from: { id: 7 },
    message: { message_thread_id: 99, text: "Demo", reply_to_message: { message_id: 901 } },
    reply: (text: string) => { replies.push(text); return Promise.resolve(); },
  } as never, next);
  expect(next).toHaveBeenCalledTimes(1);
  expect(projectsList).not.toHaveBeenCalled();

  await textHandler!({
    chat: { id: -100 },
    from: { id: 7 },
    message: { message_thread_id: 45, text: "Demo", reply_to_message: { message_id: 901 } },
    reply: (text: string) => { replies.push(text); return Promise.resolve(); },
  } as never, next);
  expect(projectsList).toHaveBeenCalledWith(0, "Demo", false);
  expect(replies).toEqual(["filtered projects"]);
});

it("resolves search query from queryId when navigating project pagination", async () => {
  const patterns: Array<[RegExp, (context: never) => Promise<void>]> = [];
  const bot = {
    callbackQuery: (trigger: string | RegExp, handler: (context: never) => Promise<void>) => {
      if (trigger instanceof RegExp) patterns.push([trigger, handler]);
    },
  };
  const projectsList = jest.fn(() => ({ text: "page 2 filtered" }));
  const resolveSearchQuery = jest.fn((id: string) => (id === "1234abcd" ? "my-search" : undefined));
  registerCallbacks(bot as never, { projectsList, resolveSearchQuery } as never, {} as never, new Map());

  const paginationHandler = patterns.find(([p]) => p.test("projects:page:1:1234abcd"))![1];
  const edits: string[] = [];
  await paginationHandler({
    match: ["projects:page:1:1234abcd", "1", "1234abcd", undefined],
    answerCallbackQuery: jest.fn(() => Promise.resolve()),
    editMessageText: (text: string) => { edits.push(text); return Promise.resolve(); },
  } as never);

  expect(resolveSearchQuery).toHaveBeenCalledWith("1234abcd");
  expect(projectsList).toHaveBeenCalledWith(1, "my-search", false, "1234abcd");
  expect(edits).toEqual(["page 2 filtered"]);
});
