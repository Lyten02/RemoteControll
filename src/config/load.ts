import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { z } from "zod";
import { configSchema, type AppConfig } from "./schema.js";
import { assertSecureConfigFile } from "./permissions.js";

export const ENV_CONFIG_NAMES = {
  OWNER_USER_ID: "ownerUserId",
  TELEGRAM_CHAT_ID: "telegramChatId",
  DATA_DIR: "dataDir",
  OMP_EXECUTABLE: "ompExecutable",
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
} as const satisfies Record<string, keyof AppConfig>;

export const CONFIG_TO_ENV_NAME: Partial<Record<keyof AppConfig, string>> = Object.fromEntries(
  (Object.entries(ENV_CONFIG_NAMES) as Array<[string, keyof AppConfig]>).map(([env, key]) => [key, env]),
);

const NUMERIC_CONFIG_KEYS: Partial<Record<keyof AppConfig, true>> = {
  defaultMaxTime: true,
  maxActiveSessions: true,
  maxConcurrentUpdates: true,
  maxQueuedPromptsPerTopic: true,
  rpcInactivityTimeoutMs: true,
  maxInboundBytes: true,
  maxOutboundBytes: true,
  attachmentRetentionDays: true,
  statusEditIntervalMs: true,
  albumCollectWindowMs: true,
};
function parseNumericEnv(envName: string, raw: string): number {
  const trimmed = raw.trim();
  if (!/^-?\d+$/.test(trimmed)) {
    throw new Error(`Environment variable ${envName} must be an integer, received ${JSON.stringify(raw)}`);
  }
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) {
    throw new Error(`Environment variable ${envName} must be a safe integer, received ${JSON.stringify(raw)}`);
  }
  return value;
}

function environment(): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [name, key] of Object.entries(ENV_CONFIG_NAMES) as Array<[string, keyof AppConfig]>) {
    const value = process.env[name];
    if (value === undefined) continue;
    result[key] = NUMERIC_CONFIG_KEYS[key] ? parseNumericEnv(name, value) : value;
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
  try {
    return configSchema.parse({
      ...file, dataDir, ...environment(), telegramBotToken: process.env.TELEGRAM_BOT_TOKEN,
    });
  } catch (error) {
    if (error instanceof z.ZodError) {
      const enriched = error.issues.map((issue) => {
        const firstKey = issue.path[0];
        if (typeof firstKey !== "string") return issue.message;
        const envName = CONFIG_TO_ENV_NAME[firstKey as keyof AppConfig];
        const prefix = envName ? `Environment variable ${envName} (${firstKey})` : `Configuration key ${firstKey}`;
        return `${prefix}: ${issue.message}`;
      });
      throw new Error(`Configuration validation failed:\n${enriched.join("\n")}`, { cause: error });
    }
    throw error;
  }
}
