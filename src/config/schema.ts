import { z } from "zod";

export const configSchema = z.object({
  telegramBotToken: z.string().min(1),
  ownerUserId: z.coerce.bigint().positive(),
  telegramChatId: z.coerce.bigint(),
  workspaceRoots: z.array(z.string().min(1)).min(1),
  dataDir: z.string().min(1),
  agentBackend: z.enum(["omp", "codex"]).default("omp"),
  ompExecutable: z.string().min(1).default("omp"),
  codexExecutable: z.string().min(1).default("codex"),
  ompProfile: z.string().min(1).optional(),
  defaultModel: z.string().min(1).optional(),
  defaultThinking: z.string().default("medium"),
  defaultMaxTime: z.number().int().positive().default(3_600_000),
  maxActiveSessions: z.number().int().positive().default(100),
  maxConcurrentUpdates: z.number().int().positive().default(100),
  maxQueuedPromptsPerTopic: z.number().int().positive().default(100),
  rpcInactivityTimeoutMs: z.number().int().positive().default(15 * 60_000),
  maxInboundBytes: z.number().int().positive().default(20 * 1024 * 1024),
  maxOutboundBytes: z.number().int().positive().default(50 * 1024 * 1024),
  attachmentRetentionDays: z.number().int().nonnegative().default(30),
  statusEditIntervalMs: z.number().int().positive().default(5_000),
  albumCollectWindowMs: z.number().int().positive().default(800),
});

export type AppConfig = z.infer<typeof configSchema>;
