import { AgentSettings } from "../../src/telegram/agentSettings.js";

function harness() {
  const row = { id: "-100:45", chatId: "-100", threadId: 45, provider: "openai", model: "gpt-old",
    thinking: "medium", agentRole: "custom" as const };
  const sessions = { byTopic: jest.fn(() => row), updateAgentRole: jest.fn() };
  const controller = {
    state: jest.fn(() => Promise.resolve({ provider: "openai", model: "gpt-live", thinkingLevel: "high" })),
    availableModels: jest.fn(() => Promise.resolve([
      { provider: "anthropic", modelId: "claude-sonnet", name: "Claude Sonnet" },
      { provider: "openai", modelId: "gpt-5.6", name: "GPT 5.6" },
    ])),
    setModel: jest.fn(() => Promise.resolve({ sessionId: "s", sessionFile: "f" })),
    setThinking: jest.fn(() => Promise.resolve({ sessionId: "s", sessionFile: "f" })),
  };
  return { settings: new AgentSettings(sessions as never, controller as never), sessions, controller };
}

it("renders live settings and authenticated providers", async () => {
  const { settings, controller } = harness();
  const overview = await settings.overview(-100n, 45);
  expect(overview.text).toContain("gpt-live");
  expect(overview.text).toContain("high");
  const providers = await settings.providers(-100n, 45);
  expect(JSON.stringify(providers.keyboard)).toContain("anthropic");
  expect(JSON.stringify(providers.keyboard)).toContain("openai");
  expect(controller.availableModels).toHaveBeenCalledWith("-100:45");
});

it("applies model and thinking to the active OMP session", async () => {
  const { settings, controller } = harness();
  await settings.selectModel(-100n, 45, 1, 0);
  expect(controller.setModel).toHaveBeenCalledWith("-100:45", "openai", "gpt-5.6");
  await settings.selectThinking(-100n, 45, "xhigh");
  expect(controller.setThinking).toHaveBeenCalledWith("-100:45", "xhigh");
});

it("persists an OMP role for the next clean context", async () => {
  const { settings, sessions } = harness();
  const result = await settings.selectRole(-100n, 45, "slow");
  expect(sessions.updateAgentRole).toHaveBeenCalledWith("-100:45", "slow");
  expect(result.text).toContain("Настройки агента");
});

it("rejects stale model callback when catalog changes after render", async () => {
  const { settings, controller } = harness();
  const providersCard = await settings.providers(-100n, 45);
  const match = JSON.stringify(providersCard.keyboard).match(/settings:provider:(\d+)/);
  expect(match).not.toBeNull();
  const providerId = Number(match![1]);

  await settings.provider(-100n, 45, providerId);

  controller.availableModels.mockResolvedValue([
    { provider: "anthropic", modelId: "claude-haiku", name: "Claude Haiku" },
    { provider: "anthropic", modelId: "claude-sonnet", name: "Claude Sonnet" },
    { provider: "openai", modelId: "gpt-5.6", name: "GPT 5.6" },
  ]);

  const staleResult = await settings.selectModel(-100n, 45, providerId, 0);
  expect(staleResult.text).toContain("Выбор модели устарел");
  expect(controller.setModel).not.toHaveBeenCalled();
});

it("rejects model callback after TTL expires", async () => {
  const { settings, controller } = harness();
  const providersCard = await settings.providers(-100n, 45);
  const providerId = Number(JSON.stringify(providersCard.keyboard).match(/settings:provider:(\d+)/)![1]);
  await settings.provider(-100n, 45, providerId);

  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 16 * 60_000;
    const expiredResult = await settings.selectModel(-100n, 45, providerId, 0);
    expect(expiredResult.text).toContain("Выбор модели устарел");
    expect(controller.setModel).not.toHaveBeenCalled();
  } finally {
    Date.now = realNow;
  }
});

it("applies exact model when catalog remains unchanged", async () => {
  const { settings, controller } = harness();
  const providersCard = await settings.providers(-100n, 45);
  const matches = [...JSON.stringify(providersCard.keyboard).matchAll(/settings:provider:(\d+)/g)];
  const openaiProviderId = Number(matches[1]![1]);
  await settings.provider(-100n, 45, openaiProviderId);

  const result = await settings.selectModel(-100n, 45, openaiProviderId, 0);
  expect(controller.setModel).toHaveBeenCalledWith("-100:45", "openai", "gpt-5.6");
  expect(result.text).toContain("Настройки агента");
});
