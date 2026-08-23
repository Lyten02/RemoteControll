import type { Message, MessageEntity, User } from "grammy/types";

export type AttachmentKind = "photo" | "document" | "audio" | "video" | "voice" | "animation" |
  "sticker_static" | "sticker_animated" | "sticker_video";
export interface InboundAttachment {
  kind: AttachmentKind; fileId: string; fileUniqueId: string; size?: number; mime?: string;
  filename?: string; localPath?: string; width?: number; height?: number; duration?: number;
}
export interface MessageReference {
  messageId: number; text?: string; caption?: string; sender?: Pick<User, "id" | "first_name" | "username">;
}
export interface InboundEnvelope {
  ownerId: bigint; chatId: bigint; threadId?: number; messageId: number;
  text?: string; caption?: string; entities?: MessageEntity[]; captionEntities?: MessageEntity[];
  sender: Pick<User, "id" | "first_name" | "username">; reply?: MessageReference; externalReply?: unknown;
  quote?: { text: string; entities?: MessageEntity[]; position: number };
  mediaGroupId?: string; attachments: InboundAttachment[];
}

function attachments(message: Message): InboundAttachment[] {
  if (message.photo?.length) {
    const item = message.photo.reduce((largest, current) => (current.file_size ?? 0) > (largest.file_size ?? 0) ? current : largest);
    return [{ kind: "photo", fileId: item.file_id, fileUniqueId: item.file_unique_id,
      ...(item.file_size === undefined ? {} : { size: item.file_size }), width: item.width, height: item.height }];
  }
  const candidates = [
    ["document", message.document], ["audio", message.audio], ["video", message.video],
    ["voice", message.voice], ["animation", message.animation],
  ] as const;
  for (const [kind, item] of candidates) if (item) {
    const filename = "file_name" in item ? item.file_name : undefined;
    return [{ kind, fileId: item.file_id, fileUniqueId: item.file_unique_id,
      ...(item.file_size === undefined ? {} : { size: item.file_size }), ...(item.mime_type ? { mime: item.mime_type } : {}),
      ...(filename ? { filename } : {}) }];
  }
  if (message.sticker) {
    const sticker = message.sticker;
    const kind = sticker.is_animated ? "sticker_animated" : sticker.is_video ? "sticker_video" : "sticker_static";
    return [{ kind, fileId: sticker.file_id, fileUniqueId: sticker.file_unique_id,
      ...(sticker.file_size === undefined ? {} : { size: sticker.file_size }), width: sticker.width, height: sticker.height }];
  }
  return [];
}

export function normalizeInbound(message: Message, ownerId: bigint): InboundEnvelope {
  if (!message.from) throw new Error("Senderless update");
  const reply = message.reply_to_message;
  return {
    ownerId, chatId: BigInt(message.chat.id), ...(message.message_thread_id ? { threadId: message.message_thread_id } : {}),
    messageId: message.message_id, ...(message.text ? { text: message.text } : {}),
    ...(message.caption ? { caption: message.caption } : {}), ...(message.entities ? { entities: message.entities } : {}),
    ...(message.caption_entities ? { captionEntities: message.caption_entities } : {}), sender: message.from,
    ...(reply ? { reply: { messageId: reply.message_id, ...(reply.text ? { text: reply.text } : {}),
      ...(reply.caption ? { caption: reply.caption } : {}), ...(reply.from ? { sender: reply.from } : {}) } } : {}),
    ...(message.external_reply ? { externalReply: message.external_reply } : {}),
    ...(message.quote ? { quote: { text: message.quote.text, position: message.quote.position,
      ...(message.quote.entities ? { entities: message.quote.entities } : {}) } } : {}),
    ...(message.media_group_id ? { mediaGroupId: message.media_group_id } : {}), attachments: attachments(message),
  };
}
