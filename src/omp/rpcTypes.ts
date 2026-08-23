import { z } from "zod";

export const readyFrame = z.object({
  type: z.literal("ready"), protocolVersion: z.number().int(),
  supportedProtocolVersions: z.array(z.number().int()),
  maxFrameBytes: z.number().int().positive(), maxReassembledFrameBytes: z.number().int().positive(),
});
export const responseFrame = z.object({
  type: z.literal("response"), id: z.string(), success: z.boolean(), data: z.unknown().optional(), error: z.unknown().optional(),
});
export const rpcChunkFrame = z.object({
  type: z.literal("rpc_chunk"), chunkId: z.string(), index: z.number().int(),
  count: z.number().int(), byteLength: z.number().int(), data: z.string(),
});
export const eventFrame = z.object({ type: z.string() }).passthrough()
  .refine((value) => value.type !== "response" && value.type !== "rpc_chunk");
export const rpcFrame = z.union([readyFrame, responseFrame, eventFrame]);
export type RpcFrame = z.infer<typeof rpcFrame>;
export type RpcChunkFrame = z.infer<typeof rpcChunkFrame>;
export type ImageContent = { type: "image"; data: string; mimeType: string };
export type PromptContent = string | ImageContent;
