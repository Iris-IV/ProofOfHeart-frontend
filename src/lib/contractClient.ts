import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Memo,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToBigInt,
  xdr,
} from "@stellar/stellar-sdk";
// #649 — Signing goes through the active wallet signer (Freighter or an
// embedded social wallet) rather than the Freighter API directly.
import { getSignerAddress, signTransactionXdr } from "./walletSigner";
import { captureTransactionError } from "./errorTracking";
import {
  classifyRpcFailure,
  classifySimulationFailure,
  recordObservabilityFailure,
  recordObservabilityKind,
  recordObservabilitySuccess,
} from "./observability";
import { appendWalletTransaction } from "./transactionLog";
import { decodeCampaignStatusFlags } from "./campaignStatusFlags";
import {
  createGeneratedClient,
  decodeSpecCampaign,
  type SpecCampaign,
  type SpecCampaignReserve,
  type SpecPlatformStats,
} from "./generated/client";
import { Campaign, Category, deriveStatus, Milestone, ContractMilestone } from "../types";
import {
  getContractErrorCode,
  normalizeContractError,
  ContractError,
  ContractErrorException,
  toContractCallError,
} from "../utils/contractErrors";
import { recommendedInclusionFeeStroops } from "./feeEstimation";
import { wrapFreighterError } from "../utils/freighterErrors";
import {
  validateStellarAddress,
  validateFundingGoal,
  validateDuration,
  validateRevenueShare,
  validateAmount,
  validateMaxContributionPerUser,
} from "../utils/validators";

// ---------------------------------------------------------------------------
// Environment configuration
// ---------------------------------------------------------------------------

const USE_MOCKS = typeof process !== "undefined" && process.env.NEXT_PUBLIC_USE_MOCKS === "true";

const SOROBAN_RPC_URL =
  process.env.NEXT_PUBLIC_SOROBAN_RPC_URL ??
  process.env.NEXT_PUBLIC_RPC_URL ??
  "https://soroban-testnet.stellar.org";

/** Secondary node used while the primary is slow or unreachable. Optional. */
const SOROBAN_RPC_FALLBACK_URL = process.env.NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_URL?.trim() ?? "";

/** A primary call slower than this switches traffic to the fallback node. */
export const RPC_LATENCY_THRESHOLD_MS =
  Number(process.env.NEXT_PUBLIC_RPC_LATENCY_THRESHOLD_MS) || 3_000;

/** How long the fallback is used before the primary is tried again. */
export const RPC_PRIMARY_RETRY_AFTER_MS = 60_000;

const CONTRACT_ADDRESS =
  process.env.NEXT_PUBLIC_CONTRACT_ADDRESS ?? process.env.NEXT_PUBLIC_CONTRACT_ID ?? "";

const NETWORK_PASSPHRASE =
  process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE ?? "Test SDF Network ; September 2015";

export type TransactionLifecyclePhase =
  | "building"
  | "signing"
  | "submitting"
  | "confirming"
  | "confirmed"
  | "failed";

export interface TransactionLifecycleUpdate {
  phase: TransactionLifecyclePhase;
  txHash?: string;
  rpcStatus?: string;
  /** Total transaction fee cap, in stroops, available before signing. */
  feeStroops?: bigint;
  /** Inclusion-fee bid selected from recent Soroban fee stats. */
  inclusionFeeStroops?: bigint;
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
// Soroban RPC server (lazily initialised)
// ---------------------------------------------------------------------------

let _server: rpc.Server | null = null;
let _serverUrl: string | null = null;
let primaryDegradedUntil = 0;

/** The RPC endpoint calls currently go to (the fallback while the primary is degraded). */
export function getActiveRpcUrl(): string {
  return SOROBAN_RPC_FALLBACK_URL && Date.now() < primaryDegradedUntil
    ? SOROBAN_RPC_FALLBACK_URL
    : SOROBAN_RPC_URL;
}

function getServer(): rpc.Server {
  const url = getActiveRpcUrl();
  if (!_server || _serverUrl !== url) {
    // A locally-configured http endpoint (stellar container start local,
    // devnets) must be allowed explicitly — the SDK rejects plain http
    // otherwise. Only a URL the operator configured as http gets this;
    // https endpoints keep the SDK's default posture (#1789).
    _server = new rpc.Server(url, { allowHttp: url.startsWith("http://") });
    _serverUrl = url;
  }
  return _server;
}

function markPrimaryDegraded(reason: string): void {
  primaryDegradedUntil = Date.now() + RPC_PRIMARY_RETRY_AFTER_MS;
  console.warn(
    `[contractClient] Primary Soroban RPC ${reason}; using fallback ${SOROBAN_RPC_FALLBACK_URL} for ${RPC_PRIMARY_RETRY_AFTER_MS / 1000}s.`,
  );
}

class RpcLatencyExceededError extends Error {
  constructor() {
    super(`Soroban RPC did not respond within ${RPC_LATENCY_THRESHOLD_MS}ms`);
    this.name = "RpcLatencyExceededError";
  }
}

/** Rejects with RpcLatencyExceededError if `call` takes longer than the threshold. */
function withLatencyBudget<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RpcLatencyExceededError()), RPC_LATENCY_THRESHOLD_MS);
  });
  // The slow call keeps running; swallow its eventual outcome.
  call.catch(() => undefined);
  return Promise.race([call, budget]).finally(() => clearTimeout(timer));
}

// ---------------------------------------------------------------------------
// Contract call response cache
// ---------------------------------------------------------------------------

interface CacheEntry<T> {
  value: T;
  timestamp: number;
}

// Cache storage: method_args -> { value, timestamp }
const contractCallCache = new Map<string, CacheEntry<unknown>>();
const VIEW_SOURCE_ACCOUNT = new Account(
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  "0",
);

// Default TTL: 30 seconds for view methods
const DEFAULT_CACHE_TTL_MS = 30_000;

/**
 * Generates a cache key from the contract/network identity, method, and args.
 * Keep the method first so method-scoped invalidation remains cheap.
 */
function getCacheKey(method: string, args: xdr.ScVal[]): string {
  const argsStr = args.map((arg) => arg.toXDR().toString("base64")).join(",");
  return `${method}:${CONTRACT_ADDRESS}:${NETWORK_PASSPHRASE}:${argsStr}`;
}

/**
 * Retrieves a cached value if it exists and is not expired.
 */
function getCachedValue<T>(key: string, ttlMs: number = DEFAULT_CACHE_TTL_MS): T | undefined {
  const entry = contractCallCache.get(key) as CacheEntry<T> | undefined;
  if (!entry) return undefined;

  const age = Date.now() - entry.timestamp;
  if (age > ttlMs) {
    contractCallCache.delete(key);
    return undefined;
  }

  return entry.value;
}

/**
 * Stores a value in the cache.
 */
function setCachedValue<T>(key: string, value: T): void {
  contractCallCache.set(key, {
    value,
    timestamp: Date.now(),
  });
}

/**
 * Clears all cached contract call responses.
 */
export function clearContractCache(): void {
  contractCallCache.clear();
}

/**
 * Clears cache entries matching a specific method (e.g., "get_campaign").
 */
export function clearContractCacheByMethod(method: string): void {
  const keysToDelete: string[] = [];
  for (const key of contractCallCache.keys()) {
    if (key.startsWith(`${method}:`)) {
      keysToDelete.push(key);
    }
  }
  keysToDelete.forEach((key) => contractCallCache.delete(key));
}

const WRITE_INVALIDATED_VIEWS: Record<string, readonly string[]> = {
  vote_on_campaign: ["has_voted", "get_approve_votes", "get_reject_votes", "get_campaign"],
  verify_campaign: ["get_campaign"],
  verify_campaign_with_votes: ["get_campaign"],
  set_personal_cap: ["get_personal_cap"],
  remove_personal_cap: ["get_personal_cap"],
  claim_reserve: ["get_campaign_reserve", "get_campaign"],
  cancel_campaign: [
    "get_campaign",
    "get_campaign_count",
    "list_campaigns",
    "get_campaigns_by_category",
    "get_creator_campaigns",
    "get_platform_stats",
    "get_platform_report",
    "get_creator_stats",
    "get_contributor_portfolio",
    "get_campaign_stats",
    "get_total_contributors_count",
  ],
  update_platform_fee: ["get_platform_fee"],
};

function invalidateViewsAfterWrite(operation: string): void {
  for (const method of WRITE_INVALIDATED_VIEWS[operation] ?? []) {
    clearContractCacheByMethod(method);
  }
}

/**
 * Discards the cached RPC client so the next call builds a fresh one.
 * Exported for tests and for callers that want to force a reconnect.
 */
export function resetRpcServer(): void {
  _server = null;
  _serverUrl = null;
  primaryDegradedUntil = 0;
}

/**
 * Drops all cached contract call results. Exported for tests and for callers
 * that need to bypass the response cache (e.g. after a wallet switch).
 */
export function clearContractCallCache(): void {
  contractCallCache.clear();
}

/** Node and undici error codes that mean the transport failed rather than the node answering. */
const CONNECTION_ERROR_CODES = new Set([
  "econnrefused",
  "econnreset",
  "econnaborted",
  "epipe",
  "etimedout",
  "enotfound",
  "eai_again",
  "und_err_socket",
  "und_err_connect_timeout",
  "und_err_headers_timeout",
  "und_err_body_timeout",
]);

/** Messages fetch uses for network failures. They only count on a TypeError, never on contract text. */
const FETCH_TYPE_ERROR_MESSAGES = [
  "fetch failed",
  "failed to fetch",
  "networkerror",
  "load failed",
];

/**
 * True when the failure is a transport problem: a socket error code, a fetch TypeError, or an
 * AbortError/TimeoutError. Matching is by code and type, never by message text, so a contract error
 * that happens to contain "timeout" is not retried as a connection error. Walks the `cause` chain
 * because undici reports `TypeError: fetch failed` with the real syscall error nested underneath.
 */
