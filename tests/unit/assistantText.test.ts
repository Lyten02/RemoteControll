import { latestAssistantText } from "../../src/omp/assistantText.js";

it("returns the latest assistant text and skips tool calls", () => {
  const payload = { messages: [
    { role: "assistant", content: [{ type: "text", text: "older" }] },
    { role: "assistant", content: [{ type: "toolCall", name: "think" }] },
    { role: "toolResult", content: [{ type: "text", text: "private" }] },
    { role: "assistant", content: [{ type: "text", text: "Привет!" }, { type: "text", text: "Чем помочь?" }] },
  ] };
  expect(latestAssistantText(payload)).toBe("Привет!\nЧем помочь?");
});
it("returns undefined when completion has no text", () => {
  expect(latestAssistantText({ messages: [{ role: "assistant", content: [{ type: "toolCall" }] }] })).toBeUndefined();
});
