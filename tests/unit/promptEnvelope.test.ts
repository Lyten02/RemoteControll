import { buildPromptEnvelope } from "../../src/application/promptEnvelope.js";

it("instructs every agent turn to return Telegram-friendly Markdown", () => {
  const prompt = buildPromptEnvelope([{
    chatId: -100123n,
    messageId: 42,
    sender: { id: 7, first_name: "Owner" },
    attachments: [],
    text: "Проверь проект",
  } as never]);

  expect(prompt).toContain("Owner instruction:\nПроверь проект");
  expect(prompt).toContain("Response format: write Telegram-friendly Markdown");
  expect(prompt).toContain("Do not use Markdown tables, raw HTML, nested formatting or lists");
  expect(prompt.match(/Response format:/g)).toHaveLength(1);
});
