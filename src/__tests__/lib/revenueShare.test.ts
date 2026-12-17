import {
  creatorClaimableAmount,
  creatorRevenueEntitlement,
  readCreatorClaimed,
  writeCreatorClaimed,
} from "@/lib/revenueShare";

describe("creatorRevenueEntitlement", () => {
  it("is pool × (10,000 − share bps) / 10,000", () => {
    expect(creatorRevenueEntitlement(BigInt(100_000_000), 1000)).toBe(BigInt(90_000_000));
    expect(creatorRevenueEntitlement(BigInt(100_000_000), 0)).toBe(BigInt(100_000_000));
    expect(creatorRevenueEntitlement(BigInt(100_000_000), 10_000)).toBe(BigInt(0));
  });

  it("truncates like the contract's integer division", () => {
    // 7 × 9,999 / 10,000 = 6.9993 -> 6
    expect(creatorRevenueEntitlement(BigInt(7), 1)).toBe(BigInt(6));
  });

  it("never goes negative for out-of-range shares", () => {
    expect(creatorRevenueEntitlement(BigInt(100), 20_000)).toBe(BigInt(0));
  });
});

describe("creatorClaimableAmount", () => {
  it("subtracts what was already claimed and floors at zero", () => {
    expect(creatorClaimableAmount(BigInt(90), BigInt(30))).toBe(BigInt(60));
    expect(creatorClaimableAmount(BigInt(90), BigInt(90))).toBe(BigInt(0));
    expect(creatorClaimableAmount(BigInt(90), BigInt(120))).toBe(BigInt(0));
  });
});

describe("creatorRevenueEntitlement – values above Number.MAX_SAFE_INTEGER (2^53)", () => {
  // 10,000,000,000 XLM in stroops = 100_000_000_000_0000000 — well above 2^53 (9_007_199_254_740_992).
  // BigInt arithmetic must stay exact; Number conversion would corrupt the result.
  const LARGE_POOL = BigInt("100_000_000_000_0000000".replace(/_/g, ""));

  it("retains full precision for a 90% creator share on a large pool", () => {
    // contributor share bps = 1,000 (10%) → creator keeps 9,000 bps (90%)
    const expected = (LARGE_POOL * BigInt(9_000)) / BigInt(10_000);
    expect(creatorRevenueEntitlement(LARGE_POOL, 1_000)).toBe(expected);
    // sanity: result itself is > 2^53
    expect(expected > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
  });

  it("retains full precision for a 50% creator share on a large pool", () => {
    const expected = LARGE_POOL / BigInt(2);
    expect(creatorRevenueEntitlement(LARGE_POOL, 5_000)).toBe(expected);
  });

  it("truncates correctly for a large pool with a 1 bps share (integer division check)", () => {
    // pool = 2^53 + 1 stroops; creator bps = 9,999; result must not overflow into float
    const edgePool = BigInt(Number.MAX_SAFE_INTEGER) + BigInt(1);
    const expected = (edgePool * BigInt(9_999)) / BigInt(10_000);
    expect(creatorRevenueEntitlement(edgePool, 1)).toBe(expected);
  });
});

describe("creatorClaimableAmount – values above Number.MAX_SAFE_INTEGER", () => {
  it("subtracts a large claimed amount precisely", () => {
    const entitlement = BigInt("90_000_000_000_0000000".replace(/_/g, ""));
    const claimed = BigInt("30_000_000_000_0000000".replace(/_/g, ""));
    const expected = entitlement - claimed;
    expect(creatorClaimableAmount(entitlement, claimed)).toBe(expected);
    expect(expected > BigInt(Number.MAX_SAFE_INTEGER)).toBe(true);
  });

  it("floors at zero when already-claimed equals entitlement at large scale", () => {
    const entitlement = BigInt("90_000_000_000_0000000".replace(/_/g, ""));
    expect(creatorClaimableAmount(entitlement, entitlement)).toBe(BigInt(0));
    expect(creatorClaimableAmount(entitlement, entitlement + BigInt(1))).toBe(BigInt(0));
  });
});

describe("creator claimed bookkeeping", () => {
  beforeEach(() => localStorage.clear());

  it("round-trips per wallet and campaign", () => {
    writeCreatorClaimed(7, "GCREATOR", BigInt(123));
    expect(readCreatorClaimed(7, "GCREATOR")).toBe(BigInt(123));
    expect(readCreatorClaimed(8, "GCREATOR")).toBe(BigInt(0));
    expect(readCreatorClaimed(7, "GOTHER")).toBe(BigInt(0));
    expect(readCreatorClaimed(7, null)).toBe(BigInt(0));
  });

  it("ignores corrupt stored values", () => {
    localStorage.setItem("poh_creator_revenue_claimed_GCREATOR_7", "not-a-number");
    expect(readCreatorClaimed(7, "GCREATOR")).toBe(BigInt(0));
  });
});
