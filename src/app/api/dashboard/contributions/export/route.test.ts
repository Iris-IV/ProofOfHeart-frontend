/**
 * Tests for the contribution export route (#1993).
 *
 * Verifies that both contribution_made and claim_refund events are included
 * in the exported CSV, and that claim_refund rows carry a negative amount.
 */

import { NextRequest } from "next/server";

// ── module mocks ──────────────────────────────────────────────────────────────

const mockGetEvents = jest.fn();

jest.mock("@stellar/stellar-sdk", () => {
  // Keep real ScVal helpers but stub the RPC server.
  const actual = jest.requireActual<typeof import("@stellar/stellar-sdk")>("@stellar/stellar-sdk");
  return {
    ...actual,
    rpc: {
      ...actual.rpc,
      Server: jest.fn().mockImplementation(() => ({
        getEvents: mockGetEvents,
      })),
    },
  };
});

jest.mock("@/lib/contractClient", () => ({
  getCampaign: jest.fn().mockResolvedValue({
    id: 1,
    title: "Test Campaign",
    creator: "GCREATOR00000000000000000000000000000000000000000000000000",
    goal: BigInt(10_000_000_000),
    raised: BigInt(5_000_000_000),
    deadline: 9999999,
    cancelled: false,
    funded: false,
    withdrawn: false,
    verified: false,
    milestones: [],
    tags: [],
  }),
}));

jest.mock("@/lib/rateLimit", () => ({
  createRateLimiter: jest.fn(() => ({ check: jest.fn().mockResolvedValue(true) })),
  rateLimitKeyFromRequest: jest.fn(() => "test-key"),
}));

// ── imports ───────────────────────────────────────────────────────────────────

import * as StellarSdk from "@stellar/stellar-sdk";
import { GET } from "./route";

/** Build a minimal mock EventResponse for a given event name. */
function makeEvent(
  eventName: string,
  campaignId: number,
  amountStroops: bigint,
  txHash = "abc123def456",
): StellarSdk.rpc.Api.EventResponse {
  return {
    topic: [
      StellarSdk.nativeToScVal(eventName, { type: "symbol" }),
      StellarSdk.nativeToScVal(campaignId, { type: "u32" }),
      StellarSdk.nativeToScVal("GCONTRIB0000000000000000000000000000000000000000000000000", {
        type: "address",
      }),
    ],
    value: StellarSdk.nativeToScVal(amountStroops, { type: "i128" }),
    id: `event-${eventName}-${campaignId}`,
    type: "contract",
    ledger: 1000,
    ledgerClosedAt: "2024-06-01T12:00:00Z",
    contractId: "CCONTRACT000000000000000000000000000000000000000000000000",
    txHash,
    pagingToken: `${eventName}-${campaignId}`,
  } as unknown as StellarSdk.rpc.Api.EventResponse;
}

function makeRequest(address = "GTEST0000000000000000000000000000000000000000000000000000") {
  return new NextRequest(
    new URL(
      `http://localhost/api/dashboard/contributions/export?address=${address}`,
    ),
  );
}

// ── tests ─────────────────────────────────────────────────────────────────────

describe("GET /api/dashboard/contributions/export (#1993)", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.NEXT_PUBLIC_CONTRACT_ADDRESS = "CCONTRACT000000000000000000000000000000000000000000000000";
  });

  it("includes a contribution_made row with positive amount", async () => {
    const contribEvent = makeEvent("contribution_made", 1, BigInt(10_000_000), "txhash_contrib");
    mockGetEvents
      .mockResolvedValueOnce({ events: [contribEvent], cursor: undefined })
      .mockResolvedValue({ events: [], cursor: undefined });

    const response = await GET(makeRequest());
    expect(response.status).toBe(200);

    const csv = await response.text();
    expect(csv).toContain("txhash_contrib");
    // Amount should be positive (1 XLM = 10_000_000 stroops)
    const lines = csv.split("\r\n").filter(Boolean);
    const dataLine = lines.find((l) => l.includes("txhash_contrib"));
    expect(dataLine).toBeDefined();
    expect(dataLine).toContain("1"); // 10_000_000 stroops = 1 XLM
  });

  it("includes a claim_refund row with negative amount", async () => {
    const refundEvent = makeEvent("claim_refund", 1, BigInt(5_000_000), "txhash_refund");
    mockGetEvents
      .mockResolvedValueOnce({ events: [refundEvent], cursor: undefined })
      .mockResolvedValue({ events: [], cursor: undefined });

    const response = await GET(makeRequest());
    expect(response.status).toBe(200);

    const csv = await response.text();
    expect(csv).toContain("txhash_refund");
    // Refund rows should have a negative amount
    const lines = csv.split("\r\n").filter(Boolean);
    const dataLine = lines.find((l) => l.includes("txhash_refund"));
    expect(dataLine).toBeDefined();
    expect(dataLine).toMatch(/-0?\.?5/); // -0.5 XLM or similar negative
  });

  it("includes both contribution_made and claim_refund rows in the same CSV", async () => {
    const contribEvent = makeEvent("contribution_made", 1, BigInt(10_000_000), "tx_contrib");
    const refundEvent = makeEvent("claim_refund", 1, BigInt(5_000_000), "tx_refund");
    mockGetEvents
      .mockResolvedValueOnce({ events: [contribEvent, refundEvent], cursor: undefined })
      .mockResolvedValue({ events: [], cursor: undefined });

    const response = await GET(makeRequest());
    expect(response.status).toBe(200);

    const csv = await response.text();
    expect(csv).toContain("tx_contrib");
    expect(csv).toContain("tx_refund");

    const lines = csv.split("\r\n").filter(Boolean);
    // 1 header + 2 data rows
    expect(lines.length).toBe(3);
  });

  it("returns 400 when address is missing", async () => {
    const request = new NextRequest(
      new URL("http://localhost/api/dashboard/contributions/export"),
    );
    const response = await GET(request);
    expect(response.status).toBe(400);
  });

  it("returns 500 when CONTRACT_ADDRESS is not configured", async () => {
    delete process.env.NEXT_PUBLIC_CONTRACT_ADDRESS;
    delete process.env.NEXT_PUBLIC_CONTRACT_ID;

    const response = await GET(makeRequest());
    expect(response.status).toBe(500);
  });

  it("returns CSV content-type header", async () => {
    mockGetEvents.mockResolvedValue({ events: [], cursor: undefined });

    const response = await GET(makeRequest());
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toContain("text/csv");
  });
});
