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
