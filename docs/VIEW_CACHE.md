# View Cache and Invalidation Rules

`src/lib/contractClient.ts` caches every view (read-only) contract call in memory
for **30 seconds** (`DEFAULT_CACHE_TTL_MS = 30_000`).  This avoids redundant RPC
round-trips on pages that re-render frequently, but it means a write transaction
must call `clearContractCacheByMethod(method)` for every view that could return
stale data after that write completes.

Forgetting an invalidation is the most common cause of UI state appearing correct
in the wallet (the transaction succeeded) while the page still shows the old value.

---

## How the cache works

| Concept | Detail |
|---------|--------|
| Cache key | `method_name + JSON(args)` — per unique argument set |
| TTL | 30 seconds (hard-coded; not configurable at runtime) |
| Scope | In-memory only; cleared on page reload or `clearContractCallCache()` |
| Miss path | On a cache miss the RPC call runs and the result is stored |
| Null results | A `null` return value **is** cached (a valid result, not a miss) |
| `fresh = true` | Several views accept a `fresh` flag that bypasses the read cache for that one call without invalidating it for other callers |

---

## View → Write invalidation map

The table below lists every view method and the write functions that must
invalidate it.  Any write that is **not** listed here does not currently
invalidate that view; if it should, add a `clearContractCacheByMethod` call.

| View method | Invalidated by |
|-------------|----------------|
| `get_campaign` | `contribute`, `batchContribute`, `withdrawFunds`, `createCampaign`, `claimMilestone`, `resumeCampaign` |
| `get_campaign_count` | `createCampaign`, `createCampaignWithToken` |
| `get_contribution` | `contribute`, `batchContribute` |
| `get_lifetime_contribution` | `contribute` |
| `get_revenue_pool` | `depositRevenue`, `claimRevenue`, `claimCreatorRevenue` |
| `get_revenue_claimed` | `claimRevenue`, `claimCreatorRevenue` |
| `get_milestones` | `setMilestones`, `verifyMilestone`, `claimMilestone` |
| `is_milestone_claimed` | `claimMilestone` |
| `get_admin` | `acceptAdminTransfer` |
| `get_pending_admin` | `initiateAdminTransfer`, `acceptAdminTransfer`, `cancelAdminTransfer` |
| `get_delegate` | `delegateVotes`, `undelegateVotes` |
| `get_personal_cap` | `setPersonalCap`, `removePersonalCap` |
| `get_saved_campaigns` | `claimCreatorRevenue` |
| `get_saved_campaigns_count` | `claimCreatorRevenue` |
| `get_campaign_tags` | `addCampaignTag` |
| `get_campaigns_by_tag` | `addCampaignTag` |
| `is_token_allowed` | `setTokenAllowed` |
| `get_token` | `acceptTokenUpdate` |
| `get_emergency_withdrawal` | `emergencyWithdraw` |
| `get_proof_of_impact` | `recordProofOfImpact` |
| `is_paused` | `getTotalContributorsCount` _(see note below)_ |

> **Note – `getTotalContributorsCount`:** this read-heavy helper currently clears
> `is_paused` as a side-effect, which appears to be unintentional (issue #2001).
> Do not rely on it; invalidate `is_paused` explicitly in any write that toggles
> the pause state.

### Views with no write invalidation (intentionally stable)

The following views are invalidated only by a full page reload or
`clearContractCallCache()`.  They change rarely (or never) and hitting the 30-second
TTL is acceptable:

- `get_version`
- `get_admin` _(also invalidated by `acceptAdminTransfer`, see above)_
- `get_funding_goal_bounds`
- `get_max_contribution_per_tx`
- `get_donation_limits`
- `get_platform_fee`
- `get_platform_token`
- `get_token_update_delay_secs`
- `get_emergency_pause_signers`
- `get_cancellation_penalty_bps`
- `get_min_votes_quorum`
- `get_approval_threshold_bps`

---

## Adding a new write function

When you add a write function:

1. Identify every view whose result changes after the write.
2. Call `clearContractCacheByMethod("view_method_name")` for each one **after** the
   transaction is confirmed (inside the `try` block, after `buildAndSubmitTransaction`
   resolves).
3. Update the table above.

```ts
// Example
export async function myNewWrite(campaignId: number, ...): Promise<string> {
  // ...
  const txResult = await buildAndSubmitTransaction(caller, op, options);
  clearContractCacheByMethod("get_campaign");   // campaign fields changed
  clearContractCacheByMethod("get_contribution"); // contribution balance changed
  return txResult.txHash;
}
```

---

## Utility functions

| Function | Effect |
|----------|--------|
| `clearContractCacheByMethod(method)` | Removes all cache entries for that method (all argument sets) |
| `clearContractCache()` | Removes **all** view-call cache entries |
| `clearContractCallCache()` | Alias for `clearContractCache()`; exported for tests |
| `resetRpcServer()` | Drops the cached RPC client so the next call reconnects |
