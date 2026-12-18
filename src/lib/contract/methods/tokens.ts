import { Address, Contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { Category } from "../../../types";
import { parseContractError } from "../../../utils/contractErrors";
import {
  validateDuration,
  validateFundingGoal,
  validateStellarAddress,
} from "../../../utils/validators";
import { getSignerAddress } from "../../walletSigner";
import { clearContractCacheByMethod } from "../cache";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import { decodeScValMap, isScValVoid, requiredField } from "../decoders";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";
import { invokeViewMethod } from "../view";
import { type CreateCampaignResult, encodeCreateCampaignParams } from "./campaignCreation";

export async function getPlatformToken(fresh = false): Promise<string> {
  if (USE_MOCKS) return "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  try {
    const result = await invokeViewMethod("get_token", [], { fresh });
    if (!result || isScValVoid(result)) throw new Error("The contract returned no platform token.");
    return Address.fromScVal(result).toString();
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function getTokenUpdateDelaySecs(fresh = false): Promise<number> {
  if (USE_MOCKS) return 7 * 24 * 60 * 60;
  try {
    const result = await invokeViewMethod("get_token_update_delay_secs", [], { fresh });
    if (!result) throw new Error("The contract returned no token update delay.");
    const delay = Number(result.u64());
    if (!Number.isSafeInteger(delay)) throw new Error("The token update delay is out of range.");
    return delay;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function isTokenAllowed(token: string, fresh = false): Promise<boolean> {
  validateStellarAddress(token);
  if (USE_MOCKS) return true;
  try {
    const result = await invokeViewMethod("is_token_allowed", [new Address(token).toScVal()], {
      fresh,
    });
    return result?.b() ?? false;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export interface EmergencyWithdrawal {
  recipient: string;
  proposedAt: number;
  executeAfter: number;
}

function scValTimestamp(value: xdr.ScVal, field: string): number {
  const timestamp = Number(value.u64());
  if (!Number.isSafeInteger(timestamp))
    throw new Error(`Invalid ${field} in emergency withdrawal.`);
  return timestamp;
}

export async function getEmergencyWithdrawal(
  campaignId: number,
  fresh = false,
): Promise<EmergencyWithdrawal | null> {
  if (!Number.isInteger(campaignId) || campaignId < 0) throw new Error("Invalid campaign ID.");
  if (USE_MOCKS) return null;
  try {
    const result = await invokeViewMethod(
      "get_emergency_withdrawal",
      [nativeToScVal(campaignId, { type: "u32" })],
      { fresh },
    );
    if (isScValVoid(result ?? undefined)) return null;
    const fields = decodeScValMap(result, "EmergencyWithdrawal");
    return {
      recipient: Address.fromScVal(
        requiredField(fields, "recipient", "EmergencyWithdrawal"),
      ).toString(),
      proposedAt: scValTimestamp(
        requiredField(fields, "proposed_at", "EmergencyWithdrawal"),
        "proposed_at",
      ),
      executeAfter: scValTimestamp(
        requiredField(fields, "execute_after", "EmergencyWithdrawal"),
        "execute_after",
      ),
    };
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

async function submitAdminOperation(
  method: string,
  args: xdr.ScVal[],
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (USE_MOCKS) return emitMockLifecycle(`mock_tx_${method}`, options);
  const admin = await getSignerAddress();
  const op = new Contract(CONTRACT_ADDRESS).call(method, ...args);
  try {
    const result = await buildAndSubmitTransaction(admin, op, { ...options, operation: method });
    return result.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function setTokenAllowed(
  token: string,
  allowed: boolean,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(token);
  const txHash = await submitAdminOperation(
    "set_token_allowed",
    [new Address(token).toScVal(), nativeToScVal(allowed, { type: "bool" })],
    options,
  );
  clearContractCacheByMethod("is_token_allowed");
  return txHash;
}

export async function proposeTokenUpdate(
  newToken: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(newToken);
  return submitAdminOperation(
    "propose_token_update",
    [new Address(await getSignerAddress()).toScVal(), new Address(newToken).toScVal()],
    options,
  );
}

export async function acceptTokenUpdate(options?: TransactionLifecycleOptions): Promise<string> {
  const txHash = await submitAdminOperation(
    "accept_token_update",
    [new Address(await getSignerAddress()).toScVal()],
    options,
  );
  clearContractCacheByMethod("get_token");
  return txHash;
}

export async function cancelTokenUpdate(options?: TransactionLifecycleOptions): Promise<string> {
  return submitAdminOperation(
    "cancel_token_update",
    [new Address(await getSignerAddress()).toScVal()],
    options,
  );
}

export async function emergencyWithdraw(
  campaignId: number,
  recipient: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(recipient);
  if (!Number.isInteger(campaignId) || campaignId < 0) throw new Error("Invalid campaign ID.");
  const txHash = await submitAdminOperation(
    "emergency_withdraw",
    [
      new Address(await getSignerAddress()).toScVal(),
      nativeToScVal(campaignId, { type: "u32" }),
      new Address(recipient).toScVal(),
    ],
    options,
  );
  clearContractCacheByMethod("get_emergency_withdrawal");
  return txHash;
}

async function submitEmergencyWithdrawalAction(
  method: "execute_emergency_withdrawal" | "cancel_emergency_withdrawal",
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  if (!Number.isInteger(campaignId) || campaignId < 0) throw new Error("Invalid campaign ID.");
  const txHash = await submitAdminOperation(
    method,
    [new Address(await getSignerAddress()).toScVal(), nativeToScVal(campaignId, { type: "u32" })],
    options,
  );
  clearContractCacheByMethod("get_emergency_withdrawal");
  return txHash;
}

export function executeEmergencyWithdrawal(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  return submitEmergencyWithdrawalAction("execute_emergency_withdrawal", campaignId, options);
}

export function cancelEmergencyWithdrawal(
  campaignId: number,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  return submitEmergencyWithdrawalAction("cancel_emergency_withdrawal", campaignId, options);
}

export async function createCampaignWithToken(
  creator: string,
  token: string,
  title: string,
  description: string,
  fundingGoal: bigint,
  durationDays: number,
  category: Category,
  hasRevenueSharing: boolean,
  revenueSharePercentage: number,
  maxContributionPerUser: bigint = 0n,
  options?: TransactionLifecycleOptions,
): Promise<CreateCampaignResult> {
  validateStellarAddress(creator);
  validateStellarAddress(token);
  validateFundingGoal(fundingGoal);
  validateDuration(durationDays);
  if (USE_MOCKS)
    return {
      txHash: emitMockLifecycle("mock_tx_create_campaign_with_token", options),
      campaignId: null,
    };
  const params = encodeCreateCampaignParams({
    creator,
    title,
    description,
    fundingGoal,
    durationDays,
    category,
    hasRevenueSharing,
    revenueSharePercentage,
    maxContributionPerUser,
  });
  const op = new Contract(CONTRACT_ADDRESS).call(
    "create_campaign_with_token",
    params,
    new Address(token).toScVal(),
  );
  try {
    const txResult = await buildAndSubmitTransaction(creator, op, {
      ...options,
      operation: "create_campaign_with_token",
    });
    clearContractCacheByMethod("get_campaign_count");
    return { txHash: txResult.txHash, campaignId: txResult.returnValue?.u32() ?? null };
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

export async function getCampaignToken(campaignId: number): Promise<string> {
  if (USE_MOCKS) return "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  try {
    const result = await invokeViewMethod("get_campaign_token", [
      nativeToScVal(campaignId, { type: "u32" }),
    ]);
    if (!result) return "";
    return Address.fromScVal(result).toString();
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}
