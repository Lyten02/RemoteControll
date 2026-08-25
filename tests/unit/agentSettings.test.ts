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
