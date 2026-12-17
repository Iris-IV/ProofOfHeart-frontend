/**
 * Tests for the revenue share slider → basis-point conversion (issue #1974).
 *
 * The UI stores revenue share in integer basis points (1 bps = 0.01 %) and
 * derives the percentage for display / legacy validation as `bps / 100`.
 * This file verifies that conversion, its inverse, and the validator's
 * acceptance / rejection boundaries in bps.
 */
import { validateRevenueShare } from "../../utils/validators";
import { ContractError, ContractErrorException } from "../../utils/contractErrors";
import { MAX_FEE_BPS, BPS_DENOMINATOR } from "../../utils/feeConstants";

// ---------------------------------------------------------------------------
// Pure conversion helpers — inline mirrors of the UI formula so the tests
// document the contract without importing private component state.
// ---------------------------------------------------------------------------

/** Slider bps → display percentage (the formula used in NewCauseClient). */
function bpsToPercentage(bps: number): number {
  return bps / 100;
}

/** Display percentage → bps (inverse). */
function percentageToBps(pct: number): number {
  return Math.round(pct * 100);
}

// ---------------------------------------------------------------------------
// Conversion correctness
// ---------------------------------------------------------------------------

describe("bps ↔ percentage round-trip", () => {
  it.each([
    [1, 0.01],
    [100, 1],
    [500, 5],
    [1000, 10],
    [2500, 25],
    [5000, 50],
  ])("%d bps converts to %d %%", (bps, pct) => {
    expect(bpsToPercentage(bps)).toBeCloseTo(pct, 10);
  });

  it.each([
    [0.01, 1],
    [1, 100],
    [5, 500],
    [10, 1000],
    [25, 2500],
    [50, 5000],
  ])("%d %% converts to %d bps", (pct, bps) => {
    expect(percentageToBps(pct)).toBe(bps);
  });

  it("round-trips typical slider values without floating-point drift", () => {
    for (const bps of [1, 50, 100, 500, 1000, 2500, 5000]) {
      expect(percentageToBps(bpsToPercentage(bps))).toBe(bps);
    }
  });
});

describe("BPS_DENOMINATOR and MAX_FEE_BPS constants", () => {
  it("BPS_DENOMINATOR is 10 000", () => {
    expect(BPS_DENOMINATOR).toBe(10_000);
  });

  it("MAX_FEE_BPS is 5 000 (50%)", () => {
    expect(MAX_FEE_BPS).toBe(5_000);
  });

  it("MAX_FEE_BPS / BPS_DENOMINATOR equals 0.5 (50%)", () => {
    expect(MAX_FEE_BPS / BPS_DENOMINATOR).toBe(0.5);
  });
});

// ---------------------------------------------------------------------------
// validateRevenueShare — boundary conditions in bps
// ---------------------------------------------------------------------------

describe("validateRevenueShare", () => {
  describe("valid bps values", () => {
    it("accepts the minimum valid share: 1 bps (0.01%)", () => {
      expect(() => validateRevenueShare(1)).not.toThrow();
    });

    it("accepts the default slider starting value: 500 bps (5%)", () => {
      expect(() => validateRevenueShare(500)).not.toThrow();
    });

    it("accepts the maximum allowed share: MAX_FEE_BPS (50%)", () => {
      expect(() => validateRevenueShare(MAX_FEE_BPS)).not.toThrow();
    });

    it("accepts mid-range values", () => {
      expect(() => validateRevenueShare(1000)).not.toThrow();
      expect(() => validateRevenueShare(2500)).not.toThrow();
    });
  });

  describe("invalid bps values", () => {
    it("rejects 0 bps (no revenue sharing)", () => {
      expect(() => validateRevenueShare(0)).toThrow(
        new ContractErrorException(ContractError.InvalidRevenueShare),
      );
    });

    it("rejects negative bps", () => {
      expect(() => validateRevenueShare(-1)).toThrow(
        new ContractErrorException(ContractError.InvalidRevenueShare),
      );
    });

    it("rejects MAX_FEE_BPS + 1 (one bps over the limit)", () => {
      expect(() => validateRevenueShare(MAX_FEE_BPS + 1)).toThrow(
        new ContractErrorException(ContractError.InvalidRevenueShare),
      );
    });

    it("rejects the full denominator (100%)", () => {
      expect(() => validateRevenueShare(BPS_DENOMINATOR)).toThrow(
        new ContractErrorException(ContractError.InvalidRevenueShare),
      );
    });

    it("rejects values above the full denominator", () => {
      expect(() => validateRevenueShare(10_001)).toThrow(
        new ContractErrorException(ContractError.InvalidRevenueShare),
      );
    });
  });

  describe("boundary pair — one below and one at the limit", () => {
    it("MAX_FEE_BPS is accepted and MAX_FEE_BPS + 1 is rejected", () => {
      expect(() => validateRevenueShare(MAX_FEE_BPS)).not.toThrow();
      expect(() => validateRevenueShare(MAX_FEE_BPS + 1)).toThrow(ContractErrorException);
    });

    it("1 bps is accepted and 0 bps is rejected", () => {
      expect(() => validateRevenueShare(1)).not.toThrow();
      expect(() => validateRevenueShare(0)).toThrow(ContractErrorException);
    });
  });
});
