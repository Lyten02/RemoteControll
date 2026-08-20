import { z } from "zod";

export const operationNames = ["send_text", "reply_text", "send_media", "send_media_group", "edit_own_text",
  "edit_own_caption", "replace_own_media", "delete_own_message", "react", "create_topic", "rename_topic",
  "close_topic", "reopen_topic", "pin_message", "unpin_message", "ban_member", "unban_member",
  "restrict_member", "promote_member"] as const;

export const telegramAction = z.object({
  operation: z.enum(operationNames), chatId: z.string(), threadId: z.number().int().optional(),
  text: z.string().optional(), replyTo: z.number().int().optional(), quote: z.string().optional(),
  quotePosition: z.number().int().optional(), path: z.string().optional(), paths: z.array(z.string()).max(10).optional(),
  caption: z.string().optional(), messageId: z.number().int().optional(), userId: z.number().int().optional(),
  rights: z.record(z.string(), z.boolean()).optional(), until: z.number().int().optional(),
  reason: z.string().optional(), title: z.string().optional(),
}).superRefine((action, context) => {
  if (["send_text", "reply_text"].includes(action.operation) && !action.text) context.addIssue({ code: "custom", message: "text is required" });
  if (action.operation === "reply_text" && !action.replyTo) context.addIssue({ code: "custom", message: "replyTo is required" });
  if (action.operation === "send_media" && !action.path) context.addIssue({ code: "custom", message: "path is required" });
});
export type TelegramAction = z.infer<typeof telegramAction>;
