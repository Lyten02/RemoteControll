import { registerCommands } from "../../src/telegram/commandRouter.js";
import { card } from "../../src/telegram/ui.js";

it("routes cards with HTML and gives actionable errors", async () => {
  const handlers = new Map<string, (context: never) => Promise<unknown>>();
  const router = { command: (name: string, handler: (context: never) => Promise<unknown>) => handlers.set(name, handler) };
  const commands = { help: () => card("Help", ["body"]), projectsList: () => card("Projects", ["list"]),
    create: () => Promise.resolve(card("Created", ["ok"])), open: () => Promise.resolve(card("Opened", ["ok"])),
    clone: () => Promise.resolve(card("Cloned", ["ok"])), newChat: () => Promise.resolve(card("Chat", ["ok"])) };
  const lifecycle = { resume: () => Promise.resolve("resumed"), reset: () => Promise.resolve("reset"),
    clear: () => Promise.resolve({ threadId: 4, sessionId: "fresh-session" }),
    stop: () => Promise.resolve(), stopAll: () => Promise.resolve({ deleted: 0, failed: 0 }), archive: () => "archived" };
  const diagnostics = { status: () => Promise.resolve(card("Status", ["ok"])), models: () => Promise.resolve(card("Models", ["ok"])),
    usage: () => Promise.resolve(card("Usage", ["ok"])), stats: () => Promise.resolve(card("Stats", ["ok"])),
    update: () => Promise.resolve(card("Update", ["ok"])), export: () => Promise.resolve("file.html") };
  registerCommands(router, commands as never, lifecycle as never, diagnostics as never, { execute: () => Promise.resolve() } as never);
  const replies: Array<{ text: string; options?: { parse_mode?: string } }> = [];
  const context = { match: "", chat: { id: -1001 }, message: { message_thread_id: 3 },
    api: { sendMessage: (...values: unknown[]) => { replies.push({ text: String(values[1]) }); return Promise.resolve({}); } },
    reply: (text: string, options?: { parse_mode?: string }) => { replies.push({ text, ...(options ? { options } : {}) }); return Promise.resolve({}); } };
  await handlers.get("help")!(context as never); expect(replies[0]?.options?.parse_mode).toBe("HTML");
  await handlers.get("open")!(context as never); expect(replies.at(-1)?.text).toContain("/open E:/Agents/MyProject");
  await handlers.get("newchat")!(context as never); expect(replies.at(-1)?.text).toContain("Projects");
  await handlers.get("clone")!(context as never); expect(replies.at(-1)?.text).toContain("URL и папку");
  await handlers.get("clear")!(context as never);
  expect(replies.at(-1)?.text).toContain("fresh-sessio");
  await handlers.get("stop_all")!(context as never);
  expect(replies.at(-1)?.text).toContain("только в главном чате");
  const mainContext = { ...context, message: {} };
  await handlers.get("stop_all")!(mainContext as never);
  expect(replies.at(-1)?.text).toContain("Удалено OMP-топиков: 0");
});
