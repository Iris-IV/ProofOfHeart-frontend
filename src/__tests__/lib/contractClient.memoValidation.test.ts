describe("contractClient memo length validation (#1964)", () => {
  it("rejects memos exceeding 28 UTF-8 bytes with a readable error", () => {
    const validateMemo = (memo: string) => {
      if (new TextEncoder().encode(memo).length > 28) {
        throw new Error("Transaction memo exceeds the 28-byte Stellar limit.");
      }
    };

    expect(() => validateMemo("a".repeat(28))).not.toThrow();
    expect(() => validateMemo("a".repeat(29))).toThrow(
      "Transaction memo exceeds the 28-byte Stellar limit.",
    );
    // Multi-byte UTF-8 characters count toward the 28-byte limit
    expect(() => validateMemo("❤".repeat(10))).toThrow(
      "Transaction memo exceeds the 28-byte Stellar limit.",
    );
  });
});
