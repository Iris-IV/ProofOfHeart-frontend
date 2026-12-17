import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Category, type Campaign } from "@/types";
import DonationModal from "../DonationModal";

const mockGetCampaign = jest.fn();
const mockGetDonationLimits = jest.fn();
const mockGetPlatformStatus = jest.fn();
const mockEstimateContributeNetworkFee = jest.fn();

let mockLimits = { perUserMax: BigInt(50_000_000), personalCap: BigInt(0), userContribution: BigInt(0) };

jest.mock("next-intl", () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => "en",
}));

jest.mock("../lib/contractClient", () => ({
  contribute: jest.fn(),
  estimateContributeNetworkFee: (...args: unknown[]) => mockEstimateContributeNetworkFee(...args),
  getCampaign: (...args: unknown[]) => mockGetCampaign(...args),
  getDonationLimits: (...args: unknown[]) => mockGetDonationLimits(...args),
  getPlatformStatus: (...args: unknown[]) => mockGetPlatformStatus(...args),
}));

jest.mock("../hooks/useDonationLimits", () => ({
  useDonationLimits: () => ({
    limits: mockLimits,
    isLoading: false,
    error: null,
    refetch: jest.fn(),
  }),
}));

jest.mock("../hooks/usePlatformStatus", () => ({
  usePlatformStatus: () => ({ isPaused: false, isWriteDisabled: false }),
}));

jest.mock("../components/ToastProvider", () => ({
  useToast: () => ({ showError: jest.fn() }),
}));

jest.mock("../components/WalletContext", () => ({
  useWallet: () => ({ publicKey: "GABC123456789012345678901234567890123456789012345678901234567890" }),
}));

jest.mock("../hooks/usePlatformFee", () => ({
  usePlatformFee: () => ({ platformFeeBps: 0 }),
}));

jest.mock("../lib/analytics", () => ({
  trackClickContribute: jest.fn(),
  trackEnterAmount: jest.fn(),
  trackReviewContribution: jest.fn(),
  trackSignTransaction: jest.fn(),
  trackContributionConfirmed: jest.fn(),
  trackContributionError: jest.fn(),
}));

function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    id: 1,
    creator: "GCREATOR1234567890123456789012345678901234567890123456789012345",
    title: "Test Campaign",
    description: "A test campaign.",
    created_at: 1_000_000,
    status: "active",
    funding_goal: BigInt(1_000_000_000),
    deadline: 2_000_000_000,
    amount_raised: BigInt(10_000_000),
    is_active: true,
    funds_withdrawn: false,
    is_cancelled: false,
    is_verified: false,
    category: Category.Learner,
    has_revenue_sharing: false,
    revenue_share_percentage: 0,
    max_contribution_per_user: BigInt(50_000_000),
    ...overrides,
  };
}

describe("DonationModal caps", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockGetCampaign.mockResolvedValue(makeCampaign());
    mockGetDonationLimits.mockResolvedValue(mockLimits);
    mockGetPlatformStatus.mockResolvedValue({ isPaused: false, isWriteDisabled: false });
    mockEstimateContributeNetworkFee.mockResolvedValue(BigInt(100));
  });

  it("blocks amounts over the per-user campaign cap", async () => {
    mockLimits = { perUserMax: BigInt(50_000_000), personalCap: BigInt(0), userContribution: BigInt(45_000_000) };
    const user = userEvent.setup();
    render(<DonationModal campaign={makeCampaign()} onClose={jest.fn()} onSuccess={jest.fn()} />);

    await user.type(screen.getByLabelText("amountLabel"), "1");

    expect(screen.getByText("amountExceedsAllowance")).toBeInTheDocument();
  });

  it("blocks amounts over the personal cap", async () => {
    mockLimits = { perUserMax: BigInt(100_000_000), personalCap: BigInt(20_000_000), userContribution: BigInt(15_000_000) };
    const user = userEvent.setup();
    render(<DonationModal campaign={makeCampaign({ max_contribution_per_user: BigInt(0) })} onClose={jest.fn()} onSuccess={jest.fn()} />);

    await user.type(screen.getByLabelText("amountLabel"), "1");

    expect(screen.getByText("amountExceedsAllowance")).toBeInTheDocument();
  });
});
