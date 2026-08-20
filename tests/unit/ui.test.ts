import { escapeHtml, progressBar } from "../../src/telegram/ui.js";
import { formatModels, formatStats, formatUsage } from "../../src/telegram/diagnosticFormatters.js";
import { projectsCard } from "../../src/telegram/projectCards.js";

it("escapes Telegram HTML and renders progress", () => {
  expect(escapeHtml('<script a="b">&')).toBe("&lt;script a=&quot;b&quot;&gt;&amp;");
  expect(progressBar(0.4)).toBe("■■■■□□□□□□");
});
it("formats models without exposing raw JSON", () => {
  const item = formatModels(JSON.stringify({ models: [{ name: "GPT <Sol>", selector: "openai/sol", contextWindow: 1_000_000, input: ["text", "image"] }] }));
  expect(item.text).toContain("GPT &lt;Sol&gt;"); expect(item.text).toContain("1000K"); expect(item.text).not.toContain('"models"');
});
it("formats usage while omitting account metadata", () => {
  const raw = JSON.stringify({ reports: [{ provider: "p", limits: [{ label: "7 days", amount: { used: 12, remaining: 88, usedFraction: 0.12 } }], metadata: { email: "secret@example.com", accountId: "secret" } }] });
  const item = formatUsage(raw); expect(item.text).toContain("12% использовано"); expect(item.text).not.toContain("secret");
});
it("keeps stats under Telegram message size", () => {
  const item = formatStats(JSON.stringify({ sessions: 5, tokens: 10, huge: "x".repeat(10_000) }));
  expect(item.text.length).toBeLessThan(4096);
});
it("renders empty projects with an actionable keyboard", () => {
  const item = projectsCard([]); expect(item.text).toContain("/open"); expect(item.keyboard).toBeDefined();
});
