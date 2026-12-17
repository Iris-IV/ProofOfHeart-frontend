import { Category } from "@/types";
import { CAMPAIGN_ACTIVE, CAMPAIGN_VALIDATED } from "@/lib/campaignStatusFlags";
import { parseContractError } from "@/utils/contractErrors";

type LoadClientOptions = {
  useMocks: boolean;
  simulateThrow?: Error;
  paused?: boolean;
  creationDisabled?: boolean;
};

const TEST_ADMIN = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAB";
const TEST_USER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC";
const TEST_NEW_ADMIN = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD";

function makeScValHelpers() {
  const scVal = {
    void() {
      return { switch: () => ({ name: "scvVoid" }), toXDR: () => "void" };
    },
    u32(value: number) {
      return { u32: () => value, switch: () => ({ name: "scvU32" }), toXDR: () => `u32:${value}` };
    },
    u64(value: number) {
      return { u64: () => BigInt(value), toXDR: () => `u64:${value}` };
    },
    bool(value: boolean) {
      return { b: () => value, toXDR: () => `bool:${value}` };
    },
    str(value: string) {
      return { str: () => ({ toString: () => value }), toXDR: () => `str:${value}` };
    },
    bigint(value: bigint | number) {
      return { __bigint: BigInt(value), toXDR: () => `i128:${BigInt(value)}` };
    },
    address(value: string) {
      return {
        __address: value,
        switch: () => ({ name: "scvAddress" }),
        toXDR: () => `address:${value}`,
      };
    },
    symbol(value: string) {
      return { sym: () => ({ toString: () => value }), toXDR: () => `symbol:${value}` };
    },
    vec(values: unknown[]) {
      return { vec: () => values, toXDR: () => `vec:${values.length}` };
    },
    bytes(hex: string) {
      return { bytes: () => Buffer.from(hex, "hex"), toXDR: () => `bytes:${hex}` };
    },
    map(fields: Record<string, unknown>) {
      return {
        switch: () => ({ name: "scvMap" }),
        map: () =>
          Object.entries(fields).map(([key, val]) => ({
            key: () => scVal.symbol(key),
            val: () => val,
          })),
      };
    },
  };
  return scVal;
}

type MockMapEntry = { key: { sym: () => { toString: () => string } }; val: unknown };

/** Entries of an ScVal map built by the mocked `xdr.ScVal.scvMap`. */
function mapEntries(scValMap: unknown): MockMapEntry[] {
  return (scValMap as { __map: MockMapEntry[] }).__map;
}

function entryValue(entries: MockMapEntry[], name: string): unknown {
  const entry = entries.find((e) => e.key.sym().toString() === name);
  if (!entry) throw new Error(`missing map key ${name}`);
  return entry.val;
}

function findCreateCall(mockServer: { simulateTransaction: jest.Mock }): unknown[] | undefined {
  return mockServer.simulateTransaction.mock.calls.find(
    ([tx]: [{ ops?: Array<{ method?: string }> }]) => tx.ops?.[0]?.method === "create_campaign",
  );
}

function makeCampaignFixture() {
  const scVal = makeScValHelpers();

  return scVal.map({
    id: scVal.u32(7),
    creator: scVal.address(TEST_ADMIN),
    title: scVal.str("Fixture Campaign"),
    description: scVal.str("Fixture Description"),
    funding_goal: scVal.bigint(500_000_000),
    deadline: scVal.u64(1_900_000_000),
    amount_raised: scVal.bigint(125_000_000),
    // Active + validated. The contract stores lifecycle state as one bitfield.
    status: scVal.u32(CAMPAIGN_ACTIVE | CAMPAIGN_VALIDATED),
    category: scVal.u32(Category.EducationalStartup),
    has_revenue_sharing: scVal.bool(true),
    revenue_share_percentage: scVal.u32(350),
    first_creator: scVal.address(TEST_ADMIN),
    pending_creator: scVal.void(),
    pending_creator_expiry: scVal.u64(0),
    max_contribution_per_user: scVal.bigint(0),
    fee_override: scVal.u32(300),
    deadline_extended: scVal.bool(false),
    effective_amount_raised: scVal.bigint(125_000_000),
    tags: scVal.vec([scVal.str("education"), scVal.str("impact")]),
  });
}

