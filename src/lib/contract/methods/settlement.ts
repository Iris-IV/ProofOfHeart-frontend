import { nativeToScVal } from "@stellar/stellar-sdk";
import { parseContractError } from "../../../utils/contractErrors";
import { USE_MOCKS } from "../config";
import { MOCK_CAMPAIGNS } from "../mocks";
import { invokeViewMethod } from "../view";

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
    throw new Error(parseContractError(err));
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
