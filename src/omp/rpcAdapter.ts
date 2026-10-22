import { EventEmitter } from "node:events";
import type { OmpAvailableModel, OmpSessionPort, OmpSessionStats, OmpStartOptions, OmpState,
  ProcessLifecycleHandler } from "./port.js";
import { RpcClient } from "./rpcClient.js";
import type { PromptContent } from "./rpcTypes.js";
import { rpcFrame } from "./rpcTypes.js";
import { OmpSupervisor, waitForReady } from "./supervisor.js";
import { waitForPromptCompletion } from "./promptWaiter.js";
import { hostToolCall, telegramHostTool, type HostToolHandler } from "./telegramHostTool.js";
import type { JsonLineReader } from "./framing.js";
export class OmpChildExitError extends Error {
  constructor(readonly code: number | null, readonly signal: NodeJS.Signals | null) {
    super(`OMP child process exited${code === null ? "" : ` with code ${code}`}${signal ? ` (${signal})` : ""}`);
    this.name = "OmpChildExitError";
  }
}
export class OmpRpcEofError extends Error {
  constructor() { super("OMP RPC transport EOF"); this.name = "OmpRpcEofError"; }
}
export function connectRpcReader(reader: JsonLineReader, client: RpcClient): void {
  reader.on("frame", (frame: unknown) => client.accept(rpcFrame.parse(frame)));
  reader.on("error", (error) => client.fail(error as Error));
  reader.once("end", () => client.fail(new OmpRpcEofError()));
}


