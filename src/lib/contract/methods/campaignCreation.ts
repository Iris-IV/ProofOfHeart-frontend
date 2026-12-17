import { Address, Contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { Category, Milestone } from "../../../types";
import { getContractErrorCode, parseContractError } from "../../../utils/contractErrors";
import {
  validateAmount,
  validateDuration,
  validateFundingGoal,
  validateMaxContributionPerUser,
  validateRevenueShare,
  validateStellarAddress,
} from "../../../utils/validators";
import { captureTransactionError } from "../../errorTracking";
import { clearContractCacheByMethod, requireExistingCreatorAccount } from "../cache";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import { makeMockCampaign, MOCK_CAMPAIGNS, MOCK_TIMESTAMP_SEC } from "../mocks";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";
import { getFundingGoalBounds } from "./platform";

// ---------------------------------------------------------------------------
// Public API — Write (mutate) functions
// ---------------------------------------------------------------------------

export async function init(
  admin: string,
  token: string,
  platformFee: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(admin);
  validateStellarAddress(token);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_init", options);
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "init",
    new Address(admin).toScVal(),
    new Address(token).toScVal(),
    nativeToScVal(platformFee, { type: "u32" }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(admin, op, { ...options, operation: "init" });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export interface CreateCampaignResult {
  txHash: string;
  /** Id the contract assigned to the new campaign, or `null` if it could not be read. */
  campaignId: number | null;
}

interface CreateCampaignFields {
  creator: string;
  title: string;
  description: string;
  fundingGoal: bigint;
  durationDays: number;
  category: Category;
  hasRevenueSharing: boolean;
  revenueSharePercentage: number;
  maxContributionPerUser: bigint;
}

export interface BatchContribution {
  campaignId: number;
  contributor: string;
  amount: bigint;
}

function encodeBatchContributions(items: BatchContribution[]): xdr.ScVal {
  if (items.length === 0 || items.length > 20)
    throw new Error("Batch contribution must contain 1..20 items");
  const encoded = items.map((item) => {
    validateStellarAddress(item.contributor);
    validateAmount(item.amount);
    const fields: [string, xdr.ScVal][] = [
      ["amount", nativeToScVal(item.amount, { type: "i128" })],
      ["campaign_id", nativeToScVal(item.campaignId, { type: "u32" })],
      ["contributor", new Address(item.contributor).toScVal()],
    ];
    return xdr.ScVal.scvMap(
      fields.map(([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })),
    );
  });
  return xdr.ScVal.scvVec(encoded);
}

export async function batchContribute(
  contributions: BatchContribution[],
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (contributions.length === 0 || contributions.length > 20) {
    throw new Error("Batch contribution must contain 1..20 items");
  }
  const firstContribution = contributions[0];
  if (!firstContribution) throw new Error("Batch contribution must contain 1..20 items");
  const contributor = firstContribution.contributor;
  if (!contributions.every((item) => item.contributor === contributor)) {
    throw new Error("All batch contributions must use the same contributor");
  }
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_batch_contribute", options);
  const op = new Contract(CONTRACT_ADDRESS).call(
    "batch_contribute",
    encodeBatchContributions(contributions),
  );
  try {
    const txResult = await buildAndSubmitTransaction(contributor, op, {
      ...options,
      operation: "batch_contribute",
    });
    clearContractCacheByMethod("get_campaign");
    clearContractCacheByMethod("get_contribution");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Encode the arguments of `create_campaign`. The contract takes one
 * `CreateCampaignParams` struct, which is an ScVal map keyed by symbols. Soroban
 * requires struct map keys in sorted order, so the keys are sorted here.
 */
export function encodeCreateCampaignParams(params: CreateCampaignFields): xdr.ScVal {
  const fields: [string, xdr.ScVal][] = [
    ["creator", new Address(params.creator).toScVal()],
    ["title", nativeToScVal(params.title, { type: "string" })],
    ["description", nativeToScVal(params.description, { type: "string" })],
    ["funding_goal", nativeToScVal(params.fundingGoal, { type: "i128" })],
    ["duration_days", nativeToScVal(params.durationDays, { type: "u64" })],
    ["category", nativeToScVal(params.category, { type: "u32" })],
    ["has_revenue_sharing", nativeToScVal(params.hasRevenueSharing, { type: "bool" })],
    ["revenue_share_percentage", nativeToScVal(params.revenueSharePercentage, { type: "u32" })],
    ["max_contribution_per_user", nativeToScVal(params.maxContributionPerUser, { type: "i128" })],
  ];
  fields.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  return xdr.ScVal.scvMap(
    fields.map(([key, val]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val })),
  );
}

export async function createCampaign(
  creator: string,
  title: string,
  description: string,
  fundingGoal: bigint,
  durationDays: number,
  category: Category,
  hasRevenueSharing: boolean,
  revenueSharePercentage: number,
  tags: string[],
  maxContributionPerUser: bigint = BigInt(0),
  options?: TransactionLifecycleOptions & { coverImageUrl?: string; milestones?: Milestone[] },
): Promise<CreateCampaignResult> {
  validateStellarAddress(creator);
  validateFundingGoal(fundingGoal);
  validateDuration(durationDays);
  if (hasRevenueSharing) {
    validateRevenueShare(revenueSharePercentage);
  }
  validateMaxContributionPerUser(maxContributionPerUser);

  // The contract's `CreateCampaignParams` has no field for tags, cover images
  // or milestones, so they travel in a `===POH_EXT===` suffix on the description.
  // decodeCampaign() reads the suffix back out. Without this, creating a campaign
  // silently drops them.
  let finalDescription = description;
  if (
    options?.coverImageUrl ||
    (options?.milestones && options.milestones.length > 0) ||
    tags.length > 0
  ) {
    const ext = {
      tags,
      coverImageUrl: options?.coverImageUrl,
      milestones: options?.milestones?.map((m) => ({
        targetAmount: m.targetAmount.toString(),
        description: m.description,
      })),
    };
    finalDescription = `${description}\n\n===POH_EXT===\n${JSON.stringify(ext)}`;
  }

  if (USE_MOCKS) {
    const txHash = emitMockLifecycle("mock_tx_create_campaign", options);
    const campaignId = MOCK_CAMPAIGNS.length + 1;
    MOCK_CAMPAIGNS.push(
      makeMockCampaign({
        id: campaignId,
        creator,
        title,
        // Mock campaigns hold tags, cover and milestones as fields, not in a blob.
        description,
        funding_goal: fundingGoal,
        deadline: MOCK_TIMESTAMP_SEC + durationDays * 86400,
        amount_raised: BigInt(0),
        is_active: true,
        created_at: MOCK_TIMESTAMP_SEC,
        funds_withdrawn: false,
        is_cancelled: false,
        is_verified: false,
        category,
        has_revenue_sharing: hasRevenueSharing,
        revenue_share_percentage: revenueSharePercentage,
        tags,
        cover_image_url: options?.coverImageUrl,
        milestones: options?.milestones,
        max_contribution_per_user: maxContributionPerUser,
      }),
    );
    return { txHash, campaignId };
  }

  await requireExistingCreatorAccount(creator);
  // Entry-point safety net for non-form callers; preserve the existing
  // account-not-found validation before making administrative view calls.
  validateFundingGoal(fundingGoal, await getFundingGoalBounds(true));
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "create_campaign",
    encodeCreateCampaignParams({
      creator,
      title,
      description: finalDescription,
      fundingGoal,
      durationDays,
      category,
      hasRevenueSharing,
      revenueSharePercentage,
      maxContributionPerUser,
    }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(creator, op, {
      ...options,
      operation: "create_campaign",
    });

    // Invalidate campaign count and list cache
    clearContractCacheByMethod("get_campaign_count");
    clearContractCacheByMethod("get_campaign");

    // `create_campaign` returns the new campaign's id as `Result<u32, Error>`.
    const returned = txResult.returnValue;
    return {
      txHash: txResult.txHash,
      campaignId: returned ? returned.u32() : null,
    };
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    const errorCode = getContractErrorCode(err);
    captureTransactionError("create_campaign", 0, error, errorCode ? String(errorCode) : undefined);
    throw new Error(parseContractError(err));
  }
}
