import { Keypair } from "@stellar/stellar-sdk";
import { buildCommentMessage, verifyCommentSignature } from "./commentSignature";

// Use a fresh in-memory store for each test
jest.mock("./persistentStore", () => {
  const map = new Map<string, unknown>();
  return {
    getKeyValueStore: () => ({
      get: (k: string) => Promise.resolve(map.has(k) ? map.get(k) : null),
      set: (k: string, v: unknown) => { map.set(k, v); return Promise.resolve(); },
      delete: (k: string) => { map.delete(k); return Promise.resolve(); },
    }),
  };
});

function makeParams(keypair: Keypair, overrides: Record<string, unknown> = {}) {
  const campaignId = 1;
  const content = "Hello";
  const timestamp = Date.now();
  const nonce = Math.random().toString(36).slice(2);
  const message = buildCommentMessage({ campaignId, content, timestamp, nonce });
  const signature = keypair.sign(Buffer.from(message, "utf8")).toString("base64");
  return {
    campaignId,
    content,
    authorAddress: keypair.publicKey(),
    timestamp,
    nonce,
    signature,
    ...overrides,
  };
}

describe("verifyCommentSignature (#1799)", () => {
  const keypair = Keypair.random();

  it("accepts a valid signature", async () => {
    const result = await verifyCommentSignature(makeParams(keypair));
    expect(result.ok).toBe(true);
  });

  it("rejects when signature is forged (wrong keypair)", async () => {
    const attacker = Keypair.random();
    const params = makeParams(keypair);
    // attacker signs but authorAddress belongs to keypair
    const fakeMessage = buildCommentMessage({
      campaignId: params.campaignId,
      content: params.content,
      timestamp: params.timestamp,
      nonce: params.nonce,
    });
    const result = await verifyCommentSignature({
      ...params,
      signature: attacker.sign(Buffer.from(fakeMessage, "utf8")).toString("base64"),
    });
    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toBe("invalid_signature");
  });

  it("rejects a stale timestamp (> 5 min ago)", async () => {
    const staleTimestamp = Date.now() - 6 * 60 * 1000;
    const result = await verifyCommentSignature(makeParams(keypair, { timestamp: staleTimestamp }));
    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toBe("stale_timestamp");
  });

  it("rejects a future timestamp (> 5 min ahead)", async () => {
    const futureTimestamp = Date.now() + 6 * 60 * 1000;
    const result = await verifyCommentSignature(makeParams(keypair, { timestamp: futureTimestamp }));
    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toBe("stale_timestamp");
  });

  it("rejects a replayed nonce", async () => {
    const params = makeParams(keypair);
    const first = await verifyCommentSignature(params);
    expect(first.ok).toBe(true);
    // Replay the exact same params (same nonce)
    const second = await verifyCommentSignature(params);
    expect(second.ok).toBe(false);
    expect((second as { reason: string }).reason).toBe("replayed_nonce");
  });

  it("rejects when signature field is missing", async () => {
    const result = await verifyCommentSignature(makeParams(keypair, { signature: "" }));
    expect(result.ok).toBe(false);
    expect((result as { reason: string }).reason).toBe("missing_fields");
  });
});
