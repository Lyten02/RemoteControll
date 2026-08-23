import type { EventEmitter } from "node:events";
import type { PromptContent } from "./rpcTypes.js";

export interface OmpState {
  sessionId: string | null; sessionFile: string | null; lifecycle?: "starting" | "ready";
  running?: boolean; childPid?: number; [key: string]: unknown;
}
export interface ReadyOmpState extends OmpState { sessionId: string; sessionFile: string }
export function hasSessionIdentity(state: OmpState): state is ReadyOmpState {
  return typeof state.sessionId === "string" && state.sessionId.length > 0 &&
    typeof state.sessionFile === "string" && state.sessionFile.length > 0;
}
export type ProcessLifecycleEvent = { type: "spawn"; pid: number } | { type: "exit"; pid: number };
export type ProcessLifecycleHandler = (event: ProcessLifecycleEvent) => Promise<void>;
export interface OmpStartOptions {
  cwd: string; profile?: string; model?: string; thinking: string; maxTimeMs: number; resumeFile?: string;
}
export interface OmpSessionPort extends EventEmitter {
  start(options: OmpStartOptions): Promise<OmpState>;
  resume(options: OmpStartOptions & { resumeFile: string }): Promise<OmpState>;
  prompt(content: PromptContent[]): Promise<unknown>;
  abort(): Promise<unknown>;
  getState(): Promise<OmpState>;
  getMessagesPage(cursor?: string): Promise<unknown>;
  switchSession(sessionFile: string): Promise<OmpState>;
  setHostToolHandler?(handler: (arguments_: unknown) => Promise<string>): void;
  setProcessLifecycleHandler?(handler: ProcessLifecycleHandler): void;
  forceClose?(): Promise<void>;
  close(): Promise<void>;
}