async function loadClient(options: LoadClientOptions) {
  jest.resetModules();
  process.env.NEXT_PUBLIC_USE_MOCKS = options.useMocks ? "true" : "false";
  process.env.NEXT_PUBLIC_CONTRACT_ADDRESS = "CCONTRACT";
  process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE = "Test SDF Network ; September 2015";
  process.env.NEXT_PUBLIC_SOROBAN_RPC_URL = "https://example-rpc.invalid";

  const campaignFixture = makeCampaignFixture();
  const scVal = makeScValHelpers();
  let txCounter = 0;

  const mockServer = {
    getAccount: jest.fn().mockImplementation(async (publicKey: string) => ({
      accountId: () => publicKey,
      sequenceNumber: () => "1",
    })),
    simulateTransaction: jest
      .fn()
      .mockImplementation((tx: { ops?: Array<{ method?: string }> }) => {
        if (options.simulateThrow) {
          throw options.simulateThrow;
        }

        const method = tx.ops?.[0]?.method;
        if (method === "get_campaign_count") return { result: { retval: scVal.u32(1) } };
        if (method === "get_campaign") return { result: { retval: campaignFixture } };
        if (
          method === "list_campaigns" ||
          method === "get_campaigns_by_category" ||
          method === "get_creator_campaigns"
        ) {
          // (Vec<Campaign>, next_cursor): a single short page holding one campaign.
          return {
            result: { retval: scVal.vec([scVal.vec([campaignFixture]), scVal.u32(1)]) },
          };
        }
        if (method === "get_contribution") return { result: { retval: scVal.bigint(100_000_000) } };
        if (method === "get_revenue_pool") return { result: { retval: scVal.bigint(500_000_000) } };
        if (method === "get_revenue_claimed")
          return { result: { retval: scVal.bigint(25_000_000) } };
        if (method === "get_admin") return { result: { retval: scVal.address(TEST_ADMIN) } };
        if (method === "get_token") return { result: { retval: scVal.address(TEST_NEW_ADMIN) } };
        if (method === "get_token_update_delay_secs")
          return { result: { retval: scVal.u64(604800) } };
        if (method === "is_token_allowed") return { result: { retval: scVal.bool(true) } };
        if (method === "get_emergency_withdrawal") {
          return {
            result: {
              retval: scVal.map({
                recipient: scVal.address(TEST_USER),
                proposed_at: scVal.u64(1_800_000_000),
                execute_after: scVal.u64(1_800_604_800),
              }),
            },
          };
        }
        if (method === "get_platform_fee") return { result: { retval: scVal.u32(250) } };
        if (method === "is_paused")
          return { result: { retval: scVal.bool(options.paused ?? false) } };
        if (method === "is_creation_disabled")
          return { result: { retval: scVal.bool(options.creationDisabled ?? false) } };
        if (method === "get_min_campaign_funding_goal")
          return { result: { retval: scVal.bigint(100_000n) } };
        if (method === "get_max_campaign_funding_goal")
          return { result: { retval: scVal.bigint(1_000_000_000_000_000n) } };
        if (method === "get_max_contribution_per_tx")
          return { result: { retval: scVal.bigint(0n) } };
        if (method === "get_lifetime_contribution")
          return { result: { retval: scVal.bigint(100_000_000n) } };
        if (method === "get_personal_cap") return { result: { retval: scVal.bigint(0n) } };
        if (method === "get_approve_votes") return { result: { retval: scVal.u32(12) } };
        if (method === "get_reject_votes") return { result: { retval: scVal.u32(3) } };
        if (method === "has_voted") return { result: { retval: scVal.bool(true) } };
        if (method === "get_min_votes_quorum") return { result: { retval: scVal.u32(10) } };
        if (method === "get_approval_threshold_bps") return { result: { retval: scVal.u32(5000) } };

        return { result: { retval: null } };
      }),
    sendTransaction: jest.fn().mockImplementation(() => {
      txCounter += 1;
      return { status: "PENDING", hash: `hash-${txCounter}` };
    }),
    getTransaction: jest.fn().mockImplementation((hash: string) => ({
      status: "SUCCESS",
      txHash: hash,
      // `create_campaign` returns the new campaign id as a u32.
      returnValue: scVal.u32(42),
    })),
  };

  const serverUrls: string[] = [];

  class MockServer {
    constructor(url: string) {
      serverUrls.push(url);
      return mockServer;
    }
  }

  class MockContract {
    constructor(private readonly _address: string) {}

    call(method: string, ...args: unknown[]) {
      return { method, args };
    }
  }

  class MockAddress {
    constructor(private readonly value: string) {}

    toScVal() {
      return scVal.address(this.value);
    }

    static fromScVal(value: { __address?: string }) {
      return { toString: () => value.__address ?? "" };
    }
  }

  class MockAccount {
    constructor(
      private readonly _id: string,
      private readonly _seq: string,
    ) {}

    accountId() {
      return this._id;
    }

    sequenceNumber() {
      return this._seq;
    }
  }

  class MockTransactionBuilder {
    private ops: unknown[] = [];

    constructor(
      private readonly _source: unknown,
      private readonly _config: unknown,
    ) {}

    addOperation(op: unknown) {
      this.ops.push(op);
      return this;
    }

    setTimeout(_timeout: number) {
      return this;
    }

    build() {
      return {
        ops: this.ops,
        toXDR: () => "unsigned-xdr",
      };
    }

    static fromXDR(_xdr: string, _passphrase: string) {
      return { signatures: [] };
    }
  }

  class MockScMapEntry {
    key: unknown;
    val: unknown;

    constructor(init: { key: unknown; val: unknown }) {
      this.key = init.key;
      this.val = init.val;
    }
  }

  const stellarSdkMock = {
    BASE_FEE: "100",
    Account: MockAccount,
    Address: MockAddress,
    Contract: MockContract,
    Keypair: {
      random: jest.fn(() => ({ publicKey: () => "GRANDOM" })),
    },
    TransactionBuilder: MockTransactionBuilder,
    nativeToScVal: (value: unknown, options?: { type?: string }) => {
      switch (options?.type) {
        case "u32":
          return scVal.u32(Number(value));
        case "u64":
          return scVal.u64(Number(value));
        case "bool":
          return scVal.bool(Boolean(value));
        case "string":
          return scVal.str(String(value));
        case "i128":
          return scVal.bigint(value as bigint | number);
        default:
          return value;
      }
    },
    scValToBigInt: (value: { __bigint?: bigint }) => BigInt(value.__bigint ?? 0),
    rpc: {
      Server: MockServer,
      Api: {
        isSimulationError: (result: { __simulationError?: boolean }) =>
          Boolean(result?.__simulationError),
      },
      assembleTransaction: jest.fn().mockImplementation(() => ({
        build: () => ({
          toXDR: () => "prepared-xdr",
          fee: "4321",
        }),
      })),
    },
    xdr: {
      ScVal: {
        scvSymbol: (value: string) => scVal.symbol(value),
        scvMap: (entries: unknown[]) => ({ __map: entries, toXDR: () => `map:${entries.length}` }),
      },
      ScMapEntry: MockScMapEntry,
    },
    __campaignFixture: campaignFixture,
  };

  jest.doMock("@stellar/stellar-sdk", () => stellarSdkMock);
  jest.doMock("@stellar/freighter-api", () => ({
    getAddress: jest.fn().mockResolvedValue({ address: TEST_ADMIN }),
    signTransaction: jest.fn().mockResolvedValue({ signedTxXdr: "signed-xdr" }),
  }));

  const module = await import("../../lib/contractClient");
  return { module, mockServer, stellarSdkMock, serverUrls };
}

