import { Address, Contract, nativeToScVal } from "@stellar/stellar-sdk";
import {
  ContractError,
  ContractErrorException,
  getContractErrorCode,
  parseContractError,
} from "../../../utils/contractErrors";
import { validateStellarAddress } from "../../../utils/validators";
import { captureTransactionError } from "../../errorTracking";
import { appendWalletTransaction } from "../../transactionLog";
import { getSignerAddress } from "../../walletSigner";
import { clearContractCacheByMethod } from "../cache";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import { isScValVoid } from "../decoders";
import { contributionKey, mockPersonalCaps } from "../mocks";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";
import { generated, invokeViewMethod } from "../view";

// ---------------------------------------------------------------------------
// Voting functions — wired to real contract
// ---------------------------------------------------------------------------

export async function getApproveVotes(campaignId: number): Promise<number> {
  if (USE_MOCKS) return 0;
  try {
    return await generated.getApproveVotes(campaignId);
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function getRejectVotes(campaignId: number): Promise<number> {
  if (USE_MOCKS) return 0;
  try {
    return await generated.getRejectVotes(campaignId);
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function hasVoted(campaignId: number, voter: string): Promise<boolean> {
  if (USE_MOCKS) return false;
  try {
    return await generated.hasVoted(campaignId, voter);
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function getDelegate(delegator: string): Promise<string | null> {
  validateStellarAddress(delegator);
  if (USE_MOCKS) return null;
  try {
    const result = await invokeViewMethod("get_delegate", [new Address(delegator).toScVal()]);
    return result && !isScValVoid(result) ? Address.fromScVal(result).toString() : null;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function delegateVotes(
  delegator: string,
  delegate: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(delegator);
  validateStellarAddress(delegate);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_delegate_votes", options);
  const op = new Contract(CONTRACT_ADDRESS).call(
    "delegate_votes",
    new Address(delegator).toScVal(),
    new Address(delegate).toScVal(),
  );
  try {
    const txResult = await buildAndSubmitTransaction(delegator, op, {
      ...options,
      operation: "delegate_votes",
    });
    clearContractCacheByMethod("get_delegate");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function undelegateVotes(
  delegator: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(delegator);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_undelegate_votes", options);
  const op = new Contract(CONTRACT_ADDRESS).call(
    "undelegate_votes",
    new Address(delegator).toScVal(),
  );
  try {
    const txResult = await buildAndSubmitTransaction(delegator, op, {
      ...options,
      operation: "undelegate_votes",
    });
    clearContractCacheByMethod("get_delegate");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function castDelegatedVote(
  campaignId: number,
  delegate: string,
  delegator: string,
  approve: boolean,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(delegate);
  validateStellarAddress(delegator);
  if (USE_MOCKS) return emitMockLifecycle(`mock_tx_cast_delegated_vote_${campaignId}`, options);
  const op = new Contract(CONTRACT_ADDRESS).call(
    "cast_delegated_vote",
    nativeToScVal(campaignId, { type: "u32" }),
    new Address(delegate).toScVal(),
    new Address(delegator).toScVal(),
    nativeToScVal(approve, { type: "bool" }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(delegate, op, {
      ...options,
      operation: "cast_delegated_vote",
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function getMinVotesQuorum(): Promise<number> {
  if (USE_MOCKS) return 10;
  try {
    return await generated.getMinVotesQuorum();
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function getApprovalThresholdBps(): Promise<number> {
  if (USE_MOCKS) return 5000;
  try {
    return await generated.getApprovalThresholdBps();
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Whether an off-chain comment has been censured on-chain (#1682).
 *
 * The contract stores censure records keyed by an opaque 32-byte comment hash;
 * the frontend computes that hash with `hashComment` in `./commentHash`.
 * Unknown hashes read as not censured.
 */
export async function isCommentCensured(campaignId: number, commentHash: string): Promise<boolean> {
  if (USE_MOCKS) return false;
  try {
    return await generated.isCommentCensured(campaignId, commentHash);
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Set or update a personal contribution cap for a campaign.
 * Pass BigInt(0) to remove the cap (unlimited).
 * Returns the transaction hash on success.
 */
export async function setPersonalCap(
  campaignId: number,
  contributor: string,
  capAmount: bigint,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(contributor);

  if (USE_MOCKS) {
    mockPersonalCaps.set(contributionKey(campaignId, contributor), capAmount);
    return emitMockLifecycle("mock_tx_set_personal_cap", options);
  }
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "set_personal_cap",
    nativeToScVal(campaignId, { type: "u32" }),
    new Address(contributor).toScVal(),
    nativeToScVal(capAmount, { type: "i128" }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(contributor, op, {
      ...options,
      operation: "set_personal_cap",
    });
    clearContractCacheByMethod("get_personal_cap");
    appendWalletTransaction({
      walletAddress: contributor,
      campaignId,
      action: "set_personal_cap",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    const errorCode = getContractErrorCode(err);
    captureTransactionError(
      "set_personal_cap",
      campaignId,
      error,
      errorCode ? String(errorCode) : undefined,
    );
    throw new Error(parseContractError(err));
  }
}

export async function removePersonalCap(
  campaignId: number,
  contributor: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(contributor);

  if (USE_MOCKS) {
    const key = contributionKey(campaignId, contributor);
    if (!mockPersonalCaps.has(key)) {
      throw new Error(
        parseContractError(new ContractErrorException(ContractError.PersonalCapNotFound)),
      );
    }
    mockPersonalCaps.delete(key);
    return emitMockLifecycle("mock_tx_remove_personal_cap", options);
  }

  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "remove_personal_cap",
    nativeToScVal(campaignId, { type: "u32" }),
    new Address(contributor).toScVal(),
  );
  try {
    const txResult = await buildAndSubmitTransaction(contributor, op, {
      ...options,
      operation: "remove_personal_cap",
    });
    clearContractCacheByMethod("get_personal_cap");
    appendWalletTransaction({
      walletAddress: contributor,
      campaignId,
      action: "remove_personal_cap",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    const errorCode = getContractErrorCode(err);
    captureTransactionError(
      "remove_personal_cap",
      campaignId,
      error,
      errorCode ? String(errorCode) : undefined,
    );
    throw new Error(parseContractError(err));
  }
}

/**
 * Cast a vote on a campaign via Freighter wallet.
 * approve = true → upvote, approve = false → downvote.
 */
export async function voteOnCampaign(
  campaignId: number,
  voter: string,
  approve: boolean,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) {
    return emitMockLifecycle(
      `mock_tx_vote_${campaignId}_${approve ? "approve" : "reject"}`,
      options,
    );
  }
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "vote_on_campaign",
    nativeToScVal(campaignId, { type: "u32" }),
    new Address(voter).toScVal(),
    nativeToScVal(approve, { type: "bool" }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(voter, op, {
      ...options,
      operation: "vote_on_campaign",
    });
    appendWalletTransaction({
      walletAddress: voter,
      campaignId,
      action: "vote",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    const errorCode = getContractErrorCode(err);
    captureTransactionError(
      "vote_on_campaign",
      campaignId,
      error,
      errorCode ? String(errorCode) : undefined,
    );
    throw new Error(parseContractError(err));
  }
}

/**
 * Trigger on-chain campaign verification using accumulated votes.
 * Can be called by anyone once quorum + threshold are met.
 */
export async function verifyCampaignWithVotes(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_verify_with_votes", options);
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "verify_campaign_with_votes",
    nativeToScVal(campaignId, { type: "u32" }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "verify_campaign_with_votes",
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}
