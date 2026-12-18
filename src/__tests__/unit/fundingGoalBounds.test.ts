/**
 * Tests for funding goal bounds validation (issue #1972).
 *
 * Covers fundingGoalBoundsError and the validateFundingGoal overload that
 * accepts admin-adjusted limits so the UI can surface a human-readable
 * message before submitting to the contract.
 */
import {
  fundingGoalBoundsError,
  validateFundingGoal,
  formatGoalStroops,
  type FundingGoalLimits,
} from "../../utils/validators";
import { ContractError, ContractErrorException } from "../../utils/contractErrors";

const LIMITS: FundingGoalLimits = { min: 1_000_000n, max: 100_000_000_000n }; // 0.1 XLM – 10 000 XLM

describe("fundingGoalBoundsError", () => {
  it("returns null when goal equals minimum boundary", () => {
    expect(fundingGoalBoundsError(LIMITS.min, LIMITS)).toBeNull();
  });

  it("returns null when goal equals maximum boundary", () => {
    expect(fundingGoalBoundsError(LIMITS.max, LIMITS)).toBeNull();
  });

  it("returns null for a goal in the middle of the range", () => {
    expect(fundingGoalBoundsError(50_000_000_000n, LIMITS)).toBeNull();
  });

  it("returns an error string when goal is one stroop below minimum", () => {
    const err = fundingGoalBoundsError(LIMITS.min - 1n, LIMITS);
    expect(err).not.toBeNull();
    // The message should quote the XLM representation of the min bound.
    expect(err).toContain(formatGoalStroops(LIMITS.min));
  });

  it("returns an error string when goal is one stroop above maximum", () => {
    const err = fundingGoalBoundsError(LIMITS.max + 1n, LIMITS);
    expect(err).not.toBeNull();
    expect(err).toContain(formatGoalStroops(LIMITS.max));
  });

  it("returns an error string for zero", () => {
    expect(fundingGoalBoundsError(0n, LIMITS)).not.toBeNull();
  });

  it("includes both bounds in the error message so the user knows the range", () => {
    const err = fundingGoalBoundsError(0n, LIMITS);
    expect(err).toContain(formatGoalStroops(LIMITS.min));
    expect(err).toContain(formatGoalStroops(LIMITS.max));
  });

  describe("asymmetric admin limits (issue #1759 exact bounds)", () => {
    const narrow: FundingGoalLimits = { min: 200_000n, max: 1_500_000_000n };

    it("accepts the exact minimum", () => {
      expect(fundingGoalBoundsError(200_000n, narrow)).toBeNull();
    });

    it("accepts the exact maximum", () => {
      expect(fundingGoalBoundsError(1_500_000_000n, narrow)).toBeNull();
    });

    it("rejects one stroop below minimum and shows 0.02 XLM in the message", () => {
      const err = fundingGoalBoundsError(199_999n, narrow);
      expect(err).not.toBeNull();
      expect(err).toContain("0.02");
    });

    it("rejects one stroop above maximum and shows 150 XLM in the message", () => {
      const err = fundingGoalBoundsError(1_500_000_001n, narrow);
      expect(err).not.toBeNull();
      expect(err).toContain("150");
    });
  });
});

describe("validateFundingGoal with limits", () => {
  it("does not throw at the minimum bound", () => {
    expect(() => validateFundingGoal(LIMITS.min, LIMITS)).not.toThrow();
  });

  it("does not throw at the maximum bound", () => {
    expect(() => validateFundingGoal(LIMITS.max, LIMITS)).not.toThrow();
  });

  it("throws when goal is below the minimum bound", () => {
    expect(() => validateFundingGoal(LIMITS.min - 1n, LIMITS)).toThrow(Error);
  });

  it("throws when goal is above the maximum bound", () => {
    expect(() => validateFundingGoal(LIMITS.max + 1n, LIMITS)).toThrow(Error);
  });

  it("throws ContractErrorException for zero regardless of limits", () => {
    expect(() => validateFundingGoal(0n, LIMITS)).toThrow(ContractErrorException);
    expect(() => validateFundingGoal(0n, LIMITS)).toThrow(
      new ContractErrorException(ContractError.FundingGoalMustBePositive),
    );
  });

  it("throws for a numeric zero (no limits)", () => {
    expect(() => validateFundingGoal(0)).toThrow(ContractErrorException);
  });

  it("throws for NaN (no limits)", () => {
    expect(() => validateFundingGoal(Number.NaN)).toThrow();
  });

  it("throws for negative numbers (no limits)", () => {
    expect(() => validateFundingGoal(-1)).toThrow(ContractErrorException);
  });

  it("throws when the range error message mentions the XLM representations", () => {
    const limits: FundingGoalLimits = { min: 200_000n, max: 1_500_000_000n };
    expect(() => validateFundingGoal(199_999n, limits)).toThrow(/0\.02/);
    expect(() => validateFundingGoal(1_500_000_001n, limits)).toThrow(/150/);
  });
});

describe("formatGoalStroops", () => {
  it("formats one stroop as 0.0000001", () => {
    expect(formatGoalStroops(1n)).toBe("0.0000001");
  });

  it("formats 10 million stroops as 1", () => {
    expect(formatGoalStroops(10_000_000n)).toBe("1");
  });

  it("formats a fractional amount without trailing zeros", () => {
    expect(formatGoalStroops(100_001n)).toBe("0.0100001");
  });

  it("formats a large round amount", () => {
    expect(formatGoalStroops(1_000_000_000_000n)).toBe("100000");
  });
});
