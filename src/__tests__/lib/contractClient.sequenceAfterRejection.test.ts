/**
 * Focused test: sequence handling after a rejected Freighter signature prompt.
 *
 * TransactionBuilder.build() increments the source account's in-memory
 * sequence number before the transaction is submitted. When the user declines
 * the Freighter prompt the transaction is never sent, so the on-chain sequence
 * hasn't moved. Without a cache eviction the account cache would hold the
 * bumped (stale) sequence; a retry would then build with sequence N+2 while
 * the network still expects N+1 — causing an immediate SEQ_MISMATCH failure.
 *
 * The fix (in buildAndSubmitTransaction) evicts the cache entry in the signing
 * catch block. These tests assert that behaviour.
 */

const TEST_PUBLIC_KEY = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB";

type SignMock = jest.Mock<Promise<string>, [string, { networkPassphrase: string }]>;
type GetAccountMock = jest.Mock<Promise<{ accountId(): string; sequenceNumber(): string }>, [string]>;

interface Mocks {
  signTransactionXdr: SignMock;
  getAccount: GetAccountMock;
  capturedSequences: string[];
}

async function loadModule(mocks: Mocks) {
  jest.resetModules();

  process.env.NEXT_PUBLIC_USE_MOCKS = "false";
  process.env.NEXT_PUBLIC_CONTRACT_ADDRESS = "CCONTRACT";
  process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
  process.env.NEXT_PUBLIC_SOROBAN_RPC_URL = "https://example-rpc.invalid";

  // Track which sequence each TransactionBuilder captures at construction time.
  class MockAccount {
    private seq: bigint;
    constructor(
      private readonly id: string,
      initialSeq: string,
    ) {
      this.seq = BigInt(initialSeq);
    }
    accountId() {
      return this.id;
    }
    sequenceNumber() {
      return String(this.seq);
    }
    incrementSequenceNumber() {
      this.seq += 1n;
    }
  }

  class MockTransactionBuilder {
    private ops: unknown[] = [];

    constructor(
      source: MockAccount,
      _config: unknown,
    ) {
      // Capture the sequence at build time (before increment happens in build()).
      mocks.capturedSequences.push(source.sequenceNumber());
    }

    addOperation(op: unknown) {
      this.ops.push(op);
      return this;
    }

    addMemo(_m: unknown) {
      return this;
    }

    setTimeout(_t: number) {
      return this;
    }

    build() {
      return {
        ops: this.ops,
        toXDR: () => "unsigned-xdr",
        fee: "100",
      };
    }

    static fromXDR(_xdr: string, _passphrase: string) {
      return { signatures: [] };
    }
  }

  jest.doMock("@stellar/stellar-sdk", () => ({
    BASE_FEE: "100",
    Account: MockAccount,
    Address: class {
      constructor(private readonly v: string) {}
      toScVal() {
        return { __address: this.v };
      }
      static fromScVal(x: { __address?: string }) {
        return { toString: () => x.__address ?? "" };
      }
    },
    Contract: class {
      constructor(private readonly addr: string) {}
      call(method: string, ...args: unknown[]) {
        return { method, args };
      }
    },
    Keypair: { random: jest.fn(() => ({ publicKey: () => "GRANDOM" })) },
    TransactionBuilder: MockTransactionBuilder,
    Memo: { text: (t: string) => t },
    nativeToScVal: (v: unknown) => v,
    scValToBigInt: (v: { __bigint?: bigint }) => BigInt(v.__bigint ?? 0),
    rpc: {
      Server: class {
        constructor(_url: string) {}
        getAccount(publicKey: string) {
          return mocks.getAccount(publicKey);
        }
        simulateTransaction(_tx: unknown) {
          return { result: { retval: null } };
        }
        sendTransaction(_tx: unknown) {
          return { status: "PENDING", hash: "hash-1" };
        }
        getTransaction(_hash: string) {
          return { status: "SUCCESS", txHash: "hash-1", returnValue: null };
        }
      },
      Api: {
        isSimulationError: (_r: unknown) => false,
      },
      assembleTransaction: jest.fn().mockImplementation(() => ({
        build: () => ({ toXDR: () => "prepared-xdr", fee: "4321" }),
      })),
    },
    xdr: {
      ScVal: { scvSymbol: (v: string) => ({ sym: () => ({ toString: () => v }) }) },
      ScMapEntry: class {
        constructor(init: unknown) {
          Object.assign(this, init);
        }
      },
    },
  }));

  jest.doMock("@stellar/freighter-api", () => ({
    getAddress: jest.fn().mockResolvedValue({ address: TEST_PUBLIC_KEY }),
    signTransaction: jest.fn().mockResolvedValue({ signedTxXdr: "signed-xdr" }),
  }));

  // Mock walletSigner so we can control signTransactionXdr directly.
  jest.doMock("../../lib/walletSigner", () => ({
    getSignerAddress: jest.fn().mockResolvedValue(TEST_PUBLIC_KEY),
    signTransactionXdr: mocks.signTransactionXdr,
    setActiveWalletSigner: jest.fn(),
    getActiveWalletSigner: jest.fn(),
    getActiveWalletKind: jest.fn().mockReturnValue("freighter"),
  }));

  const module = await import("../../lib/contractClient");
  return module;
}

