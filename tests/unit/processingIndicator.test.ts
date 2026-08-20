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
  const edits: string[] = []; const context = { chat: { id: -1 }, reply: () => Promise.resolve({ message_id: 11 }), api: {
    sendChatAction: () => Promise.resolve(true), deleteMessage: () => Promise.resolve(true),
    editMessageText: (_chat: number, _id: number, text: string) => { edits.push(text); return Promise.resolve(true); },
  } };
  const indicator = new ProcessingIndicator(context as never, 45); await indicator.start(); await indicator.queued();
  expect(edits).toEqual(["Сообщение добавлено в очередь."]);
});
