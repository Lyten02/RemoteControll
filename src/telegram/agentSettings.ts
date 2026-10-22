import { randomBytes } from "node:crypto";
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

interface ModelChoice { scope: string; expiresAt: number; provider: string; models: OmpAvailableModel[]; }

export class AgentSettings {
  private readonly choices = new Map<number, ModelChoice>();

  constructor(private readonly sessions: SessionRepository, private readonly controller: SessionController) {}

  async overview(chatId: bigint, threadId?: number): Promise<UiCard> {
    const row = this.current(chatId, threadId);
    const state = await this.controller.state(row.id).catch(() => undefined);
    const provider = stateText(state, "provider") ?? row.provider ?? "OMP по умолчанию";
    const model = stateText(state, "model") ?? stateText(state, "modelId") ?? row.model ?? "OMP по умолчанию";
    const thinking = stateText(state, "thinkingLevel") ?? stateText(state, "thinking") ?? row.thinking;
    const role = roles.find((item) => item.id === (row.agentRole ?? "default"))?.label ?? "Своя модель";
    return card("Настройки агента", [
      `Провайдер: ${code(provider)}`, `Модель: ${code(model)}`,
      `Размышление: ${code(thinking)}`, `Режим: <b>${role}</b>`,
      "Модель и размышление применяются сразу. Режим OMP применяется при следующем новом контексте.",
    ], new InlineKeyboard().text("Провайдер и модель", "settings:providers").row()
      .text("Размышление", "settings:thinking").text("Режим агента", "settings:roles").row()
      .text("Назад", "menu:session"));
  }

  async providers(chatId: bigint, threadId?: number): Promise<UiCard> {
    const scope = this.scope(this.current(chatId, threadId));
    const groups = grouped(await this.models(chatId, threadId));
    const now = Date.now();
    for (const [id, choice] of this.choices) {
      if (choice.expiresAt <= now || choice.scope === scope) this.choices.delete(id);
    }
    const keyboard = new InlineKeyboard();
    for (const [provider, models] of groups) {
      let id: number;
      do { id = randomBytes(6).readUIntBE(0, 6); } while (this.choices.has(id));
      this.choices.set(id, { scope, provider, models: models.map((model) => ({ ...model })), expiresAt: now + 15 * 60_000 });
      keyboard.text(provider, `settings:provider:${id}`).row();
    }
    keyboard.text("Назад", "settings:open");
    return card("Провайдер модели", [groups.length ? "Доступны только провайдеры, авторизованные в этой OMP-сессии." : "OMP не вернул доступных моделей."], keyboard);
  }

  async provider(chatId: bigint, threadId: number | undefined, providerIndex: number): Promise<UiCard> {
    const choice = await this.choice(chatId, threadId, providerIndex);
    if (!choice) return this.staleChoice(chatId, threadId);
    const keyboard = new InlineKeyboard();
    choice.models.forEach((m, i) => keyboard.text(m.name ?? m.modelId, `settings:model:${providerIndex}:${i}`).row());
    keyboard.text("К провайдерам", "settings:providers");
    return card(`Модели · ${choice.provider}`, ["Выберите модель для текущей темы."], keyboard);
  }

  async selectModel(chatId: bigint, threadId: number | undefined, providerIndex: number, modelIndex: number): Promise<UiCard> {
    const choice = await this.choice(chatId, threadId, providerIndex);
    let selected = choice?.models[modelIndex];
    if (!selected) {
      if (providerIndex > 100_000) return this.staleChoice(chatId, threadId);
      selected = grouped(await this.models(chatId, threadId))[providerIndex]?.[1][modelIndex];
      if (!selected) return this.staleChoice(chatId, threadId);
    }
    this.choices.delete(providerIndex);
    await this.controller.setModel(this.current(chatId, threadId).id, selected.provider, selected.modelId);
    return this.overview(chatId, threadId);
  }

  thinking(): UiCard {
    const keyboard = new InlineKeyboard();
    thinkingLevels.forEach((level, i) => { keyboard.text(level, `settings:thinking:${level}`); if (i % 2 === 1) keyboard.row(); });
    keyboard.row().text("Назад", "settings:open");
    return card("Уровень размышления", ["Выберите thinking level OMP. Доступность зависит от модели."], keyboard);
  }

  async selectThinking(chatId: bigint, threadId: number | undefined, level: string): Promise<UiCard> {
    if (!(thinkingLevels as readonly string[]).includes(level)) throw new Error("Неизвестный уровень размышления");
    await this.controller.setThinking(this.current(chatId, threadId).id, level);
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
    this.sessions.updateAgentRole(this.current(chatId, threadId).id, role as Exclude<AgentRole, "custom">);
    return this.overview(chatId, threadId);
  }

  private scope(row: TopicSessionRecord): string {
    return JSON.stringify([row.chatId, row.threadId, row.id, row.createdAt, row.sessionId]);
  }

  private async choice(chatId: bigint, threadId: number | undefined, id: number): Promise<ModelChoice | undefined> {
    const choice = this.choices.get(id);
    if (!choice || choice.expiresAt <= Date.now()) { this.choices.delete(id); return undefined; }
    if (choice.scope !== this.scope(this.current(chatId, threadId))) return undefined;
    const models = grouped(await this.models(chatId, threadId)).find(([p]) => p === choice.provider)?.[1];
    if (!models || models.length !== choice.models.length ||
        models.some((m, i) => m.modelId !== choice.models[i]?.modelId)) {
      this.choices.delete(id);
      return undefined;
    }
    return choice;
  }

  private async staleChoice(chatId: bigint, threadId?: number): Promise<UiCard> {
    const result = await this.providers(chatId, threadId);
    return { ...result, text: `Выбор модели устарел. Выберите провайдера и модель заново.\n\n${result.text}` };
  }

  private current(chatId: bigint, threadId?: number): TopicSessionRecord {
    if (!threadId) throw new Error("Настройки доступны только внутри темы");
    const row = this.sessions.byTopic(String(chatId), threadId);
    if (!row) throw new Error("Тема не привязана к OMP-сессии");
    return row;
  }
  private async models(chatId: bigint, threadId?: number): Promise<OmpAvailableModel[]> {
    return this.controller.availableModels(this.current(chatId, threadId).id);
  }
}
