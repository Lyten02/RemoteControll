export type AuthorizationResult =
  | { authorized: true }
  | { authorized: false; reason: "senderless" | "not_owner" };

export function authorizeUpdate(ownerUserId: bigint, fromId?: bigint): AuthorizationResult {
  if (fromId === undefined) return { authorized: false, reason: "senderless" };
  if (fromId !== ownerUserId) return { authorized: false, reason: "not_owner" };
  return { authorized: true };
}
