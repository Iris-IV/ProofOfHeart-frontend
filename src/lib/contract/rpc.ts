import { rpc } from "@stellar/stellar-sdk";
import {
  RPC_LATENCY_THRESHOLD_MS,
  RPC_PRIMARY_RETRY_AFTER_MS,
  SOROBAN_RPC_FALLBACK_URL,
  SOROBAN_RPC_URL,
} from "./config";

// ---------------------------------------------------------------------------
// Soroban RPC server (lazily initialised)
// ---------------------------------------------------------------------------

let _server: rpc.Server | null = null;
let _serverUrl: string | null = null;
let primaryDegradedUntil = 0;

/** The RPC endpoint calls currently go to (the fallback while the primary is degraded). */
export function getActiveRpcUrl(): string {
  return SOROBAN_RPC_FALLBACK_URL && Date.now() < primaryDegradedUntil
    ? SOROBAN_RPC_FALLBACK_URL
    : SOROBAN_RPC_URL;
}

function getServer(): rpc.Server {
  const url = getActiveRpcUrl();
  if (!_server || _serverUrl !== url) {
    // A locally-configured http endpoint (stellar container start local,
    // devnets) must be allowed explicitly — the SDK rejects plain http
    // otherwise. Only a URL the operator configured as http gets this;
    // https endpoints keep the SDK's default posture (#1789).
    _server = new rpc.Server(url, { allowHttp: url.startsWith("http://") });
    _serverUrl = url;
  }
  return _server;
}

function markPrimaryDegraded(reason: string): void {
  primaryDegradedUntil = Date.now() + RPC_PRIMARY_RETRY_AFTER_MS;
  console.warn(
    `[contractClient] Primary Soroban RPC ${reason}; using fallback ${SOROBAN_RPC_FALLBACK_URL} for ${RPC_PRIMARY_RETRY_AFTER_MS / 1000}s.`,
  );
}

class RpcLatencyExceededError extends Error {
  constructor() {
    super(`Soroban RPC did not respond within ${RPC_LATENCY_THRESHOLD_MS}ms`);
    this.name = "RpcLatencyExceededError";
  }
}

/** Rejects with RpcLatencyExceededError if `call` takes longer than the threshold. */
function withLatencyBudget<T>(call: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const budget = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new RpcLatencyExceededError()), RPC_LATENCY_THRESHOLD_MS);
  });
  // The slow call keeps running; swallow its eventual outcome.
  call.catch(() => undefined);
  return Promise.race([call, budget]).finally(() => clearTimeout(timer));
}

/**
 * Discards the cached RPC client so the next call builds a fresh one.
 * Exported for tests and for callers that want to force a reconnect.
 */
export function resetRpcServer(): void {
  _server = null;
  _serverUrl = null;
  primaryDegradedUntil = 0;
}

/** Node and undici error codes that mean the transport failed rather than the node answering. */
const CONNECTION_ERROR_CODES = new Set([
  "econnrefused",
  "econnreset",
  "econnaborted",
  "epipe",
  "etimedout",
  "enotfound",
  "eai_again",
  "und_err_socket",
  "und_err_connect_timeout",
  "und_err_headers_timeout",
  "und_err_body_timeout",
]);

/** Messages fetch uses for network failures. They only count on a TypeError, never on contract text. */
const FETCH_TYPE_ERROR_MESSAGES = ["fetch failed", "failed to fetch", "networkerror", "load failed"];

/**
 * True when the failure is a transport problem: a socket error code, a fetch TypeError, or an
 * AbortError/TimeoutError. Matching is by code and type, never by message text, so a contract error
 * that happens to contain "timeout" is not retried as a connection error. Walks the `cause` chain
 * because undici reports `TypeError: fetch failed` with the real syscall error nested underneath.
 */
export function isConnectionError(error: unknown): boolean {
  let current: unknown = error;
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (typeof current === "object") {
      const code = String((current as { code?: unknown }).code ?? "").toLowerCase();
      if (code && CONNECTION_ERROR_CODES.has(code)) return true;
      const name = (current as { name?: unknown }).name;
      if (name === "AbortError" || name === "TimeoutError") return true;
      if (current instanceof TypeError) {
        const message = current.message.toLowerCase();
        if (FETCH_TYPE_ERROR_MESSAGES.some((pattern) => message.includes(pattern))) return true;
      }
    }
    current = current instanceof Error ? current.cause : null;
  }
  return false;
}

/**
 * Runs an RPC call against the cached client. A transport-level failure leaves
 * the cached client unusable for every later call, so it is dropped before the
 * error propagates and the next call reconnects. Errors the node returned
 * (contract errors, bad requests) keep the client in place.
 *
 * When NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_URL is set, a primary call that is
 * slower than RPC_LATENCY_THRESHOLD_MS or fails at the transport level is
 * retried on the fallback right away, and the fallback stays active for
 * RPC_PRIMARY_RETRY_AFTER_MS before the primary is tried again.
 */
const RPC_RETRY_DELAYS_MS = [500, 1_000, 2_000];

export async function withRpcServer<T>(fn: (server: rpc.Server) => Promise<T>): Promise<T> {
  let lastError: unknown;

  for (let attempt = 0; attempt <= RPC_RETRY_DELAYS_MS.length; attempt += 1) {
    const onPrimary = Boolean(SOROBAN_RPC_FALLBACK_URL) && getActiveRpcUrl() === SOROBAN_RPC_URL;
    const server = getServer();
    try {
      return await (onPrimary ? withLatencyBudget(Promise.resolve(fn(server))) : fn(server));
    } catch (error) {
      lastError = error;
      if (onPrimary && error instanceof RpcLatencyExceededError) {
        markPrimaryDegraded(`exceeded ${RPC_LATENCY_THRESHOLD_MS}ms`);
        continue;
      }
      if (!isConnectionError(error)) {
        throw error;
      }
      if (onPrimary) {
        markPrimaryDegraded("is unreachable");
        continue;
      }

      _server = null;
      _serverUrl = null;
      const retryDelay = RPC_RETRY_DELAYS_MS[attempt];
      if (retryDelay === undefined) {
        throw error;
      }
      await sleep(retryDelay);
    }
  }

  throw lastError;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
