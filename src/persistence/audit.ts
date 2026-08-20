import type Database from "better-sqlite3";

const sensitive = /token|secret|credential|image|body|account/i;

function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) =>
    [key, sensitive.test(key) ? "[REDACTED]" : redact(child)]));
}

export class AuditRepository {
  constructor(private readonly db: Database.Database) {}
  record(kind: string, subjectId: string | null, details: Record<string, unknown>): void {
    this.db.prepare("INSERT INTO audit_events(kind,subject_id,details,created_at) VALUES(?,?,?,?)")
      .run(kind, subjectId, JSON.stringify(redact(details)), Date.now());
  }
}