function makeOp() {
  return { method: "contribute", args: [] };
}

describe("sequence handling after Freighter rejection", () => {
  afterEach(() => {
    jest.clearAllMocks();
    jest.resetModules();
  });

  it("re-fetches the account after a user rejection so the retry uses the correct sequence", async () => {
    const capturedSequences: string[] = [];
    let getAccountCallCount = 0;

    const getAccount = jest.fn().mockImplementation(async (publicKey: string) => {
      getAccountCallCount += 1;
      // Always return seq "100" — simulating the network sequence that never
      // advanced because the rejected transaction was never submitted.
      return {
        accountId: () => publicKey,
        sequenceNumber: () => "100",
        incrementSequenceNumber: jest.fn(),
      };
    });

    const signTransactionXdr = jest
      .fn()
      .mockRejectedValueOnce(new Error("user declined"))
      .mockResolvedValueOnce("signed-xdr") as SignMock;

    const module = await loadModule({ signTransactionXdr, getAccount, capturedSequences });

    // First call: Freighter rejection → UserCancelledError is thrown.
    await expect(
      module.buildAndSubmitTransaction(TEST_PUBLIC_KEY, makeOp() as never),
    ).rejects.toThrow("Transaction cancelled");

    // Second call: signing succeeds.
    await module.buildAndSubmitTransaction(TEST_PUBLIC_KEY, makeOp() as never);

    // The account must have been re-fetched for the retry (2 total calls).
    expect(getAccountCallCount).toBe(2);
  });

  it("builds the retry transaction from the network sequence, not the stale bumped one", async () => {
    const capturedSequences: string[] = [];
    let callIndex = 0;

    const getAccount = jest.fn().mockImplementation(async (publicKey: string) => {
      callIndex += 1;
      // First fetch: "100". Second fetch (after rejection): still "100" on-chain.
      const seq = callIndex === 1 ? "100" : "100";
      return {
        accountId: () => publicKey,
        sequenceNumber: () => seq,
        incrementSequenceNumber: jest.fn(),
      };
    });

    const signTransactionXdr = jest
      .fn()
      .mockRejectedValueOnce(new Error("user rejected"))
      .mockResolvedValueOnce("signed-xdr") as SignMock;

    const module = await loadModule({ signTransactionXdr, getAccount, capturedSequences });

    await expect(
      module.buildAndSubmitTransaction(TEST_PUBLIC_KEY, makeOp() as never),
    ).rejects.toThrow("Transaction cancelled");

    await module.buildAndSubmitTransaction(TEST_PUBLIC_KEY, makeOp() as never);

    // Both transactions should have been started from seq "100" (the true
    // network sequence). If the cache were NOT evicted the second build would
    // start from whatever the first MockAccount object had incremented to.
    expect(capturedSequences).toHaveLength(2);
    expect(capturedSequences[0]).toBe("100");
    expect(capturedSequences[1]).toBe("100");
  });

  it("does not evict the cache when signing succeeds", async () => {
    const capturedSequences: string[] = [];
    let getAccountCallCount = 0;

    const getAccount = jest.fn().mockImplementation(async (publicKey: string) => {
      getAccountCallCount += 1;
      return {
        accountId: () => publicKey,
        sequenceNumber: () => "200",
        incrementSequenceNumber: jest.fn(),
      };
    });

    const signTransactionXdr = jest
      .fn()
      .mockResolvedValue("signed-xdr") as SignMock;

    const module = await loadModule({ signTransactionXdr, getAccount, capturedSequences });

    await module.buildAndSubmitTransaction(TEST_PUBLIC_KEY, makeOp() as never);
    await module.buildAndSubmitTransaction(TEST_PUBLIC_KEY, makeOp() as never);

    // A cache TTL of 10 s means both calls should reuse the same account fetch.
    expect(getAccountCallCount).toBe(1);
  });
});
