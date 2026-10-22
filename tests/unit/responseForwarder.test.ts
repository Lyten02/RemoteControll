import { EventEmitter } from "node:events";
import { registerResponseForwarder } from "../../src/telegram/responseForwarder.js";

it("formats and splits assistant text into its forum topic", async () => {
  const controller = new EventEmitter();
  const sent: Array<{ text: string; thread?: number; entities?: Array<{ type: string }> }> = [];
  const sessions = { find: () => ({ chatId: "-1001", threadId: 45 }) };
  const api = { sendMessage: (_chat: string, text: string, options: {
    message_thread_id?: number; entities?: Array<{ type: string }>;
  }) => {
    sent.push({ text, ...(options.message_thread_id === undefined ? {} : { thread: options.message_thread_id }),
      ...(options.entities ? { entities: options.entities } : {}) });
    return Promise.resolve({});
  } };
  registerResponseForwarder(controller as never, sessions as never, api as never);
  controller.emit("response", { sessionId: "s", text: `**Готово:** ${"a".repeat(5000)}` });
  await new Promise((resolve) => setImmediate(resolve));
  expect(sent).toHaveLength(2); expect(sent.every((item) => item.thread === 45)).toBe(true);
  expect(sent.map((item) => item.text).join("")).toBe(`Готово: ${"a".repeat(5000)}`);
  expect(sent[0]?.entities?.[0]?.type).toBe("bold");
});
it("appends useful turn statistics once at the end of a chunked answer", async () => {
  const controller = new EventEmitter(); const sent: string[] = [];
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: 2 }) } as never,
    { sendMessage: (_chat: string, text: string) => { sent.push(text); return Promise.resolve({}); } } as never);
  controller.emit("response", {
    sessionId: "s", text: "a".repeat(5_000),
    statistics: {
      elapsedMs: 62_300,
      contextUsage: { tokens: 50_000, contextWindow: 200_000, percent: 25 },
      tokens: { input: 250, output: 70, reasoning: 20, cacheRead: 50, cacheWrite: 10, total: 400 },
      toolCalls: 3, premiumRequests: 1, cost: 0.025, tokensPerSecond: 42.5,
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  const combined = sent.join("");
  expect(sent.length).toBeGreaterThan(1);
  expect(combined.match(/Статистика/g)).toHaveLength(1);
  expect(sent.at(-1)).toContain("Статистика");
  expect(combined).toMatch(/Контекст: осталось 150.000 из 200.000 токенов \(75%\)/);
  expect(combined).toContain("Время: 1 мин 2 с");
  expect(combined).toMatch(/Задача: 400 токенов \(вход 250, выход 70, рассуждение 20\); инструментов: 3/);
  expect(combined).toContain("скорость: 42,5 ток/с; стоимость: $0.0250; premium-запросов: 1");
});

it("shows elapsed time without inventing unavailable token or context metrics", async () => {
  const controller = new EventEmitter(); const sent: string[] = [];
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: 2 }) } as never,
    { sendMessage: (_chat: string, text: string) => { sent.push(text); return Promise.resolve({}); } } as never);
  controller.emit("response", { sessionId: "s", text: "done", statistics: { elapsedMs: 500 } });
  await new Promise((resolve) => setImmediate(resolve));
  expect(sent.join("")).toContain("Время: 0,5 с");
  expect(sent.join("")).not.toContain("Контекст:");
  expect(sent.join("")).not.toContain("Задача:");
});

it("reports an empty completion", async () => {
  const controller = new EventEmitter(); const sent: string[] = [];
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: 2 }) } as never,
    { sendMessage: (_chat: string, text: string) => { sent.push(text); return Promise.resolve({}); } } as never);
  controller.emit("response", { sessionId: "s" }); await new Promise((resolve) => setImmediate(resolve));
  expect(sent[0]).toContain("без текстового ответа");
});

it("forwards a terminal OMP error instead of the empty-response fallback", async () => {
  const controller = new EventEmitter(); const sent: string[] = [];
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: 2 }) } as never,
    { sendMessage: (_chat: string, text: string) => { sent.push(text); return Promise.resolve({}); } } as never);
  controller.emit("response", { sessionId: "s", error: {
    message: "Cloud Code Assist API error (429): quota exhausted", status: 429, id: 659456,
  } });
  await new Promise((resolve) => setImmediate(resolve));
  expect(sent.join("")).toContain("Cloud Code Assist API error (429): quota exhausted");
  expect(sent.join("")).toContain("Статус: 429");
  expect(sent.join("")).not.toContain("без текстового ответа");
});

it("forwards thrown errors with their stack from responseError events", async () => {
  const controller = new EventEmitter(); const sent: string[] = [];
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: 2 }) } as never,
    { sendMessage: (_chat: string, text: string) => { sent.push(text); return Promise.resolve({}); } } as never);
  const error = new Error("RPC transport failed");
  error.stack = "Error: RPC transport failed\n    at RpcClient.prompt (rpcClient.ts:42:7)";
  controller.emit("responseError", { sessionId: "s", error });
  await new Promise((resolve) => setImmediate(resolve));
  expect(sent.join("")).toContain(error.stack);
});

it("splits a long OMP stack without dropping content", async () => {
  const controller = new EventEmitter();
  const sent: Array<{ text: string; thread?: number }> = [];
  const stack = `ProviderError: failed\n${"    at request (provider.ts:10:20)\n".repeat(180)}`;
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: 22 }) } as never,
    { sendMessage: (_chat: string, text: string, options: { message_thread_id?: number }) => {
      sent.push({ text, ...(options.message_thread_id === undefined ? {} : { thread: options.message_thread_id }) });
      return Promise.resolve({});
    } } as never);
  controller.emit("response", { sessionId: "s", error: { message: "Provider failed", stack } });
  await new Promise((resolve) => setImmediate(resolve));
  expect(sent.length).toBeGreaterThan(1);
  expect(sent.every((item) => item.thread === 22 && item.text.length <= 4096)).toBe(true);
  expect(sent.map((item) => item.text).join("")).toContain(stack.trim());
});
it("contains exhausted Telegram send failures instead of rejecting globally", async () => {
  const controller = new EventEmitter(); const onError = jest.fn();
  const failure = new Error("Too Many Requests");
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: 2 }) } as never,
    { sendMessage: () => Promise.reject(failure) } as never, onError);
  controller.emit("response", { sessionId: "s", text: "answer" });
  await new Promise((resolve) => setImmediate(resolve));
  expect(onError).toHaveBeenCalledWith(failure);
});
it("omits message_thread_id for a General response", async () => {
  const controller = new EventEmitter(); const options: unknown[] = [];
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: null }) } as never,
    { sendMessage: (_chat: string, _text: string, value: unknown) => {
      options.push(value); return Promise.resolve({});
    } } as never);
  controller.emit("response", { sessionId: "general", text: "answer" });
  await new Promise((resolve) => setImmediate(resolve));
  expect(options).toEqual([{}]);
});
it("reports host-tool attachment delivery failures to the bound chat", async () => {
  const controller = new EventEmitter(); const sent: string[] = [];
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: null }) } as never,
    { sendMessage: (_chat: string, text: string) => { sent.push(text); return Promise.resolve({}); } } as never);
  controller.emit("attachmentDeliveryError", { sessionId: "s", error: new Error("attachment failed") });
  await new Promise((resolve) => setImmediate(resolve));
  expect(sent.join("")).toContain("attachment failed");
});
