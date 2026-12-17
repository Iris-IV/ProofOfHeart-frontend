/**
 * Tests for /api/reports and /api/reports/[reportId] authorization (#1988).
 *
 * GET /api/reports and PATCH /api/reports/[reportId] are admin-only endpoints.
 * This suite verifies that:
 *   - Unauthenticated requests (no headers) → 401
 *   - Valid signature but non-admin address → 403
 *   - Valid signature from the configured admin → allowed through (200/404/etc.)
 */

import { NextRequest } from "next/server";
import { Keypair } from "@stellar/stellar-sdk";
import { signedRequestMessage } from "@/lib/adminAuth";

// ── Mocks ─────────────────────────────────────────────────────────────────────

jest.mock("@/lib/reportRepository", () => ({
  getReportRepository: jest.fn(),
}));

jest.mock("@/lib/rateLimit", () => ({
  createRateLimiter: jest.fn(() => ({ check: jest.fn().mockResolvedValue(true) })),
  rateLimitKeyFromRequest: jest.fn(() => "127.0.0.1"),
}));

// Keep contractClient from making real RPC calls.
jest.mock("@/lib/contractClient", () => ({
  getAdmin: jest.fn().mockResolvedValue(null),
}));

import { getReportRepository } from "@/lib/reportRepository";
import { GET, POST } from "@/app/api/reports/route";
import { PATCH } from "@/app/api/reports/[reportId]/route";

// ── Helpers ───────────────────────────────────────────────────────────────────

const ADMIN_KP = Keypair.random();
const NON_ADMIN_KP = Keypair.random();

function signedHeaders(
  keypair: Keypair,
  method: string,
  path: string,
): Record<string, string> {
  const timestamp = String(Date.now());
  const nonce = `nonce-${Math.random().toString(36).slice(2)}`;
  const message = signedRequestMessage(method, path, timestamp, nonce);
  const signature = keypair
    .sign(Buffer.from(message, "utf8"))
    .toString("base64");
  return {
    "x-actor-address": keypair.publicKey(),
    "x-actor-timestamp": timestamp,
    "x-actor-nonce": nonce,
    "x-actor-signature": signature,
  };
}

function makeRequest(
  url: string,
  method: string,
  extraHeaders: Record<string, string> = {},
  body?: unknown,
): NextRequest {
  const init: RequestInit = {
    method,
    headers: { "content-type": "application/json", ...extraHeaders },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  };
  return new NextRequest(new URL(url), init);
}

// ── Setup ─────────────────────────────────────────────────────────────────────

const BASE_URL = "http://localhost/api/reports";

beforeEach(() => {
  jest.clearAllMocks();
  // Point the admin env-var to our test keypair's address.
  process.env.PLATFORM_ADMIN_ADDRESS = ADMIN_KP.publicKey();

  const mockRepo = {
    list: jest.fn().mockResolvedValue([]),
    find: jest.fn().mockResolvedValue(null),
    add: jest.fn(),
    hasReporter: jest.fn().mockResolvedValue(false),
    markReviewed: jest.fn().mockResolvedValue(null),
  };
  (getReportRepository as jest.Mock).mockReturnValue(mockRepo);
});

afterEach(() => {
  delete process.env.PLATFORM_ADMIN_ADDRESS;
});

// ── GET /api/reports ───────────────────────────────────────────────────────────

