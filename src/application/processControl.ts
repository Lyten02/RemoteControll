import { spawn } from "node:child_process";
import { readFile, readlink } from "node:fs/promises";
import { resolve } from "node:path";

export interface ProcessIdentity { pid: number; startedAt: string; executable: string }
export interface ProcessOwnership extends ProcessIdentity {
  sessionIdentity: string; daemonInstanceId: string;
}

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, { shell: false, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = ""; let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
    child.once("error", reject);
    child.once("exit", (code) => code === 0 ? resolvePromise(stdout) : reject(new Error(`${command} exited ${code}: ${stderr}`)));
  });
}

async function inspectWindows(pid: number): Promise<ProcessIdentity | undefined> {
  const script = `$p=Get-Process -Id ${pid} -ErrorAction SilentlyContinue;` +
    `if($p){[pscustomobject]@{startedAt=$p.StartTime.ToUniversalTime().ToString('O');executable=$p.Path}|ConvertTo-Json -Compress}`;
  const args = ["-NoProfile", "-NonInteractive", "-Command", script];
  const output = await run("pwsh.exe", args).catch(() => run("powershell.exe", args).catch(() => ""));
  if (!output.trim()) return undefined;
  const value = JSON.parse(output) as { startedAt?: unknown; executable?: unknown };
  return typeof value.startedAt === "string" && typeof value.executable === "string"
    ? { pid, startedAt: value.startedAt, executable: resolve(value.executable) } : undefined;
}

async function inspectLinux(pid: number): Promise<ProcessIdentity | undefined> {
  try {
    const stat = await readFile(`/proc/${pid}/stat`, "utf8");
    const close = stat.lastIndexOf(")");
    const fields = stat.slice(close + 2).split(" ");
    const startedAt = fields[19];
    if (!startedAt) return undefined;
    return { pid, startedAt, executable: resolve(await readlink(`/proc/${pid}/exe`)) };
  } catch { return undefined; }
}

async function inspectPosix(pid: number): Promise<ProcessIdentity | undefined> {
  const output = await run("ps", ["-p", String(pid), "-o", "lstart=", "-o", "comm="]).catch(() => "");
  const match = output.trim().match(/^(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d+)\s+(.+)$/);
  return match ? { pid, startedAt: match[1]!, executable: resolve(match[2]!) } : undefined;
}

export async function inspectProcess(pid: number): Promise<ProcessIdentity | undefined> {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  if (process.platform === "win32") return inspectWindows(pid);
  if (process.platform === "linux") return inspectLinux(pid);
  return inspectPosix(pid);
}
function sameIdentity(actual: ProcessIdentity | undefined, expected: ProcessIdentity): boolean {
  if (!actual) return false;
  const executable = process.platform === "win32" ? actual.executable.toLowerCase() : actual.executable;
  const expectedExecutable = process.platform === "win32" ? expected.executable.toLowerCase() : expected.executable;
  return actual.pid === expected.pid && actual.startedAt === expected.startedAt && executable === expectedExecutable;
}

export function sameProcess(actual: ProcessIdentity | undefined, expected: ProcessOwnership): boolean {
  return sameIdentity(actual, expected);
}

async function signalTree(pid: number, force: boolean): Promise<void> {
  if (process.platform === "win32") {
    // Windows has no SIGTERM equivalent for an arbitrary console process tree.
    // Force the tree atomically, before the parent exits and orphans descendants.
    await run("taskkill", ["/PID", String(pid), "/T", "/F"]).catch(() => undefined); return;
  }
  try { process.kill(-pid, force ? "SIGKILL" : "SIGTERM"); }
  catch { try { process.kill(pid, force ? "SIGKILL" : "SIGTERM"); } catch { /* Already exited. */ } }
}

async function waitGone(expected: ProcessIdentity, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isProcessAlive(expected.pid)) return true;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
  }
  return !sameIdentity(await inspectProcess(expected.pid), expected);
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

async function identity(processOrPid: ProcessIdentity | number): Promise<ProcessIdentity | undefined> {
  return typeof processOrPid === "number" ? inspectProcess(processOrPid) : processOrPid;
}

export async function terminateProcessTree(processOrPid: ProcessIdentity | number, graceMs = 5_000): Promise<void> {
  const expected = await identity(processOrPid); if (!expected) return;
  await signalTree(expected.pid, false);
  if (await waitGone(expected, graceMs)) return;
  await signalTree(expected.pid, true);
  if (!await waitGone(expected, Math.min(graceMs, 2_000)))
    throw new Error(`Process tree ${expected.pid} did not exit after forced termination`);
}

export async function forceProcessTree(processOrPid: ProcessIdentity | number): Promise<void> {
  const expected = await identity(processOrPid); if (!expected) return;
  await signalTree(expected.pid, true);
  if (!await waitGone(expected, 2_000))
    throw new Error(`Process tree ${expected.pid} did not exit after forced termination`);
}
