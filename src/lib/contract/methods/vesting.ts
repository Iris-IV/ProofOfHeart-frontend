import { Contract, nativeToScVal } from "@stellar/stellar-sdk";
import { getContractErrorCode, parseContractError } from "../../../utils/contractErrors";
import { captureTransactionError } from "../../errorTracking";
import { type SpecCampaignReserve } from "../../generated/client";
import { appendWalletTransaction } from "../../transactionLog";
import { getSignerAddress } from "../../walletSigner";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";
import { generated } from "../view";

// ---------------------------------------------------------------------------
// Vesting reserve
// ---------------------------------------------------------------------------

export interface CampaignReserve {
  /** Reserve amount in stroops (i128). */
  amount: bigint;
  /** Unix timestamp (seconds) when the reserve becomes claimable. */
  release_timestamp: number;
  /** Whether the reserve has already been claimed. */
  released: boolean;
}

/**
 * Returns the vesting reserve status for a campaign, or null when no reserve
 * exists (i.e. the campaign did not use vesting withdrawal).
 *
 * Calls the contract view method `get_campaign_reserve(campaign_id)` which
 * returns `Option<{ amount: i128, release_timestamp: u64, released: bool }>`.
 */
export async function getCampaignReserve(campaignId: number): Promise<CampaignReserve | null> {
  if (USE_MOCKS) return null;
  try {
    const reserve: SpecCampaignReserve | null = await generated.getCampaignReserve(campaignId);
    if (!reserve) return null;
    return {
      amount: reserve.amount,
      release_timestamp: Number(reserve.release_timestamp),
      released: reserve.released,
    };
  } catch {
    return null;
  }
}

/**
 * Claim the vesting reserve for a campaign (creator only, after release_timestamp).
 * Returns the transaction hash on success.
 */
export async function claimReserve(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_claim_reserve", options);
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call("withdraw_reserve", nativeToScVal(campaignId, { type: "u32" }));
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "claim_reserve",
    });
    appendWalletTransaction({
      walletAddress: callerAddress,
      campaignId,
      action: "claim_reserve",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    const errorCode = getContractErrorCode(err);
    captureTransactionError(
      "claim_reserve",
      campaignId,
      error,
      errorCode ? String(errorCode) : undefined,
    );
    throw new Error(parseContractError(err));
  }
}
