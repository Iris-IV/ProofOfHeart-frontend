import { Address, nativeToScVal, scValToBigInt, xdr } from "@stellar/stellar-sdk";
import { parseContractError } from "../../../utils/contractErrors";
import { USE_MOCKS } from "../config";
import { decodeScValMap, requiredField } from "../decoders";
import { invokeViewMethod } from "../view";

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
    throw new Error(parseContractError(err));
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
    throw new Error(parseContractError(err));
  }
}