export class RpcOmpAdapter extends EventEmitter implements OmpSessionPort {
  private client: RpcClient | undefined;
  private hostToolHandler?: HostToolHandler;
  private processHandler?: ProcessLifecycleHandler;
  private readonly supervisor: OmpSupervisor;
  constructor(private readonly executable: string, supervisor?: OmpSupervisor,
    private readonly inactivityTimeoutMs = 30 * 60_000, validateCwd?: import("./supervisor.js").CwdValidator) {
    super();
    this.supervisor = supervisor ?? new OmpSupervisor(validateCwd);
    this.supervisor.on("exit", (event: { code: number | null; signal: NodeJS.Signals | null }) => {
      const error = new OmpChildExitError(event.code, event.signal);
      this.client?.fail(error);
      this.emit("lifecycle", { type: "exit", ...event });
    });
    this.supervisor.on("stderr", (text) => this.emit("errorOutput", text));
    this.supervisor.on("processError", (error: Error) => {
      this.client?.fail(error); this.emit("errorOutput", error.message);
    });
  }
  async start(options: OmpStartOptions): Promise<OmpState> {
    const child = await this.supervisor.spawn(this.executable, options);
    if (child.pid === undefined) throw new Error("OMP process has no PID");
    await this.processHandler?.({ type: "spawn", pid: child.pid });
    child.once("exit", () => { void this.processHandler?.({ type: "exit", pid: child.pid! }); });
    const reader = this.supervisor.reader(child);
    const ready = await waitForReady(reader, child);
    if (!ready.supportedProtocolVersions.includes(2)) throw new Error("OMP RPC protocol v2 unavailable");
    reader.configureLimits(ready.maxFrameBytes, ready.maxReassembledFrameBytes);
    const client = new RpcClient(child.stdin);
    this.client = client;
    connectRpcReader(reader, client);
    client.on("event", (event) => { this.emit("event", event); void this.handleHostTool(event); });
    client.on("transportError", (error: Error) => this.emit("errorOutput", error.message));
    const negotiated = await client.command("negotiate_protocol", { protocolVersion: 2 });
    if (!negotiated || typeof negotiated !== "object" || !("protocolVersion" in negotiated) ||
      negotiated.protocolVersion !== 2) throw new Error("OMP RPC protocol v2 negotiation failed");
    if (this.hostToolHandler) await client.command("set_host_tools", { tools: [telegramHostTool] });
    return { ...await this.getState(), ...(child.pid === undefined ? {} : { childPid: child.pid }) };
  }
  resume(options: OmpStartOptions & { resumeFile: string }): Promise<OmpState> { return this.start(options); }
  private command(name: string, args: Record<string, unknown> = {}): Promise<unknown> {
    if (!this.client) throw new Error("OMP session is not started");
    return this.client.command(name, args);
  }
  setHostToolHandler(handler: HostToolHandler): void { this.hostToolHandler = handler; }
  setProcessLifecycleHandler(handler: ProcessLifecycleHandler): void { this.processHandler = handler; }
  private async handleHostTool(event: unknown): Promise<void> {
    const call = hostToolCall(event); if (!call || !this.client || !this.hostToolHandler) return;
    try {
      const text = await this.hostToolHandler(call.arguments);
      this.client.send({ type: "host_tool_result", id: call.id, result: { content: [{ type: "text", text }] } });
    } catch (error) {
      const text = error instanceof Error ? error.message : String(error);
      this.client.send({ type: "host_tool_result", id: call.id, isError: true, result: { content: [{ type: "text", text }] } });
    }
  }
  async prompt(content: PromptContent[]): Promise<unknown> {
    const message = content.filter((item): item is string => typeof item === "string").join("\n");
    const images = content.filter((item): item is Exclude<PromptContent, string> => typeof item !== "string");
    if (!this.client) throw new Error("OMP session is not started");
    const completion = waitForPromptCompletion(this.client, this.inactivityTimeoutMs);
    try {
      const result = await this.command("prompt", { message, ...(images.length ? { images } : {}) });
      const invoked = result && typeof result === "object" && "agentInvoked" in result ? result.agentInvoked !== false : true;
      if (invoked) await completion.promise; else completion.cancel();
      return result;
    } catch (error) {
      completion.cancel(); await this.command("abort").catch(() => undefined); throw error;
    }
  }
  abort(): Promise<unknown> { return this.command("abort"); }
  async getState(): Promise<OmpState> { return await this.command("get_state") as OmpState; }
  async getSessionStats(): Promise<OmpSessionStats> {
    return await this.command("get_session_stats") as OmpSessionStats;
  }
  async getAvailableModels(): Promise<OmpAvailableModel[]> {
    const result = await this.command("get_available_models");
    const data = result && typeof result === "object" ? result as Record<string, unknown> : {};
    const items: unknown[] = Array.isArray(result) ? result as unknown[] :
      Array.isArray(data.models) ? data.models as unknown[] : [];
    return items.flatMap((item): OmpAvailableModel[] => {
      if (!item || typeof item !== "object") return [];
      const value = item as Record<string, unknown>;
      const provider = typeof value.provider === "string" ? value.provider : undefined;
      const modelId = typeof value.modelId === "string" ? value.modelId :
        typeof value.id === "string" ? value.id : undefined;
      if (!provider || !modelId) return [];
      const name = typeof value.name === "string" ? value.name : undefined;
      const reasoning = typeof value.reasoning === "boolean" ? value.reasoning : undefined;
      return [{ provider, modelId, ...(name ? { name } : {}), ...(reasoning === undefined ? {} : { reasoning }) }];
    });
  }
  async setModel(provider: string, modelId: string): Promise<OmpState> {
    await this.command("set_model", { provider, modelId }); return this.getState();
  }
  async setThinkingLevel(level: string): Promise<OmpState> {
    await this.command("set_thinking_level", { level }); return this.getState();
  }
  getMessagesPage(cursor?: string): Promise<unknown> { return this.command("get_messages_page", { ...(cursor ? { cursor } : {}), limit: 50 }); }
  async switchSession(sessionFile: string): Promise<OmpState> {
    await this.command("switch_session", { sessionPath: sessionFile });
    return this.getState();
  }
  async newSession(): Promise<OmpState> { await this.command("new_session"); return this.getState(); }
  async close(): Promise<void> { await this.supervisor.stop(); this.client = undefined; }
  async forceClose(): Promise<void> { await this.supervisor.forceStop(); this.client = undefined; }
}
