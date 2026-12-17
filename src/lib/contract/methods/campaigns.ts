import { Address, nativeToScVal, scValToBigInt, xdr } from "@stellar/stellar-sdk";
import { Campaign, Category } from "../../../types";
import {
  ContractError,
  getContractErrorCode,
  parseContractError,
} from "../../../utils/contractErrors";
import { type SpecPlatformStats } from "../../generated/client";
import { USE_MOCKS } from "../config";
import { campaignFromSpec, decodeCampaign, decodeScValMap, requiredField } from "../decoders";
import { contributionKey, MOCK_CAMPAIGNS, mockContributions, mockPersonalCaps } from "../mocks";
import { generated, invokeViewMethod } from "../view";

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

    const nextCursor = hasMore
      ? filtered
        ? nextIndex
        : nextIndex + 1
      : null;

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
    throw new Error(parseContractError(err));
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
    throw new Error(parseContractError(err));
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
    throw new Error(parseContractError(err));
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
    throw new Error(parseContractError(err));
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
    throw new Error(parseContractError(err));
  }
}

export async function getCampaignCount(): Promise<number> {
  if (USE_MOCKS) return MOCK_CAMPAIGNS.length;
  try {
    return await generated.getCampaignCount();
  } catch (err) {
    throw new Error(parseContractError(err));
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
    throw new Error(parseContractError(err));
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
    throw new Error(parseContractError(err));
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
    throw new Error(parseContractError(err));
  }
}

export async function getRevenuePool(campaignId: number): Promise<bigint> {
  if (USE_MOCKS) return BigInt(0);
  try {
    return await generated.getRevenuePool(campaignId);
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function getRevenueClaimed(campaignId: number, contributor: string): Promise<bigint> {
  if (USE_MOCKS) return BigInt(0);
  try {
    return await generated.getRevenueClaimed(campaignId, contributor);
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}
