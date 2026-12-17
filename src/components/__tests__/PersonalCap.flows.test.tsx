import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import PersonalCap from "../PersonalCap";

const mockSetPersonalCap = jest.fn();
const mockRemovePersonalCap = jest.fn();
const mockRefetchCap = jest.fn();

let mockPersonalCap = BigInt(0);
let mockContribution = BigInt(0);

jest.mock("next-intl", () => ({
  useTranslations: () => (key: string, vars?: Record<string, unknown>) =>
    vars?.amount ? `${key}:${String(vars.amount)}` : key,
  useLocale: () => "en",
}));

jest.mock("../lib/contractClient", () => ({
  setPersonalCap: (...args: unknown[]) => mockSetPersonalCap(...args),
  removePersonalCap: (...args: unknown[]) => mockRemovePersonalCap(...args),
}));

jest.mock("../hooks/usePersonalCap", () => ({
  usePersonalCap: () => ({
    personalCap: mockPersonalCap,
    isLoading: false,
    refetch: mockRefetchCap,
  }),
}));

jest.mock("../hooks/useContribution", () => ({
  useContribution: () => ({
    contribution: mockContribution,
    isLoading: false,
  }),
}));

jest.mock("../components/WalletContext", () => ({
  useWallet: () => ({ publicKey: "GABC123456789012345678901234567890123456789012345678901234567890" }),
}));

const showError = jest.fn();
const showSuccess = jest.fn();
const showWarning = jest.fn();
jest.mock("../components/ToastProvider", () => ({
  useToast: () => ({ showError, showSuccess, showWarning }),
}));

jest.mock("../utils/contractErrors", () => ({
  parseContractError: (err: unknown) => String(err),
  getContractErrorCode: () => undefined,
  ContractError: { PersonalCapNotFound: 1 },
}));

describe("PersonalCap", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPersonalCap = BigInt(0);
    mockContribution = BigInt(0);
  });

  it("converts tiny XLM amounts to stroops when setting a cap", async () => {
    const user = userEvent.setup();
    render(<PersonalCap campaignId={7} />);

    await user.type(screen.getByLabelText("amountAriaLabel"), "0.0000001");
    await user.click(screen.getByRole("button", { name: "setCap" }));

    expect(mockSetPersonalCap).toHaveBeenCalledWith(
      7,
      "GABC123456789012345678901234567890123456789012345678901234567890",
      BigInt(1),
    );
  });

  it("calls remove_personal_cap for the remove flow", async () => {
    mockPersonalCap = BigInt(10_000_000);
    const user = userEvent.setup();
    render(<PersonalCap campaignId={9} />);

    await user.click(screen.getByRole("button", { name: "removeCap" }));

    expect(mockRemovePersonalCap).toHaveBeenCalledWith(
      9,
      "GABC123456789012345678901234567890123456789012345678901234567890",
    );
  });

  it("calls remove_personal_cap (not setPersonalCap) when the user has already contributed (#1947)", async () => {
    // Before the fix, handleRemoveCap called setPersonalCap(campaignId, wallet, 0n),
    // which the contract rejects for contributors. This test asserts the correct
    // contract function is called regardless of the current contribution amount.
    mockPersonalCap = BigInt(50_000_000); // 5 XLM cap
    mockContribution = BigInt(20_000_000); // 2 XLM already contributed
    const user = userEvent.setup();
    render(<PersonalCap campaignId={3} />);

    await user.click(screen.getByRole("button", { name: "removeCap" }));

    expect(mockRemovePersonalCap).toHaveBeenCalledWith(
      3,
      "GABC123456789012345678901234567890123456789012345678901234567890",
    );
    expect(mockSetPersonalCap).not.toHaveBeenCalled();
  });

  it("shows success toast after remove and refetches the cap", async () => {
    mockPersonalCap = BigInt(10_000_000);
    mockRemovePersonalCap.mockResolvedValue(undefined);
    const user = userEvent.setup();
    render(<PersonalCap campaignId={5} />);

    await user.click(screen.getByRole("button", { name: "removeCap" }));

    expect(showSuccess).toHaveBeenCalledWith("capRemovedSuccess");
    expect(mockRefetchCap).toHaveBeenCalled();
  });
});
