import { Address, Contract, nativeToScVal, scValToBigInt, xdr } from "@stellar/stellar-sdk";
import { parseContractError } from "../../../utils/contractErrors";
import { validateStellarAddress } from "../../../utils/validators";
import { clearContractCacheByMethod } from "../cache";
import { CONTRACT_ADDRESS, USE_MOCKS } from "../config";
import { decodeScValMap, requiredField } from "../decoders";
import {
  buildAndSubmitTransaction,
  emitMockLifecycle,
  type TransactionLifecycleOptions,
} from "../transactions";
import { invokeViewMethod } from "../view";

// ---------------------------------------------------------------------------
// Proof of impact (issue #1773)
// ---------------------------------------------------------------------------

export interface ProofOfImpact {
  /** Address that recorded the proof (the platform admin / verifier). */
  verifier: string;
  /** Lowercase hex SHA-256 of the evidence file (64 characters). */
  proofHash: string;
  /** Ledger time (unix seconds) at which the proof was recorded. */
  timestamp: number;
}

const PROOF_HASH_HEX = /^[0-9a-f]{64}$/;
const mockProofs = new Map<number, ProofOfImpact>();

/** Normalises a user-supplied SHA-256 hex string; throws when it is not 32 bytes of hex. */
export function normalizeProofHash(hash: string): string {
  const normalized = hash.trim().toLowerCase().replace(/^0x/, "");
  if (!PROOF_HASH_HEX.test(normalized)) {
    throw new Error("Proof hash must be a 64-character SHA-256 hex string.");
  }
  return normalized;
}

function hexToBytes(hex: string): Buffer {
  return Buffer.from(hex, "hex");
}

function bytesToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Records the SHA-256 of a campaign's impact evidence on-chain.
 * Contract: record_proof_of_impact(campaign_id: u32, verifier: Address, proof_hash: BytesN<32>).
 */
export async function recordProofOfImpact(
  campaignId: number,
  verifier: string,
  proofHash: string,
  options?: TransactionLifecycleOptions,
): Promise<string> {
  validateStellarAddress(verifier);
  const hash = normalizeProofHash(proofHash);

  if (USE_MOCKS) {
    mockProofs.set(campaignId, {
      verifier,
      proofHash: hash,
      timestamp: Math.floor(Date.now() / 1000),
    });
    return emitMockLifecycle("mock_tx_record_proof_of_impact", options);
  }

  const contract = new Contract(CONTRACT_ADDRESS);
  const op = contract.call(
    "record_proof_of_impact",
    nativeToScVal(campaignId, { type: "u32" }),
    new Address(verifier).toScVal(),
    nativeToScVal(hexToBytes(hash)),
  );
  try {
    const txResult = await buildAndSubmitTransaction(verifier, op, {
      ...options,
      operation: "record_proof_of_impact",
    });
    clearContractCacheByMethod("get_proof_of_impact");
    return txResult.txHash;
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}

/** Reads the recorded proof of impact for a campaign, or null when none exists. */
export async function getProofOfImpact(
  campaignId: number,
  fresh = false,
): Promise<ProofOfImpact | null> {
  if (USE_MOCKS) return mockProofs.get(campaignId) ?? null;

  try {
    const result = await invokeViewMethod(
      "get_proof_of_impact",
      [nativeToScVal(campaignId, { type: "u32" })],
      { fresh },
    );
    if (!result || result.switch().name === "scvVoid") return null;
    const fields = decodeScValMap(result, "ProofOfImpact");
    const field = (name: string): xdr.ScVal => requiredField(fields, name, "ProofOfImpact");
    return {
      verifier: Address.fromScVal(field("verifier")).toString(),
      proofHash: bytesToHex(field("proof_hash").bytes()),
      timestamp: Number(scValToBigInt(field("timestamp"))),
    };
  } catch (err) {
    throw new Error(parseContractError(err));
  }
}
