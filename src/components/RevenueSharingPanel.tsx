"use client";

import { FormEvent, useEffect, useMemo, useState } from "react";
import { useLocale } from "next-intl";
import { claimCreatorRevenue, claimRevenue, depositRevenue } from "../lib/contractClient";
import {
  creatorClaimableAmount,
  creatorRevenueEntitlement,
  readCreatorClaimed,
  writeCreatorClaimed,
} from "../lib/revenueShare";
import { Campaign, Category, basisPointsToPercentage } from "../types";
import { xlmToStroops } from "@/lib/stellarAmount";
import { formatAmount } from "@/lib/formatters";
import { useToast } from "./ToastProvider";
import { useWallet } from "./WalletContext";
import { useRevenueSharing } from "../hooks/useRevenueSharing";
import { isSameAddress } from "../lib/stellar";
import { parseContractError } from "../utils/contractErrors";
import { type TransactionLifecyclePhase } from "../lib/contractClient";
import Tooltip from "./Tooltip";

interface RevenueSharingPanelProps {
  campaign: Campaign;
  variant?: "detail" | "dashboard";
  showCreatorControls?: boolean;
  showContributorControls?: boolean;
  onActionSuccess?: () => void;
}

function formatXlmAmount(value: bigint, locale: string): string {
  return formatAmount(value, locale, { maximumFractionDigits: 4 });
}

