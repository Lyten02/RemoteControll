import { z } from "zod";

export const RPC_HARD_MAX_FRAME_BYTES = 4 * 1_024 * 1_024;
export const RPC_HARD_MAX_REASSEMBLED_FRAME_BYTES = 67_108_864;

export const readyFrame = z.object({
  type: z.literal("ready"), protocolVersion: z.number().int(),
  supportedProtocolVersions: z.array(z.number().int()),
  maxFrameBytes: z.number().int().positive().max(RPC_HARD_MAX_FRAME_BYTES),
  maxReassembledFrameBytes: z.number().int().positive().max(RPC_HARD_MAX_REASSEMBLED_FRAME_BYTES),
}).refine((frame) => frame.maxReassembledFrameBytes >= frame.maxFrameBytes, {
  message: "maxReassembledFrameBytes must be greater than or equal to maxFrameBytes",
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
