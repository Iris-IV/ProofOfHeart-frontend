import { Campaign, Category, deriveStatus } from "../../types";

// ---------------------------------------------------------------------------
// Mock data
// ---------------------------------------------------------------------------

export function makeMockCampaign(partial: Omit<Campaign, "status">): Campaign {
  return {
    ...partial,
    status: deriveStatus(partial),
  };
}

export const MOCK_TIMESTAMP_SEC = 1700000000;

export const MOCK_CAMPAIGNS: Campaign[] = [
  makeMockCampaign({
    id: 1,
    title: "Clean Water for Rural Communities",
    description: "Providing clean water access to 500 families in rural areas affected by drought.",
    creator: "GABC123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(100_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC + 86400 * 30,
    amount_raised: BigInt(65_000_000_000),
    is_active: true,
    funds_withdrawn: false,
    is_cancelled: false,
    is_verified: true,
    category: Category.Learner,
    has_revenue_sharing: false,
    created_at: MOCK_TIMESTAMP_SEC,
    revenue_share_percentage: 0,
    tags: ["water", "rural", "health"],
    latitude: -1.2921,
    longitude: 36.8219,
    milestones: [
      { targetAmount: BigInt(25_000_000_000), description: "First 100 families connected" },
      { targetAmount: BigInt(50_000_000_000), description: "Next 200 families connected" },
      { targetAmount: BigInt(75_000_000_000), description: "Final 200 families connected" },
    ],
  }),
  makeMockCampaign({
    id: 2,
    title: "Education Technology for Underprivileged Children",
    description: "Equipping schools in low-income areas with tablets and educational software.",
    creator: "GDEF123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(50_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC + 86400 * 60,
    amount_raised: BigInt(12_000_000_000),
    is_active: true,
    funds_withdrawn: false,
    is_cancelled: false,
    is_verified: false,
    created_at: MOCK_TIMESTAMP_SEC,
    category: Category.EducationalStartup,
    has_revenue_sharing: true,
    revenue_share_percentage: 500,
    tags: ["education", "tech", "children"],
    latitude: 28.6139,
    longitude: 77.209,
  }),
  makeMockCampaign({
    id: 3,
    title: "Medical Supplies for Remote Clinics",
    description: "Delivering essential medical supplies to clinics in remote areas.",
    creator: "GHIJ123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(150_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC + 86400 * 15,
    amount_raised: BigInt(89_000_000_000),
    is_active: true,
    created_at: MOCK_TIMESTAMP_SEC,
    funds_withdrawn: false,
    is_cancelled: false,
    is_verified: true,
    category: Category.Educator,
    has_revenue_sharing: false,
    revenue_share_percentage: 0,
    tags: ["medical", "clinic", "rural"],
    latitude: -3.3818,
    longitude: 29.3622,
  }),
  makeMockCampaign({
    id: 4,
    title: "Reforestation of Degraded Lands",
    description: "Planting 100,000 trees across deforested regions.",
    creator: "GKLM123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(80_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC - 86400 * 5,
    amount_raised: BigInt(32_000_000_000),
    is_active: false,
    funds_withdrawn: false,
    is_cancelled: false,
    created_at: MOCK_TIMESTAMP_SEC,
    is_verified: true,
    category: Category.Learner,
    has_revenue_sharing: false,
    revenue_share_percentage: 0,
    latitude: -9.5316,
    longitude: 147.4112,
  }),
  makeMockCampaign({
    id: 5,
    title: "Mental Health Support for Youth",
    description: "Building free counselling centres for teenagers in underserved areas.",
    creator: "GNOP123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(60_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC + 86400 * 45,
    amount_raised: BigInt(9_000_000_000),
    is_active: true,
    created_at: MOCK_TIMESTAMP_SEC,
    funds_withdrawn: false,
    is_cancelled: true,
    is_verified: false,
    category: Category.Publisher,
    has_revenue_sharing: false,
    revenue_share_percentage: 0,
  }),
  makeMockCampaign({
    id: 6,
    title: "Solar Energy for Off-Grid Villages",
    description: "Installing solar panels in 20 villages without electricity.",
    creator: "GQRS123456789012345678901234567890123456789012345678901234567890",
    funding_goal: BigInt(200_000_000_000),
    deadline: MOCK_TIMESTAMP_SEC - 86400 * 2,
    amount_raised: BigInt(200_000_000_000),
    is_active: false,
    created_at: MOCK_TIMESTAMP_SEC,
    funds_withdrawn: true,
    is_cancelled: false,
    is_verified: true,
    category: Category.EducationalStartup,
    has_revenue_sharing: true,
    revenue_share_percentage: 300,
    latitude: 6.5244,
    longitude: 7.5162,
  }),
];

// #593 — a handful of hand-written campaigns isn't enough to exercise
// virtual scrolling / infinite pagination in dev mode. Extend the curated
// set with a deterministic, generated batch so `NEXT_PUBLIC_USE_MOCKS=true`
// has 100+ campaigns to page through, same as production eventually will.
const GENERATED_MOCK_COUNT = 114;
const CATEGORY_CYCLE = Object.values(Category).filter((v): v is Category => typeof v === "number");

for (let i = 0; i < GENERATED_MOCK_COUNT; i++) {
  const id = MOCK_CAMPAIGNS.length + 1;
  MOCK_CAMPAIGNS.push(
    makeMockCampaign({
      id,
      title: `Community Project #${id}`,
      description: `Generated mock campaign #${id} for exercising pagination and virtual scrolling.`,
      creator:
        `GMOCK${String(id).padStart(4, "0")}56789012345678901234567890123456789012345678901234567890`.slice(
          0,
          56,
        ),
      funding_goal: BigInt(10_000_000_000 + id * 1_000_000_000),
      deadline: MOCK_TIMESTAMP_SEC + 86400 * (10 + (id % 60)),
      amount_raised: BigInt((id % 7) * 3_000_000_000),
      is_active: id % 11 !== 0,
      funds_withdrawn: false,
      is_cancelled: id % 17 === 0,
      is_verified: id % 3 !== 0,
      created_at: MOCK_TIMESTAMP_SEC + id,
      category: CATEGORY_CYCLE[id % CATEGORY_CYCLE.length],
      has_revenue_sharing: id % 4 === 0,
      revenue_share_percentage: id % 4 === 0 ? 200 + (id % 5) * 100 : 0,
    }),
  );
}

export const mockPersonalCaps = new Map<string, bigint>();
export const mockContributions = new Map<string, bigint>();

export function contributionKey(campaignId: number, contributor: string): string {
  return `${campaignId}:${contributor.toLowerCase()}`;
}

let mockPaused = false;

/** Mock-mode view of the platform pause flag, kept in sync with the incident wrappers. */
export function getMockPausedState(): boolean {
  return mockPaused;
}

/** Updates the mock-mode pause flag (incident controls). */
export function setMockPaused(paused: boolean): void {
  mockPaused = paused;
}
