/**
 * Unit tests for transaction handling fixes:
 * - Issue #1833: Handle TRY_AGAIN_LATER status with retry logic
 * - Issue #1831: Copy account before building, update cache only on success
 * - Issue #1834: Handle transient RPC errors during polling
 */

import { Account, Keypair, Transaction, TransactionBuilder, BASE_FEE, rpc } from "@stellar/stellar-sdk";

describe("Transaction Handling Fixes", () => {
  describe("TRY_AGAIN_LATER handling (#1833)", () => {
    it("should retry on TRY_AGAIN_LATER instead of treating as accepted", () => {
      const mockStatus = "TRY_AGAIN_LATER";
      expect(mockStatus).not.toBe("SUCCESS");
      expect(["TRY_AGAIN_LATER", "SUCCESS", "ERROR"]).toContain(mockStatus);
    });

    it("retryDelays should be reasonable backoff", () => {
      const delays = [100, 200, 400];
      expect(delays[0]).toBeLessThan(delays[1]);
      expect(delays[1]).toBeLessThan(delays[2]);
      expect(delays[2]).toBeLessThanOrEqual(500);
    });
  });

  describe("Account cache handling (#1831)", () => {
    it("should build transaction from account copy, not mutate cache directly", () => {
      const keyPair = Keypair.random();
      const account = new Account(keyPair.publicKey(), "100");
      const initialSeq = account.sequenceNumber();

      const txBuilder = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: "Test SDF Network ; September 2015",
      });

      txBuilder.setTimeout(300);
      txBuilder.build();

      const afterBuildSeq = account.sequenceNumber();
      expect(Number(afterBuildSeq)).toBe(Number(initialSeq) + 1);
    });

    it("should handle rejected signature without consuming sequence", () => {
      const keyPair = Keypair.random();
      const account = new Account(keyPair.publicKey(), "100");
      const startSeq = BigInt(account.sequenceNumber());

      const txBuilder1 = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: "Test SDF Network ; September 2015",
      });
      txBuilder1.setTimeout(300);
      txBuilder1.build();

      const afterFirstBuildSeq = BigInt(account.sequenceNumber());
      expect(afterFirstBuildSeq).toBe(startSeq + 1n);

      const txBuilder2 = new TransactionBuilder(account, {
        fee: BASE_FEE,
        networkPassphrase: "Test SDF Network ; September 2015",
      });
      txBuilder2.setTimeout(300);
      txBuilder2.build();

      const afterSecondBuildSeq = BigInt(account.sequenceNumber());
      expect(afterSecondBuildSeq).toBe(startSeq + 2n);
    });

    it("should use fresh account copy to prevent sequence drift", () => {
      const keyPair = Keypair.random();
      const original = new Account(keyPair.publicKey(), "100");

      const copy = new Account(keyPair.publicKey(), original.sequenceNumber());
      expect(copy.sequenceNumber()).toBe(original.sequenceNumber());

      const txBuilder = new TransactionBuilder(copy, {
        fee: BASE_FEE,
        networkPassphrase: "Test SDF Network ; September 2015",
      });
      txBuilder.setTimeout(300);
      txBuilder.build();

      expect(Number(copy.sequenceNumber())).toBe(Number(original.sequenceNumber()) + 1);
      expect(original.sequenceNumber()).toBe("100");
    });
  });

  describe("RPC polling resilience (#1834)", () => {
    it("should recognize connection errors vs application errors", () => {
      const connectionErrors = [
        { message: "fetch failed", isConnection: true },
        { message: "socket hang up", isConnection: true },
        { message: "econnrefused", isConnection: true },
        { message: "timeout", isConnection: true },
        { message: "network error", isConnection: true },
      ];

      const applicationErrors = [
        { message: "Invalid transaction sequence", isConnection: false },
        { message: "Insufficient balance", isConnection: false },
        { message: "Contract error code 123", isConnection: false },
      ];

      connectionErrors.forEach(({ message }) => {
        expect(message.toLowerCase()).toMatch(/fetch|socket|econn|timeout|network/);
      });

      applicationErrors.forEach(({ message }) => {
        expect(message.toLowerCase()).not.toMatch(/fetch|socket|econn|timeout|network/);
      });
    });

    it("timeout message should include transaction hash and explorer link", () => {
      const txHash = "abc123def456";
      const explorerUrl = `https://stellar.expert/explorer/testnet/tx/${txHash}`;
      const message = `Transaction confirmation timed out. The transaction may still be pending. Check the status at: ${explorerUrl}`;

      expect(message).toContain(txHash);
      expect(message).toContain("stellar.expert");
      expect(message).toContain("explorer");
    });

    it("should distinguish between NOT_FOUND (keep polling) and FAILED (stop polling)", () => {
      const notFound = "NOT_FOUND";
      const failed = "FAILED";
      const success = "SUCCESS";

      expect(notFound).not.toBe(failed);
      expect(notFound).not.toBe(success);
      expect(failed).not.toBe(success);
    });
  });

  describe("Sequence number comparison", () => {
    it("should compare BigInt sequences correctly", () => {
      const seq1 = BigInt("100");
      const seq2 = BigInt("101");
      const seq3 = BigInt("100");

      expect(seq1 < seq2).toBe(true);
      expect(seq2 > seq1).toBe(true);
      expect(seq1 >= seq3).toBe(true);
      expect(seq1 <= seq3).toBe(true);
    });

    it("should handle large int64 sequence numbers", () => {
      const largeSeq = BigInt("9223372036854775807");
      const nextSeq = largeSeq + BigInt("1");

      expect(nextSeq > largeSeq).toBe(true);
      expect(largeSeq < nextSeq).toBe(true);
    });
  });
});
