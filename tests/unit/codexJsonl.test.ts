import { parseCodexJsonl } from "../../src/codex/jsonl.js";

it("parses thread text and typed attachments", () => {
  const output = [
    JSON.stringify({ type: "thread.started", thread_id: "thread-1" }),
    JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify({
      text: "Готово", attachments: [{ path: "out/photo.png", caption: "Фото", mimeType: "image/png" }],
    }) } }),
    JSON.stringify({ type: "turn.completed" }),
  ].join("\n");
  expect(parseCodexJsonl(output)).toEqual({ threadId: "thread-1", text: "Готово",
    attachments: [{ path: "out/photo.png", caption: "Фото", mimeType: "image/png" }] });
});
it("falls back to plain agent text", () => {
  const output = `${JSON.stringify({ type: "thread.started", thread_id: "thread-2" })}\n${JSON.stringify({
    type: "item.completed", item: { type: "agent_message", text: "Привет" },
  })}`;
  expect(parseCodexJsonl(output)).toEqual({ threadId: "thread-2", text: "Привет", attachments: [] });
});