export function isConnectionError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (typeof current === "object") {
      const code = String((current as { code?: unknown }).code ?? "").toLowerCase();
      if (code && CONNECTION_ERROR_CODES.has(code)) return true;
      const name = (current as { name?: unknown }).name;
      if (name === "AbortError" || name === "TimeoutError") return true;
      if (current instanceof TypeError) {
        const message = current.message.toLowerCase();
        if (FETCH_TYPE_ERROR_MESSAGES.some((pattern) => message.includes(pattern))) return true;
      }
    }
    current = current instanceof Error ? current.cause : null;
  }
  return false;
}

/**
 * Runs an RPC call against the cached client. A transport-level failure leaves
 * the cached client unusable for every later call, so it is dropped before the
 * error propagates and the next call reconnects. Errors the node returned
 * (contract errors, bad requests) keep the client in place.
 *
 * When NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_URL is set, a primary call that is
 * slower than RPC_LATENCY_THRESHOLD_MS or fails at the transport level is
 * retried on the fallback right away, and the fallback stays active for
 * RPC_PRIMARY_RETRY_AFTER_MS before the primary is tried again.
 */
const RPC_RETRY_DELAYS_MS = [500, 1_000, 2_000];

async function withRpcServer<T>(fn: (server: rpc.Server) => Promise<T>): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= RPC_RETRY_DELAYS_MS.length; attempt += 1) {
    const onPrimary = Boolean(SOROBAN_RPC_FALLBACK_URL) && getActiveRpcUrl() === SOROBAN_RPC_URL;
    const server = getServer();
    try {
      return await (onPrimary ? withLatencyBudget(Promise.resolve(fn(server))) : fn(server));
    } catch (error) {
      lastError = error;
      if (onPrimary && error instanceof RpcLatencyExceededError) {
        markPrimaryDegraded(`exceeded ${RPC_LATENCY_THRESHOLD_MS}ms`);
        continue;
      }
      if (!isConnectionError(error)) {
        throw error;
      }
      if (onPrimary) {
        markPrimaryDegraded("is unreachable");
        continue;
      }

      _server = null;
      _serverUrl = null;
      const retryDelay = RPC_RETRY_DELAYS_MS[attempt];
      if (retryDelay === undefined) {
        throw error;
      }
      await sleep(retryDelay);
    }
  }

  throw lastError;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Read a bounded Soroban inclusion bid, falling back to the protocol floor. */
async function getSorobanInclusionFeeBid(): Promise<bigint> {
  try {
    const stats = await withRpcServer((server) => server.getFeeStats());
    return recommendedInclusionFeeStroops(stats);
  } catch {
    // Fee stats are advisory. A temporary stats failure must not prevent a
    // wallet from signing; the protocol minimum remains valid.
    return BigInt(BASE_FEE);
  }
}

// ---------------------------------------------------------------------------
// Account cache — avoids redundant getAccount() calls on rapid submissions
// ---------------------------------------------------------------------------

const ACCOUNT_CACHE_TTL_MS = 10_000;

interface CachedAccount {
  account: Account;
  fetchedAt: number;
  sequenceOnFetch: string;
}

const _accountCache = new Map<string, CachedAccount>();

/**
 * Returns true when the in-memory sequence has not moved backwards relative to
 * the sequence recorded at fetch time. Sequence numbers are int64 strings, so
 * they must be compared numerically — a string comparison treats "10" < "9".
 */
function isSequenceCurrent(currentSeq: string, sequenceOnFetch: string): boolean {
  return BigInt(currentSeq) >= BigInt(sequenceOnFetch);
}

/**
 * Fetch the Stellar account, returning a cached copy if it was fetched within
 * ACCOUNT_CACHE_TTL_MS and the sequence number hasn't diverged.
 * On sequence mismatch the cache entry is discarded and a fresh lookup is made.
 */
async function getCachedAccount(publicKey: string): Promise<Account> {
  const now = Date.now();
  const cached = _accountCache.get(publicKey);

  if (cached && now - cached.fetchedAt < ACCOUNT_CACHE_TTL_MS) {
    // Verify the in-memory sequence still matches the cached baseline so
    // rapid consecutive transactions (which bump the sequence locally) work
    // correctly without going back to the network each time.
    const currentSeq = cached.account.sequenceNumber();
    if (isSequenceCurrent(currentSeq, cached.sequenceOnFetch)) {
      return cached.account;
    }
    // Sequence mismatch — evict and re-fetch.
    _accountCache.delete(publicKey);
  }

  const fresh = await withRpcServer((server) => server.getAccount(publicKey));
  _accountCache.set(publicKey, {
    account: fresh,
    fetchedAt: now,
    sequenceOnFetch: fresh.sequenceNumber(),
  });
  return fresh;
}

