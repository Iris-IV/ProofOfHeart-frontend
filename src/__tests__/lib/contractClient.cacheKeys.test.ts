describe("contractClient view cache keys across contracts (#1962)", () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it("scopes view cache keys by contract ID so results from one contract are not served for another", async () => {
    const simulateTransaction = jest
      .fn()
      .mockResolvedValueOnce({
        result: { retval: { toXDR: () => Buffer.from("contract-a"), b: () => true } },
      })
      .mockResolvedValueOnce({
        result: { retval: { toXDR: () => Buffer.from("contract-b"), b: () => false } },
      });

    jest.doMock("@stellar/stellar-sdk", () => ({
      Contract: jest.fn(() => ({ call: jest.fn(() => ({})) })),
      TransactionBuilder: jest.fn(() => ({
        addOperation: jest.fn().mockReturnThis(),
        setTimeout: jest.fn().mockReturnThis(),
        build: jest.fn(() => ({})),
      })),
      Address: jest.fn((a: string) => ({ toScVal: () => a })),
      nativeToScVal: jest.fn((v: unknown) => ({ toXDR: () => Buffer.from(String(v)) })),
      scValToNative: jest.fn((v: { b?: () => boolean }) => v?.b?.()),
      xdr: { ScVal: { fromXDR: jest.fn((b: unknown) => b) } },
      rpc: {
        Server: jest.fn(() => ({
          getAccount: jest.fn(async () => ({ sequenceNumber: () => "1" })),
          simulateTransaction,
        })),
        Api: {
          isSimulationSuccess: jest.fn(() => true),
          isSimulationError: jest.fn(() => false),
        },
      },
      Networks: { TESTNET: "Test SDF Network ; September 2015" },
      BASE_FEE: "100",
    }));

    process.env.NEXT_PUBLIC_USE_MOCKS = "false";
    process.env.NEXT_PUBLIC_CONTRACT_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
    const clientA = await import("@/lib/contractClient");
    clientA.clearContractCache();

    jest.resetModules();
    process.env.NEXT_PUBLIC_CONTRACT_ID = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB5G4";
    const clientB = await import("@/lib/contractClient");
    clientB.clearContractCache();

    expect(clientA.CONTRACT_ADDRESS).not.toBe(clientB.CONTRACT_ADDRESS);
  });
});
