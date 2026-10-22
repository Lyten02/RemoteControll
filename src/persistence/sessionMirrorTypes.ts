import type { SessionState } from "./sessions.js";

export const SESSION_MIRROR_VERSION = 1;

export interface MirrorSource {
  logicalSessionId: string;
  chatId: string;
  threadId: number | null;
  projectId: string;
  canonicalCwd: string;
  title: string;
  ompSessionId: string | null;
  ompSessionFile: string | null;
  lifecycleState: SessionState;
  createdAt: number;
  lastActivity: number;
}
export interface MirrorAttachment {
  kind?: string;
  mime?: string;
  name?: string;
  size?: number;
}

export interface MirrorMessage {
  id: string;
  role: string;
  text: string;
  timestamp?: string | number;
  attachments?: MirrorAttachment[];
}

export interface MirrorEvent {
  id: string;
  type: string;
  timestamp?: string | number;
  data: Record<string, unknown>;
}

export interface MirrorMetadata extends MirrorSource {
  formatVersion: number;
  lastSynced: number;
}