describe("contractClient", () => {
  afterEach(() => {
    jest.clearAllMocks();
    jest.resetModules();
  });

  it("mock branch returns expected shape and mutation responses", async () => {
    const { module } = await loadClient({ useMocks: true });

    const beforeCount = await module.getCampaignCount();
    const campaigns = await module.getAllCampaigns();

    expect(Array.isArray(campaigns)).toBe(true);
    expect(campaigns[0]).toEqual(
      expect.objectContaining({
        id: expect.any(Number),
        title: expect.any(String),
        creator: expect.any(String),
        funding_goal: expect.anything(),
        amount_raised: expect.anything(),
      }),
    );
    expect(typeof campaigns[0].funding_goal).toBe("bigint");
    expect(typeof campaigns[0].amount_raised).toBe("bigint");

    const createdTx = await module.createCampaign(
      TEST_USER,
      "New Campaign",
      "Campaign description",
      BigInt(123_000_000),
      45,
      Category.Educator,
      false,
      0,
      ["tag-a", "tag-b"],
    );
    expect(createdTx).toEqual({
      txHash: "mock_tx_create_campaign",
      campaignId: beforeCount + 1,
    });
    expect(await module.getCampaignCount()).toBe(beforeCount + 1);

    expect(await module.getCampaign(1)).not.toBeNull();
    expect(await module.getContribution(1, TEST_USER)).toBe(BigInt(0));
    expect(await module.getRevenuePool(1)).toBe(BigInt(0));
    expect(await module.getRevenueClaimed(1, TEST_USER)).toBe(BigInt(0));
    expect(await module.getAdmin()).toContain("GADMIN");
    expect(await module.getPlatformFee()).toBe(250);
    expect(await module.getFundingGoalBounds()).toEqual({
      min: 100_000n,
      max: 1_000_000_000_000_000n,
    });
    expect(await module.getPlatformStatus()).toEqual({
      isPaused: false,
      isCreationDisabled: false,
    });
    expect(await module.getDonationLimits(1, TEST_USER)).toEqual({
      maxPerTx: 0n,
      lifetime: 0n,
      personalCap: 0n,
    });

    expect(await module.init(TEST_ADMIN, TEST_USER, 250)).toBe("mock_tx_init");
    expect(await module.contribute(1, TEST_USER, BigInt(10))).toBe("mock_tx_contribute");
    expect(await module.withdrawFunds(1)).toBe("mock_tx_withdraw_funds");
    expect(await module.cancelCampaign(1)).toBe("mock_tx_cancel_campaign");
    expect(await module.claimRefund(1, TEST_USER)).toBe("mock_tx_claim_refund");
    expect(await module.depositRevenue(1, BigInt(50))).toBe("mock_tx_deposit_revenue");
    expect(await module.claimRevenue(1, TEST_USER)).toBe("mock_tx_claim_revenue");
    expect(await module.verifyCampaign(1)).toBe("mock_tx_verify_campaign");
    expect(await module.updatePlatformFee(300)).toBe("mock_tx_update_platform_fee");
    expect(await module.updateAdmin(TEST_NEW_ADMIN)).toBe("mock_tx_update_admin");
    expect(await module.getApproveVotes(1)).toBe(0);
    expect(await module.getRejectVotes(1)).toBe(0);
    expect(await module.hasVoted(1, TEST_USER)).toBe(false);
    expect(await module.getMinVotesQuorum()).toBe(10);
    expect(await module.getApprovalThresholdBps()).toBe(5000);
    expect(await module.voteOnCampaign(1, TEST_USER, true)).toBe("mock_tx_vote_1_approve");
    expect(await module.verifyCampaignWithVotes(1)).toBe("mock_tx_verify_with_votes");
  });

  it("builds token and emergency withdrawal operations with the contract ScVal argument shapes", async () => {
    const { module, mockServer } = await loadClient({ useMocks: false });

    await module.setTokenAllowed(TEST_NEW_ADMIN, false);
    await module.proposeTokenUpdate(TEST_USER);
    await module.acceptTokenUpdate();
    await module.cancelTokenUpdate();
    await module.emergencyWithdraw(7, TEST_USER);
    await module.executeEmergencyWithdrawal(7);
    await module.cancelEmergencyWithdrawal(7);
    await module.extendCampaignDeadline(7, 3, TEST_ADMIN);

    const operations = mockServer.simulateTransaction.mock.calls
      .map(
        ([transaction]: [{ ops: Array<{ method: string; args: unknown[] }> }]) =>
          transaction.ops[0]!,
      )
      .filter(({ method }) => method !== "is_paused" && method !== "is_creation_disabled");
    expect(operations.map(({ method }) => method)).toEqual([
      "set_token_allowed",
      "propose_token_update",
      "accept_token_update",
      "cancel_token_update",
      "emergency_withdraw",
      "execute_emergency_withdrawal",
      "cancel_emergency_withdrawal",
      "extend_campaign_deadline",
    ]);
    expect(operations[0]!.args).toEqual([
      expect.objectContaining({ __address: TEST_NEW_ADMIN }),
      expect.objectContaining({ toXDR: expect.any(Function) }),
    ]);
    expect(operations[1]!.args).toEqual([
      expect.objectContaining({ __address: TEST_ADMIN }),
      expect.objectContaining({ __address: TEST_USER }),
    ]);
    expect(operations[4]!.args).toEqual([
      expect.objectContaining({ __address: TEST_ADMIN }),
      expect.objectContaining({ u32: expect.any(Function) }),
      expect.objectContaining({ __address: TEST_USER }),
    ]);
    expect(operations[5]!.args).toEqual([
      expect.objectContaining({ __address: TEST_ADMIN }),
      expect.objectContaining({ u32: expect.any(Function) }),
    ]);
    expect(operations[7]!.args).toEqual([
      expect.objectContaining({ u32: expect.any(Function) }),
      expect.objectContaining({ u64: expect.any(Function) }),
    ]);
  });

  it("decodes platform token and pending emergency withdrawal views", async () => {
    const { module } = await loadClient({ useMocks: false });

    expect(await module.getPlatformToken()).toBe(TEST_NEW_ADMIN);
    expect(await module.getTokenUpdateDelaySecs()).toBe(604800);
    expect(await module.isTokenAllowed(TEST_NEW_ADMIN)).toBe(true);
    expect(await module.getEmergencyWithdrawal(7)).toEqual({
      recipient: TEST_USER,
      proposedAt: 1_800_000_000,
      executeAfter: 1_800_604_800,
    });
  });

  it("caches null view retvals for the TTL instead of re-simulating", async () => {
    const { module, mockServer } = await loadClient({ useMocks: false });
    mockServer.simulateTransaction.mockImplementation(() => ({ result: { retval: null } }));

    await module.getEmergencyWithdrawal(42);
    await module.getEmergencyWithdrawal(42);

    const calls = mockServer.simulateTransaction.mock.calls.filter(
      (c: Array<{ ops?: Array<{ method?: string }> }>) =>
        c[0]?.ops?.[0]?.method === "get_emergency_withdrawal",
    );
    expect(calls).toHaveLength(1);
  });

  it("reuses a module-level source account for uncached view calls", async () => {
    const { module, stellarSdkMock } = await loadClient({ useMocks: false });

    await module.getPlatformFee();
    await module.getPlatformFee();

    expect(stellarSdkMock.Keypair.random).not.toHaveBeenCalled();
  });

  it("invalidates the platform fee view cache after a confirmed fee update", async () => {
    const { module, mockServer } = await loadClient({ useMocks: false });
    const countPlatformFeeViews = () =>
      mockServer.simulateTransaction.mock.calls.filter(
        ([transaction]: [{ ops?: Array<{ method?: string }> }]) =>
          transaction.ops?.[0]?.method === "get_platform_fee",
      ).length;

    await module.getPlatformFee();
    expect(countPlatformFeeViews()).toBe(1);

    await module.updatePlatformFee(300);
    await module.getPlatformFee();

    expect(countPlatformFeeViews()).toBe(2);
  });

  it("decodeCampaign round-trips a fixture map", async () => {
    const { module, stellarSdkMock } = await loadClient({ useMocks: true });
    const decoded = module.__testUtils.decodeCampaign(stellarSdkMock.__campaignFixture as never);

    expect(decoded).toEqual(
      expect.objectContaining({
        id: 7,
        creator: TEST_ADMIN,
        title: "Fixture Campaign",
        description: "Fixture Description",
        funding_goal: BigInt(500_000_000),
        amount_raised: BigInt(125_000_000),
        category: Category.EducationalStartup,
        has_revenue_sharing: true,
        revenue_share_percentage: 350,
      }),
    );
    expect(decoded.tags).toEqual(["education", "impact"]);

    // Lifecycle state comes from the `status` bitfield (ACTIVE | VALIDATED here).
    expect(decoded).toEqual(
      expect.objectContaining({
        status: "verified",
        is_active: true,
        is_verified: true,
        is_cancelled: false,
        funds_withdrawn: false,
        first_creator: TEST_ADMIN,
        pending_creator: null,
        pending_creator_expiry: 0,
        max_contribution_per_user: BigInt(0),
        fee_override: 300,
        deadline_extended: false,
        effective_amount_raised: BigInt(125_000_000),
      }),
    );
    // The contract does not store a creation time.
    expect(decoded.created_at).toBeUndefined();
  });

  it("createCampaign encodes tags into the off-chain POH_EXT blob on the non-mock path", async () => {
    const { module, mockServer } = await loadClient({ useMocks: false });

    await module.createCampaign(
      TEST_USER,
      "On-chain campaign",
      "Description",
      BigInt(1_000_000_000),
      30,
      Category.Learner,
      false,
      0,
      ["alpha", "beta"],
    );

    const createCall = mockServer.simulateTransaction.mock.calls.find(
      ([tx]: [{ ops?: Array<{ method?: string }> }]) => tx.ops?.[0]?.method === "create_campaign",
    );
    expect(createCall).toBeDefined();

    const [tx] = createCall as [{ ops: Array<{ args: unknown[] }> }];
    const entries = mapEntries(tx.ops[0].args[0]);
    const description = entryValue(entries, "description") as {
      str: () => { toString: () => string };
    };
    const finalDescription = description.str().toString();

    expect(finalDescription).toContain("===POH_EXT===");
    const ext = JSON.parse(finalDescription.split("===POH_EXT===\n")[1]);
    expect(ext.tags).toEqual(["alpha", "beta"]);

    // Tags travel in the description blob because CreateCampaignParams has no field for them.
    expect(tx.ops[0].args).toHaveLength(1);
  });

  it("createCampaign sends one CreateCampaignParams struct with sorted keys and the per-wallet cap", async () => {
    const { module, mockServer } = await loadClient({ useMocks: false });

    await module.createCampaign(
      TEST_USER,
      "Struct campaign",
      "Description",
      BigInt(1_000_000_000),
      30,
      Category.Learner,
      false,
      0,
      [],
      BigInt(2_500_000_000),
    );

    const [tx] = findCreateCall(mockServer) as [{ ops: Array<{ args: unknown[] }> }];
    const entries = mapEntries(tx.ops[0].args[0]);

    // Soroban requires struct map keys in sorted order.
    expect(entries.map((entry) => entry.key.sym().toString())).toEqual([
      "category",
      "creator",
      "description",
      "duration_days",
      "funding_goal",
      "has_revenue_sharing",
      "max_contribution_per_user",
      "revenue_share_percentage",
      "title",
    ]);
    expect(entryValue(entries, "max_contribution_per_user")).toEqual({
      __bigint: BigInt(2_500_000_000),
      toXDR: expect.any(Function),
    });
  });

  it("createCampaign defaults the per-wallet cap to 0, the contract's no-cap sentinel", async () => {
    const { module, mockServer } = await loadClient({ useMocks: false });

    await module.createCampaign(
      TEST_USER,
      "Uncapped campaign",
      "Description",
      BigInt(1_000_000_000),
      30,
      Category.Learner,
      false,
      0,
      [],
    );

    const [tx] = findCreateCall(mockServer) as [{ ops: Array<{ args: unknown[] }> }];
    const cap = entryValue(mapEntries(tx.ops[0].args[0]), "max_contribution_per_user") as {
      __bigint: bigint;
    };
    expect(cap.__bigint).toBe(BigInt(0));
  });

  it("createCampaign returns the campaign id the contract returned", async () => {
    const { module } = await loadClient({ useMocks: false });

    const result = await module.createCampaign(
      TEST_USER,
      "Id campaign",
      "Description",
      BigInt(1_000_000_000),
      30,
      Category.Learner,
      false,
      0,
      [],
    );

    expect(result).toEqual({ txHash: "hash-1", campaignId: 42 });
  });

  it("createCampaign rejects a negative per-wallet cap before simulating", async () => {
    const { module, mockServer } = await loadClient({ useMocks: false });

    await expect(
      module.createCampaign(
        TEST_USER,
        "Negative cap",
        "Description",
        BigInt(1_000_000_000),
        30,
        Category.Learner,
        false,
        0,
        [],
        BigInt(-1),
      ),
    ).rejects.toThrow();
    expect(mockServer.simulateTransaction).not.toHaveBeenCalled();
  });

  it("rejects campaign creation before simulation when the creator account does not exist", async () => {
    const { module, mockServer } = await loadClient({ useMocks: false });
    mockServer.getAccount.mockRejectedValueOnce(new Error("404 account not found"));

    await expect(
      module.createCampaign(
        TEST_USER,
        "On-chain campaign",
        "Description",
        BigInt(1_000_000_000),
        30,
        Category.Learner,
        false,
        0,
        [],
      ),
    ).rejects.toThrow("Creator account does not exist on the Stellar network.");
    expect(mockServer.simulateTransaction).not.toHaveBeenCalled();
  });

  it("estimates contribution fees from the RPC-assembled transaction", async () => {
    const { module, mockServer } = await loadClient({ useMocks: false });

    await expect(
      module.estimateContributeNetworkFee(7, TEST_USER, BigInt(50_000_000)),
    ).resolves.toBe(4321n);
    expect(mockServer.simulateTransaction).toHaveBeenCalledWith(
      expect.objectContaining({
        ops: [expect.objectContaining({ method: "contribute" })],
      }),
    );
    expect(mockServer.sendTransaction).not.toHaveBeenCalled();
  });

  it("decodeCampaign parses tags from the off-chain POH_EXT blob when the contract map has no tags field", async () => {
    const { module } = await loadClient({ useMocks: true });
    const scVal = makeScValHelpers();

    const description = `Real description\n\n===POH_EXT===\n${JSON.stringify({
      tags: ["water", "rural"],
      coverImageUrl: "https://example.com/cover.png",
    })}`;

    const fixtureWithoutContractTags = scVal.map({
      id: scVal.u32(9),
      creator: scVal.address(TEST_ADMIN),
      title: scVal.str("No-tags-field campaign"),
      description: scVal.str(description),
      funding_goal: scVal.bigint(500_000_000),
      deadline: scVal.u64(1_900_000_000),
      amount_raised: scVal.bigint(0),
      // Active only: no validated, cancelled or succeeded bits.
      status: scVal.u32(CAMPAIGN_ACTIVE),
      category: scVal.u32(Category.Publisher),
      has_revenue_sharing: scVal.bool(false),
      revenue_share_percentage: scVal.u32(0),
      first_creator: scVal.address(TEST_ADMIN),
      pending_creator: scVal.void(),
      pending_creator_expiry: scVal.u64(0),
      max_contribution_per_user: scVal.bigint(0),
      fee_override: scVal.void(),
      deadline_extended: scVal.bool(false),
      effective_amount_raised: scVal.bigint(0),
      // Deliberately no `tags` field, matching the real contract's schema.
    });

    const decoded = module.__testUtils.decodeCampaign(fixtureWithoutContractTags as never);

    expect(decoded.tags).toEqual(["water", "rural"]);
    expect(decoded.cover_image_url).toBe("https://example.com/cover.png");
    expect(decoded.description).toBe("Real description");
  });

  it("parseContractError maps Contract error strings", () => {
    expect(parseContractError(new Error("Error(Contract, #3)"))).toBe(
      "ContractErrors.CampaignNotActive",
    );
    expect(parseContractError(new Error("Error(Contract, #16)"))).toBe(
      "ContractErrors.AlreadyVoted",
    );
  });

  it("fetch failures surface as parsed error messages", async () => {
    const { module } = await loadClient({
      useMocks: false,
      simulateThrow: new Error("fetch failed"),
    });

    await expect(module.getCampaignCount()).rejects.toThrow("fetch failed");
  });

  describe("paginated reads (no N-way fan-out)", () => {
    type Call = { method?: string; args?: Array<{ u32?: () => number }> };

    function methodsCalled(mockServer: { simulateTransaction: jest.Mock }): string[] {
      return mockServer.simulateTransaction.mock.calls.map(
        ([tx]: [{ ops?: Call[] }]) => tx.ops?.[0]?.method ?? "",
      );
    }

    function pageOf(
      scVal: ReturnType<typeof makeScValHelpers>,
      fixture: unknown,
      n: number,
      next: number,
    ) {
      return {
        result: {
          retval: scVal.vec([scVal.vec(Array.from({ length: n }, () => fixture)), scVal.u32(next)]),
        },
      };
    }

    it("listCampaigns issues exactly one list_campaigns view per page", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });

      const page = await module.listCampaigns({ cursor: 1, limit: 20 });

      expect(methodsCalled(mockServer)).toEqual(["list_campaigns"]);
      expect(page.campaigns).toHaveLength(1);
      // Short page => the listing is exhausted.
      expect(page.nextCursor).toBeNull();
    });

    it("passes an exclusive id cursor and caps the limit at LIST_MAX_LIMIT", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });

      await module.listCampaigns({ cursor: 51, limit: 500 });

      const [tx] = mockServer.simulateTransaction.mock.calls[0] as [{ ops?: Call[] }];
      expect(tx.ops?.[0]?.args?.[0]?.u32?.()).toBe(50);
      expect(tx.ops?.[0]?.args?.[1]?.u32?.()).toBe(50);
    });

    it("advances the cursor while pages are full", async () => {
      const { module, mockServer, stellarSdkMock } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      mockServer.simulateTransaction.mockImplementation(() =>
        pageOf(scVal, stellarSdkMock.__campaignFixture, 2, 2),
      );

      const page = await module.listCampaigns({ cursor: 1, limit: 2 });

      expect(page.nextCursor).toBe(3);
    });

    it("routes category and creator filters to the contract indexes", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });

      await module.listCampaigns({ category: Category.Educator, limit: 10 });
      await module.listCampaigns({ creator: TEST_ADMIN, limit: 10 });

      expect(methodsCalled(mockServer)).toEqual([
        "get_campaigns_by_category",
        "get_creator_campaigns",
      ]);
    });

    it("loading N campaigns costs ceil(N / 50) calls, never N", async () => {
      const { module, mockServer, stellarSdkMock } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      const total = 120;
      mockServer.simulateTransaction.mockImplementation((tx: { ops?: Call[] }) => {
        const op = tx.ops?.[0];
        const start = op?.args?.[0]?.u32?.() ?? 0;
        const n = Math.min(50, total - start);
        return pageOf(scVal, stellarSdkMock.__campaignFixture, n, start + n);
      });

      const all = await module.getAllCampaigns();

      expect(all).toHaveLength(total);
      const methods = methodsCalled(mockServer);
      expect(methods).toHaveLength(Math.ceil(total / 50));
      expect(new Set(methods)).toEqual(new Set(["list_campaigns"]));
      expect(methods).not.toContain("get_campaign");
    });

    it("getPlatformStats reads counts from one get_platform_stats call", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      mockServer.simulateTransaction.mockImplementation(() => ({
        result: {
          retval: scVal.map({
            total_campaigns: scVal.u32(42),
            active_campaigns: scVal.u32(30),
            verified_campaigns: scVal.u32(20),
            cancelled_campaigns: scVal.u32(2),
            total_amount_raised: scVal.bigint(9_000_000_000),
            stats_are_partial: scVal.bool(false),
          }),
        },
      }));

      const stats = await module.getPlatformStats();

      expect(stats.totalCampaigns).toBe(42);
      expect(stats.totalAmountRaised).toBe(BigInt(9_000_000_000));
      expect(methodsCalled(mockServer)).toEqual(["get_platform_stats"]);
    });

    it("getPlatformStats surfaces the contract's stats_are_partial flag when counters are inconsistent", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      mockServer.simulateTransaction.mockImplementation(() => ({
        result: {
          retval: scVal.map({
            total_campaigns: scVal.u32(7),
            active_campaigns: scVal.u32(5),
            verified_campaigns: scVal.u32(4),
            cancelled_campaigns: scVal.u32(1),
            total_amount_raised: scVal.bigint(1_234_567_890),
            stats_are_partial: scVal.bool(true),
          }),
        },
      }));

      const stats = await module.getPlatformStats();

      expect(stats).toEqual({
        totalCampaigns: 7,
        activeCampaigns: 5,
        verifiedCampaigns: 4,
        cancelledCampaigns: 1,
        totalAmountRaised: BigInt(1_234_567_890),
        statsArePartial: true,
      });
      expect(methodsCalled(mockServer)).toEqual(["get_platform_stats"]);
    });

    it("getPlatformStats defaults statsArePartial to false when the contract omits the flag", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      mockServer.simulateTransaction.mockImplementation(() => ({
        result: {
          retval: scVal.map({
            total_campaigns: scVal.u32(3),
            active_campaigns: scVal.u32(3),
            verified_campaigns: scVal.u32(0),
            cancelled_campaigns: scVal.u32(0),
            total_amount_raised: scVal.bigint(0),
          }),
        },
      }));

      const stats = await module.getPlatformStats();

      expect(stats.statsArePartial).toBe(false);
    });
  });

  describe("expectedMilestonePayout mirrors the contract's release math", () => {
    it("ceils the platform fee so the platform never under-charges", async () => {
      const { module } = await loadClient({ useMocks: true });
      // 100 stroops raised with a 300 bps (3%) fee: exact fee is 3 stroops.
      expect(module.expectedMilestonePayout(BigInt(100), 10_000, 300)).toBe(BigInt(97));
    });

    it("floors the claim so the creator never over-receives on inexact splits", async () => {
      const { module } = await loadClient({ useMocks: true });
      // After a 3% fee on 1000 stroops: 970 remain; a 3333 bps payout of 970
      // is 323.2 stroops — the contract floors to 323.
      expect(module.expectedMilestonePayout(BigInt(1000), 3_333, 300)).toBe(BigInt(323));
    });

    it("returns the full post-fee amount for a 100% payout", async () => {
      const { module } = await loadClient({ useMocks: true });
      expect(module.expectedMilestonePayout(BigInt(10_000), 10_000, 250)).toBe(BigInt(9_750));
    });

    it("pays nothing when either bps value or the raised amount is zero", async () => {
      const { module } = await loadClient({ useMocks: true });
      expect(module.expectedMilestonePayout(BigInt(10_000), 0, 300)).toBe(BigInt(0));
      expect(module.expectedMilestonePayout(BigInt(0), 5_000, 300)).toBe(BigInt(0));
    });

    it("ceils the fee for amounts where the exact fee is fractional", async () => {
      const { module } = await loadClient({ useMocks: true });
      // 33 stroops at 300 bps: exact fee is 0.99 stroops, ceiled to 1;
      // the remaining 32 stroops go to a full payout.
      expect(module.expectedMilestonePayout(BigInt(33), 10_000, 300)).toBe(BigInt(32));
    });
  });

  describe("on-chain bookmarks and creator revenue claim", () => {
    it("reads saved campaigns and the count from the contract", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      mockServer.simulateTransaction.mockImplementation(
        (tx: { ops?: Array<{ method?: string }> }) => {
          const method = tx.ops?.[0]?.method;
          if (method === "get_saved_campaigns") {
            return { result: { retval: scVal.vec([scVal.u32(3), scVal.u32(9)]) } };
          }
          if (method === "get_saved_campaigns_count") return { result: { retval: scVal.u32(2) } };
          return { result: { retval: null } };
        },
      );

      expect(await module.getSavedCampaigns(TEST_USER)).toEqual([3, 9]);
      expect(await module.getSavedCampaignsCount(TEST_USER)).toBe(2);
    });

    it("mock mode enforces the bookmark limit and duplicate checks", async () => {
      const { module } = await loadClient({ useMocks: true });

      await module.saveCampaign(TEST_USER, 1);
      await expect(module.saveCampaign(TEST_USER, 1)).rejects.toThrow(
        "ContractErrors.CampaignAlreadyBookmarked",
      );
      await module.batchSaveCampaigns(TEST_USER, [2, 3, 4, 5, 6, 7, 8, 9, 10]);
      expect(await module.getSavedCampaignsCount(TEST_USER)).toBe(module.MAX_BOOKMARKS_PER_WALLET);
      await expect(module.saveCampaign(TEST_USER, 11)).rejects.toThrow(
        "ContractErrors.BookmarkLimitReached",
      );

      await module.removeSavedCampaign(TEST_USER, 1);
      expect(await module.getSavedCampaigns(TEST_USER)).not.toContain(1);
      await module.clearSavedCampaigns(TEST_USER);
      expect(await module.getSavedCampaigns(TEST_USER)).toEqual([]);
    });

    it("claimCreatorRevenue submits claim_creator_revenue for the campaign id", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });

      const txHash = await module.claimCreatorRevenue(7, TEST_ADMIN);

      expect(txHash).toMatch(/^hash-/);
      const methods = mockServer.simulateTransaction.mock.calls.map(
        ([tx]: [{ ops?: Array<{ method?: string }> }]) => tx.ops?.[0]?.method,
      );
      expect(methods).toContain("claim_creator_revenue");
    });
  });

  it("non-mock branch runs core read/write flows with mocked SDK", async () => {
    const { module } = await loadClient({ useMocks: false });

    expect(await module.getCampaignCount()).toBe(1);
    expect(await module.getCampaign(1)).toEqual(
      expect.objectContaining({
        id: 7,
        creator: TEST_ADMIN,
      }),
    );
    expect(await module.getAllCampaigns()).toHaveLength(1);
    expect(await module.getContribution(1, TEST_USER)).toBe(BigInt(100_000_000));
    expect(await module.getRevenuePool(1)).toBe(BigInt(500_000_000));
    expect(await module.getRevenueClaimed(1, TEST_USER)).toBe(BigInt(25_000_000));
    expect(await module.getAdmin()).toBe(TEST_ADMIN);
    expect(await module.getPlatformFee()).toBe(250);
    expect(await module.getApproveVotes(1)).toBe(12);
    expect(await module.getRejectVotes(1)).toBe(3);
    expect(await module.hasVoted(1, TEST_USER)).toBe(true);
    expect(await module.getMinVotesQuorum()).toBe(10);
    expect(await module.getApprovalThresholdBps()).toBe(5000);

    expect(await module.init(TEST_ADMIN, TEST_USER, 300)).toMatch(/^hash-/);
    const createdCampaign = await module.createCampaign(
      TEST_USER,
      "On-chain campaign",
      "Description",
      BigInt(1_000_000_000),
      30,
      Category.Learner,
      false,
      0,
      ["alpha"],
    );
    expect(createdCampaign.txHash).toMatch(/^hash-/);
    expect(await module.contribute(1, TEST_USER, BigInt(50_000_000))).toMatch(/^hash-/);
    expect(await module.withdrawFunds(1)).toMatch(/^hash-/);
    expect(await module.cancelCampaign(1)).toMatch(/^hash-/);
    expect(await module.claimRefund(1, TEST_USER)).toMatch(/^hash-/);
    expect(await module.depositRevenue(1, BigInt(80_000_000))).toMatch(/^hash-/);
    expect(await module.claimRevenue(1, TEST_USER)).toMatch(/^hash-/);
    expect(await module.verifyCampaign(1)).toMatch(/^hash-/);
    expect(await module.updatePlatformFee(350)).toMatch(/^hash-/);
    expect(await module.updateAdmin(TEST_NEW_ADMIN)).toMatch(/^hash-/);
    expect(await module.voteOnCampaign(1, TEST_USER, true)).toMatch(/^hash-/);
    expect(await module.verifyCampaignWithVotes(1)).toMatch(/^hash-/);
  });

  describe("RPC server lifecycle", () => {
    it("reuses one server across successful calls", async () => {
      const { module, serverUrls } = await loadClient({ useMocks: false });

      await module.getAdmin();
      await module.getPlatformFee();
      await module.getCampaignCount();

      expect(serverUrls).toEqual(["https://example-rpc.invalid"]);
    });

    it("reconnects on the next call after a transport failure", async () => {
      const { module, mockServer, serverUrls } = await loadClient({ useMocks: false });

      await module.getAdmin();
      expect(serverUrls).toHaveLength(1);

      const transportError = new TypeError("fetch failed");
      transportError.cause = Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      });
      mockServer.simulateTransaction.mockImplementationOnce(() => {
        throw transportError;
      });
      module.clearContractCallCache();

      // Transport failures reconnect and retry transparently.
      await expect(module.getAdmin()).resolves.toBe(TEST_ADMIN);
      expect(serverUrls).toHaveLength(2);
    });

    it("reconnects after a timeout", async () => {
      const { module, mockServer, serverUrls } = await loadClient({ useMocks: false });

      await module.getAdmin();
      mockServer.simulateTransaction.mockImplementationOnce(() => {
        throw new Error("Request timed out after 30000ms");
      });
      module.clearContractCallCache();

      await expect(module.getAdmin()).resolves.toBe(TEST_ADMIN);
      expect(serverUrls).toHaveLength(2);
    });

    it("keeps the server when the node returns an application error", async () => {
      const { module, mockServer, serverUrls } = await loadClient({ useMocks: false });

      await module.getAdmin();
      mockServer.simulateTransaction.mockImplementationOnce(() => {
        throw new Error("Error(Contract, #6)");
      });
      module.clearContractCallCache();

      await expect(module.getAdmin()).rejects.toThrow();
      await expect(module.getAdmin()).resolves.toBe(TEST_ADMIN);
      expect(serverUrls).toHaveLength(1);
    });

    it("resetRpcServer() forces a reconnect", async () => {
      const { module, serverUrls } = await loadClient({ useMocks: false });

      await module.getAdmin();
      expect(serverUrls).toHaveLength(1);

      module.resetRpcServer();
      module.clearContractCallCache();
      await module.getAdmin();

      expect(serverUrls).toHaveLength(2);
    });
  });

  describe("RPC latency fallback", () => {
    const PRIMARY = "https://example-rpc.invalid";
    const FALLBACK = "https://fallback-rpc.invalid";

    beforeEach(() => {
      process.env.NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_URL = FALLBACK;
      process.env.NEXT_PUBLIC_RPC_LATENCY_THRESHOLD_MS = "50";
      jest.spyOn(console, "warn").mockImplementation(() => undefined);
    });

    afterEach(() => {
      delete process.env.NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_URL;
      delete process.env.NEXT_PUBLIC_RPC_LATENCY_THRESHOLD_MS;
      jest.restoreAllMocks();
    });

    function delayed<T>(value: T, ms: number): Promise<T> {
      return new Promise((resolve) => setTimeout(() => resolve(value), ms));
    }

    it("retries on the fallback when the primary is slower than the threshold", async () => {
      const { module, mockServer, serverUrls } = await loadClient({ useMocks: false });
      const respond = mockServer.simulateTransaction.getMockImplementation()!;
      mockServer.simulateTransaction.mockImplementationOnce((tx) => delayed(respond(tx), 200));

      await expect(module.getAdmin()).resolves.toBe(TEST_ADMIN);

      expect(serverUrls).toEqual([PRIMARY, FALLBACK]);
      expect(module.getActiveRpcUrl()).toBe(FALLBACK);
    });

    it("keeps using the fallback for later calls without re-timing the primary", async () => {
      const { module, mockServer, serverUrls } = await loadClient({ useMocks: false });
      const respond = mockServer.simulateTransaction.getMockImplementation()!;
      mockServer.simulateTransaction.mockImplementationOnce((tx) => delayed(respond(tx), 200));

      await module.getAdmin();
      await module.getPlatformFee();

      expect(serverUrls).toEqual([PRIMARY, FALLBACK]);
    });

    it("switches immediately on a primary transport failure", async () => {
      const { module, mockServer, serverUrls } = await loadClient({ useMocks: false });
      mockServer.simulateTransaction.mockImplementationOnce(() => {
        throw new TypeError("fetch failed");
      });

      const started = Date.now();
      await expect(module.getAdmin()).resolves.toBe(TEST_ADMIN);

      expect(Date.now() - started).toBeLessThan(400);
      expect(serverUrls).toEqual([PRIMARY, FALLBACK]);
    });

    it("goes back to the primary once the retry window has passed", async () => {
      const { module, mockServer, serverUrls } = await loadClient({ useMocks: false });
      const respond = mockServer.simulateTransaction.getMockImplementation()!;
      mockServer.simulateTransaction.mockImplementationOnce((tx) => delayed(respond(tx), 200));
      await module.getAdmin();

      const now = Date.now();
      jest.spyOn(Date, "now").mockReturnValue(now + module.RPC_PRIMARY_RETRY_AFTER_MS + 1);
      module.clearContractCallCache();
      await module.getAdmin();

      expect(module.getActiveRpcUrl()).toBe(PRIMARY);
      expect(serverUrls).toEqual([PRIMARY, FALLBACK, PRIMARY]);
    });

    it("still surfaces contract errors as user-facing messages through the fallback", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      mockServer.simulateTransaction.mockImplementation(() => {
        throw new Error("Error(Contract, #6)");
      });

      await expect(module.getAdmin()).rejects.toThrow(
        parseContractError(new Error("Error(Contract, #6)")),
      );
    });
  });
  describe("pre-sign administrative policy (#1759, #1761, #1762)", () => {
    it("rejects paused contract writes before wallet signing", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false, paused: true });
      await expect(module.contribute(1, TEST_USER, 10_000_000n)).rejects.toThrow(
        /platform is temporarily paused/i,
      );
      const methods = mockServer.simulateTransaction.mock.calls.map(
        ([tx]: [{ ops?: Array<{ method?: string }> }]) => tx.ops?.[0]?.method,
      );
      expect(methods).toContain("is_paused");
      expect(mockServer.sendTransaction).not.toHaveBeenCalled();
    });
    it("allows normal status reads while blocking creation when admin disables it", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false, creationDisabled: true });
      await expect(module.getPlatformStatus()).resolves.toEqual({
        isPaused: false,
        isCreationDisabled: true,
      });
      await expect(
        module.createCampaign(
          TEST_USER,
          "Test",
          "A description",
          1_000_000_000n,
          30,
          Category.Learner,
          false,
          0,
          [],
        ),
      ).rejects.toThrow(/Campaign creation is temporarily disabled/i);
      expect(mockServer.sendTransaction).not.toHaveBeenCalled();
    });
  });
 feat/token-admin-emergency-flows



  describe("proof of impact, campaign stats and incident controls (#1773, #1777, #1778)", () => {
    const HASH = "ab".repeat(32);
    type Op = { method?: string; args?: Array<{ toXDR?: () => string } | Buffer | undefined> };
    const callFor = (mockServer: { simulateTransaction: jest.Mock }, method: string): Op =>
      mockServer.simulateTransaction.mock.calls
        .map(([tx]: [{ ops?: Op[] }]) => tx.ops?.[0])
        .find((op: Op | undefined) => op?.method === method) as Op;
    const xdrArgs = (op: Op) =>
      (op.args ?? []).map((a) => (Buffer.isBuffer(a) ? `buf:${a.toString("hex")}` : a?.toXDR?.()));

    it("recordProofOfImpact encodes (u32 campaign, address verifier, 32 raw bytes)", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      const hash = await module.recordProofOfImpact(7, TEST_ADMIN, HASH.toUpperCase());
      expect(hash).toMatch(/^hash-/);
      expect(xdrArgs(callFor(mockServer, "record_proof_of_impact"))).toEqual([
        "u32:7",
        `address:${TEST_ADMIN}`,
        `buf:${HASH}`,
      ]);
    });

    it("recordProofOfImpact rejects malformed hashes before touching the network", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      await expect(module.recordProofOfImpact(7, TEST_ADMIN, "abc")).rejects.toThrow(/SHA-256/);
      expect(mockServer.sendTransaction).not.toHaveBeenCalled();
    });

    it("getProofOfImpact decodes the struct and returns null for None", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      mockServer.simulateTransaction.mockImplementation((tx: { ops?: Op[] }) => {
        const op = tx.ops?.[0];
        if (op?.method !== "get_proof_of_impact") return { result: { retval: null } };
        return {
          result: {
            retval:
              xdrArgs(op)[0] === "u32:9"
                ? scVal.void()
                : scVal.map({
                    verifier: scVal.address(TEST_ADMIN),
                    proof_hash: scVal.bytes(HASH),
                    timestamp: scVal.bigint(1_900_000_000),
                  }),
          },
        };
      });
      await expect(module.getProofOfImpact(1)).resolves.toEqual({
        verifier: TEST_ADMIN,
        proofHash: HASH,
        timestamp: 1_900_000_000,
      });
      await expect(module.getProofOfImpact(9)).resolves.toBeNull();
    });

    it("mock mode records then reads back a proof", async () => {
      const { module } = await loadClient({ useMocks: true });
      expect(await module.getProofOfImpact(3)).toBeNull();
      await module.recordProofOfImpact(3, TEST_ADMIN, HASH);
      expect((await module.getProofOfImpact(3))?.proofHash).toBe(HASH);
    });

    it("getCampaignStats sends the u32 campaign id and decodes the struct", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      mockServer.simulateTransaction.mockImplementation((tx: { ops?: Op[] }) => {
        if (tx.ops?.[0]?.method !== "get_campaign_stats") return { result: { retval: null } };
        return {
          result: {
            retval: scVal.map({
              contributor_count: scVal.u32(4),
              top_contributor: scVal.address(TEST_USER),
              avg_contribution: scVal.bigint(25_000_000),
              last_contribution_time: scVal.bigint(1_800_000_000),
            }),
          },
        };
      });
      await expect(module.getCampaignStats(5)).resolves.toEqual({
        contributorCount: 4,
        topContributor: TEST_USER,
        avgContribution: 25_000_000n,
        lastContributionTime: 1_800_000_000,
      });
      expect(xdrArgs(callFor(mockServer, "get_campaign_stats"))).toEqual(["u32:5"]);
    });

    it("getCampaignStats maps a missing top contributor to null", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      mockServer.simulateTransaction.mockImplementation(() => ({
        result: {
          retval: scVal.map({
            contributor_count: scVal.u32(0),
            top_contributor: scVal.void(),
            avg_contribution: scVal.bigint(0),
            last_contribution_time: scVal.bigint(0),
          }),
        },
      }));
      expect((await module.getCampaignStats(5)).topContributor).toBeNull();
    });

    it("getTotalContributorsCount sends the u32 campaign id", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      mockServer.simulateTransaction.mockImplementation(() => ({ result: { retval: scVal.u32(12) } }));
      expect(await module.getTotalContributorsCount(8)).toBe(12);
      expect(xdrArgs(callFor(mockServer, "get_total_contributors_count"))).toEqual(["u32:8"]);
    });

    it("pause and unpause take no arguments", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      await module.pausePlatform(TEST_ADMIN);
      await module.unpausePlatform(TEST_ADMIN);
      expect(callFor(mockServer, "pause").args).toEqual([]);
      expect(callFor(mockServer, "unpause").args).toEqual([]);
    });

    it("emergencyPausePlatform encodes the caller address", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      await module.emergencyPausePlatform(TEST_USER);
      expect(xdrArgs(callFor(mockServer, "emergency_pause"))).toEqual([`address:${TEST_USER}`]);
    });

    it("resumeCampaign encodes (u32 campaign, address caller)", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      await module.resumeCampaign(11, TEST_ADMIN);
      expect(xdrArgs(callFor(mockServer, "resume_campaign"))).toEqual([
        "u32:11",
        `address:${TEST_ADMIN}`,
      ]);
    });

    it("getEmergencyPauseSigners decodes a vec of addresses", async () => {
      const { module, mockServer } = await loadClient({ useMocks: false });
      const scVal = makeScValHelpers();
      mockServer.simulateTransaction.mockImplementation(() => ({
        result: { retval: scVal.vec([scVal.address(TEST_ADMIN), scVal.address(TEST_USER)]) },
      }));
      expect(await module.getEmergencyPauseSigners()).toEqual([TEST_ADMIN, TEST_USER]);
    });

    it("mock mode tracks the paused state across pause/unpause", async () => {
      const { module } = await loadClient({ useMocks: true });
      await module.pausePlatform(TEST_ADMIN);
      expect((await module.getPlatformStatus()).isPaused).toBe(true);
      await module.unpausePlatform(TEST_ADMIN);
      expect((await module.getPlatformStatus()).isPaused).toBe(false);
    });

    it("maps contract errors for these entrypoints to translation keys", () => {
      expect(parseContractError(new Error("Error(Contract, #1)"))).toBe("ContractErrors.NotAuthorized");
      expect(parseContractError(new Error("Error(Contract, #3)"))).toBe("ContractErrors.CampaignNotActive");
      expect(parseContractError(new Error("Error(Contract, #15)"))).toBe("ContractErrors.ValidationFailed");
      expect(parseContractError(new Error("Error(Contract, #24)"))).toBe("ContractErrors.ContractPaused");
    });
  });

 main
});
