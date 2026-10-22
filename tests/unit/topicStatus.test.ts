import { EventEmitter } from "node:events";
import { registerTopicStatusForwarder } from "../../src/telegram/topicStatusForwarder.js";
import { ForumTopicIcons } from "../../src/telegram/topicStatus.js";

it("assigns distinct Telegram-supported custom emoji to every topic status", async () => {
  const getForumTopicIconStickers = jest.fn(() => Promise.resolve([
    { custom_emoji_id: "empty", emoji: "💤" },
    { custom_emoji_id: "scheduled", emoji: "⏰" },
    { custom_emoji_id: "running", emoji: "⚙️" },
    { custom_emoji_id: "completed", emoji: "✅" },
    { custom_emoji_id: "failed", emoji: "❌" },
  ]));
  const icons = new ForumTopicIcons({ getForumTopicIconStickers } as never);
  await expect(Promise.all([icons.id("empty"), icons.id("scheduled"), icons.id("running"),
    icons.id("completed"), icons.id("failed")])).resolves.toEqual([
    "empty", "scheduled", "running", "completed", "failed",
  ]);
  expect(getForumTopicIconStickers).toHaveBeenCalledTimes(1);
});

it("uses stable distinct fallbacks when preferred emoji are unavailable", async () => {
  const icons = new ForumTopicIcons({ getForumTopicIconStickers: () => Promise.resolve([
    { custom_emoji_id: "one", emoji: "1" }, { custom_emoji_id: "two", emoji: "2" },
  ]) } as never);
  await expect(icons.id("empty")).resolves.toBe("one");
  await expect(icons.id("scheduled")).resolves.toBe("two");
  await expect(icons.id("running")).resolves.toBeUndefined();
});

it("maps agent turn lifecycle events to running, completed, and failed topic icons", async () => {
  const controller = new EventEmitter(); const status = jest.fn(() => Promise.resolve());
  registerTopicStatusForwarder(controller as never, {
    find: (id: string) => id === "session" ? { id, threadId: 42 } : undefined,
  } as never, { status });
  controller.emit("turnStarted", { sessionId: "session" });
  controller.emit("response", { sessionId: "session" });
  controller.emit("responseError", { sessionId: "session" });
  controller.emit("response", { sessionId: "session", error: new Error("quota") });
  await new Promise((resolve) => setImmediate(resolve));
  expect(status.mock.calls).toEqual([[42, "running"], [42, "completed"], [42, "failed"], [42, "failed"]]);
});
