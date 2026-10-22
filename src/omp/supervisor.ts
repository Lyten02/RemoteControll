import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { stat } from "node:fs/promises";
import { extname } from "node:path";
import { JsonLineReader } from "./framing.js";
import type { OmpStartOptions } from "./port.js";
import { readyFrame } from "./rpcTypes.js";
import { forceProcessTree } from "../application/processControl.js";

function duration(milliseconds: number): string { return `${Math.max(1, Math.ceil(milliseconds / 1000))}s`; }
export function ompArguments(options: OmpStartOptions): string[] {
  const args = ["--mode", "rpc", "--thinking", options.thinking,
    "--approval-mode", "yolo", "--max-time", duration(options.maxTimeMs)];
  if (options.profile) args.push("--profile", options.profile);
  if (options.provider) args.push("--provider", options.provider);
  if (options.model) args.push("--model", options.model);
  if (options.agentRole && options.agentRole !== "default" && options.agentRole !== "custom")
    args.push(`--${options.agentRole}`);
  if (options.resumeFile) args.push("--resume", options.resumeFile);
  return args;
}

export type CwdValidator = (cwd: string) => Promise<string> | string;

export class OmpSupervisor extends EventEmitter {
  child?: ChildProcessWithoutNullStreams;
  constructor(private readonly validateCwd?: CwdValidator) { super(); }
  async spawn(executable: string, options: OmpStartOptions): Promise<ChildProcessWithoutNullStreams> {
    if (extname(executable).toLowerCase() === ".cmd") throw new Error("Resolve command shim to executable before spawn");
    const cwd = this.validateCwd ? await this.validateCwd(options.cwd) : options.cwd;
    const fileStat = await stat(cwd);
    if (!fileStat.isDirectory()) {
      const err = new Error(`Target cwd is not a directory: ${cwd}`);
      (err as NodeJS.ErrnoException).code = "ENOTDIR";
      throw err;
    }
    const child = spawn(executable, ompArguments({ ...options, cwd }), {
      cwd, shell: false, windowsHide: true,
      detached: process.platform !== "win32", stdio: ["pipe", "pipe", "pipe"],
    });
    child.once("exit", (code, signal) => this.emit("exit", { code, signal }));
    child.stderr.on("data", (data) => this.emit("stderr", String(data)));
    return new Promise((resolve, reject) => {
      let started = false;
      child.once("spawn", () => { started = true; resolve(child); });
      child.on("error", (error) => {
        if (!started) reject(error);
        else this.emit("processError", error);
      });
    });
  }
  async stop(graceMs = 5_000): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.pid === undefined) return;
    child.stdin.end();
    const exited = once(child, "exit").then(() => true);
    let timer: NodeJS.Timeout | undefined;
    const expired = new Promise<false>((resolve) => { timer = setTimeout(() => resolve(false), graceMs); });
    const graceful = await Promise.race([exited, expired]);
    if (timer) clearTimeout(timer);
    if (graceful) return;
    await forceProcessTree(child.pid);
    if (child.exitCode === null) await exited;
  }
  async forceStop(): Promise<void> {
    const child = this.child;
    if (!child || child.exitCode !== null || child.pid === undefined) return;
    const exited = once(child, "exit");
    await forceProcessTree(child.pid);
    if (child.exitCode === null) await exited;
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
    if (child && (child.exitCode !== null || child.signalCode !== null)) exited(child.exitCode, child.signalCode);
    else child?.once("exit", exited);
    reader.on("frame", (frame) => { const parsed = readyFrame.safeParse(frame); if (parsed.success) finish(undefined, parsed.data); });
    reader.once("error", (error) => finish(error as Error));
  });
}
