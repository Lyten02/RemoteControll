import { HOT_RELOAD_EXIT_CODE } from "./hotReload.js";

interface ClosableDatabase { close(): void }
interface SessionShutdown { shutdown(): Promise<void> }
interface AsyncClose { close(): Promise<void> }
interface SchedulerStop { stop(): Promise<void> }
interface PollingRunner { stop(): Promise<void>; task(): Promise<void> | undefined }
interface DaemonLog {
  info(values: object, message: string): void;
  error(values: object, message: string): void;
}
export interface DaemonRuntime {
  db: ClosableDatabase;
  sessions: SessionShutdown;
  collab: AsyncClose;
  scheduler: SchedulerStop;
  runner: PollingRunner;
  setReload(handler: () => void): void;
  startBackground(): void;
}

export async function runDaemon(runtime: DaemonRuntime, logger: DaemonLog): Promise<void> {
  let shutdownPromise: Promise<void> | undefined;
  const shutdown = (signal: string, fatal?: unknown): Promise<void> => {
    if (shutdownPromise) return shutdownPromise;
    logger.info({ signal, fatal }, "Stopping daemon");
    shutdownPromise = (async () => {
      await runtime.runner.stop().catch(() => undefined);
      await runtime.scheduler.stop().catch(() => undefined);
      await runtime.collab.close().catch(() => undefined);
      let shutdownError: unknown;
      try { await runtime.sessions.shutdown(); }
      catch (error) { shutdownError = error; logger.error({ error }, "Agent shutdown failed"); }
      finally { runtime.db.close(); }
      if (fatal || shutdownError) process.exitCode = 1;
    })();
    return shutdownPromise;
  };
  runtime.setReload(() => { process.exitCode = HOT_RELOAD_EXIT_CODE; void shutdown("hot_reload"); });
  process.once("SIGINT", () => void shutdown("SIGINT"));
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("uncaughtException", (error) => void shutdown("uncaughtException", error));
  process.once("unhandledRejection", (error) => void shutdown("unhandledRejection", error));
  runtime.startBackground();
  await runtime.runner.task();
  await shutdown("runner_complete");
}
