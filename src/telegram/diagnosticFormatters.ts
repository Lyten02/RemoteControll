import { card, code, escapeHtml, progressBar, type UiCard } from "./ui.js";

type JsonMap = Record<string, unknown>;
function object(value: unknown): JsonMap | undefined { return value && typeof value === "object" ? value as JsonMap : undefined; }
function number(value: unknown): number | undefined { return typeof value === "number" ? value : undefined; }
function string(value: unknown, fallback: string): string { return typeof value === "string" ? value : fallback; }
export function formatModels(raw: string): UiCard {
  try {
    const root = object(JSON.parse(raw)); const models = Array.isArray(root?.models) ? root.models : [];
    const lines = models.slice(0, 20).map((item) => { const model = object(item); const inputs = Array.isArray(model?.input) ? model.input.filter((value): value is string => typeof value === "string").join(", ") : "text";
      const context = number(model?.contextWindow); const id = string(model?.id, "");
      return `<b>${escapeHtml(string(model?.name, id || "Model"))}</b>\n${code(string(model?.selector, id))}\nКонтекст: ${context ? Math.round(context / 1000) + "K" : "—"} · Ввод: ${escapeHtml(inputs)}`; });
    return card(`Доступные модели · ${models.length}`, lines.length ? lines : ["OMP не вернул модели."]);
  } catch { return card("Модели", [escapeHtml(raw)]); }
}
export function formatUsage(raw: string): UiCard {
  try {
    const root = object(JSON.parse(raw)); const reports = Array.isArray(root?.reports) ? root.reports : []; const lines: string[] = [];
    for (const item of reports) { const report = object(item); const limits = Array.isArray(report?.limits) ? report.limits : [];
      for (const entry of limits) { const limit = object(entry); const amount = object(limit?.amount); const used = number(amount?.used) ?? 0;
        const remaining = number(amount?.remaining) ?? 0; const fraction = number(amount?.usedFraction) ?? used / 100;
        lines.push(`<b>${escapeHtml(string(limit?.label, string(report?.provider, "Лимит")))}</b>\n${progressBar(fraction)} ${used}% использовано · ${remaining}% осталось`); }
    }
    return card("Использование OMP", lines.length ? lines : ["Данные об использовании отсутствуют."]);
  } catch { return card("Использование OMP", ["Не удалось разобрать ответ OMP."]); }
}
export function formatStats(raw: string): UiCard {
  try { const root = object(JSON.parse(raw)); const lines = Object.entries(root ?? {}).filter(([, value]) => ["string", "number", "boolean"].includes(typeof value)).slice(0, 20)
    .map(([key, value]) => `<b>${escapeHtml(key)}</b>: ${escapeHtml(String(value).slice(0, 240))}`); return card("Статистика OMP", lines.length ? lines : ["Подробная статистика доступна только в полном отчёте."]); }
  catch { return card("Статистика OMP", ["Не удалось разобрать ответ OMP."]); }
}
