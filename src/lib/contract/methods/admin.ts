import { Address, Contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { parseContractError } from "../../../utils/contractErrors";
import { validateStellarAddress } from "../../../utils/validators";
import { getSignerAddress } from "../../walletSigner";
import { clearContractCacheByMethod } from "../cache";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";

export async function verifyCampaign(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_verify_campaign", options);
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call("verify_campaign", nativeToScVal(campaignId, { type: "u32" }));
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "verify_campaign",
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Update the platform fee (admin only).
 */
export async function updatePlatformFee(
  platformFee: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_update_platform_fee", options);

  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call("update_platform_fee", nativeToScVal(platformFee, { type: "u32" }));

  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "update_platform_fee",
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Transfer the admin role to a new address (admin only).
 */
export async function updateAdmin(
  newAdmin: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(newAdmin);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_update_admin", options);

  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call("update_admin", new Address(newAdmin).toScVal());

  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "update_admin",
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function initiateAdminTransfer(
  newAdmin: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(newAdmin);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_initiate_admin_transfer", options);
  const callerAddress = await getSignerAddress();
  const op = new Contract(CONTRACT_ADDRESS).call(
    "initiate_admin_transfer",
    new Address(newAdmin).toScVal(),
  );
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "initiate_admin_transfer",
    });
    clearContractCacheByMethod("get_pending_admin");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function acceptAdminTransfer(
  pendingAdmin: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(pendingAdmin);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_accept_admin_transfer", options);
  const op = new Contract(CONTRACT_ADDRESS).call("accept_admin_transfer");
  try {
    const txResult = await buildAndSubmitTransaction(pendingAdmin, op, {
      ...options,
      operation: "accept_admin_transfer",
    });
    clearContractCacheByMethod("get_admin");
    clearContractCacheByMethod("get_pending_admin");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function cancelAdminTransfer(options?: TransactionLifecycleOptions): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_cancel_admin_transfer", options);
  const callerAddress = await getSignerAddress();
  const op = new Contract(CONTRACT_ADDRESS).call("cancel_admin_transfer");
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "cancel_admin_transfer",
    });
    clearContractCacheByMethod("get_pending_admin");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}


// ---------------------------------------------------------------------------
// Batch verification — issue #1782
// ---------------------------------------------------------------------------

/**
 * Verify multiple campaigns in a single batch transaction (up to 50).
 * Returns the transaction hash and result with verified/failed IDs.
 */
export async function verifyCampaigns(
  campaignIds: number[],
  options?: TransactionLifecycleOptions,
): Promise<{ txHash: string; verified: number[]; failed: number[] }> {
  if (campaignIds.length === 0) {
    throw new Error("At least one campaign must be selected");
  }
  if (campaignIds.length > 50) {
    throw new Error("Maximum 50 campaigns per batch");
  }

  if (USE_MOCKS) {
    await emitMockLifecycle("mock_tx_verify_campaigns", options);
    return { txHash: "mock_tx_hash", verified: campaignIds, failed: [] };
  }

  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);

  const idsAsScVal = campaignIds.map((id) => nativeToScVal(id, { type: "u32" }));
  const vectorArg = xdr.ScVal.scvVec(idsAsScVal);

  const op = contract.call("verify_campaigns", vectorArg);

  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "verify_campaigns",
    });

    // Parse return value: (Vec<u32>, Vec<u32>) = (verified_ids, failed_ids)
    const returnVal = txResult.returnValue;
    const verified = parseIdVector(returnVal?.[0]);
    const failed = parseIdVector(returnVal?.[1]);

    return { txHash: txResult.txHash, verified, failed };
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Batch verify all milestones for a campaign.
 */
export async function batchVerifyMilestones(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<{ txHash: string; verifiedIds: number[] }> {
  if (USE_MOCKS) {
    await emitMockLifecycle("mock_tx_batch_verify_milestones", options);
    return { txHash: "mock_tx_hash", verifiedIds: [] };
  }

  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);

  const op = contract.call("batch_verify_milestones", nativeToScVal(campaignId, { type: "u32" }));

  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "batch_verify_milestones",
    });

    const verifiedIds = parseIdVector(txResult.returnValue);
    return { txHash: txResult.txHash, verifiedIds };
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

// Helper to parse vector of u32s from ScVal
function parseIdVector(scval: xdr.ScVal | undefined): number[] {
  if (!scval) return [];
  if (scval.kind() !== xdr.ScValType.scvVec()) return [];
  return scval.vec()?.map((item) => item.u32() ?? 0) ?? [];
}
