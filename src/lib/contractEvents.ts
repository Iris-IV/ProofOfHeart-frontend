/**
 * Contract event topics used by frontend cache invalidation.
 * Keep these names aligned with the event table in docs/CONTRACT_INTEGRATION.md.
 */
export const CONTRACT_EVENTS = {
  CONTRIBUTION_MADE: "contribution_made",
  WITHDRAWAL: "withdrawal",
  WITHDRAWAL_FEE_PAID: "withdrawal_fee_paid",
  CAMPAIGN_CANCELLED: "campaign_cancelled",
  REFUND_CLAIMED: "refund_claimed",
  CAMPAIGN_VOTE_CAST: "campaign_vote_cast",
  REVENUE_DEPOSITED: "revenue_deposited",
  CAMPAIGN_VERIFIED: "campaign_verified",
} as const;
