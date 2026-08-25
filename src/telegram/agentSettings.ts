import { InlineKeyboard } from "grammy";
import type { SessionController } from "../application/sessionController.js";
import type { AgentRole, OmpAvailableModel } from "../omp/port.js";
import type { SessionRepository, TopicSessionRecord } from "../persistence/sessions.js";
import { card, code, type UiCard } from "./ui.js";

const thinkingLevels = ["off", "minimal", "low", "medium", "high", "xhigh", "max", "auto"] as const;
const roles: Array<{ id: Exclude<AgentRole, "custom">; label: string; description: string }> = [
  { id: "default", label: "Обычный", description: "Основная модель OMP для повседневной разработки." },
  { id: "smol", label: "Быстрый", description: "Роль OMP smol: быстрые и дешёвые задачи." },
  { id: "slow", label: "Глубокий", description: "Роль OMP slow: сложный анализ и трудные изменения." },
  { id: "plan", label: "Планирование", description: "Роль OMP plan: исследование и составление плана." },
];

function stateText(state: unknown, key: string): string | undefined {
  if (!state || typeof state !== "object" || !(key in state)) return undefined;
  const value = (state as Record<string, unknown>)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}
function grouped(models: OmpAvailableModel[]): Array<[string, OmpAvailableModel[]]> {
  const providers = new Map<string, OmpAvailableModel[]>();
  for (const model of models) providers.set(model.provider, [...(providers.get(model.provider) ?? []), model]);
  return [...providers].sort(([left], [right]) => left.localeCompare(right)).map(([provider, items]) =>
    [provider, items.sort((left, right) => left.modelId.localeCompare(right.modelId))]);
}

export class AgentSettings {
  constructor(private readonly sessions: SessionRepository, private readonly controller: SessionController) {}

  async overview(chatId: bigint, threadId?: number): Promise<UiCard> {
    const row = this.current(chatId, threadId);
    let state: unknown;
    try { state = await this.controller.state(row.id); } catch { state = undefined; }
    const provider = stateText(state, "provider") ?? row.provider ?? "OMP по умолчанию";
    const model = stateText(state, "model") ?? stateText(state, "modelId") ?? row.model ?? "OMP по умолчанию";
    const thinking = stateText(state, "thinkingLevel") ?? stateText(state, "thinking") ?? row.thinking;
    const role = roles.find((item) => item.id === (row.agentRole ?? "default"))?.label ?? "Своя модель";
    return card("Настройки агента", [
      `Провайдер: ${code(provider)}`,
      `Модель: ${code(model)}`,
      `Размышление: ${code(thinking)}`,
      `Режим: <b>${role}</b>`,
      "Модель и размышление применяются сразу. Режим OMP применяется при следующем новом контексте.",
    ], new InlineKeyboard().text("Провайдер и модель", "settings:providers").row()
      .text("Размышление", "settings:thinking").text("Режим агента", "settings:roles").row()
      .text("Назад", "menu:session"));
  }

  async providers(chatId: bigint, threadId?: number): Promise<UiCard> {
    const groups = grouped(await this.models(chatId, threadId));
    const keyboard = new InlineKeyboard();
    groups.forEach(([provider], index) => keyboard.text(provider, `settings:provider:${index}`).row());
    keyboard.text("Назад", "settings:open");
    return card("Провайдер модели", [groups.length ? "Доступны только провайдеры, авторизованные в этой OMP-сессии." : "OMP не вернул доступных моделей."], keyboard);
  }

  async provider(chatId: bigint, threadId: number | undefined, providerIndex: number): Promise<UiCard> {
    const groups = grouped(await this.models(chatId, threadId));
    const group = groups[providerIndex];
    if (!group) throw new Error("Список моделей изменился. Откройте выбор заново.");
    const [provider, models] = group; const keyboard = new InlineKeyboard();
    models.forEach((model, index) => keyboard.text(model.name ?? model.modelId,
      `settings:model:${providerIndex}:${index}`).row());
    keyboard.text("К провайдерам", "settings:providers");
    return card(`Модели · ${provider}`, ["Выберите модель для текущей темы."], keyboard);
  }

  async selectModel(chatId: bigint, threadId: number | undefined, providerIndex: number, modelIndex: number): Promise<UiCard> {
    const row = this.current(chatId, threadId); const groups = grouped(await this.models(chatId, threadId));
    const selected = groups[providerIndex]?.[1][modelIndex];
    if (!selected) throw new Error("Список моделей изменился. Откройте выбор заново.");
    await this.controller.setModel(row.id, selected.provider, selected.modelId);
    return this.overview(chatId, threadId);
  }

  thinking(): UiCard {
    const keyboard = new InlineKeyboard();
    thinkingLevels.forEach((level, index) => {
      keyboard.text(level, `settings:thinking:${level}`); if (index % 2 === 1) keyboard.row();
    });
    keyboard.row().text("Назад", "settings:open");
    return card("Уровень размышления", ["Выберите thinking level OMP. Доступность зависит от модели."], keyboard);
  }

  async selectThinking(chatId: bigint, threadId: number | undefined, level: string): Promise<UiCard> {
    if (!(thinkingLevels as readonly string[]).includes(level)) throw new Error("Неизвестный уровень размышления");
    const row = this.current(chatId, threadId); await this.controller.setThinking(row.id, level);
    return this.overview(chatId, threadId);
  }

  roleMenu(): UiCard {
    const keyboard = new InlineKeyboard(); roles.forEach((role) => keyboard.text(role.label, `settings:role:${role.id}`).row());
    keyboard.text("Назад", "settings:open");
    return card("Режим агента", [...roles.map((role) => `<b>${role.label}</b> — ${role.description}`),
      "Режим сохраняется для темы и включается при следующем «Новом контексте»."], keyboard);
  }

  async selectRole(chatId: bigint, threadId: number | undefined, role: string): Promise<UiCard> {
    if (!roles.some((item) => item.id === role)) throw new Error("Неизвестный режим агента");
    const row = this.current(chatId, threadId); this.sessions.updateAgentRole(row.id, role as Exclude<AgentRole, "custom">);
    return this.overview(chatId, threadId);
  }

  private current(chatId: bigint, threadId?: number): TopicSessionRecord {
    if (!threadId) throw new Error("Настройки доступны только внутри темы");
    const row = this.sessions.byTopic(String(chatId), threadId);
    if (!row) throw new Error("Тема не привязана к OMP-сессии");
    return row;
  }
  private async models(chatId: bigint, threadId?: number): Promise<OmpAvailableModel[]> {
    const row = this.current(chatId, threadId); return this.controller.availableModels(row.id);
  }
}
