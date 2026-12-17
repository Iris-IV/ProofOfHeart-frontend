import { Contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { ContractMilestone } from "../../../types";
import { parseContractError } from "../../../utils/contractErrors";
import { getSignerAddress } from "../../walletSigner";
import { clearContractCacheByMethod } from "../cache";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import { MOCK_CAMPAIGNS } from "../mocks";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";
import { generated } from "../view";

// ---------------------------------------------------------------------------
// Milestone payout plan (#783 / issue #1672)
// Mirrors the on-chain Milestone struct: { id, description, payout_bps, verified }
// ---------------------------------------------------------------------------

export const BPS_DENOMINATOR = 10_000;
const BPS_CEIL_OFFSET = 9_999;

/**
 * Fetch the on-chain milestone payout plan for `campaignId`.
 * Returns an empty array when the creator has not set a plan.
 */
export async function getMilestones(campaignId: number): Promise<ContractMilestone[]> {
  if (USE_MOCKS) return [];
  try {
    const milestones = await generated.getMilestones(campaignId);
    return milestones.map((m) => ({
      id: m.id,
      description: m.description,
      payout_bps: m.payout_bps,
      verified: m.verified,
    }));
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Whether milestone `milestoneId` of `campaignId` has already claimed its payout.
 */
export async function isMilestoneClaimed(
  campaignId: number,
  milestoneId: number,
): Promise<boolean> {
  if (USE_MOCKS) return false;
  try {
    return await generated.isMilestoneClaimed(campaignId, milestoneId);
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * What the creator would receive when claiming a milestone of `payoutBps` out
 * of `amountRaised`, before any dust absorption on the final milestone.
 * Mirrors the contract's release math (ceil fee, floor claim).
 */
export function expectedMilestonePayout(
  amountRaised: bigint,
  payoutBps: number,
  feeBps: number,
): bigint {
  const feeTotal =
    (amountRaised * BigInt(feeBps) + BigInt(BPS_CEIL_OFFSET)) / BigInt(BPS_DENOMINATOR);
  const totalAfterFee = amountRaised - feeTotal;
  return (totalAfterFee * BigInt(payoutBps)) / BigInt(BPS_DENOMINATOR);
}

/**
 * Admin: mark milestone `milestoneId` of `campaignId` as verified.
 * Returns the transaction hash on success.
 */
export async function verifyMilestone(
  campaignId: number,
  milestoneId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_verify_milestone", options);
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "verify_milestone",
    nativeToScVal(campaignId, { type: "u32" }),
    nativeToScVal(milestoneId, { type: "u32" }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "verify_milestone",
    });
    // The plan's verified flags changed.
    clearContractCacheByMethod("get_milestones");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Creator: claim the already-verified milestone `milestoneId` of `campaignId`.
 * Returns the transaction hash on success.
 */
export async function claimMilestone(
  campaignId: number,
  milestoneId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_claim_milestone", options);
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "claim_milestone",
    nativeToScVal(campaignId, { type: "u32" }),
    nativeToScVal(milestoneId, { type: "u32" }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "claim_milestone",
    });
    // Claimed flag and (on the final claim) campaign status both changed.
    clearContractCacheByMethod("get_milestones");
    clearContractCacheByMethod("is_milestone_claimed");
    clearContractCacheByMethod("get_campaign");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export function extendCampaignDeadline(
  campaignId: number,
  additionalDays: number,
  callerAddress: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (additionalDays < 1 || additionalDays > 30) throw new Error("additionalDays must be 1..30");

  if (USE_MOCKS) {
    return emitMockLifecycle(`mock_extend_${campaignId}_${Date.now()}`, options);
  }

  const op = new Contract(CONTRACT_ADDRESS).call(
    "extend_campaign_deadline",
    nativeToScVal(campaignId, { type: "u32" }),
    nativeToScVal(additionalDays, { type: "u64" }),
  );
  const txResult = await buildAndSubmitTransaction(callerAddress, op, {
    ...options,
    operation: "extend_campaign_deadline",
  });
  return txResult.txHash;
}


// ---------------------------------------------------------------------------
// set_milestones — issue #1765
// Called after create_campaign to register the on-chain milestone plan.
// ---------------------------------------------------------------------------

export interface MilestoneInput {
  description: string;
  /** Payout share in basis points. All milestones for a campaign must sum to 10 000. */
  payout_bps: number;
}

/**
 * Register the milestone payout plan for `campaignId` on-chain.
 *
 * The contract expects `set_milestones(campaign_id: u32, milestones: Vec<{description: String, payout_bps: u32}>)`.
 * `payout_bps` values must sum to 10 000 (BPS_DENOMINATOR).
 *
 * @param campaignId - The id returned by create_campaign.
 * @param milestones - Array of milestone inputs; payout_bps must sum to 10 000.
 */
export async function setMilestones(
  campaignId: number,
  milestones: MilestoneInput[],
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) {
    // Update the in-memory mock so getMilestones returns the plan immediately.
    const mockCampaign = MOCK_CAMPAIGNS.find((c) => c.id === campaignId);
    if (mockCampaign) {
      mockCampaign.milestones = milestones.map((m, i) => ({
        targetAmount: BigInt(0), // payout_bps is used on-chain; targetAmount is UI-only
        description: m.description,
      }));
    }
    return emitMockLifecycle(`mock_tx_set_milestones_${campaignId}`, options);
  }
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);

  // Encode each milestone as an ScVal map { description: String, payout_bps: u32 }
  const encodedMilestones = xdr.ScVal.scvVec(
    milestones.map((m) => {
      const fields: [string, xdr.ScVal][] = [
        ["description", nativeToScVal(m.description, { type: "string" })],
        ["payout_bps", nativeToScVal(m.payout_bps, { type: "u32" })],
      ];
      fields.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      return xdr.ScVal.scvMap(
        fields.map(([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })),
      );
    }),
  );

  const op = contract.call(
    "set_milestones",
    nativeToScVal(campaignId, { type: "u32" }),
    encodedMilestones,
  );
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "set_milestones",
    });
    clearContractCacheByMethod("get_milestones");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Convert an array of milestone form entries (targetAmount in stroops, description)
 * into MilestoneInput objects with payout_bps derived proportionally.
 *
 * Rules:
 * - If total target is 0 or milestones are empty, returns [].
 * - Distributes bps proportionally to targetAmount, rounding down.
 * - Gives any remaining bps (due to rounding) to the last milestone.
 *
 * The result always sums to exactly BPS_DENOMINATOR (10 000) when non-empty.
 */
export function milestoneFormEntriesToInputs(
  entries: { targetAmount: bigint; description: string }[],
): MilestoneInput[] {
  const valid = entries.filter((e) => e.targetAmount > BigInt(0) && e.description.trim());
  if (valid.length === 0) return [];

  const total = valid.reduce((sum, e) => sum + e.targetAmount, BigInt(0));
  if (total === BigInt(0)) return [];

  const bpsValues: number[] = valid.map((e) =>
    Number((e.targetAmount * BigInt(BPS_DENOMINATOR)) / total),
  );

  // Fix rounding: assign remainder to last milestone.
  const assigned = bpsValues.reduce((s, v) => s + v, 0);
  const remainder = BPS_DENOMINATOR - assigned;
  if (bpsValues.length > 0) {
    bpsValues[bpsValues.length - 1] += remainder;
  }

  return valid.map((e, i) => ({
    description: e.description.trim(),
    payout_bps: bpsValues[i],
  }));
}
