export interface HostToolCall { id: string; toolName: string; arguments: unknown }
export type HostToolHandler = (arguments_: unknown) => Promise<string>;
export const telegramHostTool = {
  name: "telegram_send_attachment", label: "Send Telegram attachment",
  description: "Attach a local project file or image to the current Telegram topic. Use this tool instead of any telegram extension.",
  loadMode: "essential",
  parameters: {
    type: "object", additionalProperties: false,
    properties: {
      operation: { type: "string", enum: ["send_media"] },
      path: { type: "string", description: "Absolute or project-relative local file path" },
      caption: { type: "string" }, mimeType: { type: "string" },
    },
    required: ["operation", "path"],
  },
} as const;
export function hostToolCall(value: unknown): HostToolCall | undefined {
  if (!value || typeof value !== "object") return undefined;
  const row = value as Record<string, unknown>;
  if (row.type !== "host_tool_call" || typeof row.id !== "string" || row.toolName !== "telegram_send_attachment") return undefined;
  return { id: row.id, toolName: row.toolName, arguments: row.arguments };
}
