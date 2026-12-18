import { Account, BASE_FEE, Contract, rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { normalizeContractError } from "../../utils/contractErrors";
import { createGeneratedClient } from "../generated/client";
import {
  classifyRpcFailure,
  classifySimulationFailure,
  recordObservabilityFailure,
} from "../observability";
import { getCachedValue, getCacheKey, setCachedValue } from "./cache";
import { CONTRACT_ADDRESS, NETWORK_PASSPHRASE } from "./config";
import { withRpcServer } from "./rpc";

const VIEW_SOURCE_ACCOUNT = new Account(
  "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
  "0",
);

export async function invokeViewMethod(
  method: string,
  args: xdr.ScVal[] = [],
  options: { fresh?: boolean } = {},
): Promise<xdr.ScVal | null> {
  // Bounds use the existing 30-second cache; safety-critical pre-sign checks
  // bypass it so a just-paused contract is not represented as writable.
  const cacheKey = getCacheKey(method, args);
  if (!options.fresh) {
    const cached = getCachedValue<xdr.ScVal | null>(cacheKey);
    // undefined = miss; a cached null retval is a valid hit.
    if (cached !== undefined) return cached;
  }

  const contract = new Contract(CONTRACT_ADDRESS);

  const txBuilder = new TransactionBuilder(VIEW_SOURCE_ACCOUNT, {
    fee: BASE_FEE,
    networkPassphrase: NETWORK_PASSPHRASE,
  });
  txBuilder.addOperation(contract.call(method, ...args));
  txBuilder.setTimeout(30);

  const tx = txBuilder.build();
  let simulated;
  try {
    simulated = await withRpcServer((server) => server.simulateTransaction(tx));
  } catch (error) {
    recordObservabilityFailure(classifyRpcFailure(error, `simulateTransaction:${method}`), {
      operation: method,
    });
    throw error;
  }

  if (rpc.Api.isSimulationError(simulated)) {
    const simulationError = normalizeContractError(simulated, `View call ${method} failed.`);
    recordObservabilityFailure(classifySimulationFailure(simulationError, method), {
      operation: method,
    });
    throw simulationError;
  }

  const successSim = simulated;
  const result = successSim.result?.retval ?? null;

  // Cache the result
  setCachedValue(cacheKey, result);

  return result;
}

// #1790 — every view call goes through the generated client, which owns the
// method name, ScVal argument encoding and struct decoding for the contract's
// read surface (src/lib/generated/, regenerate with `npm run bindings:generate`).
// The transport stays here, so caching, RPC failover and observability are
// unchanged.
export const generated = createGeneratedClient(invokeViewMethod);
