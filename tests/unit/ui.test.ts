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
it("formats usage with reset date, countdown, window, and safe plan details", () => {
  const now = Date.UTC(2026, 7, 22, 12);
  const raw = JSON.stringify({ generatedAt: now - 60_000, reports: [{ provider: "openai-codex", limits: [{
    label: "7 days", window: { durationMs: 604_800_000, resetsAt: now + 2 * 86_400_000 + 3 * 3_600_000 },
    amount: { used: 12, remaining: 88, usedFraction: 0.12 }, status: "ok",
  }], metadata: { planType: "pro", email: "secret@example.com", accountId: "secret" } }] });
  const item = formatUsage(raw, now);
  expect(item.text).toContain("openai-codex · тариф pro");
  expect(item.text).toContain("12% использовано · 88% осталось");
  expect(item.text).toContain("Период: 7 дн.");
  expect(item.text).toContain("Сброс:");
  expect(item.text).toContain("(через 2 дн. 3 ч.)");
  expect(item.text).toContain("Данные обновлены:");
  expect(item.text).not.toContain("secret");
});
it("keeps stats under Telegram message size", () => {
  const item = formatStats(JSON.stringify({ sessions: 5, tokens: 10, huge: "x".repeat(10_000) }));
  expect(item.text.length).toBeLessThan(4096);
});
it("renders empty projects with an actionable keyboard", () => {
  const item = projectsCard([]); expect(item.text).toContain("/open"); expect(item.keyboard).toBeDefined();
});
it("uses General-specific callbacks in the project selector", () => {
  const project = { id: "project-id", displayName: "Project", canonicalPath: "C:/Project",
    origin: "existing" as const, createdAt: 1, updatedAt: 1, archivedAt: null };
  const normal = JSON.stringify(projectsCard([project]).keyboard);
  const general = JSON.stringify(projectsCard([project], { selectGeneral: true }).keyboard);
  expect(normal).toContain("project:project-id");
  expect(general).toContain("general:project:project-id");
});
