import { Contract, nativeToScVal } from "@stellar/stellar-sdk";
import { parseContractError } from "../../../utils/contractErrors";
import { getSignerAddress } from "../../walletSigner";
import { clearContractCacheByMethod } from "../cache";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import { MOCK_CAMPAIGNS } from "../mocks";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";
import { invokeViewMethod } from "../view";
import { DEFAULT_CAMPAIGNS_PAGE_SIZE, LIST_MAX_LIMIT } from "./campaigns";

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
    throw new Error(parseContractError(err));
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
    throw new Error(parseContractError(err));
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
    throw new Error(parseContractError(err));
  }
}