describe("GET /api/reports", () => {
  it("returns 401 when request carries no auth headers", async () => {
    const req = makeRequest(BASE_URL, "GET");
    const res = await GET(req);
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error).toMatch(/signed admin request required/i);
  });

  it("returns 403 when signer is not the platform admin", async () => {
    const headers = signedHeaders(NON_ADMIN_KP, "GET", "/api/reports");
    const req = makeRequest(BASE_URL, "GET", headers);
    const res = await GET(req);
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toMatch(/admin only/i);
  });

  it("returns 200 and the report list when admin is authenticated", async () => {
    const mockReports = [{ id: "r1", status: "pending" }];
    const mockRepo = { list: jest.fn().mockResolvedValue(mockReports) };
    (getReportRepository as jest.Mock).mockReturnValue(mockRepo);

    const headers = signedHeaders(ADMIN_KP, "GET", "/api/reports");
    const req = makeRequest(BASE_URL, "GET", headers);
    const res = await GET(req);
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(mockReports);
  });

  it("filters by status when ?status=pending is supplied (admin)", async () => {
    const mockRepo = { list: jest.fn().mockResolvedValue([]) };
    (getReportRepository as jest.Mock).mockReturnValue(mockRepo);

    const url = `${BASE_URL}?status=pending`;
    const headers = signedHeaders(ADMIN_KP, "GET", "/api/reports");
    const req = makeRequest(url, "GET", headers);
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(mockRepo.list).toHaveBeenCalledWith("pending");
  });
});

// ── POST /api/reports (public — no admin required) ────────────────────────────

describe("POST /api/reports", () => {
  it("does NOT require admin auth (returns 400 on bad body, not 401)", async () => {
    const req = makeRequest(BASE_URL, "POST", {}, { invalid: true });
    const res = await POST(req);
    // A missing admin header on a public endpoint must not produce 401.
    expect(res.status).not.toBe(401);
    expect(res.status).not.toBe(403);
  });
});

// ── PATCH /api/reports/[reportId] ─────────────────────────────────────────────

describe("PATCH /api/reports/[reportId]", () => {
  const REPORT_ID = "report-42-1";
  const patchUrl = `${BASE_URL}/${REPORT_ID}`;
  const params = Promise.resolve({ reportId: REPORT_ID });

  it("returns 401 when request carries no auth headers", async () => {
    const req = makeRequest(patchUrl, "PATCH", {}, { status: "reviewed" });
    const res = await PATCH(req, { params });
    expect(res.status).toBe(401);
    const json = await res.json();
    expect(json.error).toMatch(/signed admin request required/i);
  });

  it("returns 403 when signer is not the platform admin", async () => {
    const path = `/api/reports/${REPORT_ID}`;
    const headers = signedHeaders(NON_ADMIN_KP, "PATCH", path);
    const req = makeRequest(patchUrl, "PATCH", headers, { status: "reviewed" });
    const res = await PATCH(req, { params });
    expect(res.status).toBe(403);
    const json = await res.json();
    expect(json.error).toMatch(/admin only/i);
  });

  it("returns 404 when admin is authenticated but report does not exist", async () => {
    const path = `/api/reports/${REPORT_ID}`;
    const headers = signedHeaders(ADMIN_KP, "PATCH", path);
    const req = makeRequest(patchUrl, "PATCH", headers, { status: "reviewed" });
    const res = await PATCH(req, { params });
    expect(res.status).toBe(404);
  });

  it("returns 200 and the updated report when admin patches an existing report", async () => {
    const updated = { id: REPORT_ID, status: "reviewed" };
    const mockRepo = { markReviewed: jest.fn().mockResolvedValue(updated) };
    (getReportRepository as jest.Mock).mockReturnValue(mockRepo);

    const path = `/api/reports/${REPORT_ID}`;
    const headers = signedHeaders(ADMIN_KP, "PATCH", path);
    const req = makeRequest(patchUrl, "PATCH", headers, { status: "reviewed" });
    const res = await PATCH(req, { params });
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json).toEqual(updated);
  });

  it("returns 400 when status is not 'reviewed'", async () => {
    const path = `/api/reports/${REPORT_ID}`;
    const headers = signedHeaders(ADMIN_KP, "PATCH", path);
    const req = makeRequest(patchUrl, "PATCH", headers, { status: "deleted" });
    const res = await PATCH(req, { params });
    expect(res.status).toBe(400);
  });
});
