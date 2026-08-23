import { formatTelegramMarkdown, telegramMarkdownChunks } from "../../src/telegram/telegramMarkdown.js";

it("converts agent Markdown into Telegram text entities", () => {
  const formatted = formatTelegramMarkdown([
    "План проверки:",
    "",
    "- **Уже выполнено:** загружен `контекст`.",
    "- *Проверю* исходники и ~~старые~~ настройки.",
  ].join("\n"));

  expect(formatted.text).toBe([
    "План проверки:",
    "",
    "• Уже выполнено: загружен контекст.",
    "• Проверю исходники и старые настройки.",
  ].join("\n"));
  expect(formatted.entities.map(({ type }) => type)).toEqual(["bold", "code", "italic", "strikethrough"]);
  for (const entity of formatted.entities) {
    expect(entity.offset).toBeGreaterThanOrEqual(0);
    expect(entity.offset + entity.length).toBeLessThanOrEqual(formatted.text.length);
  }
});

it("formats fenced code, headings, quotes, and safe links without parsing raw HTML", () => {
  const formatted = formatTelegramMarkdown([
    "# Статус",
    "> Готово",
    "[документация](https://core.telegram.org/bots/api)",
    "<b>не HTML</b>",
    "```ts",
    "const value = **literal**;",
    "```",
  ].join("\n"));

  expect(formatted.text).toContain("Статус\nГотово\nдокументация\n<b>не HTML</b>");
  expect(formatted.text).toContain("const value = **literal**;");
  expect(formatted.entities.map(({ type }) => type)).toEqual(["bold", "blockquote", "text_link", "pre"]);
  expect(formatted.entities.find(({ type }) => type === "pre")).toMatchObject({ language: "ts" });
});

it("creates valid UTF-16 chunks and clips entities at their boundaries", () => {
  const source = `**${"🙂 & text ".repeat(30)}**`;
  const expected = formatTelegramMarkdown(source);
  const chunks = telegramMarkdownChunks(source, 80);

  expect(chunks.map(({ text }) => text).join("")).toBe(expected.text);
  expect(chunks.length).toBeGreaterThan(1);
  for (const chunk of chunks) {
    expect(chunk.text.length).toBeLessThanOrEqual(80);
    const last = chunk.text.charCodeAt(chunk.text.length - 1);
    expect(last >= 0xD800 && last <= 0xDBFF).toBe(false);
    for (const entity of chunk.entities) {
      expect(entity.offset + entity.length).toBeLessThanOrEqual(chunk.text.length);
    }
  }
  expect(chunks.every(({ entities }) => entities.some(({ type }) => type === "bold"))).toBe(true);
});

it("keeps unsafe links as readable literal text", () => {
  expect(formatTelegramMarkdown("[open](javascript:alert(1))")).toEqual({
    text: "[open](javascript:alert(1))",
    entities: [],
  });
});
