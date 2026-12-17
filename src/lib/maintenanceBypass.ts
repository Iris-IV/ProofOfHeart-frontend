/**
 * Maintenance bypass cookie: `<ADDRESS>.<expiresAtSeconds>.<hex HMAC-SHA256>`.
 * The HMAC key is the server-only MAINTENANCE_BYPASS_SECRET, so a client cannot mint a cookie.
 * Uses Web Crypto so it runs in both the Edge middleware and Node route handlers.
 */
export const MAINTENANCE_COOKIE = "maintenance_bypass";
export const BYPASS_COOKIE_MAX_AGE = 60 * 60 * 24; // 24 h

const encoder = new TextEncoder();

async function hmacHex(secret: string, payload: string): Promise<string> {
  const key = await globalThis.crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await globalThis.crypto.subtle.sign("HMAC", key, encoder.encode(payload));
  return Array.from(new Uint8Array(signature), (b) => b.toString(16).padStart(2, "0")).join("");
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Parses MAINTENANCE_ALLOWLIST (comma-separated G… addresses) into normalized entries. */
export function allowlistFromEnv(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((s) => s.trim().toUpperCase())
    .filter(Boolean);
}

/** Signs a bypass cookie value for an allowlisted address, valid for BYPASS_COOKIE_MAX_AGE. */
export async function signBypassCookie(address: string, nowMs: number, secret: string): Promise<string> {
  const normalized = address.trim().toUpperCase();
  const expiresAt = Math.floor(nowMs / 1000) + BYPASS_COOKIE_MAX_AGE;
  return `${normalized}.${expiresAt}.${await hmacHex(secret, `${normalized}.${expiresAt}`)}`;
}

/** True only for a cookie that is signed with the secret, unexpired, and for an allowlisted address. */
export async function verifyBypassCookie(
  value: string | undefined,
  allowlist: string[],
  secret: string,
  nowMs: number = Date.now(),
): Promise<boolean> {
  if (!secret || !value) return false;
  const parts = value.split(".");
  if (parts.length !== 3) return false;
  const [rawAddress = "", expiresRaw = "", signature = ""] = parts;
  const normalized = rawAddress.toUpperCase();
  const expiresAt = Number(expiresRaw);
  if (!Number.isInteger(expiresAt) || expiresAt * 1000 <= nowMs) return false;
  if (!allowlist.includes(normalized)) return false;
  return constantTimeEqual(signature, await hmacHex(secret, `${normalized}.${expiresAt}`));
}
