import { Keypair } from "@stellar/stellar-sdk";
import { getKeyValueStore } from "./persistentStore";

/** Allowed clock skew between client and server (ms). */
const TIMESTAMP_TOLERANCE_MS = 5 * 60 * 1000;

/** How long a nonce is remembered to block replays (ms). */
const NONCE_TTL_MS = 10 * 60 * 1000;

/** Canonical message signed by the client. */
export function buildCommentMessage(params: {
  campaignId: number;
  content: string;
  timestamp: number;
  nonce: string;
}): string {
  return `proofofheart:comment:${params.campaignId}|${params.content}|${params.timestamp}|${params.nonce}`;
}

export type VerifyResult =
  | { ok: true }
  | { ok: false; reason: "missing_fields" | "stale_timestamp" | "invalid_signature" | "replayed_nonce" };

/**
 * Verify a comment signature server-side.
 *
 * Checks:
 * 1. Required fields present.
 * 2. Timestamp within ±5 minutes of now.
 * 3. Ed25519 signature valid for the canonical message.
 * 4. Nonce not seen before (replay prevention).
 */
export async function verifyCommentSignature(params: {
  campaignId: number;
  content: string;
  authorAddress: string;
  timestamp: number;
  nonce: string;
  signature: string;
}): Promise<VerifyResult> {
  const { campaignId, content, authorAddress, timestamp, nonce, signature } = params;

  if (!authorAddress || !nonce || !signature) {
    return { ok: false, reason: "missing_fields" };
  }

  const skew = Math.abs(Date.now() - timestamp);
  if (skew > TIMESTAMP_TOLERANCE_MS) {
    return { ok: false, reason: "stale_timestamp" };
  }

  const message = buildCommentMessage({ campaignId, content, timestamp, nonce });
  let valid = false;
  try {
    const keypair = Keypair.fromPublicKey(authorAddress);
    valid = keypair.verify(Buffer.from(message, "utf8"), Buffer.from(signature, "base64"));
  } catch {
    return { ok: false, reason: "invalid_signature" };
  }
  if (!valid) {
    return { ok: false, reason: "invalid_signature" };
  }

  const store = getKeyValueStore();
  const nonceKey = `comment-nonce:${nonce}`;
  const seen = await store.get<boolean>(nonceKey);
  if (seen) {
    return { ok: false, reason: "replayed_nonce" };
  }
  await store.set(nonceKey, true);
  // Best-effort expiry via a separate sentinel; persistent stores without TTL
  // support will keep the nonce indefinitely, which is the safe direction.
  setTimeout(() => void store.delete(nonceKey), NONCE_TTL_MS);

  return { ok: true };
}
