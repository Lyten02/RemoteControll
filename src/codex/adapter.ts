import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { EventEmitter } from "node:events";
import { resolve } from "node:path";
import type { OmpSessionPort, OmpStartOptions, OmpState } from "../omp/port.js";
import type { PromptContent } from "../omp/rpcTypes.js";
import { parseCodexJsonl, type CodexResult } from "./jsonl.js";


interface CodexPromptArguments { cwd: string; schema: string; threadId?: string; prompt: string }
export function codexArguments(options: CodexPromptArguments): string[] {
  const bypass = "--dangerously-bypass-approvals-and-sandbox";
  if (options.threadId) return ["exec", "resume", "--json", bypass, "--skip-git-repo-check",
    "--output-schema", options.schema, options.threadId, options.prompt];
  return ["exec", "--json", bypass, "--skip-git-repo-check", "--output-schema", options.schema,
    "-C", options.cwd, options.prompt];
}
export class CodexAdapter extends EventEmitter implements OmpSessionPort {
  readonly backend = "codex" as const;
  private cwd = process.cwd(); private threadId: string | undefined; private timeoutMs = 120_000;
  private child: ChildProcessWithoutNullStreams | undefined; private last: CodexResult | undefined;
  constructor(private readonly executable: string, private readonly baseArgs: string[] = []) { super(); }
  start(options: OmpStartOptions): Promise<OmpState> { this.cwd = options.cwd; this.timeoutMs = options.maxTimeMs; return Promise.resolve(this.state()); }
  resume(options: OmpStartOptions & { resumeFile: string }): Promise<OmpState> {
    this.cwd = options.cwd; this.timeoutMs = options.maxTimeMs;
    this.threadId = options.resumeFile.replace(/^codex:/, ""); return Promise.resolve(this.state());
  }
  async prompt(content: PromptContent[]): Promise<CodexResult> {
    const prompt = content.filter((item): item is string => typeof item === "string").join("\n");
    const schema = resolve(process.cwd(), "config/codex-output-schema.json");
    const args = codexArguments({ cwd: this.cwd, schema, prompt, ...(this.threadId ? { threadId: this.threadId } : {}) });
    const output = await this.run(args); this.last = parseCodexJsonl(output); this.threadId = this.last.threadId; return this.last;
  }
  abort(): Promise<unknown> { this.child?.kill(); return Promise.resolve(undefined); }
  getState(): Promise<OmpState> { return Promise.resolve(this.state()); }
  getMessagesPage(): Promise<unknown> { return Promise.resolve({ messages: this.last ? [{ role: "assistant", content: [{ type: "text", text: this.last.text }] }] : [] }); }
  switchSession(sessionFile: string): Promise<OmpState> { this.threadId = sessionFile.replace(/^codex:/, ""); return Promise.resolve(this.state()); }
  close(): Promise<void> { this.child?.kill(); this.child = undefined; return Promise.resolve(); }
  newSession(): Promise<OmpState> { this.threadId = undefined; this.last = undefined; return Promise.resolve(this.state()); }
  private state(): OmpState { const id = this.threadId ?? `codex-pending-${Date.now()}`; return { sessionId: id, sessionFile: `codex:${id}` }; }
  private run(args: string[]): Promise<string> { return new Promise((resolvePromise, reject) => {
    const child = spawn(this.executable, [...this.baseArgs, ...args], { cwd: this.cwd, shell: false }); this.child = child;
    let stdout = ""; let stderr = ""; let settled = false;
    const finish = (error?: Error) => {
      if (settled) return; settled = true; clearTimeout(timer); this.child = undefined;
      if (error) reject(error); else resolvePromise(stdout);
    };
    const timer = setTimeout(() => { child.kill(); finish(new Error(`Codex timed out after ${this.timeoutMs}ms`)); }, this.timeoutMs);
    child.stdin.end();
    child.stdout.setEncoding("utf8").on("data", (data: string) => { stdout += data; });
    child.stderr.setEncoding("utf8").on("data", (data: string) => { stderr += data; });
    child.once("error", (error) => finish(error));
    child.once("exit", (code) => finish(code === 0 ? undefined : new Error(`Codex exited ${code}: ${stderr}`)));
  }); }
}
