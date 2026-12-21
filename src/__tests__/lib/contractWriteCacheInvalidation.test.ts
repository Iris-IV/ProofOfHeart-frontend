jest.mock("@stellar/stellar-sdk", () => ({
  Account: jest.fn(),
}));

jest.mock("@/lib/contract/rpc", () => ({
  withRpcServer: jest.fn(),
}));

import {
  clearContractCache,
  getCacheKey,
  getCachedValue,
  invalidateViewsAfterWrite,
  setCachedValue,
} from "@/lib/contract/cache";

const campaignViews = [
  "list_campaigns",
  "get_campaigns_by_category",
  "get_creator_campaigns",
  "get_platform_stats",
];

describe("contract write cache invalidation", () => {
  beforeEach(() => {
    clearContractCache();
  });

  it.each(["deposit_revenue", "claim_revenue", "claim_creator_revenue"])(
    "%s invalidates revenue pool and claimed views",
    (operation) => {
      const poolKey = getCacheKey("get_revenue_pool", []);
      const claimedKey = getCacheKey("get_revenue_claimed", []);
      setCachedValue(poolKey, 100n);
      setCachedValue(claimedKey, 25n);

      invalidateViewsAfterWrite(operation);

      expect(getCachedValue(poolKey)).toBeUndefined();
      expect(getCachedValue(claimedKey)).toBeUndefined();
    },
  );

  it.each([
    "create_campaign",
    "contribute",
    "batch_contribute",
    "withdraw_funds",
    "cancel_campaign",
    "admin_cancel_campaign",
    "claim_refund",
    "vote_on_campaign",
    "verify_campaign",
    "verify_campaign_with_votes",
    "verify_campaigns",
    "resume_campaign",
    "extend_campaign_deadline",
    "verify_milestone",
    "claim_milestone",
    "set_milestones",
    "add_campaign_tag",
  ])("%s invalidates campaign list and platform statistic views", (operation) => {
    const keys = campaignViews.map((method) => getCacheKey(method, []));
    keys.forEach((key) => setCachedValue(key, "stale"));

    invalidateViewsAfterWrite(operation);

    keys.forEach((key) => expect(getCachedValue(key)).toBeUndefined());
  });
});
