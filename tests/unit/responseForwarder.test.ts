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
it("reports an empty completion", async () => {
  const controller = new EventEmitter(); const sent: string[] = [];
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: 2 }) } as never,
    { sendMessage: (_chat: string, text: string) => { sent.push(text); return Promise.resolve({}); } } as never);
  controller.emit("response", { sessionId: "s" }); await new Promise((resolve) => setImmediate(resolve));
  expect(sent[0]).toContain("без текстового ответа");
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
