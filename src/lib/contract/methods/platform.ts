import { Address, nativeToScVal, scValToBigInt } from "@stellar/stellar-sdk";
import { parseContractError } from "../../../utils/contractErrors";
import { USE_MOCKS } from "../config";
import { isScValVoid } from "../decoders";
import { contributionKey, getMockPausedState, mockContributions } from "../mocks";
import { generated, invokeViewMethod } from "../view";
import { getPersonalCap } from "./campaigns";

export async function getAdmin(): Promise<string> {
  if (USE_MOCKS) return "GADMIN123456789012345678901234567890123456789012345678901234567890";
  try {
    return await generated.getAdmin();
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/** The address awaiting acceptance of the two-step admin transfer, if any. */
export async function getPendingAdmin(): Promise<string | null> {
  if (USE_MOCKS) return null;
  try {
    const result = await invokeViewMethod("get_pending_admin");
    return result && !isScValVoid(result) ? Address.fromScVal(result).toString() : null;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export const EXPECTED_CONTRACT_VERSION = 1;

/**
 * Fetches the contract version.
 */
export async function getVersion(): Promise<number> {
  if (USE_MOCKS) return 1;

  try {
    return await generated.getVersion();
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Fetches the platform fee in basis points.
 */
/**
 * Administrator-configured campaign goal range, in contract-native stroops.
 * View calls are cached for 30 seconds; use fresh=true immediately before
 * opening a wallet signature prompt to avoid stale administrative limits.
 */
export interface FundingGoalBounds {
  min: bigint;
  max: bigint;
}

export async function getFundingGoalBounds(fresh = false): Promise<FundingGoalBounds> {
  if (USE_MOCKS) return { min: 100_000n, max: 1_000_000_000_000_000n };
  const [minValue, maxValue] = await Promise.all([
    invokeViewMethod("get_min_campaign_funding_goal", [], { fresh }),
    invokeViewMethod("get_max_campaign_funding_goal", [], { fresh }),
  ]);
  if (!minValue || !maxValue) throw new Error("Unable to read campaign funding-goal bounds.");
  const min = scValToBigInt(minValue);
  const max = scValToBigInt(maxValue);
  if (min <= 0n || max < min)
    throw new Error("The contract returned an invalid funding-goal range.");
  return { min, max };
}

export interface PlatformStatus {
  isPaused: boolean;
  isCreationDisabled: boolean;
}

export async function getPlatformStatus(fresh = false): Promise<PlatformStatus> {
  if (USE_MOCKS) return { isPaused: getMockPausedState(), isCreationDisabled: false };
  const [paused, creationDisabled] = await Promise.all([
    invokeViewMethod("is_paused", [], { fresh }),
    invokeViewMethod("is_creation_disabled", [], { fresh }),
  ]);
  if (!paused || !creationDisabled) throw new Error("Unable to verify platform status.");
  return { isPaused: paused.b(), isCreationDisabled: creationDisabled.b() };
}

export async function getMaxContributionPerTx(fresh = false): Promise<bigint> {
  if (USE_MOCKS) return 0n;
  const value = await invokeViewMethod("get_max_contribution_per_tx", [], { fresh });
  if (!value) throw new Error("Unable to read per-transaction contribution cap.");
  return scValToBigInt(value);
}

/** Lifetime includes refunded contributions; unlike get_contribution, it never decreases. */
export async function getLifetimeContribution(
  campaignId: number,
  contributor: string,
  fresh = false,
): Promise<bigint> {
  if (USE_MOCKS) return mockContributions.get(contributionKey(campaignId, contributor)) ?? 0n;
  const value = await invokeViewMethod(
    "get_lifetime_contribution",
    [nativeToScVal(campaignId, { type: "u32" }), new Address(contributor).toScVal()],
    { fresh },
  );
  if (!value) throw new Error("Unable to read lifetime contribution.");
  return scValToBigInt(value);
}

/** One batched read for donation allowance, always in stroops. */
export async function getDonationLimits(
  campaignId: number,
  contributor: string,
  fresh = false,
): Promise<{ maxPerTx: bigint; lifetime: bigint; personalCap: bigint }> {
  const [maxPerTx, lifetime, personalCap] = await Promise.all([
    getMaxContributionPerTx(fresh),
    getLifetimeContribution(campaignId, contributor, fresh),
    getPersonalCap(campaignId, contributor, fresh),
  ]);
  return { maxPerTx, lifetime, personalCap };
}

export async function getPlatformFee(): Promise<number> {
  if (USE_MOCKS) return 250;

  try {
    return await generated.getPlatformFee();
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}
