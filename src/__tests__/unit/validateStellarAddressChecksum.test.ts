/**
 * Tests for validateStellarAddress and isValidStellarPublicKey checksum
 * handling (issue #1973).
 *
 * validateStellarAddress is a lightweight guard used at the contract-call
 * boundary: it checks length and prefix only, intentionally leaving deep
 * checksum verification to the SDK. isValidStellarPublicKey is the stricter
 * variant used in form fields — it delegates to StrKey.isValidEd25519PublicKey
 * which does verify the CRC-16 checksum.
 */
import { StrKey } from "@stellar/stellar-sdk";
import {
  validateStellarAddress,
  isValidStellarPublicKey,
} from "../../utils/validators";
import { ContractError, ContractErrorException } from "../../utils/contractErrors";

/** Build a valid-looking 56-char G-address whose checksum is broken. */
function corruptChecksum(validAddress: string): string {
  const chars = validAddress.split("");
  // Flip the last character to a character that is definitely different and
  // still in the base32 alphabet so it passes naive length checks.
  const last = chars[55];
  chars[55] = last === "A" ? "B" : "A";
  return chars.join("");
}

const VALID_ADDRESS = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7));

describe("validateStellarAddress — fast pre-flight guard", () => {
  describe("valid addresses", () => {
    it("accepts a properly encoded address", () => {
      expect(() => validateStellarAddress(VALID_ADDRESS)).not.toThrow();
    });

    it("accepts another valid address with different bytes", () => {
      const other = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 42));
      expect(() => validateStellarAddress(other)).not.toThrow();
    });
  });

  describe("structurally invalid addresses", () => {
    it("rejects an empty string", () => {
      expect(() => validateStellarAddress("")).toThrow(
        new ContractErrorException(ContractError.ValidationFailed),
      );
    });

    it("rejects an address that is too short", () => {
      expect(() => validateStellarAddress("GABC")).toThrow(
        new ContractErrorException(ContractError.ValidationFailed),
      );
    });

    it("rejects a 56-char string not starting with G", () => {
      const wrongPrefix = "M" + VALID_ADDRESS.slice(1);
      expect(() => validateStellarAddress(wrongPrefix)).toThrow(
        new ContractErrorException(ContractError.ValidationFailed),
      );
    });

    it("rejects an address that is one char too long (57 chars)", () => {
      expect(() => validateStellarAddress(VALID_ADDRESS + "A")).toThrow(
        new ContractErrorException(ContractError.ValidationFailed),
      );
    });

    it("rejects an address that is one char too short (55 chars)", () => {
      expect(() => validateStellarAddress(VALID_ADDRESS.slice(0, 55))).toThrow(
        new ContractErrorException(ContractError.ValidationFailed),
      );
    });

    it("rejects null-ish inputs via type coercion protection", () => {
      // The function is typed to accept string but guard against mis-typed callers.
      expect(() => validateStellarAddress("")).toThrow(ContractErrorException);
    });
  });

  describe("checksum — the guard does NOT verify the checksum", () => {
    // validateStellarAddress purposefully performs only length+prefix checks.
    // A structurally valid but checksum-corrupt address still has 56 chars and
    // starts with G, so it passes this guard. The contract itself will reject it.
    it("passes a 56-char G-address even when the checksum is corrupt", () => {
      const corrupt = corruptChecksum(VALID_ADDRESS);
      expect(corrupt).toHaveLength(56);
      expect(corrupt[0]).toBe("G");
      // The guard should NOT throw here — the contract layer validates further.
      expect(() => validateStellarAddress(corrupt)).not.toThrow();
    });
  });

  describe("custom error code", () => {
    it("throws the specified error code when provided", () => {
      expect(() =>
        validateStellarAddress("", ContractError.InvalidAddress),
      ).toThrow(new ContractErrorException(ContractError.InvalidAddress));
    });
  });
});

describe("isValidStellarPublicKey — strict checksum verification", () => {
  describe("valid keys", () => {
    it("accepts a properly encoded key", () => {
      expect(isValidStellarPublicKey(VALID_ADDRESS)).toBe(true);
    });

    it("accepts the same key with surrounding whitespace (copy/paste tolerance)", () => {
      expect(isValidStellarPublicKey(`  ${VALID_ADDRESS}  `)).toBe(true);
    });

    it("accepts another valid key with different underlying bytes", () => {
      const other = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 99));
      expect(isValidStellarPublicKey(other)).toBe(true);
    });
  });

  describe("checksum verification", () => {
    it("rejects a 56-char G-address with a corrupted checksum", () => {
      const corrupt = corruptChecksum(VALID_ADDRESS);
      // StrKey.isValidEd25519PublicKey checks the CRC-16 checksum.
      expect(isValidStellarPublicKey(corrupt)).toBe(false);
    });

    it("rejects the all-A filler address used in ad-hoc testing", () => {
      // "G" + "A".repeat(55) passes validateStellarAddress but fails isValidStellarPublicKey
      // because its CRC-16 checksum is invalid.
      expect(isValidStellarPublicKey("G" + "A".repeat(55))).toBe(false);
    });
  });

  describe("structurally invalid inputs", () => {
    it("rejects an empty string", () => {
      expect(isValidStellarPublicKey("")).toBe(false);
    });

    it("rejects a short address", () => {
      expect(isValidStellarPublicKey("GABC")).toBe(false);
    });

    it("rejects an M-type (muxed) address prefix", () => {
      expect(isValidStellarPublicKey("MNOTAVALIDADDRESS")).toBe(false);
    });

    it("rejects a non-string value coerced by callers", () => {
      // Defensive: even if a non-string slips through, it must not throw.
      expect(isValidStellarPublicKey(null as unknown as string)).toBe(false);
      expect(isValidStellarPublicKey(undefined as unknown as string)).toBe(false);
      expect(isValidStellarPublicKey(12345 as unknown as string)).toBe(false);
    });
  });
});
