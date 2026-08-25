import type { EventEmitter } from "node:events";
import type { PromptContent } from "./rpcTypes.js";
export type AgentRole = "default" | "smol" | "slow" | "plan" | "custom";
export interface OmpAvailableModel {
  provider: string; modelId: string; name?: string; reasoning?: boolean;
}

export interface OmpContextUsage {
  tokens: number; contextWindow: number; percent: number;
}
export interface OmpTokenUsage {
  input: number; output: number; reasoning: number; cacheRead: number; cacheWrite: number; total: number;
}
export interface OmpSessionStats {
  sessionId: string; toolCalls: number; premiumRequests: number; cost: number;
  tokens: OmpTokenUsage; contextUsage?: OmpContextUsage;
}
export interface OmpState {
  sessionId: string | null; sessionFile: string | null; lifecycle?: "starting" | "ready";
  running?: boolean; childPid?: number; contextUsage?: OmpContextUsage; tokensPerSecond?: number | null;
  [key: string]: unknown;
}
export interface ReadyOmpState extends OmpState { sessionId: string; sessionFile: string }
export function hasSessionIdentity(state: OmpState): state is ReadyOmpState {
  return typeof state.sessionId === "string" && state.sessionId.length > 0 &&
    typeof state.sessionFile === "string" && state.sessionFile.length > 0;
}
export type ProcessLifecycleEvent = { type: "spawn"; pid: number } | { type: "exit"; pid: number };
export type ProcessLifecycleHandler = (event: ProcessLifecycleEvent) => Promise<void>;
export interface OmpStartOptions {
  cwd: string; profile?: string; provider?: string; model?: string; thinking: string;
  agentRole?: AgentRole; maxTimeMs: number; resumeFile?: string;
}
export interface OmpSessionPort extends EventEmitter {
  start(options: OmpStartOptions): Promise<OmpState>;
  resume(options: OmpStartOptions & { resumeFile: string }): Promise<OmpState>;
  prompt(content: PromptContent[]): Promise<unknown>;
  abort(): Promise<unknown>;
  getState(): Promise<OmpState>;
  getSessionStats?(): Promise<OmpSessionStats>;
  getAvailableModels?(): Promise<OmpAvailableModel[]>;
  setModel?(provider: string, modelId: string): Promise<OmpState>;
  setThinkingLevel?(level: string): Promise<OmpState>;
  getMessagesPage(cursor?: string): Promise<unknown>;
  switchSession(sessionFile: string): Promise<OmpState>;
  setHostToolHandler?(handler: (arguments_: unknown) => Promise<string>): void;
  setProcessLifecycleHandler?(handler: ProcessLifecycleHandler): void;
  forceClose?(): Promise<void>;
  close(): Promise<void>;
}
