import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { recoverPendingSessions } from "../../src/application/sessionRecovery.js";
import type { AppConfig } from "../../src/config/schema.js";
import type { TopicSessionRecord } from "../../src/persistence/sessions.js";

const baseRecord: TopicSessionRecord = {
  id: "chat:1",
  chatId: "100",
  threadId: 1,
  channelKind: "topic",
  projectId: "p1",
  sessionId: null,
  sessionFile: null,
  title: "Test Topic",
  state: "starting",
  model: null,
  thinking: "medium",
  agentRole: "default",
  maxTime: 10_000,
  childPid: null,
  createdAt: 1,
  processStartedAt: null,
  processSessionIdentity: null,
  processExecutable: null,
  daemonInstanceId: null,
  lastActivity: 1,
  lastError: null,
};

it("marks session failed and notifies chat if project canonical path is outside workspace roots", async () => {
  const base = await mkdtemp(join(tmpdir(), "omp-rec-"));
  const root = join(base, "root");
  const outside = join(base, "outside");
  await mkdir(root);
  await mkdir(outside);

  const config = {
    workspaceRoots: [root],
  } as unknown as AppConfig;

  const projects = {
    find: (id: string) => (id === "p1" ? { id: "p1", canonicalPath: outside } : undefined),
  };

  const states: unknown[][] = [];
  const sessions = {
    pendingStarts: () => [baseRecord],
    updateState: (...args: unknown[]) => states.push(args),
  };

  const controller = {
    start: jest.fn(),
  };

  const sentMessages: unknown[][] = [];
  const api = {
    sendMessage: jest.fn((chatId, text, extra) => {
      sentMessages.push([chatId, text, extra]);
      return Promise.resolve();
    }),
  };

  await recoverPendingSessions(config, projects as never, sessions as never, controller as never, api as never);

  expect(controller.start).not.toHaveBeenCalled();
  expect(states).toEqual([["chat:1", "failed", null, expect.stringContaining("outside")]]);
  expect(sentMessages.length).toBe(1);
  expect(sentMessages[0]?.[1]).toContain("Не удалось запустить OMP");
});

it("starts controller when project canonical path is within workspace roots", async () => {
  const base = await mkdtemp(join(tmpdir(), "omp-rec-ok-"));
  const root = join(base, "root");
  const projectDir = join(root, "project");
  await mkdir(root);
  await mkdir(projectDir);

  const config = {
    workspaceRoots: [root],
  } as unknown as AppConfig;

  const projects = {
    find: (id: string) => (id === "p1" ? { id: "p1", canonicalPath: projectDir } : undefined),
  };

  const states: unknown[][] = [];
  const sessions = {
    pendingStarts: () => [baseRecord],
    updateState: (...args: unknown[]) => states.push(args),
  };

  const controller = {
    start: jest.fn().mockResolvedValue({ sessionId: "sess-123456789012" }),
  };

  const sentMessages: unknown[][] = [];
  const api = {
    sendMessage: jest.fn((chatId, text, extra) => {
      sentMessages.push([chatId, text, extra]);
      return Promise.resolve();
    }),
  };

  await recoverPendingSessions(config, projects as never, sessions as never, controller as never, api as never);

  const [startRecord, startOptions] = controller.start.mock.calls[0] as [TopicSessionRecord, { cwd: string }];
  expect(startRecord).toEqual(baseRecord);
  expect(startOptions.cwd).toContain("project");
  expect(sentMessages.length).toBe(1);
  expect(sentMessages[0]?.[1]).toContain("OMP запущен");
});
