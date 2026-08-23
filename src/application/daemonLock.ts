import { mkdir, open, readFile, unlink } from "node:fs/promises";
import { join } from "node:path";
import { inspectProcess, type ProcessIdentity } from "./processControl.js";

export class DaemonAlreadyRunningError extends Error {
  constructor(readonly pid: number) {
    super(`Telegram control is already running (PID ${pid})`);
    this.name = "DaemonAlreadyRunningError";
  }
}

function equal(left: ProcessIdentity | undefined, right: ProcessIdentity): boolean {
  return left?.pid === right.pid && left.startedAt === right.startedAt && left.executable === right.executable;
}

async function readOwner(path: string): Promise<ProcessIdentity | undefined> {
  try {
    const value = JSON.parse(await readFile(path, "utf8")) as Partial<ProcessIdentity>;
    if (typeof value.pid !== "number" || typeof value.startedAt !== "string" || typeof value.executable !== "string") return undefined;
    return value as ProcessIdentity;
  } catch {
    return undefined;
  }
}

const pause = (milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

export class DaemonLock {
  private released = false;

  private constructor(private readonly path: string, private readonly owner: ProcessIdentity) {}

  static async acquire(dataDir: string): Promise<DaemonLock> {
    await mkdir(dataDir, { recursive: true });
    const path = join(dataDir, "daemon.lock");
    const owner = await inspectProcess(process.pid);
    if (!owner) throw new Error("Unable to inspect the daemon process");

    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        const file = await open(path, "wx");
        try { await file.writeFile(JSON.stringify(owner), "utf8"); } finally { await file.close(); }
        return new DaemonLock(path, owner);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        const existing = await readOwner(path);
        if (!existing && attempt < 2) { await pause(50); continue; }
        if (existing && equal(await inspectProcess(existing.pid), existing)) throw new DaemonAlreadyRunningError(existing.pid);
        await unlink(path).catch((unlinkError: NodeJS.ErrnoException) => {
          if (unlinkError.code !== "ENOENT") throw unlinkError;
        });
      }
    }
    throw new Error("Unable to acquire daemon instance lock");
  }

  async release(): Promise<void> {
    if (this.released) return;
    const existing = await readOwner(this.path);
    if (existing && equal(existing, this.owner)) await unlink(this.path).catch(() => undefined);
    this.released = true;
  }
}
