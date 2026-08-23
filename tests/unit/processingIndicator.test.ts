import { ProcessingIndicator } from "../../src/telegram/processingIndicator.js";

it("shows typing and removes processing message on completion", async () => {
  const actions: string[] = []; const deleted: number[] = [];
  const context = { chat: { id: -1 }, reply: () => Promise.resolve({ message_id: 10 }), api: {
    sendChatAction: () => { actions.push("typing"); return Promise.resolve(true); },
    deleteMessage: (_chat: number, id: number) => { deleted.push(id); return Promise.resolve(true); },
    editMessageText: () => Promise.resolve(true),
  } };
  const indicator = new ProcessingIndicator(context as never, 45); await indicator.start(); await indicator.finish();
  expect(actions).toContain("typing"); expect(deleted).toEqual([10]);
});
it("edits processing message when queued", async () => {
  const edits: Array<{ text: string; options: unknown }> = []; const context = { chat: { id: -1 }, reply: () => Promise.resolve({ message_id: 11 }), api: {
    sendChatAction: () => Promise.resolve(true), deleteMessage: () => Promise.resolve(true),
    editMessageText: (_chat: number, _id: number, text: string, options: unknown) => {
      edits.push({ text, options }); return Promise.resolve(true);
    },
  } };
  const indicator = new ProcessingIndicator(context as never, 45); await indicator.start(); await indicator.queued("77", "66");
  expect(edits[0]?.text).toBe("Сообщение добавлено в очередь.");
  expect(JSON.stringify(edits[0]?.options)).toContain("queue:stop");
  expect(JSON.stringify(edits[0]?.options)).toContain("queue:delete:77");
});

it("updates elapsed liveness and stops every timer on completion", async () => {
  jest.useFakeTimers();
  jest.setSystemTime(0);
  try {
    const edits: string[] = [];
    const replies: Array<{ text: string; options: unknown }> = [];
    const context = { chat: { id: -1 }, reply: (text: string, options: unknown) => {
      replies.push({ text, options }); return Promise.resolve({ message_id: 12 });
    }, api: {
      sendChatAction: () => Promise.resolve(true),
      deleteMessage: () => Promise.resolve(true),
      editMessageText: (_chat: number, _id: number, text: string) => {
        edits.push(text); return Promise.resolve(true);
      },
    } };
    const indicator = new ProcessingIndicator(context as never, 45, 5_000);
    await indicator.start();
    await jest.advanceTimersByTimeAsync(2_000);
    indicator.progress({ type: "tool_execution_start", toolName: "bash" });
    await jest.advanceTimersByTimeAsync(3_000);
    expect(replies[0]?.text).toContain("Бот на связи");
    expect(JSON.stringify(replies[0]?.options)).toContain("queue:stop");
    expect(JSON.stringify(replies[0]?.options)).toContain("status:stage");
    expect(JSON.stringify(replies[0]?.options)).toContain("status:refresh:");
    expect(replies[0]?.text).toContain("Сейчас: Ожидаю первый ответ агента");
    expect(edits.at(-1)).toContain("Прошло: 5 с");
    expect(edits.at(-1)).toContain("Последнее событие агента: 3 с назад");
    expect(edits.at(-1)).toContain("Сейчас: Выполняю: bash");
    await indicator.finish();
    const count = edits.length;
    await jest.advanceTimersByTimeAsync(10_000);
    expect(edits).toHaveLength(count);
  } finally {
    jest.useRealTimers();
  }
});

it("supports API-only scheduled topics without a Telegram update context", async () => {
  const sent: Array<{ chat: string; text: string; options: unknown }> = []; const deleted: number[] = [];
  const api = {
    sendChatAction: () => Promise.resolve(true),
    sendMessage: (chat: string, text: string, options: unknown) => {
      sent.push({ chat, text, options }); return Promise.resolve({ message_id: 20 });
    },
    editMessageText: () => Promise.resolve(true),
    deleteMessage: (_chat: string, id: number) => { deleted.push(id); return Promise.resolve(true); },
  };
  const indicator = new ProcessingIndicator({ directApi: true, api: api as never, chatId: "-1001" }, 77,
    5_000, Date.now, false);
  indicator.turn("scheduled-turn"); await indicator.start();
  expect(sent[0]?.chat).toBe("-1001"); expect(sent[0]?.text).toContain("Обрабатываю сообщение");
  expect(JSON.stringify(sent[0]?.options)).toContain("\"message_thread_id\":77");
  expect(JSON.stringify(sent[0]?.options)).toContain("queue:stop:scheduled-turn");
  expect(JSON.stringify(sent[0]?.options)).not.toContain("status:refresh");
  await indicator.finish(); expect(deleted).toEqual([20]);
});
