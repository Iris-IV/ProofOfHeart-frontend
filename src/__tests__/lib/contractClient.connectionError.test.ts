import { isConnectionError } from "@/lib/contractClient";

function withName(error: Error, name: string): Error {
  error.name = name;
  return error;
}

describe("isConnectionError (#1836)", () => {
  it("treats a fetch TypeError with a socket code in its cause as a connection error", () => {
    const socket = Object.assign(new Error("connect refused"), { code: "ECONNREFUSED" });
    expect(isConnectionError(new TypeError("fetch failed", { cause: socket }))).toBe(true);
  });

  it("treats browser fetch TypeErrors as connection errors", () => {
    expect(isConnectionError(new TypeError("Failed to fetch"))).toBe(true);
  });

  it("treats an AbortError or TimeoutError as a connection error", () => {
    expect(isConnectionError(withName(new Error("The operation was aborted"), "AbortError"))).toBe(true);
    expect(isConnectionError(withName(new Error("signal timed out"), "TimeoutError"))).toBe(true);
  });

  it("never treats contract or simulation errors that mention timeouts as connection errors", () => {
    expect(isConnectionError(new Error("simulation failed: ledger timeout exceeded"))).toBe(false);
    expect(isConnectionError(new Error("contract aborted the call"))).toBe(false);
    expect(isConnectionError(new Error("request timed out in contract host"))).toBe(false);
  });

  it("ignores connection words that appear only in a plain message, without a code or type", () => {
    expect(isConnectionError(new Error("ECONNRESET reported by the message text only"))).toBe(false);
  });
});
