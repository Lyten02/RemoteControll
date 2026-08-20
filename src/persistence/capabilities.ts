import { randomBytes } from "node:crypto";
import type Database from "better-sqlite3";

export type CapabilityTable = "admin_requests";
export interface CapabilityScope {
  ownerId: bigint; chatId: bigint; threadId: number; sessionId: string;
}

export class CapabilityRepository {
  constructor(private readonly db: Database.Database, private readonly table: CapabilityTable) {}

  create(scope: CapabilityScope, payload: unknown, expiresAt: number): string {
    const id = randomBytes(18).toString("base64url");
    this.db.prepare(`INSERT INTO ${this.table} VALUES (?,?,?,?,?,?,?,?)`).run(
      id, String(scope.ownerId), String(scope.chatId), scope.threadId, scope.sessionId,
      JSON.stringify(payload), expiresAt, "pending",
    );
    return id;
  }

  consume(id: string, scope: CapabilityScope, now = Date.now()): unknown {
    return this.db.transaction(() => {
      const row = this.db.prepare(`SELECT * FROM ${this.table} WHERE capability_id = ?`).get(id) as
        | { owner_id: string; chat_id: string; thread_id: number; session_id: string;
            payload: string; expires_at: number; status: string }
        | undefined;
      if (!row || row.status !== "pending" || row.expires_at <= now) throw new Error("Capability is invalid or expired");
      if (row.owner_id !== String(scope.ownerId) || row.chat_id !== String(scope.chatId) ||
          row.thread_id !== scope.threadId || row.session_id !== scope.sessionId) throw new Error("Capability scope mismatch");
      const changed = this.db.prepare(`UPDATE ${this.table} SET status='consumed'
        WHERE capability_id=? AND status='pending'`).run(id).changes;
      if (changed !== 1) throw new Error("Capability was already consumed");
      return JSON.parse(row.payload) as unknown;
    })();
  }

  expire(now = Date.now()): number {
    return this.db.prepare(`UPDATE ${this.table} SET status='expired'
      WHERE status='pending' AND expires_at <= ?`).run(now).changes;
  }
}