/** Fail before campaign construction if the creator is not funded on Stellar. */
async function requireExistingCreatorAccount(publicKey: string): Promise<void> {
  try {
    await getCachedAccount(publicKey);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    if (/404|not found|does not exist|resource missing/i.test(detail)) {
      throw new Error("Creator account does not exist on the Stellar network.");
    }
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Helpers — transaction building & submission
// ---------------------------------------------------------------------------

const SEND_TX_RETRY_DELAYS_MS = [100, 200, 400];

/**
 * `sendTransaction` statuses the node uses once an envelope is in its hands.
 * PENDING and DUPLICATE both carry a hash that `getTransaction` can confirm.
 * TRY_AGAIN_LATER is retried; ERROR is terminal.
 */
const ACCEPTED_SEND_STATUSES = new Set(["PENDING", "DUPLICATE"]);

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

  const inclusionFeeBid = await getSorobanInclusionFeeBid();
  options?.onStatus?.({
    phase: "building",
    inclusionFeeStroops: inclusionFeeBid,
  });

  const txBuilder = new TransactionBuilder(sourceAccount, {
    fee: inclusionFeeBid.toString(),
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  txBuilder.addOperation(contractOp);
  if (options?.memo) {
    if (new TextEncoder().encode(options.memo).length > 28) {
      throw new Error("Transaction memo exceeds the 28-byte Stellar limit.");
    }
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

  const preparedTx = rpc.assembleTransaction(builtTx, simulated).build();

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

  const feeStroops = BigInt(preparedTx.fee);
  options?.onStatus?.({
    phase: "signing",
    feeStroops,
    inclusionFeeStroops: inclusionFeeBid,
  });
  let signedTxXdr: string;
  try {
    signedTxXdr = await signTransactionXdr(preparedTx.toXDR(), {
      networkPassphrase: NETWORK_PASSPHRASE,
    });
  } catch (error) {
    // TransactionBuilder.build() already incremented the account's in-memory
    // sequence. If signing is rejected the transaction is never submitted, so
    // the network sequence hasn't moved. Evict the cache so the next attempt
    // fetches the true on-chain sequence instead of the stale bumped one.
    _accountCache.delete(sourcePublicKey);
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
    throw lastSubmissionError instanceof Error
      ? lastSubmissionError
      : new Error("Transaction submission failed.");
  }

  const submissionStatus = submissionResult.status;

  // Retries are exhausted. Do not poll — the node never accepted the envelope.
  if (submissionStatus === "TRY_AGAIN_LATER") {
    options?.onStatus?.({ phase: "failed", rpcStatus: submissionStatus });
    recordObservabilityKind(
      "submission_timeout",
      "Transaction submission timed out after retries.",
      {
        operation,
        rpcStatus: submissionStatus,
      },
    );
    throw new Error(
      "The network is too congested to process this transaction. Please try again in a few moments.",
    );
  }

  // Terminal rejection. errorResult (when present) is surfaced; confirmation is not polled.
  if (submissionStatus === "ERROR") {
    options?.onStatus?.({ phase: "failed", rpcStatus: submissionStatus });
    recordObservabilityKind("submission_failure", "Transaction submission failed.", {
      operation,
      rpcStatus: submissionStatus,
    });
    throw normalizeContractError(submissionResult, "Transaction submission failed.");
  }

  // PENDING: accepted into the mempool. DUPLICATE: this envelope was already
  // submitted — the returned hash is still the one to confirm.
  if (!ACCEPTED_SEND_STATUSES.has(submissionStatus)) {
    options?.onStatus?.({ phase: "failed", rpcStatus: submissionStatus });
    throw new Error(`Unexpected transaction submission status: ${submissionStatus}`);
  }

  const txHash = submissionResult.hash;
  if (!txHash) {
    options?.onStatus?.({ phase: "failed", rpcStatus: submissionStatus });
    throw new Error("Transaction submission did not return a hash.");
  }
  options?.onStatus?.({ phase: "confirming", txHash, rpcStatus: submissionStatus });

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
  return getResult;
}

export function emitMockLifecycle(txHash: string, options?: TransactionLifecycleOptions): string {
  const feeStroops = BigInt(BASE_FEE);
  options?.onStatus?.({ phase: "building", txHash, inclusionFeeStroops: feeStroops });
  options?.onStatus?.({ phase: "signing", txHash, feeStroops, inclusionFeeStroops: feeStroops });
  options?.onStatus?.({ phase: "submitting", txHash });
  options?.onStatus?.({ phase: "confirming", txHash, rpcStatus: "SUCCESS" });
  options?.onStatus?.({ phase: "confirmed", txHash, rpcStatus: "SUCCESS" });
  return txHash;
}

async function invokeViewMethod(
  method: string,
  args: xdr.ScVal[] = [],
  options: { fresh?: boolean } = {},
): Promise<xdr.ScVal | null> {
  // Bounds use the existing 30-second cache; safety-critical pre-sign checks
  // bypass it so a just-paused contract is not represented as writable.
  const cacheKey = getCacheKey(method, args);
  if (!options.fresh) {
    const cached = getCachedValue<xdr.ScVal | null>(cacheKey);
    // undefined = miss; a cached null retval is a valid hit.
    if (cached !== undefined) return cached;
  }

  const contract = new Contract(CONTRACT_ADDRESS);

  const txBuilder = new TransactionBuilder(VIEW_SOURCE_ACCOUNT, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  txBuilder.addOperation(contract.call(method, ...args));
  txBuilder.setTimeout(30);

  const tx = txBuilder.build();
  let simulated;
  try {
    simulated = await withRpcServer((server) => server.simulateTransaction(tx));
  } catch (error) {
    recordObservabilityFailure(classifyRpcFailure(error, `simulateTransaction:${method}`), {
      operation: method,
    });
    throw error;
  }

  if (rpc.Api.isSimulationError(simulated)) {
    const simulationError = normalizeContractError(simulated, `View call ${method} failed.`);
    recordObservabilityFailure(classifySimulationFailure(simulationError, method), {
      operation: method,
    });
    throw simulationError;
  }

  const successSim = simulated;
  const result = successSim.result?.retval ?? null;

  // Cache the result
  setCachedValue(cacheKey, result);

  return result;
}

// #1790 — every view call goes through the generated client, which owns the
// method name, ScVal argument encoding and struct decoding for the contract's
// read surface (src/lib/generated/, regenerate with `npm run bindings:generate`).
// The transport stays here, so caching, RPC failover and observability are
// unchanged.
const generated = createGeneratedClient(invokeViewMethod);

// ---------------------------------------------------------------------------
// XDR ↔ TypeScript decoders
// ---------------------------------------------------------------------------

function decodeCampaign(val: xdr.ScVal): Campaign {
  return campaignFromSpec(decodeSpecCampaign(val));
}

/**
 * Maps a decoded on-chain campaign (generated client, issue #1790) to the
 * app-facing `Campaign`: strips the `===POH_EXT===` suffix (cover image, UI
 * milestones, tags) from the description and derives the lifecycle status
 * from the contract's `status` bitfield.
 */
function campaignFromSpec(spec: SpecCampaign): Campaign {
  const { is_active, funds_withdrawn, is_cancelled, is_verified } = decodeCampaignStatusFlags(
    spec.status,
  );

  let rawDescription = spec.description;
  let cover_image_url: string | undefined = undefined;
  let milestones: Milestone[] | undefined = undefined;
  // Contract fields carry no `tags`; fall back to that key only for older/mock
  // records that may have stored it directly, otherwise default to [].
  let tags: string[] = spec.tags ?? [];

  const EXT_MARKER = "\n\n===POH_EXT===\n";
  const extIndex = rawDescription.indexOf(EXT_MARKER);
  if (extIndex !== -1) {
    try {
      const extData = JSON.parse(rawDescription.substring(extIndex + EXT_MARKER.length));
      cover_image_url = extData.coverImageUrl;
      if (extData.milestones && Array.isArray(extData.milestones)) {
        milestones = extData.milestones.map(
          (m: { targetAmount: string | number; description: string }) => ({
            targetAmount: BigInt(m.targetAmount),
            description: m.description,
          }),
        );
      }
      if (extData.tags && Array.isArray(extData.tags)) {
        tags = extData.tags;
      }
    } catch (e) {
      console.warn("Failed to parse campaign extension data", e);
    }
    rawDescription = rawDescription.substring(0, extIndex);
  }

  return {
    id: spec.id,
    creator: spec.creator,
    title: spec.title,
    description: rawDescription,
    funding_goal: spec.funding_goal,
    deadline: spec.deadline,
    amount_raised: spec.amount_raised,
    is_active,
    status: deriveStatus({
      is_cancelled,
      is_verified,
      is_active,
      funds_withdrawn,
      deadline: spec.deadline,
      amount_raised: spec.amount_raised,
      funding_goal: spec.funding_goal,
    }),
    funds_withdrawn,
    is_cancelled,
    is_verified,
    category: spec.category,
    has_revenue_sharing: spec.has_revenue_sharing,
    revenue_share_percentage: spec.revenue_share_percentage,
    first_creator: spec.first_creator,
    pending_creator: spec.pending_creator,
    pending_creator_expiry: spec.pending_creator_expiry,
    max_contribution_per_user: spec.max_contribution_per_user,
    fee_override: spec.fee_override,
    deadline_extended: spec.deadline_extended,
    effective_amount_raised: spec.effective_amount_raised,
    tags,
    cover_image_url,
    milestones,
  };
}

/**
 * Soroban encodes `Option<T>` as void for `None` and as the bare value for
 * `Some`. Both helpers take the field's ScVal so an absent field still reads
 * as `None`.
 */
function isScValVoid(val: xdr.ScVal | undefined): boolean {
  return !val || val.switch().name === "scvVoid";
}

function decodeOptionalAddress(val: xdr.ScVal | undefined): string | null {
  return isScValVoid(val) ? null : Address.fromScVal(val as xdr.ScVal).toString();
}

function decodeOptionalU32(val: xdr.ScVal | undefined): number | null {
  return isScValVoid(val) ? null : (val as xdr.ScVal).u32();
}

function decodeScValMap(result: xdr.ScVal | null, label: string): Record<string, xdr.ScVal> {
  const map = result?.map();
  if (!map) throw new Error(`Expected ScVal map for ${label}.`);
  const fields: Record<string, xdr.ScVal> = {};
  for (const entry of map) fields[entry.key().sym().toString()] = entry.val();
  return fields;
}

function requiredField(fields: Record<string, xdr.ScVal>, name: string, label: string): xdr.ScVal {
  const value = fields[name];
  if (!value) throw new Error(`${label} is missing ${name}.`);
  return value;
}

// Exposed for targeted unit tests of XDR decoding behavior.
export const __testUtils = {
  decodeCampaign,
  isSequenceCurrent,
};

// ---------------------------------------------------------------------------
// Mock data
// ---------------------------------------------------------------------------

function makeMockCampaign(partial: Omit<Campaign, "status">): Campaign {
  return {
    ...partial,
    status: deriveStatus(partial),
  };
}

const MOCK_TIMESTAMP_SEC = 1700000000;

const MOCK_CAMPAIGNS: Campaign[] = [
  makeMockCampaign({
    id: 1,
    title: "Clean Water for Rural Communities",
    description: "Providing clean water access to 500 families in rural areas affected by drought.",
    creator: "GABC123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(100_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC + 86400 * 30,
    amount_raised: BigInt(65_000_000_000),
    is_active: true,
    funds_withdrawn: false,
    is_cancelled: false,
    is_verified: true,
    category: Category.Learner,
    has_revenue_sharing: false,
    created_at: MOCK_TIMESTAMP_SEC,
    revenue_share_percentage: 0,
    tags: ["water", "rural", "health"],
    latitude: -1.2921,
    longitude: 36.8219,
    milestones: [
      { targetAmount: BigInt(25_000_000_000), description: "First 100 families connected" },
      { targetAmount: BigInt(50_000_000_000), description: "Next 200 families connected" },
      { targetAmount: BigInt(75_000_000_000), description: "Final 200 families connected" },
    ],
  }),
  makeMockCampaign({
    id: 2,
    title: "Education Technology for Underprivileged Children",
    description: "Equipping schools in low-income areas with tablets and educational software.",
    creator: "GDEF123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(50_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC + 86400 * 60,
    amount_raised: BigInt(12_000_000_000),
    is_active: true,
    funds_withdrawn: false,
    is_cancelled: false,
    is_verified: false,
    created_at: MOCK_TIMESTAMP_SEC,
    category: Category.EducationalStartup,
    has_revenue_sharing: true,
    revenue_share_percentage: 500,
    tags: ["education", "tech", "children"],
    latitude: 28.6139,
    longitude: 77.209,
  }),
  makeMockCampaign({
    id: 3,
    title: "Medical Supplies for Remote Clinics",
    description: "Delivering essential medical supplies to clinics in remote areas.",
    creator: "GHIJ123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(150_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC + 86400 * 15,
    amount_raised: BigInt(89_000_000_000),
    is_active: true,
    created_at: MOCK_TIMESTAMP_SEC,
    funds_withdrawn: false,
    is_cancelled: false,
    is_verified: true,
    category: Category.Educator,
    has_revenue_sharing: false,
    revenue_share_percentage: 0,
    tags: ["medical", "clinic", "rural"],
    latitude: -3.3818,
    longitude: 29.3622,
  }),
  makeMockCampaign({
    id: 4,
    title: "Reforestation of Degraded Lands",
    description: "Planting 100,000 trees across deforested regions.",
    creator: "GKLM123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(80_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC - 86400 * 5,
    amount_raised: BigInt(32_000_000_000),
    is_active: false,
    funds_withdrawn: false,
    is_cancelled: false,
    created_at: MOCK_TIMESTAMP_SEC,
    is_verified: true,
    category: Category.Learner,
    has_revenue_sharing: false,
    revenue_share_percentage: 0,
    latitude: -9.5316,
    longitude: 147.4112,
  }),
  makeMockCampaign({
    id: 5,
    title: "Mental Health Support for Youth",
    description: "Building free counselling centres for teenagers in underserved areas.",
    creator: "GNOP123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(60_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC + 86400 * 45,
    amount_raised: BigInt(9_000_000_000),
    is_active: true,
    created_at: MOCK_TIMESTAMP_SEC,
    funds_withdrawn: false,
    is_cancelled: true,
    is_verified: false,
    category: Category.Publisher,
    has_revenue_sharing: false,
    revenue_share_percentage: 0,
  }),
  makeMockCampaign({
    id: 6,
    title: "Solar Energy for Off-Grid Villages",
    description: "Installing solar panels in 20 villages without electricity.",
    creator: "GQRS123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(200_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC - 86400 * 2,
    amount_raised: BigInt(200_000_000_000),
    is_active: false,
    created_at: MOCK_TIMESTAMP_SEC,
    funds_withdrawn: true,
    is_cancelled: false,
    is_verified: true,
    category: Category.EducationalStartup,
    has_revenue_sharing: true,
    revenue_share_percentage: 300,
    latitude: 6.5244,
    longitude: 7.5162,
  }),
];

// #593 — a handful of hand-written campaigns isn't enough to exercise
// virtual scrolling / infinite pagination in dev mode. Extend the curated
// set with a deterministic, generated batch so `NEXT_PUBLIC_USE_MOCKS=true`
// has 100+ campaigns to page through, same as production eventually will.
const GENERATED_MOCK_COUNT = 114;
const CATEGORY_CYCLE = Object.values(Category).filter((v): v is Category => typeof v === "number");

for (let i = 0; i < GENERATED_MOCK_COUNT; i++) {
  const id = MOCK_CAMPAIGNS.length + 1;
  MOCK_CAMPAIGNS.push(
    makeMockCampaign({
      id,
      title: `Community Project #${id}`,
      description: `Generated mock campaign #${id} for exercising pagination and virtual scrolling.`,
      creator:
        `GMOCK${String(id).padStart(4, "0")}56789012345678901234567890123456789012345678901234567890`.slice(
          0,
          56,
        ),
      funding_goal: BigInt(10_000_000_000 + id * 1_000_000_000),
      deadline: MOCK_TIMESTAMP_SEC + 86400 * (10 + (id % 60)),
      amount_raised: BigInt((id % 7) * 3_000_000_000),
      is_active: id % 11 !== 0,
      funds_withdrawn: false,
      is_cancelled: id % 17 === 0,
      is_verified: id % 3 !== 0,
      created_at: MOCK_TIMESTAMP_SEC + id,
      category: CATEGORY_CYCLE[id % CATEGORY_CYCLE.length],
      has_revenue_sharing: id % 4 === 0,
      revenue_share_percentage: id % 4 === 0 ? 200 + (id % 5) * 100 : 0,
    }),
  );
}

const mockPersonalCaps = new Map<string, bigint>();
const mockContributions = new Map<string, bigint>();

function contributionKey(campaignId: number, contributor: string): string {
  return `${campaignId}:${contributor.toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// Public API — Read (view) functions
// ---------------------------------------------------------------------------

/**
 * Number of campaigns fetched per page on the /causes list (issue #1150).
 * A larger initial page means the first viewport is filled in a single round-
 * trip and the MIN_ROWS_BEFORE_PREFETCH guard in VirtualizedCauseGrid is not
 * hit on first render, preventing the cascade-load of all pages upfront.
 * Operators can tune this via NEXT_PUBLIC_CAMPAIGNS_PAGE_SIZE without a code
 * change (e.g. lower it on mobile-only deployments with slower RPCs).
 */
export const DEFAULT_CAMPAIGNS_PAGE_SIZE: number =
  Number(process.env.NEXT_PUBLIC_CAMPAIGNS_PAGE_SIZE) > 0
    ? Number(process.env.NEXT_PUBLIC_CAMPAIGNS_PAGE_SIZE)
    : 20;

/** Contract-enforced page size cap (LIST_MAX_LIMIT) for every paginated view. */
export const LIST_MAX_LIMIT = 50;

export interface CampaignsPage {
  campaigns: Campaign[];
  /**
   * Opaque cursor for the next page, or null once the listing is exhausted.
   * Unfiltered listings use "next campaign id" (1-based); category/creator
   * listings use a zero-based position in that index. Seed the first page with
   * `initialCampaignsCursor(filters)`.
   */
  nextCursor: number | null;
}

export interface ListCampaignsParams {
  cursor?: number;
  limit?: number;
  /** Uses the contract's `get_campaigns_by_category` index. */
  category?: Category;
  /** Uses the contract's `get_creator_campaigns` index. */
  creator?: string;
}

/** First cursor to pass to `listCampaigns` for a given filter combination. */
export function initialCampaignsCursor(filters: { category?: Category; creator?: string } = {}) {
  return filters.category !== undefined || filters.creator ? 0 : 1;
}

/**
 * Cursor-paginated campaign listing. Each call issues exactly ONE contract
 * view (never one per campaign):
 *  - no filter        -> `list_campaigns(start, limit)`
 *  - `category`       -> `get_campaigns_by_category(category, offset, limit)`
 *  - `creator`        -> `get_creator_campaigns(creator, start, limit)`
 * Loading N visible campaigns therefore costs at most ceil(N / LIST_MAX_LIMIT)
 * RPC simulations.
 */
export async function listCampaigns({
  cursor,
  limit = DEFAULT_CAMPAIGNS_PAGE_SIZE,
  category,
  creator,
}: ListCampaignsParams = {}): Promise<CampaignsPage> {
  const filtered = category !== undefined || !!creator;
  const position = cursor ?? initialCampaignsCursor({ category, creator });
  const pageLimit = Math.max(1, Math.min(limit, LIST_MAX_LIMIT));

  if (USE_MOCKS) {
    const allCampaigns = MOCK_CAMPAIGNS;
    let campaigns: Campaign[];
    let nextIndex: number;

    if (filtered) {
      // For filtered lists, position is a 0-based offset in the full index.
      // Filter to get matching campaigns, then slice.
      const filtered_campaigns = allCampaigns.filter(
        (c) =>
          (category === undefined || c.category === category) &&
          (!creator || c.creator === creator),
      );
      campaigns = filtered_campaigns.slice(position, position + pageLimit);
      nextIndex = position + campaigns.length;
    } else {
      // For unfiltered lists, position is a 1-based ID cursor.
      // Convert to 0-based index and slice.
      const startIndex = position - 1;
      campaigns = allCampaigns.slice(startIndex, startIndex + pageLimit);
      nextIndex = startIndex + campaigns.length;
    }

    // Check if there are more campaigns after this batch.
    const allFiltered = filtered
      ? allCampaigns.filter(
          (c) =>
            (category === undefined || c.category === category) &&
            (!creator || c.creator === creator),
        )
      : allCampaigns;
    const hasMore = filtered ? nextIndex < allFiltered.length : nextIndex < allCampaigns.length;

    const nextCursor = hasMore ? (filtered ? nextIndex : nextIndex + 1) : null;

    return { campaigns, nextCursor };
  }

  try {
    if (!filtered) {
      // list_campaigns' `start` is an exclusive id cursor; our cursor is "next id".
      const page = await generated.listCampaigns(Math.max(0, position - 1), pageLimit);
      const campaigns = page.campaigns.map(campaignFromSpec);
      const exhausted = campaigns.length < pageLimit || page.next + 1 <= position;
      return { campaigns, nextCursor: exhausted ? null : page.next + 1 };
    }

    const page = creator
      ? await generated.getCreatorCampaigns(creator, position, pageLimit)
      : await generated.getCampaignsByCategory(category as number, position, pageLimit);
    const indexed = page.campaigns.map(campaignFromSpec);
    // The creator index has no category filter; narrow it client-side when both are set.
    const campaigns =
      creator && category !== undefined ? indexed.filter((c) => c.category === category) : indexed;
    const exhausted = indexed.length < pageLimit || page.next <= position;
    return { campaigns, nextCursor: exhausted ? null : page.next };
  } catch (err) {
    throw toContractCallError(err);
  }
}

export interface ContractPlatformStats {
  totalCampaigns: number;
  activeCampaigns: number;
  verifiedCampaigns: number;
  cancelledCampaigns: number;
  totalAmountRaised: bigint;
  /** True when the contract flags its counters as inconsistent. */
  statsArePartial: boolean;
}

/** Aggregate counts from `get_platform_stats` — one RPC call, no campaign scan. */
export async function getPlatformStats(): Promise<ContractPlatformStats> {
  if (USE_MOCKS) {
    return {
      totalCampaigns: MOCK_CAMPAIGNS.length,
      activeCampaigns: MOCK_CAMPAIGNS.filter((c) => c.is_active && !c.is_cancelled).length,
      verifiedCampaigns: MOCK_CAMPAIGNS.filter((c) => c.is_verified).length,
      cancelledCampaigns: MOCK_CAMPAIGNS.filter((c) => c.is_cancelled).length,
      totalAmountRaised: MOCK_CAMPAIGNS.reduce((sum, c) => sum + c.amount_raised, BigInt(0)),
      statsArePartial: false,
    };
  }
  try {
    const stats: SpecPlatformStats = await generated.getPlatformStats();
    return {
      totalCampaigns: stats.total_campaigns,
      activeCampaigns: stats.active_campaigns,
      verifiedCampaigns: stats.verified_campaigns,
      cancelledCampaigns: stats.cancelled_campaigns,
      totalAmountRaised: stats.total_amount_raised,
      statsArePartial: stats.stats_are_partial,
    };
  } catch (err) {
    throw toContractCallError(err);
  }
}

export interface ContractPlatformReport {
  totalCampaigns: number;
  activeCampaigns: number;
  totalRaised: bigint;
  totalContributors: number;
  platformFeeBps: number;
  isPaused: boolean;
  token: string;
}

export interface ContributorPortfolioPosition {
  campaignId: number;
  amount: bigint;
  status: string;
  refundable: boolean;
}

export interface ContributorPortfolio {
  positions: ContributorPortfolioPosition[];
  nextCursor: number;
}

export async function getPlatformReport(): Promise<ContractPlatformReport> {
  if (USE_MOCKS) {
    return {
      totalCampaigns: MOCK_CAMPAIGNS.length,
      activeCampaigns: MOCK_CAMPAIGNS.filter((c) => c.is_active && !c.is_cancelled).length,
      totalRaised: MOCK_CAMPAIGNS.reduce((sum, c) => sum + c.amount_raised, BigInt(0)),
      totalContributors: MOCK_CAMPAIGNS.length * 7,
      platformFeeBps: 250,
      isPaused: false,
      token: "GTOKEN123456789012345678901234567890123456789012345678901234567890",
    };
  }
  try {
    const result = await invokeViewMethod("get_platform_report");
    const fields = decodeScValMap(result, "PlatformReport");
    const field = (name: string): xdr.ScVal => requiredField(fields, name, "PlatformReport");
    return {
      totalCampaigns: field("total_campaigns").u32(),
      activeCampaigns: field("active_campaigns").u32(),
      totalRaised: scValToBigInt(field("total_raised")),
      totalContributors: field("total_contributors").u32(),
      platformFeeBps: field("platform_fee_bps").u32(),
      isPaused: field("is_paused").b(),
      token: Address.fromScVal(field("token")).toString(),
    };
  } catch (err) {
    throw toContractCallError(err);
  }
}

export interface ContractCreatorStats {
  isKnownCreator: boolean;
  totalCampaigns: number;
  activeCampaigns: number;
  totalRaised: bigint;
  totalContributors: number;
}

export async function getCreatorStats(creator: string): Promise<ContractCreatorStats> {
  if (USE_MOCKS) {
    const owned = MOCK_CAMPAIGNS.filter((c) => c.creator === creator);
    return {
      isKnownCreator: owned.length > 0,
      totalCampaigns: owned.length,
      activeCampaigns: owned.filter((c) => c.is_active && !c.is_cancelled).length,
      totalRaised: owned.reduce((sum, c) => sum + c.amount_raised, BigInt(0)),
      totalContributors: owned.length * 7,
    };
  }
  try {
    const result = await invokeViewMethod("get_creator_stats", [new Address(creator).toScVal()]);
    const fields = decodeScValMap(result, "CreatorStats");
    const field = (name: string): xdr.ScVal => requiredField(fields, name, "CreatorStats");
    return {
      isKnownCreator: field("is_known_creator").b(),
      totalCampaigns: field("total_campaigns").u32(),
      activeCampaigns: field("active_campaigns").u32(),
      totalRaised: scValToBigInt(field("total_raised")),
      totalContributors: field("total_contributors").u32(),
    };
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getContributorPortfolio(
  contributor: string,
  start = 0,
  limit = LIST_MAX_LIMIT,
): Promise<ContributorPortfolio> {
  const pageLimit = Math.max(1, Math.min(limit, LIST_MAX_LIMIT));

  if (USE_MOCKS) {
    const rows: ContributorPortfolioPosition[] = [];
    let cursor = start;
    for (let id = start + 1; id <= MOCK_CAMPAIGNS.length; id += 1) {
      const amount = mockContributions.get(contributionKey(id, contributor)) ?? BigInt(0);
      if (amount <= BigInt(0)) continue;
      const c = MOCK_CAMPAIGNS[id - 1]!;
      rows.push({
        campaignId: id,
        amount,
        status: c.is_cancelled
          ? "cancelled"
          : c.funds_withdrawn
            ? "withdrawn"
            : !c.is_active
              ? "inactive"
              : c.is_verified
                ? "verified"
                : "active",
        refundable: c.is_cancelled || c.deadline < Math.floor(Date.now() / 1000),
      });
      cursor = id;
      if (rows.length >= pageLimit) break;
    }
    const exhausted = cursor >= MOCK_CAMPAIGNS.length;
    return { positions: rows, nextCursor: exhausted ? 0 : cursor + 1 };
  }

  try {
    const result = await invokeViewMethod("get_contributor_portfolio", [
      new Address(contributor).toScVal(),
      nativeToScVal(start, { type: "u32" }),
      nativeToScVal(pageLimit, { type: "u32" }),
    ]);
    const [rows, next] = result?.vec() ?? [];
    const positions = (rows?.vec() ?? []).map((row): ContributorPortfolioPosition => {
      const values = row.vec() ?? [];
      const campaignId = values[0];
      const amount = values[1];
      const status = values[2];
      const refundable = values[3];
      if (!campaignId || !amount || !status || !refundable) {
        throw new Error("Contributor portfolio row is missing fields.");
      }
      return {
        campaignId: campaignId.u32(),
        amount: scValToBigInt(amount),
        status: status.str().toString(),
        refundable: refundable.b(),
      };
    });
    return { positions, nextCursor: next?.u32() ?? 0 };
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getCampaignCount(): Promise<number> {
  if (USE_MOCKS) return MOCK_CAMPAIGNS.length;
  try {
    return await generated.getCampaignCount();
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getCampaign(id: number, fresh = false): Promise<Campaign | null> {
  if (USE_MOCKS) return MOCK_CAMPAIGNS.find((c) => c.id === id) ?? null;
  try {
    const result = await invokeViewMethod("get_campaign", [nativeToScVal(id, { type: "u32" })], {
      fresh,
    });
    if (!result) return null;
    return decodeCampaign(result);
    const spec = await generated.getCampaign(id);
    if (!spec) return null;
    return campaignFromSpec(spec);
  } catch (err) {
    const code = getContractErrorCode(err);
    if (code === ContractError.CampaignNotFound) return null;
    throw toContractCallError(err);
  }
}

/**
 * Loads every campaign by walking `list_campaigns` in LIST_MAX_LIMIT pages
 * (sequentially) — ceil(N / 50) RPC calls instead of one per campaign.
 * Prefer `listCampaigns` / `useInfiniteCampaigns` for user-facing lists.
 */
export async function getAllCampaigns(): Promise<Campaign[]> {
  if (USE_MOCKS) return [...MOCK_CAMPAIGNS];
  const all: Campaign[] = [];
  let cursor: number | null = 1;
  while (cursor !== null) {
    const page: CampaignsPage = await listCampaigns({ cursor, limit: LIST_MAX_LIMIT });
    all.push(...page.campaigns);
    cursor = page.nextCursor;
  }
  return all;
}

export async function getContribution(campaignId: number, contributor: string): Promise<bigint> {
  if (USE_MOCKS)
    return mockContributions.get(contributionKey(campaignId, contributor)) ?? BigInt(0);
  try {
    return await generated.getContribution(campaignId, contributor);
  } catch (err) {
    throw toContractCallError(err);
  }
}

/**
 * Fetch the personal contribution cap for a contributor on a specific campaign.
 * Returns the cap in stroops, or 0 if no cap is set (unlimited).
 */
export async function getPersonalCap(
  campaignId: number,
  contributor: string,
  fresh = false,
): Promise<bigint> {
  if (USE_MOCKS) return mockPersonalCaps.get(contributionKey(campaignId, contributor)) ?? BigInt(0);
  try {
    const result = await invokeViewMethod(
      "get_personal_cap",
      [nativeToScVal(campaignId, { type: "u32" }), new Address(contributor).toScVal()],
      { fresh },
    );
    if (!result) return BigInt(0);
    return scValToBigInt(result);
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getRevenuePool(campaignId: number): Promise<bigint> {
  if (USE_MOCKS) return BigInt(0);
  try {
    return await generated.getRevenuePool(campaignId);
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getRevenueClaimed(campaignId: number, contributor: string): Promise<bigint> {
  if (USE_MOCKS) return BigInt(0);
  try {
    return await generated.getRevenueClaimed(campaignId, contributor);
  } catch (err) {
    throw toContractCallError(err);
  }
}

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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
  }
}

export async function extendCampaignDeadline(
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

export async function getAdmin(): Promise<string> {
  if (USE_MOCKS) return "GADMIN123456789012345678901234567890123456789012345678901234567890";
  try {
    return await generated.getAdmin();
  } catch (err) {
    throw toContractCallError(err);
  }
}

/** The address awaiting acceptance of the two-step admin transfer, if any. */
export async function getPendingAdmin(): Promise<string | null> {
  if (USE_MOCKS) return null;
  try {
    const result = await invokeViewMethod("get_pending_admin");
    return result && !isScValVoid(result) ? Address.fromScVal(result).toString() : null;
  } catch (err) {
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
  if (USE_MOCKS) return { isPaused: mockPaused, isCreationDisabled: false };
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
    throw toContractCallError(err);
  }
}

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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
  }
}

/**
 * Encode the arguments of `create_campaign`. The contract takes one
 * `CreateCampaignParams` struct, which is an ScVal map keyed by symbols. Soroban
 * requires struct map keys in sorted order, so the keys are sorted here.
 */
function encodeCreateCampaignParams(params: CreateCampaignFields): xdr.ScVal {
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
    throw toContractCallError(err);
  }
}

export async function getPlatformToken(fresh = false): Promise<string> {
  if (USE_MOCKS) return "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  try {
    const result = await invokeViewMethod("get_token", [], { fresh });
    if (!result || isScValVoid(result)) throw new Error("The contract returned no platform token.");
    return Address.fromScVal(result).toString();
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getTokenUpdateDelaySecs(fresh = false): Promise<number> {
  if (USE_MOCKS) return 7 * 24 * 60 * 60;
  try {
    const result = await invokeViewMethod("get_token_update_delay_secs", [], { fresh });
    if (!result) throw new Error("The contract returned no token update delay.");
    const delay = Number(result.u64());
    if (!Number.isSafeInteger(delay)) throw new Error("The token update delay is out of range.");
    return delay;
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function isTokenAllowed(token: string, fresh = false): Promise<boolean> {
  validateStellarAddress(token);
  if (USE_MOCKS) return true;
  try {
    const result = await invokeViewMethod("is_token_allowed", [new Address(token).toScVal()], {
      fresh,
    });
    return result?.b() ?? false;
  } catch (err) {
    throw toContractCallError(err);
  }
}

export interface EmergencyWithdrawal {
  recipient: string;
  proposedAt: number;
  executeAfter: number;
}

function scValTimestamp(value: xdr.ScVal, field: string): number {
  const timestamp = Number(value.u64());
  if (!Number.isSafeInteger(timestamp))
    throw new Error(`Invalid ${field} in emergency withdrawal.`);
  return timestamp;
}

export async function getEmergencyWithdrawal(
  campaignId: number,
  fresh = false,
): Promise<EmergencyWithdrawal | null> {
  if (!Number.isInteger(campaignId) || campaignId < 0) throw new Error("Invalid campaign ID.");
  if (USE_MOCKS) return null;
  try {
    const result = await invokeViewMethod(
      "get_emergency_withdrawal",
      [nativeToScVal(campaignId, { type: "u32" })],
      { fresh },
    );
    if (isScValVoid(result ?? undefined)) return null;
    const fields = decodeScValMap(result, "EmergencyWithdrawal");
    return {
      recipient: Address.fromScVal(
        requiredField(fields, "recipient", "EmergencyWithdrawal"),
      ).toString(),
      proposedAt: scValTimestamp(
        requiredField(fields, "proposed_at", "EmergencyWithdrawal"),
        "proposed_at",
      ),
      executeAfter: scValTimestamp(
        requiredField(fields, "execute_after", "EmergencyWithdrawal"),
        "execute_after",
      ),
    };
  } catch (err) {
    throw toContractCallError(err);
  }
}

async function submitAdminOperation(
  method: string,
  args: xdr.ScVal[],
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle(`mock_tx_${method}`, options);
  const admin = await getSignerAddress();
  const op = new Contract(CONTRACT_ADDRESS).call(method, ...args);
  try {
    const result = await buildAndSubmitTransaction(admin, op, { ...options, operation: method });
    return result.txHash;
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function setTokenAllowed(
  token: string,
  allowed: boolean,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(token);
  const txHash = await submitAdminOperation(
    "set_token_allowed",
    [new Address(token).toScVal(), nativeToScVal(allowed, { type: "bool" })],
    options,
  );
  clearContractCacheByMethod("is_token_allowed");
  return txHash;
}

export async function proposeTokenUpdate(
  newToken: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(newToken);
  return submitAdminOperation(
    "propose_token_update",
    [new Address(await getSignerAddress()).toScVal(), new Address(newToken).toScVal()],
    options,
  );
}

export async function acceptTokenUpdate(options?: TransactionLifecycleOptions): Promise<string> {
  const txHash = await submitAdminOperation(
    "accept_token_update",
    [new Address(await getSignerAddress()).toScVal()],
    options,
  );
  clearContractCacheByMethod("get_token");
  return txHash;
}

export async function cancelTokenUpdate(options?: TransactionLifecycleOptions): Promise<string> {
  return submitAdminOperation(
    "cancel_token_update",
    [new Address(await getSignerAddress()).toScVal()],
    options,
  );
}

export async function emergencyWithdraw(
  campaignId: number,
  recipient: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(recipient);
  if (!Number.isInteger(campaignId) || campaignId < 0) throw new Error("Invalid campaign ID.");
  const txHash = await submitAdminOperation(
    "emergency_withdraw",
    [
      new Address(await getSignerAddress()).toScVal(),
      nativeToScVal(campaignId, { type: "u32" }),
      new Address(recipient).toScVal(),
    ],
    options,
  );
  clearContractCacheByMethod("get_emergency_withdrawal");
  return txHash;
}

async function submitEmergencyWithdrawalAction(
  method: "execute_emergency_withdrawal" | "cancel_emergency_withdrawal",
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (!Number.isInteger(campaignId) || campaignId < 0) throw new Error("Invalid campaign ID.");
  const txHash = await submitAdminOperation(
    method,
    [new Address(await getSignerAddress()).toScVal(), nativeToScVal(campaignId, { type: "u32" })],
    options,
  );
  clearContractCacheByMethod("get_emergency_withdrawal");
  return txHash;
}

export function executeEmergencyWithdrawal(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  return submitEmergencyWithdrawalAction("execute_emergency_withdrawal", campaignId, options);
}

export function cancelEmergencyWithdrawal(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  return submitEmergencyWithdrawalAction("cancel_emergency_withdrawal", campaignId, options);
}

export async function createCampaignWithToken(
  creator: string,
  token: string,
  title: string,
  description: string,
  fundingGoal: bigint,
  durationDays: number,
  category: Category,
  hasRevenueSharing: boolean,
  revenueSharePercentage: number,
  maxContributionPerUser: bigint = 0n,
  options?: TransactionLifecycleOptions,
): Promise<CreateCampaignResult> {
  validateStellarAddress(creator);
  validateStellarAddress(token);
  validateFundingGoal(fundingGoal);
  validateDuration(durationDays);
  if (USE_MOCKS)
    return {
      txHash: emitMockLifecycle("mock_tx_create_campaign_with_token", options),
      campaignId: null,
    };
  const params = encodeCreateCampaignParams({
    creator,
    title,
    description,
    fundingGoal,
    durationDays,
    category,
    hasRevenueSharing,
    revenueSharePercentage,
    maxContributionPerUser,
  });
  const op = new Contract(CONTRACT_ADDRESS).call(
    "create_campaign_with_token",
    params,
    new Address(token).toScVal(),
  );
  try {
    const txResult = await buildAndSubmitTransaction(creator, op, {
      ...options,
      operation: "create_campaign_with_token",
    });
    clearContractCacheByMethod("get_campaign_count");
    return { txHash: txResult.txHash, campaignId: txResult.returnValue?.u32() ?? null };
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getCampaignToken(campaignId: number): Promise<string> {
  if (USE_MOCKS) return "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  try {
    const result = await invokeViewMethod("get_campaign_token", [
      nativeToScVal(campaignId, { type: "u32" }),
    ]);
    if (!result) return "";
    return Address.fromScVal(result).toString();
  } catch (err) {
    throw toContractCallError(err);
  }
}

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
    fee: (await getSorobanInclusionFeeBid()).toString(),
    networkPassphrase: NETWORK_PASSPHRASE,
  })
    .addOperation(op)
    .setTimeout(300)
    .build();

  const simulation = await withRpcServer((server) => server.simulateTransaction(transaction));
  if (rpc.Api.isSimulationError(simulation)) {
    throw normalizeContractError(simulation, "Unable to estimate transaction fee.");
  }

  const prepared = rpc.assembleTransaction(transaction, simulation).build();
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
  if (USE_MOCKS) {
    const txHash = emitMockLifecycle("mock_tx_cancel_campaign", options);
    const campaign = MOCK_CAMPAIGNS.find((entry) => entry.id === campaignId);
    if (campaign) {
      campaign.is_active = false;
      campaign.is_cancelled = true;
      campaign.status = "cancelled";
    }
    const walletAddress = await getSignerAddress();
    appendWalletTransaction({ walletAddress, campaignId, action: "cancel_campaign", txHash });
    return txHash;
  }
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call("cancel_campaign", nativeToScVal(campaignId, { type: "u32" }));
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "cancel_campaign",
    });
    appendWalletTransaction({
      walletAddress: callerAddress,
      campaignId,
      action: "cancel_campaign",
      txHash: txResult.txHash,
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
    throw toContractCallError(err);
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
    clearContractCacheByMethod("get_contribution");
    clearContractCacheByMethod("get_campaign");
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
    throw toContractCallError(err);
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
    appendWalletTransaction({
      walletAddress: callerAddress,
      campaignId,
      action: "deposit_revenue",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
      action: "claim_revenue",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    throw toContractCallError(err);
  }
}

// ---------------------------------------------------------------------------
// On-chain bookmarks (issue #1674)
// ---------------------------------------------------------------------------

/** Contract limit (MAX_BOOKMARKS_PER_WALLET) on a wallet's saved list. */
export const MAX_BOOKMARKS_PER_WALLET = 10;

const mockBookmarks = new Map<string, number[]>();

function clearBookmarkCache(): void {
  clearContractCacheByMethod("get_saved_campaigns");
  clearContractCacheByMethod("get_saved_campaigns_count");
}

async function submitBookmarkTx(
  user: string,
  method: string,
  args: xdr.ScVal[],
  options?: TransactionLifecycleOptions,
): Promise<string> {
  const contract = new Contract(CONTRACT_ADDRESS);
  try {
    const txResult = await buildAndSubmitTransaction(user, contract.call(method, ...args), {
      ...options,
      operation: method,
    });
    clearBookmarkCache();
    appendWalletTransaction({
      walletAddress: user,
      campaignId: 0,
      action: method,
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    throw toContractCallError(err);
  }
}

/** Campaign ids the wallet has saved (the contract already drops cancelled campaigns). */
export async function getSavedCampaigns(user: string): Promise<number[]> {
  if (USE_MOCKS) return [...(mockBookmarks.get(user) ?? [])];
  try {
    return await generated.getSavedCampaigns(user);
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getSavedCampaignsCount(user: string): Promise<number> {
  if (USE_MOCKS) return (mockBookmarks.get(user) ?? []).length;
  try {
    return await generated.getSavedCampaignsCount(user);
  } catch (err) {
    throw toContractCallError(err);
  }
}

export function saveCampaign(
  user: string,
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(user);
  if (USE_MOCKS) {
    const saved = mockBookmarks.get(user) ?? [];
    if (saved.includes(campaignId))
      throw toContractCallError(
        new ContractErrorException(ContractError.CampaignAlreadyBookmarked),
      );
    if (saved.length >= MAX_BOOKMARKS_PER_WALLET)
      throw toContractCallError(new ContractErrorException(ContractError.BookmarkLimitReached));
    mockBookmarks.set(user, [...saved, campaignId]);
    return emitMockLifecycle("mock_tx_save_campaign", options);
  }
  return submitBookmarkTx(
    user,
    "save_campaign",
    [new Address(user).toScVal(), nativeToScVal(campaignId, { type: "u32" })],
    options,
  );
}

/** Saves many campaigns atomically in one transaction (used for local → wallet migration). */
export function batchSaveCampaigns(
  user: string,
  campaignIds: number[],
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(user);
  if (USE_MOCKS) {
    const saved = mockBookmarks.get(user) ?? [];
    const merged = [...saved];
    for (const id of campaignIds) {
      if (merged.includes(id))
        throw toContractCallError(
          new ContractErrorException(ContractError.CampaignAlreadyBookmarked),
        );
      if (merged.length >= MAX_BOOKMARKS_PER_WALLET)
        throw toContractCallError(new ContractErrorException(ContractError.BookmarkLimitReached));
      merged.push(id);
    }
    mockBookmarks.set(user, merged);
    return emitMockLifecycle("mock_tx_batch_save_campaigns", options);
  }
  return submitBookmarkTx(
    user,
    "batch_save_campaigns",
    [
      new Address(user).toScVal(),
      xdr.ScVal.scvVec(campaignIds.map((id) => nativeToScVal(id, { type: "u32" }))),
    ],
    options,
  );
}

export function removeSavedCampaign(
  user: string,
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(user);
  if (USE_MOCKS) {
    mockBookmarks.set(
      user,
      (mockBookmarks.get(user) ?? []).filter((id) => id !== campaignId),
    );
    return emitMockLifecycle("mock_tx_remove_saved_campaign", options);
  }
  return submitBookmarkTx(
    user,
    "remove_saved_campaign",
    [new Address(user).toScVal(), nativeToScVal(campaignId, { type: "u32" })],
    options,
  );
}

export function clearSavedCampaigns(
  user: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(user);
  if (USE_MOCKS) {
    mockBookmarks.set(user, []);
    return emitMockLifecycle("mock_tx_clear_saved_campaigns", options);
  }
  return submitBookmarkTx(user, "clear_saved_campaigns", [new Address(user).toScVal()], options);
}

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
    appendWalletTransaction({
      walletAddress: callerAddress,
      campaignId,
      action: "verify_campaign",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    throw toContractCallError(err);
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
    appendWalletTransaction({
      walletAddress: callerAddress,
      campaignId: 0,
      action: "update_platform_fee",
      txHash: txResult.txHash,
    });
    return txResult.txHash;
  } catch (err) {
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
  }
}

// ---------------------------------------------------------------------------
// Voting functions — wired to real contract
// ---------------------------------------------------------------------------

export async function getApproveVotes(campaignId: number): Promise<number> {
  if (USE_MOCKS) return 0;
  try {
    return await generated.getApproveVotes(campaignId);
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getRejectVotes(campaignId: number): Promise<number> {
  if (USE_MOCKS) return 0;
  try {
    return await generated.getRejectVotes(campaignId);
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function hasVoted(campaignId: number, voter: string): Promise<boolean> {
  if (USE_MOCKS) return false;
  try {
    return await generated.hasVoted(campaignId, voter);
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getDelegate(delegator: string): Promise<string | null> {
  validateStellarAddress(delegator);
  if (USE_MOCKS) return null;
  try {
    const result = await invokeViewMethod("get_delegate", [new Address(delegator).toScVal()]);
    return result && !isScValVoid(result) ? Address.fromScVal(result).toString() : null;
  } catch (err) {
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
  }
}

export async function getMinVotesQuorum(): Promise<number> {
  if (USE_MOCKS) return 10;
  try {
    return await generated.getMinVotesQuorum();
  } catch (err) {
    throw toContractCallError(err);
  }
}

export async function getApprovalThresholdBps(): Promise<number> {
  if (USE_MOCKS) return 5000;
  try {
    return await generated.getApprovalThresholdBps();
  } catch (err) {
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
      throw toContractCallError(new ContractErrorException(ContractError.PersonalCapNotFound));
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
    throw toContractCallError(err);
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
  validateStellarAddress(voter);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
  }
}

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
    throw toContractCallError(err);
  }
}

// ---------------------------------------------------------------------------
// Campaign tags — issue #1766
// Wraps add_campaign_tag, get_campaign_tags, get_campaigns_by_tag
// ---------------------------------------------------------------------------

/** In-memory mock store: campaignId → Set<tag> */
const mockCampaignTags = new Map<number, Set<string>>();

/**
 * Add a tag to a campaign on-chain (creator only).
 * Returns the transaction hash on success.
 *
 * ScVal shape: add_campaign_tag(campaign_id: u32, tag: string)
 */
export async function addCampaignTag(
  campaignId: number,
  tag: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) {
    const tags = mockCampaignTags.get(campaignId) ?? new Set<string>();
    tags.add(tag.toLowerCase().trim());
    mockCampaignTags.set(campaignId, tags);
    // Also update the in-memory mock campaign so tag renders immediately.
    const mockCampaign = MOCK_CAMPAIGNS.find((c) => c.id === campaignId);
    if (mockCampaign) {
      mockCampaign.tags = Array.from(tags);
    }
    return emitMockLifecycle(`mock_tx_add_tag_${campaignId}`, options);
  }
  const callerAddress = await getSignerAddress();
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "add_campaign_tag",
    nativeToScVal(campaignId, { type: "u32" }),
    nativeToScVal(tag, { type: "string" }),
  );
  try {
    const txResult = await buildAndSubmitTransaction(callerAddress, op, {
      ...options,
      operation: "add_campaign_tag",
    });
    clearContractCacheByMethod("get_campaign_tags");
    clearContractCacheByMethod("get_campaigns_by_tag");
    return txResult.txHash;
  } catch (err) {
    throw toContractCallError(err);
  }
}

/**
 * Fetch all tags for a campaign.
 * Returns an empty array when the campaign has no tags.
 *
 * ScVal shape: get_campaign_tags(campaign_id: u32) -> Vec<String>
 */
export async function getCampaignTags(campaignId: number): Promise<string[]> {
  if (USE_MOCKS) {
    const stored = mockCampaignTags.get(campaignId);
    if (stored) return Array.from(stored);
    // Fall back to tags on the mock campaign object itself.
    return MOCK_CAMPAIGNS.find((c) => c.id === campaignId)?.tags ?? [];
  }
  try {
    const result = await invokeViewMethod("get_campaign_tags", [
      nativeToScVal(campaignId, { type: "u32" }),
    ]);
    return (result?.vec() ?? []).map((v) => v.str().toString());
  } catch (err) {
    throw toContractCallError(err);
  }
}

/**
 * List campaigns that carry a given tag (paginated).
 * Returns a page of campaign ids so callers can fetch full campaign data
 * via getCampaign() as needed.
 *
 * ScVal shape:
 *   get_campaigns_by_tag(tag: string, offset: u32, limit: u32) -> (Vec<u32>, u32)
 *   where the second element is the next offset (0 when exhausted).
 */
export async function getCampaignsByTag(
  tag: string,
  offset = 0,
  limit = DEFAULT_CAMPAIGNS_PAGE_SIZE,
): Promise<{ campaignIds: number[]; nextOffset: number | null }> {
  if (USE_MOCKS) {
    const normalised = tag.toLowerCase().trim();
    const matching = MOCK_CAMPAIGNS.filter((c) => c.tags?.includes(normalised)).map((c) => c.id);
    const slice = matching.slice(offset, offset + limit);
    const nextOffset = offset + limit < matching.length ? offset + limit : null;
    return { campaignIds: slice, nextOffset };
  }
  try {
    const result = await invokeViewMethod("get_campaigns_by_tag", [
      nativeToScVal(tag, { type: "string" }),
      nativeToScVal(offset, { type: "u32" }),
      nativeToScVal(Math.min(limit, LIST_MAX_LIMIT), { type: "u32" }),
    ]);
    if (!result) return { campaignIds: [], nextOffset: null };
    const [idsVec, nextVal] = result.vec() ?? [];
    if (!idsVec) return { campaignIds: [], nextOffset: null };
    const campaignIds = (idsVec.vec() ?? []).map((v) => v.u32());
    const next = nextVal ? nextVal.u32() : 0;
    return { campaignIds, nextOffset: next > 0 ? next : null };
  } catch (err) {
    throw toContractCallError(err);
  }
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
    throw toContractCallError(err);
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

// ---------------------------------------------------------------------------
// check_settlement_status — issue #1763
// ---------------------------------------------------------------------------

export interface SettlementStatus {
  /** True when the campaign deadline has passed. */
  deadline_passed: boolean;
  /** True when amount_raised >= funding_goal. */
  goal_met: boolean;
  /** True when funds can be withdrawn right now. */
  ready_for_withdrawal: boolean;
}

/**
 * Ask the contract whether a campaign is ready for withdrawal.
 *
 * ScVal shape: check_settlement_status(campaign_id: u32) -> (bool, bool, bool)
 * Returns (deadline_passed, goal_met, ready_for_withdrawal).
 *
 * Falls back to client-side derivation when mocks are active so tests do not
 * require a live RPC node.
 */
export async function checkSettlementStatus(campaignId: number): Promise<SettlementStatus> {
  if (USE_MOCKS) {
    const campaign = MOCK_CAMPAIGNS.find((c) => c.id === campaignId);
    if (!campaign) {
      return { deadline_passed: false, goal_met: false, ready_for_withdrawal: false };
    }
    const now = Math.floor(Date.now() / 1000);
    const deadline_passed = campaign.deadline < now;
    const goal_met = campaign.amount_raised >= campaign.funding_goal;
    const ready_for_withdrawal =
      deadline_passed && goal_met && !campaign.funds_withdrawn && !campaign.is_cancelled;
    return { deadline_passed, goal_met, ready_for_withdrawal };
  }
  try {
    const result = await invokeViewMethod("check_settlement_status", [
      nativeToScVal(campaignId, { type: "u32" }),
    ]);
    if (!result) {
      return { deadline_passed: false, goal_met: false, ready_for_withdrawal: false };
    }
    // The contract returns a tuple encoded as a Vec of three bools.
    const vec = result.vec();
    if (vec && vec.length >= 3) {
      return {
        deadline_passed: vec[0].b(),
        goal_met: vec[1].b(),
        ready_for_withdrawal: vec[2].b(),
      };
    }
    // Fallback: try struct map encoding.
    const map = result.map();
    if (map) {
      const fields: Record<string, boolean> = {};
      for (const entry of map) fields[entry.key().sym().toString()] = entry.val().b();
      return {
        deadline_passed: fields["deadline_passed"] ?? false,
        goal_met: fields["goal_met"] ?? false,
        ready_for_withdrawal: fields["ready_for_withdrawal"] ?? false,
      };
    }
    return { deadline_passed: false, goal_met: false, ready_for_withdrawal: false };
  } catch (err) {
    throw toContractCallError(err);
  }
}

// ---------------------------------------------------------------------------
// get_cancellation_penalty_bps — issue #1764
// ---------------------------------------------------------------------------

/**
 * Returns the cancellation penalty in basis points.
 *
 * ScVal shape: get_cancellation_penalty_bps() -> u32
 *
 * This is a global contract setting; the actual charge applied to the creator
 * on cancel_campaign() is:
 *   penalty_amount = amount_raised * penalty_bps / 10_000
 */
export async function getCancellationPenaltyBps(): Promise<number> {
  if (USE_MOCKS) return 500; // 5% mock penalty
  try {
    const result = await invokeViewMethod("get_cancellation_penalty_bps");
    return result ? result.u32() : 0;
  } catch (err) {
    // Non-fatal: if contract doesn't expose this yet, default to 0.
    console.warn("[contractClient] get_cancellation_penalty_bps not available:", err);
    return 0;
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
  }
}

// Helper to parse vector of u32s from ScVal
function parseIdVector(scval: xdr.ScVal | undefined): number[] {
  if (!scval) return [];
  if (scval.kind() !== xdr.ScValType.scvVec()) return [];
  return scval.vec()?.map((item) => item.u32() ?? 0) ?? [];
}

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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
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
    throw toContractCallError(err);
  }
}

// ---------------------------------------------------------------------------
// Proof of impact (issue #1773)
// ---------------------------------------------------------------------------

export interface ProofOfImpact {
  /** Address that recorded the proof (the platform admin / verifier). */
  verifier: string;
  /** Lowercase hex SHA-256 of the evidence file (64 characters). */
  proofHash: string;
  /** Ledger time (unix seconds) at which the proof was recorded. */
  timestamp: number;
}

const PROOF_HASH_HEX = /^[0-9a-f]{64}$/;
const mockProofs = new Map<number, ProofOfImpact>();

/** Normalises a user-supplied SHA-256 hex string; throws when it is not 32 bytes of hex. */
export function normalizeProofHash(hash: string): string {
  const normalized = hash.trim().toLowerCase().replace(/^0x/, "");
  if (!PROOF_HASH_HEX.test(normalized)) {
    throw new Error("Proof hash must be a 64-character SHA-256 hex string.");
  }
  return normalized;
}

function hexToBytes(hex: string): Buffer {
  return Buffer.from(hex, "hex");
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Records the SHA-256 of a campaign's impact evidence on-chain.
 * Contract: record_proof_of_impact(campaign_id: u32, verifier: Address, proof_hash: BytesN<32>).
 */
export async function recordProofOfImpact(
  campaignId: number,
  verifier: string,
  proofHash: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(verifier);
  const hash = normalizeProofHash(proofHash);

  if (USE_MOCKS) {
    mockProofs.set(campaignId, {
      verifier,
      proofHash: hash,
      timestamp: Math.floor(Date.now() / 1000),
    });
    return emitMockLifecycle("mock_tx_record_proof_of_impact", options);
  }

  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "record_proof_of_impact",
    nativeToScVal(campaignId, { type: "u32" }),
    new Address(verifier).toScVal(),
    nativeToScVal(hexToBytes(hash)),
  );
  try {
    const txResult = await buildAndSubmitTransaction(verifier, op, {
      ...options,
      operation: "record_proof_of_impact",
    });
    clearContractCacheByMethod("get_proof_of_impact");
    return txResult.txHash;
  } catch (err) {
    throw toContractCallError(err);
  }
}

/** Reads the recorded proof of impact for a campaign, or null when none exists. */
export async function getProofOfImpact(
  campaignId: number,
  fresh = false,
): Promise<ProofOfImpact | null> {
  if (USE_MOCKS) return mockProofs.get(campaignId) ?? null;

  try {
    const result = await invokeViewMethod(
      "get_proof_of_impact",
      [nativeToScVal(campaignId, { type: "u32" })],
      { fresh },
    );
    if (!result || result.switch().name === "scvVoid") return null;
    const fields = decodeScValMap(result, "ProofOfImpact");
    const field = (name: string): xdr.ScVal => requiredField(fields, name, "ProofOfImpact");
    return {
      verifier: Address.fromScVal(field("verifier")).toString(),
      proofHash: bytesToHex(field("proof_hash").bytes()),
      timestamp: Number(scValToBigInt(field("timestamp"))),
    };
  } catch (err) {
    throw toContractCallError(err);
  }
}

// ---------------------------------------------------------------------------
// Campaign stats (issue #1777)
// ---------------------------------------------------------------------------

export interface ContractCampaignStats {
  contributorCount: number;
  /** Null when the campaign has no contributions yet. */
  topContributor: string | null;
  /** Average contribution in stroops. */
  avgContribution: bigint;
  /** Ledger time (unix seconds) of the latest contribution; 0 when there is none. */
  lastContributionTime: number;
}

/** Reads get_campaign_stats(campaign_id: u32). */
export async function getCampaignStats(
  campaignId: number,
  fresh = false,
): Promise<ContractCampaignStats> {
  if (USE_MOCKS) {
    return {
      contributorCount: 7,
      topContributor: "GTOPCONTRIBUTOR123456789012345678901234567890123456789012345",
      avgContribution: 25_000_000n,
      lastContributionTime: 1_900_000_000,
    };
  }

  try {
    const result = await invokeViewMethod(
      "get_campaign_stats",
      [nativeToScVal(campaignId, { type: "u32" })],
      { fresh },
    );
    const fields = decodeScValMap(result, "CampaignStats");
    const field = (name: string): xdr.ScVal => requiredField(fields, name, "CampaignStats");
    const top = field("top_contributor");
    return {
      contributorCount: field("contributor_count").u32(),
      topContributor: top.switch().name === "scvVoid" ? null : Address.fromScVal(top).toString(),
      avgContribution: scValToBigInt(field("avg_contribution")),
      lastContributionTime: Number(scValToBigInt(field("last_contribution_time"))),
    };
  } catch (err) {
    throw toContractCallError(err);
  }
}

/** Reads get_total_contributors_count(campaign_id: u32). */
export async function getTotalContributorsCount(
  campaignId: number,
  fresh = false,
): Promise<number> {
  if (USE_MOCKS) return 7;

  try {
    const result = await invokeViewMethod(
      "get_total_contributors_count",
      [nativeToScVal(campaignId, { type: "u32" })],
      { fresh },
    );
    if (!result) throw new Error("Unable to read contributor count.");
    return result.u32();
  } catch (err) {
    throw toContractCallError(err);
  }
}

// ---------------------------------------------------------------------------
// Incident controls: pause / unpause / emergency pause / resume (issue #1778)
// ---------------------------------------------------------------------------

let mockPaused = false;

/** Mock-mode view of the platform pause flag, kept in sync with the incident wrappers. */
export function getMockPausedState(): boolean {
  return mockPaused;
}

async function submitIncidentOperation(
  operation: "pause" | "unpause" | "emergency_pause" | "resume_campaign",
  caller: string,
  args: xdr.ScVal[],
  options?: TransactionLifecycleOptions,
): Promise<string> {
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(operation, ...args);
  try {
    const txResult = await buildAndSubmitTransaction(caller, op, { ...options, operation });
    clearContractCacheByMethod("is_paused");
    return txResult.txHash;
  } catch (err) {
    throw toContractCallError(err);
  }
}

/** Admin: pause(). Takes no arguments; the stored admin authorises. */
export function pausePlatform(
  admin: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(admin);
  if (USE_MOCKS) {
    mockPaused = true;
    return emitMockLifecycle("mock_tx_pause", options);
  }
  return submitIncidentOperation("pause", admin, [], options);
}

/** Admin: unpause(). Lifts a manual or automatic pause. */
export function unpausePlatform(
  admin: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(admin);
  if (USE_MOCKS) {
    mockPaused = false;
    return emitMockLifecycle("mock_tx_unpause", options);
  }
  return submitIncidentOperation("unpause", admin, [], options);
}

/** Registered signer: emergency_pause(caller: Address). */
export function emergencyPausePlatform(
  caller: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(caller);
  if (USE_MOCKS) {
    mockPaused = true;
    return emitMockLifecycle("mock_tx_emergency_pause", options);
  }
  return submitIncidentOperation(
    "emergency_pause",
    caller,
    [new Address(caller).toScVal()],
    options,
  );
}

/** Creator/admin: resume_campaign(campaign_id: u32, caller: Address). */
export async function resumeCampaign(
  campaignId: number,
  caller: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(caller);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_resume_campaign", options);
  const hash = await submitIncidentOperation(
    "resume_campaign",
    caller,
    [nativeToScVal(campaignId, { type: "u32" }), new Address(caller).toScVal()],
    options,
  );
  clearContractCacheByMethod("get_campaign");
  return hash;
}

/** Reads get_emergency_pause_signers(): addresses allowed to call emergency_pause. */
export async function getEmergencyPauseSigners(fresh = false): Promise<string[]> {
  if (USE_MOCKS) return [];

  try {
    const result = await invokeViewMethod("get_emergency_pause_signers", [], { fresh });
    const items = result?.vec();
    if (!items) return [];
    return items.map((item) => Address.fromScVal(item).toString());
  } catch (err) {
    throw toContractCallError(err);
  }
}

// ---------------------------------------------------------------------------
// Re-exports from specialized modules
// ---------------------------------------------------------------------------

export {
  setVotingParams,
  setMinVotingBalance,
  setCategoryVotingThreshold,
  removeCategoryVotingThreshold,
  purgeVotingState,
} from "./contractClient.governance";

export {
  setCampaignFeeOverride,
  setCategoryDurationCap,
  removeCategoryDurationCap,
  setMinCampaignFundingGoal,
  setMaxCampaignFundingGoal,
  setMaxContributionPerTx,
  setCancellationPenaltyBps,
  setVestingParams,
} from "./contractClient.limits-fees";
