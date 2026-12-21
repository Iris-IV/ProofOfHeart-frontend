import { Account, xdr } from "@stellar/stellar-sdk";
import { withRpcServer } from "./rpc";

// ---------------------------------------------------------------------------
// Contract call response cache
// ---------------------------------------------------------------------------

interface CacheEntry<T> {
  value: T;
  timestamp: number;
}

// Cache storage: method_args -> { value, timestamp }
const contractCallCache = new Map<string, CacheEntry<unknown>>();

// Default TTL: 30 seconds for view methods
const DEFAULT_CACHE_TTL_MS = 30_000;

/**
 * Generates a cache key from method name and arguments.
 */
export function getCacheKey(method: string, args: xdr.ScVal[]): string {
  const argsStr = args.map((arg) => arg.toXDR().toString("base64")).join(",");
  return `${method}:${argsStr}`;
}

/**
 * Retrieves a cached value if it exists and is not expired.
 */
export function getCachedValue<T>(key: string, ttlMs: number = DEFAULT_CACHE_TTL_MS): T | undefined {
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
export function setCachedValue<T>(key: string, value: T): void {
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

const CAMPAIGN_LIST_AND_STATS_VIEWS = [
  "list_campaigns",
  "get_campaigns_by_category",
  "get_creator_campaigns",
  "get_platform_stats",
  "get_campaign_count",
  "get_platform_report",
  "get_creator_stats",
  "get_campaign_stats",
  "get_contributor_portfolio",
  "get_total_contributors_count",
] as const;

const WRITE_INVALIDATED_VIEWS: Record<string, readonly string[]> = {
  create_campaign: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  contribute: [
    "get_campaign",
    "get_contribution",
    "get_lifetime_contribution",
    ...CAMPAIGN_LIST_AND_STATS_VIEWS,
  ],
  batch_contribute: [
    "get_campaign",
    "get_contribution",
    ...CAMPAIGN_LIST_AND_STATS_VIEWS,
  ],
  withdraw_funds: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  cancel_campaign: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  admin_cancel_campaign: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  claim_refund: ["get_campaign", "get_contribution", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  vote_on_campaign: [
    "has_voted",
    "get_approve_votes",
    "get_reject_votes",
    "get_campaign",
    ...CAMPAIGN_LIST_AND_STATS_VIEWS,
  ],
  verify_campaign: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  verify_campaign_with_votes: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  verify_campaigns: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  resume_campaign: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  extend_campaign_deadline: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  verify_milestone: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  claim_milestone: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  set_milestones: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  add_campaign_tag: ["get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  claim_reserve: ["get_campaign_reserve", "get_campaign", ...CAMPAIGN_LIST_AND_STATS_VIEWS],
  deposit_revenue: ["get_revenue_pool", "get_revenue_claimed"],
  claim_revenue: ["get_revenue_pool", "get_revenue_claimed"],
  claim_creator_revenue: ["get_revenue_pool", "get_revenue_claimed"],
  set_personal_cap: ["get_personal_cap"],
  remove_personal_cap: ["get_personal_cap"],
  update_platform_fee: ["get_platform_fee"],
};

export function invalidateViewsAfterWrite(operation: string): void {
  for (const method of WRITE_INVALIDATED_VIEWS[operation] ?? []) {
    clearContractCacheByMethod(method);
  }
}


/**
 * Drops all cached contract call results. Exported for tests and for callers
 * that need to bypass the response cache (e.g. after a wallet switch).
 */
export function clearContractCallCache(): void {
  contractCallCache.clear();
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

export const _accountCache = new Map<string, CachedAccount>();

/**
 * Returns true when the in-memory sequence has not moved backwards relative to
 * the sequence recorded at fetch time. Sequence numbers are int64 strings, so
 * they must be compared numerically — a string comparison treats "10" < "9".
 */
export function isSequenceCurrent(currentSeq: string, sequenceOnFetch: string): boolean {
  return BigInt(currentSeq) >= BigInt(sequenceOnFetch);
}

/**
 * Fetch the Stellar account, returning a cached copy if it was fetched within
 * ACCOUNT_CACHE_TTL_MS and the sequence number hasn't diverged.
 * On sequence mismatch the cache entry is discarded and a fresh lookup is made.
 */
export async function getCachedAccount(publicKey: string): Promise<Account> {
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
export async function requireExistingCreatorAccount(publicKey: string): Promise<void> {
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
