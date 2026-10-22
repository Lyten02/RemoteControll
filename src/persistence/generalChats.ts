import type Database from "better-sqlite3";

export interface GeneralChatSettingRecord {
  chatId: string;
  activeProjectId: string;
  updatedAt: number;
}

export class GeneralChatRepository {
  constructor(private readonly db: Database.Database) {}

  getActiveProject(chatId: string): string | undefined {
    return (this.db.prepare(`SELECT active_project_id AS activeProjectId
      FROM general_chat_settings WHERE chat_id = ?`).get(chatId) as
      { activeProjectId: string } | undefined)?.activeProjectId;
  }

  setActiveProject(chatId: string, projectId: string, now: number): void {
    this.db.prepare(`INSERT INTO general_chat_settings (chat_id, active_project_id, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(chat_id) DO UPDATE SET
        active_project_id=excluded.active_project_id, updated_at=excluded.updated_at`)
      .run(chatId, projectId, now);
  }

  clearActiveProject(chatId: string, now: number): void {
    void now;
    this.db.prepare("DELETE FROM general_chat_settings WHERE chat_id = ?").run(chatId);
  }
}
