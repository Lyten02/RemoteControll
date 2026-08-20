import { EventEmitter } from "node:events";
import { registerResponseForwarder } from "../../src/telegram/responseForwarder.js";

it("forwards and splits assistant text into its forum topic", async () => {
  const controller = new EventEmitter(); const sent: Array<{ chat: string; text: string; thread?: number }> = [];
  const sessions = { find: () => ({ chatId: "-1001", threadId: 45 }) };
  const api = { sendMessage: (chat: string, text: string, options: { message_thread_id?: number }) => {
    sent.push({ chat, text, ...(options.message_thread_id === undefined ? {} : { thread: options.message_thread_id }) }); return Promise.resolve({}); } };
  registerResponseForwarder(controller as never, sessions as never, api as never);
  controller.emit("response", { sessionId: "s", text: "a".repeat(5000) });
  await new Promise((resolve) => setImmediate(resolve));
  expect(sent).toHaveLength(2); expect(sent.every((item) => item.thread === 45)).toBe(true);
  expect(sent.map((item) => item.text).join("")).toBe("a".repeat(5000));
});
it("reports an empty completion", async () => {
  const controller = new EventEmitter(); const sent: string[] = [];
  registerResponseForwarder(controller as never, { find: () => ({ chatId: "-1", threadId: 2 }) } as never,
    { sendMessage: (_chat: string, text: string) => { sent.push(text); return Promise.resolve({}); } } as never);
  controller.emit("response", { sessionId: "s" }); await new Promise((resolve) => setImmediate(resolve));
  expect(sent[0]).toContain("без текстового ответа");
});
