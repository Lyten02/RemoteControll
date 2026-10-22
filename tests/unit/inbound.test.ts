import { AlbumAggregator } from "../../src/telegram/albumAggregator.js";
import { normalizeInbound, type InboundEnvelope } from "../../src/telegram/inboundEnvelope.js";
import { registerHandlers } from "../../src/telegram/handlers.js";

it("normalizes quotes, replies, and the largest photo", () => {
  const message = {
    message_id: 9, date: 1, chat: { id: -100, type: "supergroup", title: "test" },
    from: { id: 42, is_bot: false, first_name: "Owner" }, message_thread_id: 3,
    text: "new", quote: { text: "😀 quote", position: 2 },
    reply_to_message: { message_id: 8, date: 1, chat: { id: -100, type: "supergroup", title: "test" }, text: "old" },
    photo: [{ file_id: "small", file_unique_id: "a", width: 10, height: 10, file_size: 10 },
      { file_id: "large", file_unique_id: "b", width: 20, height: 20, file_size: 20 }],
  } as never;
  const result = normalizeInbound(message, 42n);
  expect(result.attachments[0]?.fileId).toBe("large");
  expect(result.quote).toEqual({ text: "😀 quote", position: 2 });
  expect(result.reply?.messageId).toBe(8);
});

it("aggregates albums in message order and caps at ten", () => {
  jest.useFakeTimers(); const dispatched: InboundEnvelope[][] = [];
  const albums = new AlbumAggregator(800, (items) => dispatched.push(items));
  const item = (messageId: number): InboundEnvelope => ({ ownerId: 1n, chatId: -1n, messageId,
    mediaGroupId: "g", sender: { id: 1, first_name: "A" }, attachments: [] });
  albums.accept(item(2)); albums.accept(item(1));
  for (let index = 3; index <= 10; index += 1) albums.accept(item(index));
  expect(albums.accept(item(11))).toBe("overflow");
  jest.advanceTimersByTime(800);
  expect(dispatched[0]?.map((entry) => entry.messageId)).toEqual([1,2,3,4,5,6,7,8,9,10]);
  jest.useRealTimers();
});

it("dispatches one Telegram media album as one agent prompt", async () => {
  jest.useFakeTimers();
  let messageHandler: ((context: never) => Promise<void>) | undefined;
  const bot = {
    use: jest.fn(), command: jest.fn(), callbackQuery: jest.fn(),
    on: jest.fn((_events: unknown, handler: (context: never) => Promise<void>) => { messageHandler = handler; }),
  };
  const accepted: InboundEnvelope[][] = [];
  const accept = jest.fn((_sessionId: string, envelopes: InboundEnvelope[]) => { accepted.push(envelopes); return Promise.resolve("sent"); });
  const commands = {
    current: jest.fn().mockReturnValue({ id: "-100:3", projectId: "project", thinking: "medium", maxTime: 3_600_000, model: null, sessionFile: null }),
    project: jest.fn().mockReturnValue({ canonicalPath: process.cwd() }),
  };
  registerHandlers(bot as never, {
    ownerUserId: 42n, telegramChatId: -100n, workspaceRoots: [process.cwd()],
    statusEditIntervalMs: 5_000,
  } as never, { accept, on: jest.fn(), off: jest.fn() } as never,
  { commands, lifecycle: {}, diagnostics: {}, inboundFiles: { load: (envelope: unknown) => Promise.resolve(envelope) } } as never);
  const api = {
    sendChatAction: jest.fn().mockResolvedValue(undefined),
    deleteMessage: jest.fn().mockResolvedValue(undefined),
    editMessageText: jest.fn().mockResolvedValue(undefined),
  };
  const context = (messageId: number) => ({
    chat: { id: -100 }, api,
    message: {
      message_id: messageId, date: 1, message_thread_id: 3, media_group_id: "album",
      chat: { id: -100, type: "supergroup", title: "test" },
      from: { id: 42, is_bot: false, first_name: "Owner" },
      document: { file_id: `file-${messageId}`, file_unique_id: `unique-${messageId}`, file_name: `${messageId}.txt` },
    },
    reply: jest.fn().mockResolvedValue({ message_id: 100 }),
  });
  expect(messageHandler).toBeDefined();
  await messageHandler!(context(2) as never);
  await messageHandler!(context(1) as never);
  await jest.advanceTimersByTimeAsync(1_000);
  jest.useRealTimers();
  for (let attempt = 0; attempt < 50 && accept.mock.calls.length === 0; attempt += 1)
    await new Promise((resolve) => setTimeout(resolve, 5));
  expect(accept).toHaveBeenCalledTimes(1);
  expect(accepted[0]?.map((item) => item.messageId)).toEqual([1, 2]);
});
