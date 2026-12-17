import { Address, xdr } from "@stellar/stellar-sdk";
import { Campaign, deriveStatus, Milestone } from "../../types";
import { decodeCampaignStatusFlags } from "../campaignStatusFlags";
import { decodeSpecCampaign, type SpecCampaign } from "../generated/client";

// ---------------------------------------------------------------------------
// XDR ↔ TypeScript decoders
// ---------------------------------------------------------------------------

export function decodeCampaign(val: xdr.ScVal): Campaign {
  return campaignFromSpec(decodeSpecCampaign(val));
}

/**
 * Maps a decoded on-chain campaign (generated client, issue #1790) to the
 * app-facing `Campaign`: strips the `===POH_EXT===` suffix (cover image, UI
 * milestones, tags) from the description and derives the lifecycle status
 * from the contract's `status` bitfield.
 */
export function campaignFromSpec(spec: SpecCampaign): Campaign {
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
export function isScValVoid(val: xdr.ScVal | undefined): boolean {
  return !val || val.switch().name === "scvVoid";
}

function decodeOptionalAddress(val: xdr.ScVal | undefined): string | null {
  return isScValVoid(val) ? null : Address.fromScVal(val as xdr.ScVal).toString();
}

function decodeOptionalU32(val: xdr.ScVal | undefined): number | null {
  return isScValVoid(val) ? null : (val as xdr.ScVal).u32();
}

export function decodeScValMap(result: xdr.ScVal | null, label: string): Record<string, xdr.ScVal> {
  const map = result?.map();
  if (!map) throw new Error(`Expected ScVal map for ${label}.`);
  const fields: Record<string, xdr.ScVal> = {};
  for (const entry of map) fields[entry.key().sym().toString()] = entry.val();
  return fields;
}

export function requiredField(fields: Record<string, xdr.ScVal>, name: string, label: string): xdr.ScVal {
  const value = fields[name];
  if (!value) throw new Error(`${label} is missing ${name}.`);
  return value;
}
