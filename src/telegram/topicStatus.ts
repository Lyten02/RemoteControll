import type { Api } from "grammy";

export type TopicVisualStatus = "empty" | "scheduled" | "running" | "completed" | "failed";

const preferredEmoji: Record<TopicVisualStatus, string[]> = {
  empty: ["💤", "🆕", "📝"],
  scheduled: ["⏰", "🗓", "📅"],
  running: ["⚙️", "🔄", "🏃"],
  completed: ["✅", "☑️", "🏁"],
  failed: ["❌", "⚠️", "🛑"],
};
const statuses = Object.keys(preferredEmoji) as TopicVisualStatus[];

export class ForumTopicIcons {
  private resolved: Promise<Map<TopicVisualStatus, string>> | undefined;

  constructor(private readonly api: Pick<Api, "getForumTopicIconStickers">) {}
  async id(status: TopicVisualStatus): Promise<string | undefined> {
    this.resolved ??= this.load();
    try { return (await this.resolved).get(status); }
    catch (error) { this.resolved = undefined; throw error; }
  }

  private async load(): Promise<Map<TopicVisualStatus, string>> {
    const stickers = await this.api.getForumTopicIconStickers();
    const available = stickers.flatMap((sticker) => sticker.custom_emoji_id
      ? [{ id: sticker.custom_emoji_id, emoji: sticker.emoji ?? "" }]
      : []);
    const result = new Map<TopicVisualStatus, string>();
    const used = new Set<string>();
    for (const status of statuses) {
      const preferred = preferredEmoji[status];
      const match = available.find(({ id, emoji }) => !used.has(id) && preferred.includes(emoji))
        ?? available.find(({ id }) => !used.has(id));
      if (match) { result.set(status, match.id); used.add(match.id); }
    }
    return result;
  }
}
