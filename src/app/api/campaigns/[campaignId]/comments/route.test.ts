/**
 * @jest-environment node
 *
 * Tests that every handler under /api/campaigns/[campaignId]/** rejects
 * invalid campaignId values with 400 (#2031).
 *
 * Invalid inputs covered:
 *   - "12abc"  — parseInt returns 12 (leading digits), which is positive and
 *                would have passed the old isNaN-only guard on the GET/POST
 *                comments handlers... except parseInt("12abc") actually
 *                returns 12.  The more critical case is:
 *   - "-1"     — parseInt returns -1, which is NOT NaN so the old isNaN-only
 *                guard let it through; the fix adds `|| campaignId < 1`.
 */

// ── shared mocks ──────────────────────────────────────────────────────────────

jest.mock("@/lib/commentRepository", () => ({
  getCommentRepository: jest.fn(() => ({
    list: jest.fn().mockResolvedValue([]),
    find: jest.fn().mockResolvedValue(null),
    create: jest.fn(),
    update: jest.fn(),
  })),
}));

jest.mock("@/lib/rateLimit", () => ({
  createRateLimiter: jest.fn(() => ({
    check: jest.fn().mockResolvedValue(true),
  })),
  rateLimitKeyFromRequest: jest.fn(() => "127.0.0.1"),
}));

jest.mock("@/lib/commentCensure", () => ({
  filterCensuredComments: jest.fn().mockResolvedValue([]),
}));

jest.mock("@/lib/commentHash", () => ({
  hashComment: jest.fn().mockResolvedValue("hash123"),
}));

jest.mock("@/lib/schemas", () => ({
  CreateCommentBodySchema: {
    safeParse: jest.fn().mockReturnValue({ success: false, error: { issues: [] } }),
  },
}));

jest.mock("@/lib/contractClient", () => ({
  getCampaign: jest.fn().mockResolvedValue(null),
}));

jest.mock("@/lib/adminAuth", () => ({
  requireCreatorOrAdmin: jest.fn().mockResolvedValue({ ok: false, response: new Response("", { status: 401 }) }),
}));

// ── route imports (after mocks) ───────────────────────────────────────────────

import { GET, POST } from "@/app/api/campaigns/[campaignId]/comments/route";
import { POST as PIN } from "@/app/api/campaigns/[campaignId]/comments/[commentId]/pin/route";
import { POST as REPORT } from "@/app/api/campaigns/[campaignId]/comments/[commentId]/report/route";
import { POST as RESTORE } from "@/app/api/campaigns/[campaignId]/comments/[commentId]/restore/route";
import { NextRequest } from "next/server";

// ── helpers ───────────────────────────────────────────────────────────────────

function makeReq(url = "http://localhost/api/campaigns/x/comments"): NextRequest {
  return new NextRequest(url, { method: "GET" });
}

function makePostReq(url = "http://localhost/api/campaigns/x/comments"): NextRequest {
  return new NextRequest(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
}

async function params(campaignId: string, commentId = "cmt1") {
  return Promise.resolve({ campaignId, commentId });
}

// ── invalid campaignId values ─────────────────────────────────────────────────

const INVALID_IDS = [
  ["non-numeric string", "12abc"],
  ["negative integer", "-1"],
  ["zero", "0"],
  ["empty string", ""],
  ["pure letters", "abc"],
] as const;

describe("GET /api/campaigns/[campaignId]/comments — campaignId validation", () => {
  it.each(INVALID_IDS)("%s (%s) → 400", async (_label, id) => {
    const res = await GET(makeReq(), { params: params(id) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ message: expect.stringContaining("Invalid campaign ID") });
  });
});

describe("POST /api/campaigns/[campaignId]/comments — campaignId validation", () => {
  it.each(INVALID_IDS)("%s (%s) → 400", async (_label, id) => {
    const res = await POST(makePostReq(), { params: params(id) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ message: expect.stringContaining("Invalid campaign ID") });
  });
});

describe("POST /api/campaigns/[campaignId]/comments/[commentId]/pin — campaignId validation", () => {
  it.each(INVALID_IDS)("%s (%s) → 400", async (_label, id) => {
    const res = await PIN(makePostReq(), { params: params(id) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ message: expect.stringContaining("Invalid campaign ID") });
  });
});

describe("POST /api/campaigns/[campaignId]/comments/[commentId]/report — campaignId validation", () => {
  it.each(INVALID_IDS)("%s (%s) → 400", async (_label, id) => {
    const res = await REPORT(makePostReq(), { params: params(id) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ message: expect.stringContaining("Invalid campaign ID") });
  });
});

describe("POST /api/campaigns/[campaignId]/comments/[commentId]/restore — campaignId validation", () => {
  it.each(INVALID_IDS)("%s (%s) → 400", async (_label, id) => {
    const res = await RESTORE(makePostReq(), { params: params(id) });
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body).toMatchObject({ message: expect.stringContaining("Invalid campaign ID") });
  });
});
