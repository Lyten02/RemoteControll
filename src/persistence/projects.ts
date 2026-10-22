import type Database from "better-sqlite3";

export type ProjectOrigin = "created" | "existing" | "cloned";
export interface ProjectRecord {
  id: string;
  displayName: string;
  canonicalPath: string;
  origin: ProjectOrigin;
  createdAt: number;
  updatedAt: number;
  archivedAt: number | null;
}

const columns = `id, display_name AS displayName, canonical_path AS canonicalPath,
 origin, created_at AS createdAt, updated_at AS updatedAt, archived_at AS archivedAt`;

export class ProjectRepository {
  constructor(private readonly db: Database.Database) {}

  create(project: ProjectRecord): void {
    this.db.prepare(`INSERT INTO projects
      (id, display_name, canonical_path, origin, created_at, updated_at, archived_at)
      VALUES (@id, @displayName, @canonicalPath, @origin, @createdAt, @updatedAt, @archivedAt)`).run(project);
  }

  findByCanonicalPath(canonicalPath: string): ProjectRecord | undefined {
    return this.db.prepare(`SELECT ${columns} FROM projects WHERE canonical_path = ?`).get(canonicalPath) as ProjectRecord | undefined;
  }

  delete(id: string): boolean {
    return this.db.prepare("DELETE FROM projects WHERE id = ?").run(id).changes > 0;
  }

  find(id: string): ProjectRecord | undefined {
    return this.db.prepare(`SELECT ${columns} FROM projects WHERE id = ?`).get(id) as ProjectRecord | undefined;
  }

  list(limit: number, offset: number): ProjectRecord[] {
    return this.db.prepare(`SELECT ${columns} FROM projects WHERE archived_at IS NULL
      ORDER BY updated_at DESC, id ASC LIMIT ? OFFSET ?`).all(limit, offset) as ProjectRecord[];
  }

  search(query: string, limit: number, offset: number): ProjectRecord[] {
    const pattern = `%${query}%`;
    return this.db.prepare(`SELECT ${columns} FROM projects WHERE archived_at IS NULL
      AND (display_name LIKE ? COLLATE NOCASE OR canonical_path LIKE ? COLLATE NOCASE)
      ORDER BY updated_at DESC, id ASC LIMIT ? OFFSET ?`)
      .all(pattern, pattern, limit, offset) as ProjectRecord[];
  }

  count(query?: string): number {
    if (query === undefined) {
      return (this.db.prepare("SELECT COUNT(*) AS count FROM projects WHERE archived_at IS NULL")
        .get() as { count: number }).count;
    }
    const pattern = `%${query}%`;
    return (this.db.prepare(`SELECT COUNT(*) AS count FROM projects WHERE archived_at IS NULL
      AND (display_name LIKE ? COLLATE NOCASE OR canonical_path LIKE ? COLLATE NOCASE)`)
      .get(pattern, pattern) as { count: number }).count;
  }

  archive(id: string, at: number): void {
    this.db.prepare("UPDATE projects SET archived_at = ?, updated_at = ? WHERE id = ?").run(at, at, id);
  }
}