export default function RevenueSharingPanel({
  campaign,
  variant = "detail",
  showCreatorControls = true,
  showContributorControls = true,
  onActionSuccess,
}: RevenueSharingPanelProps) {
  const locale = useLocale();
  const formatXlm = (value: bigint) => formatXlmAmount(value, locale);
  const { publicKey, connectWallet, isWalletConnected } = useWallet();
  const { showError, showSuccess, showWarning } = useToast();
  const [depositAmount, setDepositAmount] = useState("");
  const [isPending, setIsPending] = useState(false);
  const [txPhase, setTxPhase] = useState<TransactionLifecyclePhase | null>(null);
  const isRevenueSharingEligible =
    campaign.category === Category.EducationalStartup && campaign.has_revenue_sharing;

  const { revenuePool, contribution, claimed, contributorShare, claimable, isLoading, refetch } =
    useRevenueSharing(campaign.id, publicKey, campaign.effective_amount_raised ?? campaign.amount_raised, isRevenueSharingEligible);

  const isCreator = isSameAddress(publicKey, campaign.creator);
  const canShowCreatorControls = showCreatorControls && isCreator;

  // Creator's retained share: pool × (10,000 − contributor share bps) / 10,000, minus prior claims.
  const creatorEntitlement = creatorRevenueEntitlement(
    revenuePool,
    campaign.revenue_share_percentage,
  );
  const [creatorClaimed, setCreatorClaimed] = useState(BigInt(0));
  useEffect(() => {
    setCreatorClaimed(readCreatorClaimed(campaign.id, isCreator ? publicKey : null));
  }, [campaign.id, isCreator, publicKey]);
  const creatorClaimable = creatorClaimableAmount(creatorEntitlement, creatorClaimed);
  const canShowContributorControls = showContributorControls && !!publicKey;
  const hasContribution = contribution > BigInt(0);

  const breakdown = useMemo(() => {
    const effectiveRaised = campaign.effective_amount_raised ?? campaign.amount_raised;
    if (effectiveRaised <= BigInt(0)) {
      return "No contributor share is available until the campaign has raised funds.";
    }

    return `${formatXlm(contribution)} XLM contribution × ${formatXlm(revenuePool)} XLM pool ÷ ${formatXlm(effectiveRaised)} XLM raised = ${formatXlm(contributorShare)} XLM`;
  }, [campaign.effective_amount_raised, campaign.amount_raised, contribution, contributorShare, locale, revenuePool]);

  const contributorSharePercentage = useMemo(() => {
    const effectiveRaised = campaign.effective_amount_raised ?? campaign.amount_raised;
    if (effectiveRaised <= BigInt(0)) {
      return "0";
    }
    const percentage = (Number(contribution) / Number(effectiveRaised)) * 100;
    return percentage.toFixed(2);
  }, [campaign.effective_amount_raised, campaign.amount_raised, contribution]);

  if (!isRevenueSharingEligible) {
    return null;
  }

  const handleDeposit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    const parsedAmount = parseFloat(depositAmount);
    if (!Number.isFinite(parsedAmount) || parsedAmount <= 0) {
      showWarning("Enter a revenue amount greater than 0 XLM.");
      return;
    }

    setIsPending(true);
    setTxPhase(null);
    try {
      await depositRevenue(campaign.id, xlmToStroops(depositAmount), {
        onStatus: ({ phase }) => setTxPhase(phase),
      });
      setDepositAmount("");
      refetch();
      onActionSuccess?.();
      showSuccess("Revenue deposited successfully.");
    } catch (err) {
      showError(parseContractError(err));
    } finally {
      setIsPending(false);
      setTxPhase(null);
    }
  };

  const handleClaim = async () => {
    if (!publicKey) {
      showWarning("Connect your wallet to claim revenue.");
      return;
    }

    setIsPending(true);
    setTxPhase(null);
    try {
      await claimRevenue(campaign.id, publicKey, {
        onStatus: ({ phase }) => setTxPhase(phase),
      });
      refetch();
      onActionSuccess?.();
      showSuccess("Revenue claimed successfully.");
    } catch (err) {
      showError(parseContractError(err));
    } finally {
      setIsPending(false);
      setTxPhase(null);
    }
  };

  const handleCreatorClaim = async () => {
    if (!publicKey) {
      showWarning("Connect your wallet to claim revenue.");
      return;
    }

    setIsPending(true);
    setTxPhase(null);
    try {
      await claimCreatorRevenue(campaign.id, publicKey, {
        onStatus: ({ phase }) => setTxPhase(phase),
      });
      writeCreatorClaimed(campaign.id, publicKey, creatorEntitlement);
      setCreatorClaimed(creatorEntitlement);
      refetch();
      onActionSuccess?.();
      showSuccess("Creator revenue claimed successfully.");
    } catch (err) {
      const message = parseContractError(err);
      if (message.includes("NoFundsToWithdraw")) {
        // Everything was already paid out (e.g. from another browser): resync the display.
        writeCreatorClaimed(campaign.id, publicKey, creatorEntitlement);
        setCreatorClaimed(creatorEntitlement);
        showWarning("There is no creator revenue left to claim.");
      } else {
        showError(message);
      }
    } finally {
      setIsPending(false);
      setTxPhase(null);
    }
  };

  const containerClassName =
    variant === "dashboard"
      ? "rounded-2xl border border-emerald-200/70 bg-emerald-50/70 p-5 dark:border-emerald-900 dark:bg-emerald-950/30"
      : "bg-white dark:bg-zinc-800 rounded-xl shadow-sm border border-emerald-200 dark:border-emerald-900 p-6";

  return (
    <section className={containerClassName}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-zinc-900 dark:text-zinc-50">Revenue Sharing</h2>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            {basisPointsToPercentage(campaign.revenue_share_percentage)} revenue sharing
          </p>
        </div>
        <div className="rounded-full bg-white/90 px-3 py-1 text-xs font-semibold uppercase tracking-[0.2em] text-emerald-700 ring-1 ring-emerald-200 dark:bg-zinc-900/80 dark:text-emerald-300 dark:ring-emerald-800">
          Eligible campaign
        </div>
      </div>

      <div className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-2xl bg-white/80 p-4 ring-1 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-700">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Total Pool
            </p>
            <Tooltip
              label="About the total pool"
              content="The total amount of revenue that has been deposited into this campaign's revenue pool available for all contributors to claim."
            />
          </div>
          <p className="mt-2 text-xl font-semibold text-zinc-900 dark:text-zinc-50">
            {formatXlm(revenuePool)} XLM
          </p>
        </div>
        <div className="rounded-2xl bg-white/80 p-4 ring-1 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-700">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Your Share
            </p>
            <Tooltip
              label="About your share"
              content={`Your proportional share of the revenue pool based on your ${contributorSharePercentage}% contribution to the campaign. Calculated as: (your contribution ÷ total raised) × total pool.`}
            />
          </div>
          <p className="mt-2 text-xl font-semibold text-zinc-900 dark:text-zinc-50">
            {formatXlm(contributorShare)} XLM
          </p>
        </div>
        <div className="rounded-2xl bg-white/80 p-4 ring-1 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-700">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Already Claimed
            </p>
            <Tooltip
              label="About the amount already claimed"
              content="The total amount of revenue you have already claimed from your share. This is deducted from your total share to calculate the claimable amount."
            />
          </div>
          <p className="mt-2 text-xl font-semibold text-zinc-900 dark:text-zinc-50">
            {formatXlm(claimed)} XLM
          </p>
        </div>
        <div className="rounded-2xl bg-white/80 p-4 ring-1 ring-zinc-200 dark:bg-zinc-900/60 dark:ring-zinc-700">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
              Claimable Now
            </p>
            <Tooltip
              label="About the claimable amount"
              content="The amount of revenue you can claim right now. This is your share minus what you've already claimed."
            />
          </div>
          <p className="mt-2 text-xl font-semibold text-emerald-700 dark:text-emerald-300">
            {formatXlm(claimable)} XLM
          </p>
        </div>
      </div>

      <div className="mt-4 rounded-2xl border border-zinc-200/80 bg-white/85 p-4 dark:border-zinc-700 dark:bg-zinc-900/60">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
            Pro-rata calculation
          </p>
          <Tooltip
            label="About the pro-rata calculation"
            content="Your revenue share is calculated proportionally based on your contribution to the campaign. The formula is: (your contribution ÷ total raised) × available pool = your claimable share."
          />
        </div>
        <p className="mt-2 text-sm text-zinc-600 dark:text-zinc-400">{breakdown}</p>
      </div>

      {isLoading && (
        <p className="mt-4 text-sm text-zinc-500 dark:text-zinc-400">
          Refreshing revenue sharing data...
        </p>
      )}

      {!isWalletConnected && showContributorControls && (
        <div className="mt-4 rounded-2xl border border-dashed border-zinc-300 p-4 text-sm text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
          <p>Connect your wallet to view your exact contribution share and claim revenue.</p>
          <button
            onClick={() => {
              void connectWallet();
            }}
            className="mt-3 inline-flex items-center justify-center rounded-full bg-zinc-900 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-zinc-700 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          >
            Connect Wallet
          </button>
        </div>
      )}

      {canShowContributorControls && (
        <div className="mt-4 flex flex-col gap-3 rounded-2xl border border-zinc-200/80 bg-white/85 p-4 dark:border-zinc-700 dark:bg-zinc-900/60">
          <div className="flex items-center justify-between gap-4">
            <div>
              <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
                Contributor claim
              </p>
              <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                {hasContribution
                  ? `You contributed ${formatXlm(contribution)} XLM to this campaign.`
                  : "You have not contributed to this campaign yet, so your claimable share is currently 0 XLM."}
              </p>
            </div>
            <button
              onClick={() => {
                void handleClaim();
              }}
              disabled={isPending || claimable <= BigInt(0) || !hasContribution}
              className="inline-flex items-center justify-center rounded-full bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-zinc-400"
            >
              {isPending
                ? txPhase === "signing"
                  ? "Signing..."
                  : txPhase === "confirming"
                    ? "Confirming..."
                    : "Processing..."
                : "Claim Revenue"}
            </button>
          </div>
        </div>
      )}

      {canShowCreatorControls && (
        <div className="mt-4 rounded-2xl border border-zinc-200/80 bg-white/85 p-4 dark:border-zinc-700 dark:bg-zinc-900/60">
          <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">Deposit Revenue</p>
          <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
            Add revenue back into the pool so contributors can claim their proportional share.
          </p>
          <form
            onSubmit={(e) => {
              void handleDeposit(e);
            }}
            className="mt-4 flex flex-col gap-3 sm:flex-row"
          >
            <label className="flex-1">
              <span className="sr-only">Deposit amount in XLM</span>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                step="0.0000001"
                value={depositAmount}
                onChange={(event) => setDepositAmount(event.target.value)}
                placeholder="Amount in XLM"
                className="w-full rounded-full border border-zinc-300 bg-white px-4 py-3 text-sm text-zinc-900 outline-none transition focus:border-emerald-500 focus:ring-2 focus:ring-emerald-200 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50 dark:focus:border-emerald-500 dark:focus:ring-emerald-900"
              />
            </label>
            <button
              type="submit"
              disabled={isPending}
              className="inline-flex items-center justify-center gap-2 rounded-full bg-zinc-900 px-5 py-3 text-sm font-medium text-white transition-colors hover:bg-zinc-700 disabled:cursor-not-allowed disabled:bg-zinc-400 dark:bg-emerald-600 dark:hover:bg-emerald-700"
            >
              {isPending && (
                <span className="inline-block motion-safe:animate-spin rounded-full h-3.5 w-3.5 border-2 border-white border-t-transparent" />
              )}
              {isPending
                ? txPhase === "signing"
                  ? "Signing..."
                  : txPhase === "confirming"
                    ? "Confirming..."
                    : "Processing..."
                : "Deposit Revenue"}
            </button>
          </form>
          <div className="mt-5 border-t border-zinc-200/80 pt-4 dark:border-zinc-700">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="text-sm font-semibold text-zinc-900 dark:text-zinc-50">
                  Creator revenue
                </p>
                <p className="mt-1 text-sm text-zinc-600 dark:text-zinc-400">
                  Your retained share is{" "}
                  {basisPointsToPercentage(10_000 - campaign.revenue_share_percentage)} of the pool
                  ({formatXlm(creatorEntitlement)} XLM). Claimable now:{" "}
                  <span
                    data-testid="creator-claimable"
                    className="font-semibold text-emerald-700 dark:text-emerald-300"
                  >
                    {formatXlm(creatorClaimable)} XLM
                  </span>
                  .
                </p>
              </div>
              <button
                type="button"
                onClick={() => void handleCreatorClaim()}
                disabled={isPending || creatorClaimable <= BigInt(0)}
                className="inline-flex shrink-0 items-center justify-center rounded-full bg-emerald-600 px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-emerald-700 disabled:cursor-not-allowed disabled:bg-zinc-400"
              >
                {isPending
                  ? txPhase === "signing"
                    ? "Signing..."
                    : txPhase === "confirming"
                      ? "Confirming..."
                      : "Processing..."
                  : "Claim Creator Revenue"}
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
