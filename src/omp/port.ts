import type { EventEmitter } from "node:events";
import type { PromptContent } from "./rpcTypes.js";
import type { AppConfig } from "../config/schema.js";

export type AgentBackend = AppConfig["agentBackend"];
export interface OmpState { sessionId: string; sessionFile: string; running?: boolean; childPid?: number; [key: string]: unknown }
export interface OmpStartOptions {
  cwd: string; profile?: string; model?: string; thinking: string; maxTimeMs: number; resumeFile?: string;
}
export interface OmpSessionPort extends EventEmitter {
  readonly backend: AgentBackend;
  start(options: OmpStartOptions): Promise<OmpState>;
  resume(options: OmpStartOptions & { resumeFile: string }): Promise<OmpState>;
  prompt(content: PromptContent[]): Promise<unknown>;
  abort(): Promise<unknown>;
  getState(): Promise<OmpState>;
  getMessagesPage(cursor?: string): Promise<unknown>;
  switchSession(sessionFile: string): Promise<OmpState>;
  setHostToolHandler?(handler: (arguments_: unknown) => Promise<string>): void;
  close(): Promise<void>;
}
