import { card, code, escapeHtml, progressBar, type UiCard } from "./ui.js";

type JsonMap = Record<string, unknown>;
function object(value: unknown): JsonMap | undefined { return value && typeof value === "object" ? value as JsonMap : undefined; }
function number(value: unknown): number | undefined { return typeof value === "number" ? value : undefined; }
function string(value: unknown, fallback: string): string { return typeof value === "string" ? value : fallback; }
function formatDuration(milliseconds: number): string {
  const totalMinutes = Math.max(0, Math.ceil(milliseconds / 60_000));
  const days = Math.floor(totalMinutes / 1_440); const hours = Math.floor(totalMinutes % 1_440 / 60); const minutes = totalMinutes % 60;
  return [days && `${days} дн.`, hours && `${hours} ч.`, !days && minutes && `${minutes} мин.`].filter(Boolean).join(" ") || "менее минуты";
}
function formatReset(value: unknown, now: number): string | undefined {
  const timestamp = number(value); if (timestamp === undefined || !Number.isFinite(timestamp)) return undefined;
  const date = new Date(timestamp); if (Number.isNaN(date.getTime())) return undefined;
  const exact = new Intl.DateTimeFormat("ru-RU", { day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit" }).format(date);
  return timestamp > now ? `${exact} (через ${formatDuration(timestamp - now)})` : `${exact} (ожидается обновление данных)`;
}
function formatLimit(value: unknown, now: number): string {
  const limit = object(value); const amount = object(limit?.amount); const window = object(limit?.window);
  const used = number(amount?.used) ?? 0; const remaining = number(amount?.remaining) ?? Math.max(0, 100 - used);
  const fraction = number(amount?.usedFraction) ?? used / 100; const details: string[] = [];
  const duration = number(window?.durationMs); if (duration !== undefined) details.push(`Период: ${formatDuration(duration)}`);
  const reset = formatReset(window?.resetsAt, now); if (reset) details.push(`Сброс: ${reset}`);
  const status = string(limit?.status, "ok"); if (status !== "ok") details.push(`Статус: ${escapeHtml(status)}`);
  return `<b>${escapeHtml(string(limit?.label, "Лимит"))}</b>\n${progressBar(fraction)} ${used}% использовано · ${remaining}% осталось${details.length ? `\n${details.join("\n")}` : ""}`;
}
export function formatModels(raw: string): UiCard {
  try {
    const root = object(JSON.parse(raw)); const models = Array.isArray(root?.models) ? root.models : [];
    const lines = models.slice(0, 20).map((item) => { const model = object(item); const inputs = Array.isArray(model?.input) ? model.input.filter((value): value is string => typeof value === "string").join(", ") : "text";
      const context = number(model?.contextWindow); const id = string(model?.id, "");
      return `<b>${escapeHtml(string(model?.name, id || "Model"))}</b>\n${code(string(model?.selector, id))}\nКонтекст: ${context ? Math.round(context / 1000) + "K" : "—"} · Ввод: ${escapeHtml(inputs)}`; });
    return card(`Доступные модели · ${models.length}`, lines.length ? lines : ["OMP не вернул модели."]);
  } catch { return card("Модели", [escapeHtml(raw)]); }
}
export function formatUsage(raw: string, now = Date.now()): UiCard {
  try {
    const root = object(JSON.parse(raw)); const reports = Array.isArray(root?.reports) ? root.reports : []; const lines: string[] = [];
    for (const item of reports) {
      const report = object(item); const limits = Array.isArray(report?.limits) ? report.limits : []; const metadata = object(report?.metadata);
      const provider = string(report?.provider, "OMP"); const plan = typeof metadata?.planType === "string" ? ` · тариф ${metadata.planType}` : "";
      if (limits.length) lines.push(`<b>${escapeHtml(provider + plan)}</b>`);
      for (const entry of limits) lines.push(formatLimit(entry, now));
    }
    const generated = formatReset(root?.generatedAt, now)?.replace(/ \(.*\)$/, "");
    if (generated && lines.length) lines.push(`Данные обновлены: ${generated}`);
    return card("Использование OMP", lines.length ? lines : ["Данные об использовании отсутствуют."]);
  } catch { return card("Использование OMP", ["Не удалось разобрать ответ OMP."]); }
}
export function formatStats(raw: string): UiCard {
  try { const root = object(JSON.parse(raw)); const lines = Object.entries(root ?? {}).filter(([, value]) => ["string", "number", "boolean"].includes(typeof value)).slice(0, 20)
    .map(([key, value]) => `<b>${escapeHtml(key)}</b>: ${escapeHtml(String(value).slice(0, 240))}`); return card("Статистика OMP", lines.length ? lines : ["Подробная статистика доступна только в полном отчёте."]); }
  catch { return card("Статистика OMP", ["Не удалось разобрать ответ OMP."]); }
}

export function formatUpdateCheck(raw: string): UiCard {
  const trimmed = raw.trim();
  if (!trimmed) {
    return card("Обновления OMP", ["Автоматическая проверка не вернула данных.", "Установка обновлений не выполнялась."]);
  }
  if (trimmed.startsWith("{")) {
    try {
      const data = object(JSON.parse(trimmed));
      if (data) {
        const current = string(data.current ?? data.currentVersion ?? data.version, "");
        const latest = string(data.latest ?? data.latestVersion, "");
        const upToDate = data.upToDate === true || (current && latest && current === latest);
        if (upToDate) {
          return card("Обновления OMP", [
            current ? `Текущая версия: <b>${escapeHtml(current)}</b>` : "OMP обновлён.",
            "Установлена актуальная версия OMP.",
          ]);
        }
        if (latest) {
          return card("Обновления OMP", [
            `Доступна новая версия: <b>${escapeHtml(latest)}</b>`,
            current ? `Текущая версия: <b>${escapeHtml(current)}</b>` : "",
          ].filter(Boolean));
        }
      }
    } catch { /* Fall back to text parsing. */ }
  }
  const version = trimmed.match(/current version:\s*([^\r\n]+)/i)?.[1]?.trim();
  const isUpToDate = /already up to date|up to date/i.test(trimmed);
  if (isUpToDate) {
    return card("Обновления OMP", [
      version ? `Текущая версия: <b>${escapeHtml(version)}</b>` : "OMP обновлён.",
      "Установлена актуальная версия OMP.",
    ]);
  }
  const updateAvailable = /update available|new version|available:/i.test(trimmed);
  if (updateAvailable) {
    return card("Обновления OMP", [
      "Доступно обновление OMP:",
      code(trimmed.slice(0, 1000)),
    ]);
  }
  return card("Обновления OMP", [code(trimmed.slice(0, 1000))]);
}

export function formatUpdateError(error: unknown): UiCard {
  const stderr = typeof (error as { stderr?: unknown })?.stderr === "string" ? (error as { stderr: string }).stderr : "";
  const message = error instanceof Error ? error.message : typeof error === "string" ? error : "";
  const text = `${message}\n${stderr}`.toLowerCase();
  if (/unknown option|unknown argument|not recognized|help/i.test(text)) {
    return card("Обновления OMP", [
      "Команда проверки обновлений не поддерживается установленной версией OMP.",
      "Установка обновлений не выполнялась.",
    ]);
  }
  if (/enotfound|etimedout|econnrefused|fetch failed|rate[- ]limit|network/i.test(text)) {
    return card("Обновления OMP", [
      "Проверка обновлений не удалась из-за ошибки сети или лимита запросов.",
      "Повторите попытку позже.",
    ]);
  }
  return card("Обновления OMP", [
    "Автоматическая проверка недоступна.",
    "Установка обновлений не выполнялась.",
  ]);
}
