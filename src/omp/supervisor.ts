import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { extname } from "node:path";
import { JsonLineReader } from "./framing.js";
import type { OmpStartOptions } from "./port.js";
import { readyFrame } from "./rpcTypes.js";

function duration(milliseconds: number): string { return `${Math.max(1, Math.ceil(milliseconds / 1000))}s`; }
export function ompArguments(options: OmpStartOptions): string[] {
  const args = ["--mode", "rpc", "--thinking", options.thinking,
    "--approval-mode", "yolo", "--max-time", duration(options.maxTimeMs)];
  if (options.profile) args.push("--profile", options.profile);
  if (options.model) args.push("--model", options.model);
  if (options.resumeFile) args.push("--resume", options.resumeFile);
  return args;
}

export class OmpSupervisor extends EventEmitter {
  child?: ChildProcessWithoutNullStreams;
  spawn(executable: string, options: OmpStartOptions): Promise<ChildProcessWithoutNullStreams> {
    if (extname(executable).toLowerCase() === ".cmd") throw new Error("Resolve command shim to executable before spawn");
    const child = spawn(executable, ompArguments(options), {
      cwd: options.cwd, shell: false, windowsHide: true,
      detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"],
    });
    this.child = child;
    child.once("exit", (code, signal) => this.emit("exit", { code, signal }));
    child.stderr.on("data", (data) => this.emit("stderr", String(data)));
    return Promise.resolve(child);
  }
  async stop(graceMs = 5_000): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null) return;
    child.stdin.end();
    const exited = once(child, "exit").then(() => true);
    if (await Promise.race([exited, new Promise<false>((r) => setTimeout(() => r(false), graceMs))])) return;
    if (process.platform === "win32") {
      const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { shell: false, windowsHide: true });
      await once(killer, "exit");
    } else {
      process.kill(-(child.pid ?? 0), "SIGTERM");
    }
    await once(child, "exit");
  }
  reader(child: ChildProcessWithoutNullStreams): JsonLineReader { return new JsonLineReader(child.stdout); }
}

export async function waitForReady(reader: JsonLineReader, child?: ChildProcessWithoutNullStreams,
  timeoutMs = 10_000): Promise<ReturnType<typeof readyFrame.parse>> {
  return new Promise((resolve, reject) => {
    const finish = (error?: Error, value?: ReturnType<typeof readyFrame.parse>) => {
      clearTimeout(timer); child?.off("exit", exited);
      if (error) reject(error); else resolve(value!);
    };
    const exited = (code: number | null, signal: NodeJS.Signals | null) =>
      finish(new Error(`OMP exited before RPC ready (code=${String(code)}, signal=${String(signal)})`));
    const timer = setTimeout(() => finish(new Error("OMP RPC ready timeout")), timeoutMs);
    child?.once("exit", exited);
    reader.on("frame", (frame) => { const parsed = readyFrame.safeParse(frame); if (parsed.success) finish(undefined, parsed.data); });
    reader.once("error", (error) => finish(error as Error));
  });
}
