/**
 * Unit tests for adminAuth helpers (#1988).
 *
 * verifySignedActor and requireAdmin are the building blocks that protect
 * GET /api/reports and PATCH /api/reports/[reportId]. Testing them in
 * isolation makes it easy to reason about each failure mode.
 */

import { Keypair } from "@stellar/stellar-sdk";
import {
  signedRequestMessage,
  SIGNED_REQUEST_WINDOW_MS,
  verifySignedActor,
  requireAdmin,
} from "./adminAuth";
import { NextRequest } from "next/server";

jest.mock("@/lib/contractClient", () => ({
  getAdmin: jest.fn().mockResolvedValue(null),
}));

const KP = Keypair.random();
const ADMIN_KP = Keypair.random();

function makeSignedRequest(
  keypair: Keypair,
  method: string,
  url: string,
  overrides: Partial<{
    timestamp: string;
    nonce: string;
    address: string;
    skipSignature: boolean;
  }> = {},
): Request {
  const timestamp = overrides.timestamp ?? String(Date.now());
  const nonce = overrides.nonce ?? `n-${Math.random().toString(36).slice(2)}`;
  const address = overrides.address ?? keypair.publicKey();
  const path = new URL(url).pathname;
  const message = signedRequestMessage(method, path, timestamp, nonce);
  const signature = overrides.skipSignature
    ? "invalidsig"
    : keypair.sign(Buffer.from(message, "utf8")).toString("base64");
  return new NextRequest(new URL(url), {
    method,
    headers: {
      "x-actor-address": address,
      "x-actor-timestamp": timestamp,
      "x-actor-nonce": nonce,
      "x-actor-signature": signature,
    },
  });
}

describe("verifySignedActor", () => {
  it("returns the signer address for a fresh, valid request", async () => {
    const req = makeSignedRequest(KP, "GET", "http://localhost/api/reports");
    expect(await verifySignedActor(req)).toBe(KP.publicKey());
  });

  it("returns null when any required header is missing", async () => {
    const req = new NextRequest(new URL("http://localhost/api/reports"), {
      method: "GET",
      headers: { "x-actor-address": KP.publicKey() },
    });
    expect(await verifySignedActor(req)).toBeNull();
  });

  it("returns null for a request timestamped before the window", async () => {
    const stale = String(Date.now() - SIGNED_REQUEST_WINDOW_MS - 1_000);
    const req = makeSignedRequest(KP, "GET", "http://localhost/api/reports", {
      timestamp: stale,
    });
    expect(await verifySignedActor(req)).toBeNull();
  });

  it("returns null for an invalid (non-strkey) address", async () => {
    const req = makeSignedRequest(KP, "GET", "http://localhost/api/reports", {
      address: "not-a-stellar-key",
    });
    expect(await verifySignedActor(req)).toBeNull();
  });

  it("returns null when the signature is wrong", async () => {
    const req = makeSignedRequest(KP, "GET", "http://localhost/api/reports", {
      skipSignature: true,
    });
    expect(await verifySignedActor(req)).toBeNull();
  });

  it("returns null on a replayed nonce", async () => {
    // Both requests use the exact same nonce.
    const nonce = "fixed-nonce-replay";
    const r1 = makeSignedRequest(KP, "GET", "http://localhost/api/reports", { nonce });
    const r2 = makeSignedRequest(KP, "GET", "http://localhost/api/reports", { nonce });
    expect(await verifySignedActor(r1)).toBe(KP.publicKey());
    expect(await verifySignedActor(r2)).toBeNull();
  });
});

describe("requireAdmin", () => {
  beforeEach(() => {
    process.env.PLATFORM_ADMIN_ADDRESS = ADMIN_KP.publicKey();
  });

  afterEach(() => {
    delete process.env.PLATFORM_ADMIN_ADDRESS;
  });

  it("returns ok:true for a valid admin request", async () => {
    const req = makeSignedRequest(ADMIN_KP, "GET", "http://localhost/api/reports");
    const result = await requireAdmin(req);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.address).toBe(ADMIN_KP.publicKey());
  });

  it("returns ok:false with 401 when headers are missing", async () => {
    const req = new NextRequest(new URL("http://localhost/api/reports"), { method: "GET" });
    const result = await requireAdmin(req);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(401);
  });

  it("returns ok:false with 403 when signer is not the admin", async () => {
    const req = makeSignedRequest(KP, "GET", "http://localhost/api/reports");
    const result = await requireAdmin(req);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.response.status).toBe(403);
  });
});
