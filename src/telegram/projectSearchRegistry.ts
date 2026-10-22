import { randomBytes } from "node:crypto";

interface StoredQuery {
  query: string;
  expiresAt: number;
}

const DEFAULT_QUERY_TTL_MS = 15 * 60_000;

export class ProjectSearchRegistry {
  private readonly queries = new Map<string, StoredQuery>();

  constructor(private readonly ttlMs = DEFAULT_QUERY_TTL_MS) {}

  save(query: string): string {
    const trimmed = query.trim();
    const now = Date.now();
    for (const [id, item] of this.queries) {
      if (item.expiresAt <= now) this.queries.delete(id);
    }
    const id = randomBytes(4).toString("hex");
    this.queries.set(id, { query: trimmed, expiresAt: now + this.ttlMs });
    return id;
  }

  get(id: string): string | undefined {
    const found = this.queries.get(id);
    if (!found) return undefined;
    if (found.expiresAt <= Date.now()) {
      this.queries.delete(id);
      return undefined;
    }
    return found.query;
  }
}
