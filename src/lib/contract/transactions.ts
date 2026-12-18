import { BASE_FEE, Memo, rpc, Transaction, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { normalizeContractError } from "../../utils/contractErrors";
import { wrapFreighterError } from "../../utils/freighterErrors";
import {
  classifyRpcFailure,
  classifySimulationFailure,
  recordObservabilityFailure,
  recordObservabilityKind,
  recordObservabilitySuccess,
} from "../observability";
import { signTransactionXdr } from "../walletSigner";
import { _accountCache, getCachedAccount, invalidateViewsAfterWrite } from "./cache";
import { NETWORK_PASSPHRASE } from "./config";
import { getPlatformStatus } from "./methods/platform";
import { isConnectionError, sleep, withRpcServer } from "./rpc";

export type TransactionLifecyclePhase =
  "building" | "signing" | "submitting" | "confirming" | "confirmed" | "failed";

export interface TransactionLifecycleUpdate {
  phase: TransactionLifecyclePhase;
  txHash?: string;
  rpcStatus?: string;
}

export interface TransactionLifecycleOptions {
  onStatus?: (update: TransactionLifecycleUpdate) => void;
  timeoutMs?: number;
  /** Soroban contract method name for observability metrics. */
  operation?: string;
  /** Optional memo to attach to the transaction (e.g. campaign/cause ID). */
  memo?: string;
}


// ---------------------------------------------------------------------------
// Helpers — transaction building & submission
// ---------------------------------------------------------------------------

const SEND_TX_RETRY_DELAYS_MS = [100, 200, 400];

export async function buildAndSubmitTransaction(
  sourcePublicKey: string,
  contractOp: xdr.Operation,
  options?: TransactionLifecycleOptions,
): Promise<rpc.Api.GetSuccessfulTransactionResponse> {
  const operation = options?.operation ?? "contract_invoke";

  options?.onStatus?.({ phase: "building" });
  let sourceAccount;
  try {
    sourceAccount = await getCachedAccount(sourcePublicKey);
  } catch (error) {
    recordObservabilityFailure(classifyRpcFailure(error, "getAccount"), { operation });
    _accountCache.delete(sourcePublicKey);
    throw error;
  }

  const accountSeqOnFetch = BigInt(sourceAccount.sequenceNumber());
  const txBuilder = new TransactionBuilder(sourceAccount, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  txBuilder.addOperation(contractOp);
  if (options?.memo) {
    txBuilder.addMemo(Memo.text(options.memo));
  }
  txBuilder.setTimeout(300);

  const builtTx = txBuilder.build();
  let simulated;
  try {
    simulated = await withRpcServer((server) => server.simulateTransaction(builtTx));
  } catch (error) {
    recordObservabilityFailure(classifyRpcFailure(error, "simulateTransaction"), { operation });
    throw error;
  }

  if (rpc.Api.isSimulationError(simulated)) {
    const simulationError = normalizeContractError(simulated, "Transaction simulation failed.");
    recordObservabilityFailure(classifySimulationFailure(simulationError, operation), {
      operation,
    });
    throw simulationError;
  }

  const preparedTx = rpc
    .assembleTransaction(builtTx, simulated)
    .build();

  const adminRecoveryOperations = new Set([
    "init",
    "unpause",
    "pause",
    "set_paused",
    "emergency_pause",
    "set_creation_disabled",
    "set_token_allowed",
    "propose_token_update",
    "accept_token_update",
    "cancel_token_update",
    "emergency_withdraw",
    "execute_emergency_withdrawal",
    "cancel_emergency_withdrawal",
  ]);
  if (!adminRecoveryOperations.has(operation)) {
    const { isPaused, isCreationDisabled } = await getPlatformStatus(true);
    if (isPaused) throw new Error("The platform is temporarily paused. Transactions are disabled.");
    if (operation === "create_campaign" && isCreationDisabled) {
      throw new Error("Campaign creation is temporarily disabled.");
    }
  }

  options?.onStatus?.({ phase: "signing" });
  let signedTxXdr: string;
  try {
    signedTxXdr = await signTransactionXdr(preparedTx.toXDR(), {
      networkPassphrase: NETWORK_PASSPHRASE,
    });
  } catch (error) {
    wrapFreighterError(error);
  }

  const signedTx = TransactionBuilder.fromXDR(signedTxXdr, NETWORK_PASSPHRASE) as Transaction;

  options?.onStatus?.({ phase: "submitting" });
  let submissionResult;
  let lastSubmissionError: unknown;

  for (let attempt = 0; attempt <= SEND_TX_RETRY_DELAYS_MS.length; attempt++) {
    try {
      submissionResult = await withRpcServer((server) => server.sendTransaction(signedTx));
      lastSubmissionError = null;

      if (submissionResult.status === "TRY_AGAIN_LATER") {
        const retryDelay = SEND_TX_RETRY_DELAYS_MS[attempt];
        if (retryDelay !== undefined) {
          await sleep(retryDelay);
          continue;
        }
      }
      break;
    } catch (error) {
      lastSubmissionError = error;
      const retryDelay = SEND_TX_RETRY_DELAYS_MS[attempt];
      if (retryDelay !== undefined) {
        await sleep(retryDelay);
        continue;
      }
      recordObservabilityFailure(classifyRpcFailure(error, "sendTransaction"), { operation });
      throw error;
    }
  }

  if (lastSubmissionError) {
    recordObservabilityFailure(classifyRpcFailure(lastSubmissionError, "sendTransaction"), {
      operation,
    });
    throw lastSubmissionError;
  }

  if (submissionResult!.status === "TRY_AGAIN_LATER") {
    recordObservabilityKind("submission_timeout", "Transaction submission timed out after retries.", {
      operation,
      rpcStatus: submissionResult!.status,
    });
    throw new Error(
      "The network is too congested to process this transaction. Please try again in a few moments.",
    );
  }

  if (submissionResult!.status === "ERROR") {
    options?.onStatus?.({ phase: "failed", rpcStatus: submissionResult!.status });
    recordObservabilityKind("submission_failure", "Transaction submission failed.", {
      operation,
      rpcStatus: submissionResult!.status,
    });
    throw normalizeContractError(submissionResult!, "Transaction submission failed.");
  }

  const txHash = submissionResult!.hash;
  options?.onStatus?.({ phase: "confirming", txHash, rpcStatus: submissionResult!.status });

  const timeoutMs = options?.timeoutMs ?? 90_000;
  const startedAt = Date.now();
  let pollDelay = 1_000;
  let getResult;
  try {
    getResult = await withRpcServer((server) => server.getTransaction(txHash));
  } catch (error) {
    if (!isConnectionError(error)) {
      recordObservabilityFailure(classifyRpcFailure(error, "getTransaction"), {
        operation,
        txHash,
      });
      throw error;
    }
  }

  while (getResult?.status === "NOT_FOUND") {
    if (Date.now() - startedAt >= timeoutMs) {
      const explorerUrl = `https://stellar.expert/explorer/testnet/tx/${txHash}`;
      const message = `Transaction confirmation timed out. The transaction may still be pending. Check the status at: ${explorerUrl}`;
      options?.onStatus?.({ phase: "failed", txHash, rpcStatus: getResult.status });
      recordObservabilityKind("confirmation_timeout", message, {
        operation,
        rpcStatus: getResult.status,
        txHash,
      });
      throw new Error(message);
    }
    await sleep(pollDelay);
    pollDelay = Math.min(Math.round(pollDelay * 1.5), 6_000);
    try {
      getResult = await withRpcServer((server) => server.getTransaction(txHash));
    } catch (error) {
      if (!isConnectionError(error)) {
        recordObservabilityFailure(classifyRpcFailure(error, "getTransaction"), {
          operation,
          txHash,
        });
        throw error;
      }
    }
  }

  if (getResult?.status === "FAILED") {
    options?.onStatus?.({ phase: "failed", txHash, rpcStatus: getResult.status });
    recordObservabilityKind("confirmation_failed", "Transaction failed on-chain.", {
      operation,
      rpcStatus: getResult.status,
      txHash,
    });
    throw normalizeContractError(getResult, "Transaction failed on-chain.");
  }

  options?.onStatus?.({ phase: "confirmed", txHash, rpcStatus: getResult?.status });
  recordObservabilitySuccess(operation, txHash);
  invalidateViewsAfterWrite(operation);
  return getResult!;
}

export function emitMockLifecycle(txHash: string, options?: TransactionLifecycleOptions): string {
  options?.onStatus?.({ phase: "building", txHash });
  options?.onStatus?.({ phase: "signing", txHash });
  options?.onStatus?.({ phase: "submitting", txHash });
  options?.onStatus?.({ phase: "confirming", txHash, rpcStatus: "SUCCESS" });
  options?.onStatus?.({ phase: "confirmed", txHash, rpcStatus: "SUCCESS" });
  return txHash;
}
