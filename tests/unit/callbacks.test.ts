import { registerCallbacks } from "../../src/telegram/callbackRouter.js";

it("registers project callbacks and renders project cards", async () => {
  const exact = new Map<string, (context: never) => Promise<void>>(); const patterns: Array<[RegExp, (context: never) => Promise<void>]> = [];
  const bot = { callbackQuery: (trigger: string | RegExp, handler: (context: never) => Promise<void>) => {
    if (typeof trigger === "string") exact.set(trigger, handler); else patterns.push([trigger, handler]); } };
  const project = { id: "project-id", displayName: "Demo <App>", canonicalPath: "C:/Demo", origin: "existing", createdAt: 1, updatedAt: 1, archivedAt: null };
  const commands = { projectsList: () => ({ text: "projects" }), project: () => project,
    newChat: () => Promise.resolve({ text: "created" }) };
  registerCallbacks(bot as never, commands as never);
  const edits: string[] = []; let answered = 0;
  const context = { match: ["project:project-id", "project-id"], editMessageText: (text: string) => { edits.push(text); return Promise.resolve(); },
    answerCallbackQuery: () => { answered += 1; return Promise.resolve(); } };
  await patterns[0]![1](context as never);
  expect(edits[0]).toContain("Demo &lt;App&gt;"); expect(answered).toBe(1); expect(exact.has("projects:list")).toBe(true);
});
