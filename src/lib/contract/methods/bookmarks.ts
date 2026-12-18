import { Address, Contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  ContractError,
  ContractErrorException,
  parseContractError,
} from "../../../utils/contractErrors";
import { validateStellarAddress } from "../../../utils/validators";
import { clearContractCacheByMethod } from "../cache";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";
import { generated } from "../view";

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
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/** Campaign ids the wallet has saved (the contract already drops cancelled campaigns). */
export async function getSavedCampaigns(user: string): Promise<number[]> {
  if (USE_MOCKS) return [...(mockBookmarks.get(user) ?? [])];
  try {
    return await generated.getSavedCampaigns(user);
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function getSavedCampaignsCount(user: string): Promise<number> {
  if (USE_MOCKS) return (mockBookmarks.get(user) ?? []).length;
  try {
    return await generated.getSavedCampaignsCount(user);
  } catch (err) {
    throw new Error(parseContractError(err));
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
      throw new Error(
        parseContractError(new ContractErrorException(ContractError.CampaignAlreadyBookmarked)),
      );
    if (saved.length >= MAX_BOOKMARKS_PER_WALLET)
      throw new Error(
        parseContractError(new ContractErrorException(ContractError.BookmarkLimitReached)),
      );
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
        throw new Error(
          parseContractError(new ContractErrorException(ContractError.CampaignAlreadyBookmarked)),
        );
      if (merged.length >= MAX_BOOKMARKS_PER_WALLET)
        throw new Error(
          parseContractError(new ContractErrorException(ContractError.BookmarkLimitReached)),
        );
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
