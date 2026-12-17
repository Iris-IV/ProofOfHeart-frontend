/**
 * @jest-environment node
 */
import { webcrypto } from "node:crypto";
import { allowlistFromEnv, signBypassCookie, verifyBypassCookie } from "@/lib/maintenanceBypass";

if (!globalThis.crypto?.subtle) {
  Object.defineProperty(globalThis, "crypto", { value: webcrypto });
}

const ADMIN = "GADMIN1111111111111111111111111111111111111111111111111111";
const OTHER = "GOTHER2222222222222222222222222222222222222222222222222222";
const SECRET = "test-secret-at-least-32-characters-long-xx";
const NOW = Date.parse("2026-01-01T00:00:00Z");
const allow = allowlistFromEnv(ADMIN.toLowerCase());

describe("maintenance bypass cookie (#1816)", () => {
  it("accepts a freshly signed cookie for an allowlisted address, case-insensitively", async () => {
    const value = await signBypassCookie(ADMIN.toLowerCase(), NOW, SECRET);
    expect(await verifyBypassCookie(value, allow, SECRET, NOW)).toBe(true);
  });

  it("rejects the plain public address that the old cookie carried", async () => {
    expect(await verifyBypassCookie(ADMIN, allow, SECRET, NOW)).toBe(false);
  });

  it("rejects a forged signature", async () => {
    const value = await signBypassCookie(ADMIN, NOW, SECRET);
    const forged = value.slice(0, -1) + (value.endsWith("0") ? "1" : "0");
    expect(await verifyBypassCookie(forged, allow, SECRET, NOW)).toBe(false);
  });

  it("rejects a cookie signed with a different secret", async () => {
    const value = await signBypassCookie(ADMIN, NOW, "another-secret-that-is-long-enough-yyyy");
    expect(await verifyBypassCookie(value, allow, SECRET, NOW)).toBe(false);
  });

  it("rejects an expired cookie", async () => {
    const value = await signBypassCookie(ADMIN, NOW, SECRET);
    expect(await verifyBypassCookie(value, allow, SECRET, NOW + 25 * 3_600_000)).toBe(false);
  });

  it("rejects a validly signed cookie for an address that is not allowlisted", async () => {
    const value = await signBypassCookie(OTHER, NOW, SECRET);
    expect(await verifyBypassCookie(value, allow, SECRET, NOW)).toBe(false);
  });

  it("rejects everything when no secret is configured", async () => {
    const value = await signBypassCookie(ADMIN, NOW, SECRET);
    expect(await verifyBypassCookie(value, allow, "", NOW)).toBe(false);
  });
});
