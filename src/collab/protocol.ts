import { randomBytes, timingSafeEqual, webcrypto } from "node:crypto";

export const COLLAB_PROTO = 3;
const IV_BYTES = 12;
export interface CollabLinks { terminalLink: string; webLink: string }
export interface CollabCredentials extends CollabLinks {
  roomId: string; key: CryptoKey; writeToken: Uint8Array; wsUrl: string;
}

export async function createCollabCredentials(): Promise<CollabCredentials> {
  const roomId = randomBytes(16).toString("base64url");
  const rawKey = randomBytes(32); const writeToken = randomBytes(16);
  const secret = Buffer.concat([rawKey, writeToken]).toString("base64url");
  const terminalLink = `${roomId}.${secret}`;
  const key = await webcrypto.subtle.importKey("raw", rawKey, "AES-GCM", false, ["encrypt", "decrypt"]);
  return { roomId, key, writeToken, terminalLink, webLink: `https://my.omp.sh/#${terminalLink}`,
    wsUrl: `wss://my.omp.sh/r/${roomId}` };
}

export function validWriteToken(expected: Uint8Array, value: unknown): boolean {
  if (typeof value !== "string") return false;
  const actual = Buffer.from(value, "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function seal(key: CryptoKey, frame: unknown): Promise<Uint8Array> {
  const iv = randomBytes(IV_BYTES); const plain = Buffer.from(JSON.stringify(frame));
  const encrypted = new Uint8Array(await webcrypto.subtle.encrypt({ name: "AES-GCM", iv }, key, plain));
  const payload = new Uint8Array(IV_BYTES + encrypted.length); payload.set(iv); payload.set(encrypted, IV_BYTES);
  return payload;
}

export async function open(key: CryptoKey, payload: Uint8Array): Promise<unknown> {
  if (payload.length <= IV_BYTES) throw new Error("Invalid collab frame");
  const iv = payload.slice(0, IV_BYTES); const encrypted = payload.slice(IV_BYTES);
  const plain = await webcrypto.subtle.decrypt({ name: "AES-GCM", iv }, key, encrypted);
  return JSON.parse(Buffer.from(plain).toString("utf8"));
}

export function pack(peerId: number, payload: Uint8Array): Uint8Array {
  const frame = new Uint8Array(4 + payload.length); new DataView(frame.buffer).setUint32(0, peerId, false);
  frame.set(payload, 4); return frame;
}

export function unpack(frame: Uint8Array): { peerId: number; payload: Uint8Array } | undefined {
  if (frame.length < 4) return undefined;
  return { peerId: new DataView(frame.buffer, frame.byteOffset, 4).getUint32(0, false), payload: frame.slice(4) };
}
