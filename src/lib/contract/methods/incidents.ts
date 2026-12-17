import { Address, Contract, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { parseContractError } from "../../../utils/contractErrors";
import { validateStellarAddress } from "../../../utils/validators";
import { clearContractCacheByMethod } from "../cache";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import { setMockPaused } from "../mocks";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";
import { invokeViewMethod } from "../view";

// ---------------------------------------------------------------------------
// Incident controls: pause / unpause / emergency pause / resume (issue #1778)
// ---------------------------------------------------------------------------


async function submitIncidentOperation(
  operation: "pause" | "unpause" | "emergency_pause" | "resume_campaign",
  caller: string,
  args: xdr.ScVal[],
  options?: TransactionLifecycleOptions,
): Promise<string> {
  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(operation, ...args);
  try {
    const txResult = await buildAndSubmitTransaction(caller, op, { ...options, operation });
    clearContractCacheByMethod("is_paused");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/** Admin: pause(). Takes no arguments; the stored admin authorises. */
export function pausePlatform(
  admin: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(admin);
  if (USE_MOCKS) {
    setMockPaused(true);
    return emitMockLifecycle("mock_tx_pause", options);
  }
  return submitIncidentOperation("pause", admin, [], options);
}

/** Admin: unpause(). Lifts a manual or automatic pause. */
export function unpausePlatform(
  admin: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(admin);
  if (USE_MOCKS) {
    setMockPaused(false);
    return emitMockLifecycle("mock_tx_unpause", options);
  }
  return submitIncidentOperation("unpause", admin, [], options);
}

/** Registered signer: emergency_pause(caller: Address). */
export function emergencyPausePlatform(
  caller: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(caller);
  if (USE_MOCKS) {
    setMockPaused(true);
    return emitMockLifecycle("mock_tx_emergency_pause", options);
  }
  return submitIncidentOperation(
    "emergency_pause",
    caller,
    [new Address(caller).toScVal()],
    options,
  );
}

/** Creator/admin: resume_campaign(campaign_id: u32, caller: Address). */
export async function resumeCampaign(
  campaignId: number,
  caller: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(caller);
  if (USE_MOCKS) return emitMockLifecycle("mock_tx_resume_campaign", options);
  const hash = await submitIncidentOperation(
    "resume_campaign",
    caller,
    [nativeToScVal(campaignId, { type: "u32" }), new Address(caller).toScVal()],
    options,
  );
  clearContractCacheByMethod("get_campaign");
  return hash;
}

/** Reads get_emergency_pause_signers(): addresses allowed to call emergency_pause. */
export async function getEmergencyPauseSigners(fresh = false): Promise<string[]> {
  if (USE_MOCKS) return [];

  try {
    const result = await invokeViewMethod("get_emergency_pause_signers", [], { fresh });
    const items = result?.vec();
    if (!items) return [];
    return items.map((item) => Address.fromScVal(item).toString());
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}
