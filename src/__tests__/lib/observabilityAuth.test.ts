/**
 * @jest-environment node
 */
import { NextRequest } from "next/server";
import { metricsTokenMatches, requireMetricsAuth } from "@/lib/observability/auth";

const SECRET = "s".repeat(40);
const URL_ = "http://localhost/api/observability/metrics";

function requestWith(token?: string): NextRequest {
  return new NextRequest(URL_, { headers: token === undefined ? {} : { "x-metrics-token": token } });
}

describe("requireMetricsAuth (#1814)", () => {
  const original = process.env.METRICS_SECRET_TOKEN;

  beforeEach(() => {
    process.env.METRICS_SECRET_TOKEN = SECRET;
  });

  afterEach(() => {
    if (original === undefined) delete process.env.METRICS_SECRET_TOKEN;
    else process.env.METRICS_SECRET_TOKEN = original;
  });

  it("returns 503 when no secret is configured", () => {
    delete process.env.METRICS_SECRET_TOKEN;
    expect(requireMetricsAuth(requestWith(SECRET))?.status).toBe(503);
  });

  it("returns 401 when the token is missing", () => {
    expect(requireMetricsAuth(requestWith())?.status).toBe(401);
  });

  it("returns 401 for a wrong token, both same-length and different-length", () => {
    expect(requireMetricsAuth(requestWith("x".repeat(40)))?.status).toBe(401);
    expect(requireMetricsAuth(requestWith("short"))?.status).toBe(401);
  });

  it("lets the right token through", () => {
    expect(requireMetricsAuth(requestWith(SECRET))).toBeNull();
  });

  it("compares tokens by hash, so unequal lengths do not throw", () => {
    expect(metricsTokenMatches("a", SECRET)).toBe(false);
    expect(metricsTokenMatches(SECRET, SECRET)).toBe(true);
  });
});
