import { execFile } from "node:child_process";
import { chmod, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { loadConfig } from "../../src/config/load.js";
import { assertSecureConfigFile } from "../../src/config/permissions.js";

const execFileAsync = promisify(execFile);
const originalEnv = { ...process.env };

const numericEnvironmentFields = {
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
} as const;

async function setSecurePermissions(path: string): Promise<void> {
  if (process.platform !== "win32") {
    await chmod(path, 0o600);
    return;
  }
  const { stdout } = await execFileAsync("whoami.exe", ["/user", "/fo", "csv", "/nh"],
    { encoding: "utf8", windowsHide: true });
  const sid = stdout.match(/"(S-[^"]+)"\s*$/)?.[1];
  if (!sid) throw new Error("Unable to determine the current Windows user SID");
  await execFileAsync("icacls.exe", [
    path, "/inheritance:r", "/grant:r", `*${sid}:(F)`,
  ], { windowsHide: true });
}

async function setUnsafePermissions(path: string): Promise<void> {
  if (process.platform !== "win32") {
    await chmod(path, 0o644);
    return;
  }
  await execFileAsync("icacls.exe", [path, "/grant", "*S-1-1-0:(R)"], { windowsHide: true });
}

beforeEach(() => {
  process.env = {
    ...originalEnv,
    TELEGRAM_BOT_TOKEN: "environment-token",
    OWNER_USER_ID: "1",
    TELEGRAM_CHAT_ID: "-1001",
    WORKSPACE_ROOTS: "C:/Projects",
  };
});

afterAll(() => {
  process.env = originalEnv;
});

it("loads the Telegram token only from the environment", async () => {
  process.env.DATA_DIR = await mkdtemp(join(tmpdir(), "omp-config-missing-"));
  await expect(loadConfig()).resolves.toMatchObject({ telegramBotToken: "environment-token" });
});

it("loads integer limits from environment variables as numbers", async () => {
  process.env.DATA_DIR = await mkdtemp(join(tmpdir(), "omp-config-numeric-env-"));
  for (const name of Object.keys(numericEnvironmentFields)) process.env[name] = "7";

  const config = await loadConfig();

  for (const [name, key] of Object.entries(numericEnvironmentFields)) {
    expect(config[key]).toBe(7);
    expect(typeof config[key]).toBe("number");
    expect(process.env[name]).toBe("7");
  }
});

it.each(["1.5", "", "NaN", "9007199254740992"])(
  "rejects invalid integer environment value %p with its variable name",
  async (value) => {
    process.env.DATA_DIR = await mkdtemp(join(tmpdir(), "omp-config-invalid-number-"));
    process.env.MAX_ACTIVE_SESSIONS = value;

    await expect(loadConfig()).rejects.toThrow("MAX_ACTIVE_SESSIONS");
  },
);

it.each([
  ["MAX_ACTIVE_SESSIONS", "0"],
  ["ATTACHMENT_RETENTION_DAYS", "-1"],
])("rejects out-of-range %s with its variable name", async (name, value) => {
  process.env.DATA_DIR = await mkdtemp(join(tmpdir(), "omp-config-invalid-range-"));
  process.env[name] = value;

  await expect(loadConfig()).rejects.toThrow(name);
});

it("rejects startup when the environment token is missing", async () => {
  delete process.env.TELEGRAM_BOT_TOKEN;
  process.env.DATA_DIR = await mkdtemp(join(tmpdir(), "omp-config-no-token-"));
  await expect(loadConfig()).rejects.toThrow("telegramBotToken");
});

it("rejects a Telegram token stored in config.json", async () => {
  const dataDir = await mkdtemp(join(tmpdir(), "omp-config-token-"));
  const configPath = join(dataDir, "config.json");
  await writeFile(configPath, JSON.stringify({ telegramBotToken: "file-token" }));
  await setSecurePermissions(configPath);
  process.env.DATA_DIR = dataDir;
  await expect(loadConfig()).rejects.toThrow("TELEGRAM_BOT_TOKEN");
}, 15_000);

it("accepts a configuration file restricted to the service account", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-config-secure-"));
  const configPath = join(directory, "config.json");
  await writeFile(configPath, "{}");
  await setSecurePermissions(configPath);
  await expect(assertSecureConfigFile(configPath)).resolves.toBeUndefined();
}, 15_000);

it("rejects a configuration file readable by broad principals", async () => {
  const directory = await mkdtemp(join(tmpdir(), "omp-config-unsafe-"));
  const configPath = join(directory, "config.json");
  await writeFile(configPath, "{}");
  await setUnsafePermissions(configPath);
  await expect(assertSecureConfigFile(configPath)).rejects.toThrow("permissions are unsafe");
}, 15_000);
