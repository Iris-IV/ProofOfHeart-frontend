import { createHash, timingSafeEqual } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";

/**
 * Constant-time comparison of a presented token with the secret. Both sides are hashed first, so
 * the buffers always have equal length and the comparison leaks neither the secret nor its length.
 */
export function metricsTokenMatches(token: string, secret: string): boolean {
  const presented = createHash("sha256").update(token, "utf8").digest();
  const expected = createHash("sha256").update(secret, "utf8").digest();
  return timingSafeEqual(presented, expected);
}

/**
 * Check x-metrics-token against METRICS_SECRET_TOKEN.
 * If the env var is not set, the endpoint is effectively disabled.
 */
export function requireMetricsAuth(req: NextRequest): NextResponse | null {
  const secret = process.env.METRICS_SECRET_TOKEN;
  if (!secret) {
    return NextResponse.json({ message: "Observability is not configured" }, { status: 503 });
  }
  const token = req.headers.get("x-metrics-token");
  if (!token || !metricsTokenMatches(token, secret)) {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  return null;
}
