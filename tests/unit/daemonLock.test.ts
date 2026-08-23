import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DaemonAlreadyRunningError, DaemonLock } from "../../src/application/daemonLock.js";

let directory: string;

beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "remoat-lock-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

it("rejects a second daemon while the owner is alive", async () => {
  const first = await DaemonLock.acquire(directory);
  try {
    await expect(DaemonLock.acquire(directory)).rejects.toMatchObject({
      name: "DaemonAlreadyRunningError",
      pid: process.pid,
    } satisfies Partial<DaemonAlreadyRunningError>);
  } finally {
    await first.release();
  }
});

it("can be acquired again after release", async () => {
  const first = await DaemonLock.acquire(directory);
  await first.release();
  const second = await DaemonLock.acquire(directory);
  await second.release();
});

it("replaces a stale lock", async () => {
  await writeFile(join(directory, "daemon.lock"), JSON.stringify({
    pid: 2_147_483_647,
    startedAt: "stale",
    executable: "stale",
  }));
  const lock = await DaemonLock.acquire(directory);
  await lock.release();
});
