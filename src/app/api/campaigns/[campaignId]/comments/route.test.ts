import { NextRequest } from "next/server";
import { GET } from "./route";

jest.mock("@/lib/commentRepository", () => ({
  getCommentRepository: () => ({
    list: jest.fn().mockResolvedValue([]),
  }),
}));

jest.mock("@/lib/commentCensure", () => ({
  filterCensuredComments: jest.fn().mockResolvedValue([]),
}));

jest.mock("@/lib/rateLimit", () => ({
  createRateLimiter: () => ({ check: jest.fn().mockResolvedValue(null) }),
}));

function makeReq(campaignId: string, params: Record<string, string>) {
  const qs = new URLSearchParams(params).toString();
  return new NextRequest(`http://localhost/api/campaigns/${campaignId}/comments?${qs}`);
}

const mockParams = (campaignId: string) => ({ params: Promise.resolve({ campaignId }) });

describe("[Testing] Comment pagination params fall back to defaults (#1985)", () => {
  it("defaults page to 1 when page param is missing", async () => {
    const res = await GET(makeReq("1", {}), mockParams("1"));
    const body = await res.json();
    expect(body.page).toBe(1);
  });

  it("defaults pageSize to 20 when pageSize param is missing", async () => {
    const res = await GET(makeReq("1", {}), mockParams("1"));
    const body = await res.json();
    expect(body.pageSize).toBe(20);
  });

  it("clamps page to 1 when page=0 is supplied", async () => {
    const res = await GET(makeReq("1", { page: "0" }), mockParams("1"));
    const body = await res.json();
    expect(body.page).toBe(1);
  });

  it("clamps page to 1 when page is negative", async () => {
    const res = await GET(makeReq("1", { page: "-5" }), mockParams("1"));
    const body = await res.json();
    expect(body.page).toBe(1);
  });

  it("clamps page to 1 when page is non-numeric", async () => {
    const res = await GET(makeReq("1", { page: "abc" }), mockParams("1"));
    const body = await res.json();
    expect(body.page).toBe(1);
  });

  it("clamps pageSize to 1 when pageSize=0 is supplied", async () => {
    const res = await GET(makeReq("1", { pageSize: "0" }), mockParams("1"));
    const body = await res.json();
    expect(body.pageSize).toBe(1);
  });

  it("clamps pageSize to 100 when pageSize exceeds maximum", async () => {
    const res = await GET(makeReq("1", { pageSize: "9999" }), mockParams("1"));
    const body = await res.json();
    expect(body.pageSize).toBe(100);
  });

  it("clamps pageSize to 1 when pageSize is non-numeric", async () => {
    const res = await GET(makeReq("1", { pageSize: "bad" }), mockParams("1"));
    const body = await res.json();
    expect(body.pageSize).toBe(1);
  });

  it("accepts valid page and pageSize values unchanged", async () => {
    const res = await GET(makeReq("1", { page: "3", pageSize: "10" }), mockParams("1"));
    const body = await res.json();
    expect(body.page).toBe(3);
    expect(body.pageSize).toBe(10);
  });
});
