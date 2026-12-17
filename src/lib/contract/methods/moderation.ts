import { Contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { parseContractError } from "../../../utils/contractErrors";
import { getSignerAddress } from "../../walletSigner";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";
import { invokeViewMethod } from "../view";

// ---------------------------------------------------------------------------
// Admin moderation — issue #1781
// ---------------------------------------------------------------------------

/**
 * Cancel a campaign as admin.
 */
export async function adminCancelCampaign(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_admin_cancel_campaign", options);

  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call("admin_cancel_campaign", nativeToScVal(campaignId, { type: "u32" }));

  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "admin_cancel_campaign",
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Censure a comment by its hash (hides it from view).
 */
export async function censureComment(
  commentHash: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (!commentHash || commentHash.length !== 64) {
    throw new Error("Invalid comment hash format");
  }

  if (USE_MOCKS) return emitMockLifecycle("mock_tx_censure_comment", options);

  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);

  const hashBuffer = Buffer.from(commentHash, "hex");
  const hashScVal = xdr.ScVal.scvBytes(hashBuffer);

  const op = contract.call("censure_comment", hashScVal);

  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "censure_comment",
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Uncensure a comment (make it visible again).
 */
export async function uncensureComment(
  commentHash: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (!commentHash || commentHash.length !== 64) {
    throw new Error("Invalid comment hash format");
  }

  if (USE_MOCKS) return emitMockLifecycle("mock_tx_uncensure_comment", options);

  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);

  const hashBuffer = Buffer.from(commentHash, "hex");
  const hashScVal = xdr.ScVal.scvBytes(hashBuffer);

  const op = contract.call("uncensure_comment", hashScVal);

  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "uncensure_comment",
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Get the count of censured comments (view method).
 */
export async function getCensuredCommentCount(): Promise<number> {
  if (USE_MOCKS) return 0;

  try {
    const result = await invokeViewMethod("get_censured_comment_count", []);
    return result ? result.u32() : 0;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}
