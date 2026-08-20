import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { configSchema, type AppConfig } from "./schema.js";
import { assertSecureConfigFile } from "./permissions.js";

const envNames: Record<string, keyof AppConfig> = {
  OWNER_USER_ID: "ownerUserId",
  TELEGRAM_CHAT_ID: "telegramChatId",
  DATA_DIR: "dataDir",
  AGENT_BACKEND: "agentBackend",
  OMP_EXECUTABLE: "ompExecutable",
  CODEX_EXECUTABLE: "codexExecutable",
  OMP_PROFILE: "ompProfile",
  DEFAULT_MODEL: "defaultModel",
  DEFAULT_THINKING: "defaultThinking",
  DEFAULT_MAX_TIME: "defaultMaxTime",
  MAX_ACTIVE_SESSIONS: "maxActiveSessions",
  MAX_CONCURRENT_UPDATES: "maxConcurrentUpdates",
  MAX_QUEUED_PROMPTS_PER_TOPIC: "maxQueuedPromptsPerTopic",
  RPC_INACTIVITY_TIMEOUT_MS: "rpcInactivityTimeoutMs",
  MAX_INBOUND_BYTES: "maxInboundBytes",
  MAX_OUTBOUND_BYTES: "maxOutboundBytes",
  ATTACHMENT_RETENTION_DAYS: "attachmentRetentionDays",
  STATUS_EDIT_INTERVAL_MS: "statusEditIntervalMs",
  ALBUM_COLLECT_WINDOW_MS: "albumCollectWindowMs",
};

function environment(): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, key] of Object.entries(envNames)) {
    const value = process.env[name];
    if (value !== undefined) result[key] = value;
  }
  if (process.env.WORKSPACE_ROOTS) result.workspaceRoots = process.env.WORKSPACE_ROOTS.split(";").filter(Boolean);
  return result;
}

export async function loadConfig(): Promise<AppConfig> {
  const dataDir = resolve(process.env.DATA_DIR ?? ".data");
  const configPath = resolve(dataDir, "config.json");
  await assertSecureConfigFile(configPath);
  const text = await readFile(configPath, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "{}";
    throw error;
  });
  const file = JSON.parse(text) as Record<string, unknown>;
  if ("telegramBotToken" in file) {
    throw new Error("telegramBotToken must be provided through TELEGRAM_BOT_TOKEN, not config.json");
  }
  return configSchema.parse({
    ...file, dataDir, ...environment(), telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
  });
}
