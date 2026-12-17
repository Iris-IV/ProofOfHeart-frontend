/**
 * #1957 — every sendTransaction status is handled, not just the happy path.
 *
 * PENDING and DUPLICATE are accepted and confirmed by hash.
 * TRY_AGAIN_LATER is retried, then fails without polling.
 * ERROR fails immediately and never calls getTransaction.
 */

const SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

type SendStatus = "PENDING" | "DUPLICATE" | "TRY_AGAIN_LATER" | "ERROR";

interface SendResponse {
  status: SendStatus;
  hash?: string;
  errorResult?: string;
}

async function loadClient(responses: SendResponse[]) {
  jest.resetModules();
  process.env.NEXT_PUBLIC_USE_MOCKS = "false";
  process.env.NEXT_PUBLIC_CONTRACT_ADDRESS = "CCONTRACT";
  process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
  process.env.NEXT_PUBLIC_SOROBAN_RPC_URL = "https://example-rpc.invalid";
  delete process.env.NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_URL;

  let cursor = 0;
  const mockServer = {
    getAccount: jest.fn((publicKey: string) =>
      Promise.resolve({
        accountId: () => publicKey,
        sequenceNumber: () => "1",
      }),
    ),
    getFeeStats: jest.fn(() => Promise.reject(new Error("fee stats unavailable"))),
    simulateTransaction: jest.fn(() => Promise.resolve({ result: { retval: null } })),
    sendTransaction: jest.fn(() => {
      const next = responses[Math.min(cursor, responses.length - 1)];
      cursor += 1;
      return Promise.resolve(next);
    }),
    getTransaction: jest.fn((hash: string) =>
      Promise.resolve({
        status: "SUCCESS",
        txHash: hash,
      }),
    ),
  };

  class MockServer {
    constructor() {
      return mockServer;
    }
  }

  class MockAccount {
    constructor(
      private readonly id: string,
      private readonly sequence: string,
    ) {}

    accountId() {
      return this.id;
    }

    sequenceNumber() {
      return this.sequence;
    }
  }

  class MockTransactionBuilder {
    addOperation() {
      return this;
    }
    addMemo() {
      return this;
    }
    setTimeout() {
      return this;
    }
    build() {
      return { toXDR: () => "unsigned-xdr", fee: "100" };
    }
    static fromXDR() {
      return { signatures: [] };
    }
  }

  jest.doMock("@stellar/stellar-sdk", () => ({
    BASE_FEE: "100",
    Account: MockAccount,
    Address: class {},
    Contract: class {
      call() {
        return {};
      }
    },
    Memo: { text: (value: string) => value },
    Transaction: class {},
    TransactionBuilder: MockTransactionBuilder,
    nativeToScVal: (value: unknown) => value,
    scValToBigInt: () => 0n,
    rpc: {
      Server: MockServer,
      Api: {
        isSimulationError: () => false,
      },
      assembleTransaction: () => ({
        build: () => ({ toXDR: () => "prepared-xdr", fee: "100" }),
      }),
    },
    xdr: {},
  }));

  jest.doMock("@stellar/freighter-api", () => ({
    getAddress: jest.fn(() => Promise.resolve({ address: SOURCE })),
    signTransaction: jest.fn(() => Promise.resolve({ signedTxXdr: "signed-xdr" })),
  }));

  const module = await import("@/lib/contractClient");
  return { buildAndSubmitTransaction: module.buildAndSubmitTransaction, mockServer };
}

function submit(
  buildAndSubmitTransaction: Awaited<ReturnType<typeof loadClient>>["buildAndSubmitTransaction"],
) {
  const phases: string[] = [];
  const result = buildAndSubmitTransaction(SOURCE, {} as never, {
    operation: "pause",
    timeoutMs: 1_000,
    onStatus: (update) => phases.push(update.phase),
  });
  return { result, phases };
}

describe("sendTransaction statuses (#1957)", () => {
  afterEach(() => {
    jest.resetModules();
    jest.clearAllMocks();
  });

  it("confirms a PENDING submission by polling getTransaction", async () => {
    const { buildAndSubmitTransaction, mockServer } = await loadClient([
      { status: "PENDING", hash: "hash-pending" },
    ]);
    const { result, phases } = submit(buildAndSubmitTransaction);

    await expect(result).resolves.toEqual({ status: "SUCCESS", txHash: "hash-pending" });
    expect(mockServer.sendTransaction).toHaveBeenCalledTimes(1);
    expect(mockServer.getTransaction).toHaveBeenCalledWith("hash-pending");
    expect(phases).toEqual([
      "building",
      "building",
      "signing",
      "submitting",
      "confirming",
      "confirmed",
    ]);
  });

  it("treats DUPLICATE as the same envelope and confirms that hash", async () => {
    const { buildAndSubmitTransaction, mockServer } = await loadClient([
      { status: "DUPLICATE", hash: "hash-duplicate" },
    ]);
    const { result, phases } = submit(buildAndSubmitTransaction);

    await expect(result).resolves.toEqual({ status: "SUCCESS", txHash: "hash-duplicate" });
    expect(mockServer.sendTransaction).toHaveBeenCalledTimes(1);
    expect(mockServer.getTransaction).toHaveBeenCalledTimes(1);
    expect(mockServer.getTransaction).toHaveBeenCalledWith("hash-duplicate");
    expect(phases).toContain("confirming");
    expect(phases).toContain("confirmed");
    expect(phases).not.toContain("failed");
  });

  it("fails an ERROR submission immediately and does not poll", async () => {
    const { buildAndSubmitTransaction, mockServer } = await loadClient([
      { status: "ERROR", hash: "hash-error" },
    ]);
    const { result, phases } = submit(buildAndSubmitTransaction);

    await expect(result).rejects.toThrow("Transaction submission failed.");
    expect(mockServer.sendTransaction).toHaveBeenCalledTimes(1);
    expect(mockServer.getTransaction).not.toHaveBeenCalled();
    expect(phases).toContain("failed");
    expect(phases).not.toContain("confirming");
  });

  it("retries TRY_AGAIN_LATER and confirms once the node accepts the envelope", async () => {
    const { buildAndSubmitTransaction, mockServer } = await loadClient([
      { status: "TRY_AGAIN_LATER", hash: "hash-later" },
      { status: "PENDING", hash: "hash-later" },
    ]);
    const { result, phases } = submit(buildAndSubmitTransaction);

    await expect(result).resolves.toEqual({ status: "SUCCESS", txHash: "hash-later" });
    expect(mockServer.sendTransaction).toHaveBeenCalledTimes(2);
    expect(mockServer.getTransaction).toHaveBeenCalledTimes(1);
    expect(phases).toContain("confirmed");
    expect(phases).not.toContain("failed");
  });

  it("stops after TRY_AGAIN_LATER retries are exhausted and does not poll", async () => {
    const { buildAndSubmitTransaction, mockServer } = await loadClient([
      { status: "TRY_AGAIN_LATER" },
    ]);
    const { result, phases } = submit(buildAndSubmitTransaction);

    await expect(result).rejects.toThrow(/too congested/i);
    // Initial attempt plus one retry per backoff delay (100, 200, 400).
    expect(mockServer.sendTransaction).toHaveBeenCalledTimes(4);
    expect(mockServer.getTransaction).not.toHaveBeenCalled();
    expect(phases).toContain("failed");
    expect(phases).not.toContain("confirming");
  }, 10_000);
});
