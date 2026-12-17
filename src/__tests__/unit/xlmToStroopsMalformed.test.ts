/**
 * Tests for xlmToStroops malformed input (issue #1975).
 *
 * xlmToStroops must throw InvalidXlmAmountError for every input that is not a
 * non-negative decimal string with at most seven fractional digits. This file
 * covers all the edge cases that could slip through a naïve regex or cause a
 * SyntaxError in BigInt().
 */
import { xlmToStroops, InvalidXlmAmountError, STROOPS_PER_XLM } from "@/lib/stellarAmount";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function throwsInvalidXlm(input: string): void {
  expect(() => xlmToStroops(input)).toThrow(InvalidXlmAmountError);
}

function parsesTo(input: string, expected: bigint): void {
  expect(xlmToStroops(input)).toBe(expected);
}

// ---------------------------------------------------------------------------
// Malformed inputs — must throw InvalidXlmAmountError
// ---------------------------------------------------------------------------

describe("xlmToStroops — malformed input throws InvalidXlmAmountError", () => {
  describe("sign characters", () => {
    it("rejects explicitly positive (+5)", () => throwsInvalidXlm("+5"));
    it("rejects negative (-1)", () => throwsInvalidXlm("-1"));
    it("rejects negative decimal (-0.5)", () => throwsInvalidXlm("-0.5"));
    it("rejects double-negation (--1)", () => throwsInvalidXlm("--1"));
    it("rejects sign only (+)", () => throwsInvalidXlm("+"));
    it("rejects minus sign only (-)", () => throwsInvalidXlm("-"));
  });

  describe("scientific notation", () => {
    it("rejects 1e3", () => throwsInvalidXlm("1e3"));
    it("rejects 1E3", () => throwsInvalidXlm("1E3"));
    it("rejects 1e+3", () => throwsInvalidXlm("1e+3"));
    it("rejects 1.5e2", () => throwsInvalidXlm("1.5e2"));
  });

  describe("non-numeric characters", () => {
    it("rejects alphabetic input (abc)", () => throwsInvalidXlm("abc"));
    it("rejects mixed alphanumeric (1a)", () => throwsInvalidXlm("1a"));
    it("rejects a string with comma separators (1,000)", () => throwsInvalidXlm("1,000"));
    it("rejects currency symbol prefix ($5)", () => throwsInvalidXlm("$5"));
    it("rejects XLM suffix (5 XLM)", () => throwsInvalidXlm("5 XLM"));
  });

  describe("multiple decimal points", () => {
    it("rejects 1.2.3", () => throwsInvalidXlm("1.2.3"));
    it("rejects trailing dot (1.)", () => {
      // "1." has zero fractional digits — this should be caught by the regex
      // because \d+ after the dot is required.
      throwsInvalidXlm("1.");
    });
    it("rejects leading dot (.5)", () => throwsInvalidXlm(".5"));
  });

  describe("whitespace inside the string", () => {
    it("rejects internal space (1 2)", () => throwsInvalidXlm("1 2"));
    it("rejects tab-separated digits (1\t2)", () => throwsInvalidXlm("1\t2"));
    it("rejects newline-separated digits (1\\n2)", () => throwsInvalidXlm("1\n2"));
  });

  describe("too many fractional digits", () => {
    it("rejects exactly 8 fractional digits (1.12345678)", () => throwsInvalidXlm("1.12345678"));
    it("rejects 9 fractional digits (0.000000001)", () => throwsInvalidXlm("0.000000001"));
    it("rejects many fractional digits (1.00000000000)", () => throwsInvalidXlm("1.00000000000"));
  });

  describe("special numeric strings", () => {
    it("rejects Infinity", () => throwsInvalidXlm("Infinity"));
    it("rejects NaN", () => throwsInvalidXlm("NaN"));
    it("rejects hexadecimal (0xff)", () => throwsInvalidXlm("0xff"));
    it("rejects octal (077)", () => {
      // JavaScript parseInt("077") is 63 in non-strict mode, but BigInt("077")
      // is 77 — ensure xlmToStroops uses the regex and not parseInt.
      // "077" has no decimal, starts with digit — it actually IS valid per the
      // regex (it's just the decimal integer 77). Confirm it parses correctly.
      expect(xlmToStroops("077")).toBe(77n * STROOPS_PER_XLM);
    });
  });

  describe("empty-ish but non-empty inputs", () => {
    it("rejects a bare dot (.)", () => throwsInvalidXlm("."));
    it("rejects only whitespace that trims to dot (. )", () => throwsInvalidXlm(". "));
  });
});

// ---------------------------------------------------------------------------
// Valid inputs — must NOT throw and must return the correct bigint
// ---------------------------------------------------------------------------

describe("xlmToStroops — valid inputs parse correctly", () => {
  it("parses empty string as 0n", () => parsesTo("", 0n));
  it("parses whitespace-only as 0n", () => parsesTo("   ", 0n));
  it("parses '0' as 0n", () => parsesTo("0", 0n));
  it("parses '1' as STROOPS_PER_XLM", () => parsesTo("1", STROOPS_PER_XLM));
  it("parses '1.25' as 12_500_000n", () => parsesTo("1.25", 12_500_000n));
  it("parses '0.0000001' as 1n (minimum positive stroop)", () => parsesTo("0.0000001", 1n));
  it("parses '1.0000001' as 10_000_001n", () => parsesTo("1.0000001", 10_000_001n));
  it("parses '1.2' (pads to 7 digits) as 12_000_000n", () => parsesTo("1.2", 12_000_000n));
  it("accepts leading whitespace that trims to a valid amount", () => parsesTo("  1  ", STROOPS_PER_XLM));
  it("accepts exactly 7 fractional digits", () => parsesTo("1.1234567", 11_234_567n));
});
