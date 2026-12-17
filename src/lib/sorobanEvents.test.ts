/**
 * Unit tests for sorobanEvents helpers (#1993).
 *
 * Locks in that parseContributionAmount extracts the correct amount from
 * both contribution_made and claim_refund event payloads.
 */

import * as StellarSdk from "@stellar/stellar-sdk";
import { parseContributionAmount } from "./sorobanEvents";

function makeEvent(amountStroops: bigint): StellarSdk.rpc.Api.EventResponse {
  return {
    topic: [],
    value: StellarSdk.nativeToScVal(amountStroops, { type: "i128" }),
    id: "evt-1",
    type: "contract",
    ledger: 1,
    ledgerClosedAt: "2024-01-01T00:00:00Z",
    contractId: "C000",
    txHash: "txhash",
    pagingToken: "1",
  } as unknown as StellarSdk.rpc.Api.EventResponse;
}

describe("parseContributionAmount (#1993)", () => {
  it("parses amount from a contribution_made event payload", () => {
    const event = makeEvent(BigInt(10_000_000));
    expect(parseContributionAmount(event)).toBe(BigInt(10_000_000));
  });

  it("parses amount from a claim_refund event payload", () => {
    // claim_refund uses the same value encoding; the route negates it after parsing
    const event = makeEvent(BigInt(5_000_000));
    expect(parseContributionAmount(event)).toBe(BigInt(5_000_000));
  });

  it("returns BigInt(0) for a missing or malformed value", () => {
    const event = {
      topic: [],
      value: null,
      id: "evt-bad",
      type: "contract",
    } as unknown as StellarSdk.rpc.Api.EventResponse;
    expect(parseContributionAmount(event)).toBe(BigInt(0));
  });
});
