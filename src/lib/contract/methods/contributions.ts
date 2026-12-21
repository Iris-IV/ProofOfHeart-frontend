import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  nativeToScVal,
  rpc,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import {
  getContractErrorCode,
  normalizeContractError,
  parseContractError,
} from "../../../utils/contractErrors";
import { validateAmount, validateStellarAddress } from "../../../utils/validators";
import { captureTransactionError } from "../../errorTracking";
import { appendWalletTransaction } from "../../transactionLog";
import { getSignerAddress } from "../../walletSigner";
import { clearContractCacheByMethod, getCachedAccount } from "../cache";
import { CONTRACT_ADDRESS, NETWORK_PASSPHRASE, USE_MOCKS } from "../config";
import { contributionKey, mockContributions } from "../mocks";
import { withRpcServer } from "../rpc";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";

/**
 * Simulate the exact contribution operation and return the assembled
 * transaction fee. Soroban RPC derives this from CPU, memory, ledger reads and
 * writes, so callers no longer have to guess with a fixed "gas limit".
 */
export async function estimateContributeNetworkFee(
  campaignId: number,
  contributor: string,
  amount: bigint,
): Promise<bigint> {
  validateStellarAddress(contributor);
  validateAmount(amount);
  if (USE_MOCKS) return 100_000n;

  const cached = await getCachedAccount(contributor);
  // TransactionBuilder increments its source Account during build. Estimation
  // must not consume a sequence number from the shared submission cache.
  const source = new Account(cached.accountId(), cached.sequenceNumber());
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "contribute",
    nativeToScVal(campaignId, { type: "u32" }),
    new Address(contributor).toScVal(),
    nativeToScVal(amount, { type: "i128" }),
  );
  const transaction = new TransactionBuilder(source, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(300)
    .build();

  const simulation = await withRpcServer((server) => server.simulateTransaction(transaction));
  if (rpc.Api.isSimulationError(simulation)) {
    throw normalizeContractError(simulation, "Unable to estimate transaction fee.");
  }

  const prepared = rpc
    .assembleTransaction(transaction, simulation)
    .build();
  return BigInt(prepared.fee);
}

export async function contribute(
  campaignId: number,
  contributor: string,
  amount: bigint,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(contributor);
  validateAmount(amount);

  if (USE_MOCKS) {
    const key = contributionKey(campaignId, contributor);
    mockContributions.set(key, (mockContributions.get(key) ?? BigInt(0)) + amount);
    return emitMockLifecycle("mock_tx_contribute", options);
  }
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "contribute",
    nativeToScVal(campaignId, { type: "u32" }),
    new Address(contributor).toScVal(),
    nativeToScVal(amount, { type: "i128" }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(contributor, op, {
      ...options,
      operation: "contribute",
    });
    appendWalletTransaction({
      walletAddress: contributor,
      campaignId,
      action: "contribute",
      txHash: txResult.txHash,
    });

    // Invalidate cache for this campaign and contribution
    clearContractCacheByMethod("get_campaign");
    clearContractCacheByMethod("get_contribution");
    clearContractCacheByMethod("get_lifetime_contribution");

    return txResult.txHash;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    const errorCode = getContractErrorCode(err);
    captureTransactionError(
      "contribute",
      campaignId,
      error,
      errorCode ? String(errorCode) : undefined,
    );
    throw new Error(parseContractError(err));
  }
}

export async function withdrawFunds(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_withdraw_funds", options);
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call("withdraw_funds", nativeToScVal(campaignId, { type: "u32" }));
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "withdraw_funds",
    });
    appendWalletTransaction({
      walletAddress: callerAddress,
      campaignId,
      action: "withdraw",
      txHash: txResult.txHash,
    });

    // Invalidate campaign cache as status changes after withdrawal
    clearContractCacheByMethod("get_campaign");

    return txResult.txHash;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    const errorCode = getContractErrorCode(err);
    captureTransactionError(
      "withdraw_funds",
      campaignId,
      error,
      errorCode ? String(errorCode) : undefined,
    );
    throw new Error(parseContractError(err));
  }
}

/**
 * Cancel a campaign (creator only).
 * Returns the transaction hash on success.
 */
export async function cancelCampaign(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_cancel_campaign", options);
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call("cancel_campaign", nativeToScVal(campaignId, { type: "u32" }));
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "cancel_campaign",
    });
    return txResult.txHash;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    const errorCode = getContractErrorCode(err);
    captureTransactionError(
      "cancel_campaign",
      campaignId,
      error,
      errorCode ? String(errorCode) : undefined,
    );
    throw new Error(parseContractError(err));
  }
}

/**
 * Claim a refund from a cancelled or failed campaign.
 * Returns the transaction hash on success.
 */
export async function claimRefund(
  campaignId: number,
  contributor: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(contributor);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_claim_refund", options);
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "claim_refund",
    nativeToScVal(campaignId, { type: "u32" }),
    new Address(contributor).toScVal(),
  );
  try {
    const txResult = await buildAndSubmitTransaction(contributor, op, {
      ...options,
      operation: "claim_refund",
    });
    appendWalletTransaction({
      walletAddress: contributor,
      campaignId,
      action: "claim_refund",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    const error = err instanceof Error ? err : new Error(String(err));
    const errorCode = getContractErrorCode(err);
    captureTransactionError(
      "claim_refund",
      campaignId,
      error,
      errorCode ? String(errorCode) : undefined,
    );
    throw new Error(parseContractError(err));
  }
}

export async function depositRevenue(
  campaignId: number,
  amount: bigint,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateAmount(amount);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_deposit_revenue", options);
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "deposit_revenue",
    nativeToScVal(campaignId, { type: "u32" }),
    nativeToScVal(amount, { type: "i128" }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "deposit_revenue",
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function claimRevenue(
  campaignId: number,
  contributor: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(contributor);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_claim_revenue", options);
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "claim_revenue",
    nativeToScVal(campaignId, { type: "u32" }),
    new Address(contributor).toScVal(),
  );
  try {
    const txResult = await buildAndSubmitTransaction(contributor, op, {
      ...options,
      operation: "claim_revenue",
    });
    appendWalletTransaction({
      walletAddress: contributor,
      campaignId,
      action: "claim_revenue",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/**
 * Creator withdraws their retained share of the revenue pool. The contract
 * rejects with NoFundsToWithdraw once the entitlement is fully claimed.
 */
export async function claimCreatorRevenue(
  campaignId: number,
  creator: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(creator);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_claim_creator_revenue", options);
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call("claim_creator_revenue", nativeToScVal(campaignId, { type: "u32" }));
  try {
    const txResult = await buildAndSubmitTransaction(creator, op, {
      ...options,
      operation: "claim_creator_revenue",
    });
    clearContractCacheByMethod("get_revenue_pool");
    clearContractCacheByMethod("get_revenue_claimed");
    appendWalletTransaction({
      walletAddress: creator,
      campaignId,
      action: "claim_creator_revenue",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}
