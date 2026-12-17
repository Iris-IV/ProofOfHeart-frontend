/**
 * Public entry point for the ProofOfHeart contract client.
 *
 * The implementation lives in `./contract/` (issue #1945):
 * - `config.ts`       environment configuration
 * - `rpc.ts`          Soroban RPC server, failover and retry plumbing
 * - `cache.ts`        contract call response cache and account cache
 * - `view.ts`         read-only (simulated) contract calls
 * - `transactions.ts` transaction building, signing and submission
 * - `decoders.ts`     XDR ↔ TypeScript decoders
 * - `mocks.ts`        mock data used when NEXT_PUBLIC_USE_MOCKS=true
 * - `methods/*.ts`    contract methods grouped by domain
 *
 * Import from this module rather than the files above so the public API stays stable.
 */

import { decodeCampaign } from "./contract/decoders";
import { isSequenceCurrent } from "./contract/cache";

export {
  RPC_LATENCY_THRESHOLD_MS,
  RPC_PRIMARY_RETRY_AFTER_MS,
} from "./contract/config";

export {
  getActiveRpcUrl,
  resetRpcServer,
  isConnectionError,
} from "./contract/rpc";

export {
  clearContractCache,
  clearContractCacheByMethod,
  clearContractCallCache,
} from "./contract/cache";

export {
  buildAndSubmitTransaction,
  emitMockLifecycle,
} from "./contract/transactions";

export type {
  TransactionLifecyclePhase,
  TransactionLifecycleUpdate,
  TransactionLifecycleOptions,
} from "./contract/transactions";

export {
  getMockPausedState,
} from "./contract/mocks";

export {
  DEFAULT_CAMPAIGNS_PAGE_SIZE,
  LIST_MAX_LIMIT,
  initialCampaignsCursor,
  listCampaigns,
  getPlatformStats,
  getPlatformReport,
  getCreatorStats,
  getContributorPortfolio,
  getCampaignCount,
  getCampaign,
  getAllCampaigns,
  getContribution,
  getPersonalCap,
  getRevenuePool,
  getRevenueClaimed,
} from "./contract/methods/campaigns";

export type {
  CampaignsPage,
  ListCampaignsParams,
  ContractPlatformStats,
  ContractPlatformReport,
  ContributorPortfolioPosition,
  ContributorPortfolio,
  ContractCreatorStats,
} from "./contract/methods/campaigns";

export {
  BPS_DENOMINATOR,
  getMilestones,
  isMilestoneClaimed,
  expectedMilestonePayout,
  verifyMilestone,
  claimMilestone,
  extendCampaignDeadline,
  setMilestones,
  milestoneFormEntriesToInputs,
} from "./contract/methods/milestones";

export type {
  MilestoneInput,
} from "./contract/methods/milestones";

export {
  getAdmin,
  getPendingAdmin,
  EXPECTED_CONTRACT_VERSION,
  getVersion,
  getFundingGoalBounds,
  getPlatformStatus,
  getMaxContributionPerTx,
  getLifetimeContribution,
  getDonationLimits,
  getPlatformFee,
} from "./contract/methods/platform";

export type {
  FundingGoalBounds,
  PlatformStatus,
} from "./contract/methods/platform";

export {
  init,
  batchContribute,
  createCampaign,
} from "./contract/methods/campaignCreation";

export type {
  CreateCampaignResult,
  BatchContribution,
} from "./contract/methods/campaignCreation";

export {
  getPlatformToken,
  getTokenUpdateDelaySecs,
  isTokenAllowed,
  getEmergencyWithdrawal,
  setTokenAllowed,
  proposeTokenUpdate,
  acceptTokenUpdate,
  cancelTokenUpdate,
  emergencyWithdraw,
  executeEmergencyWithdrawal,
  cancelEmergencyWithdrawal,
  createCampaignWithToken,
  getCampaignToken,
} from "./contract/methods/tokens";

export type {
  EmergencyWithdrawal,
} from "./contract/methods/tokens";

export {
  estimateContributeNetworkFee,
  contribute,
  withdrawFunds,
  cancelCampaign,
  claimRefund,
  depositRevenue,
  claimRevenue,
  claimCreatorRevenue,
} from "./contract/methods/contributions";

export {
  MAX_BOOKMARKS_PER_WALLET,
  getSavedCampaigns,
  getSavedCampaignsCount,
  saveCampaign,
  batchSaveCampaigns,
  removeSavedCampaign,
  clearSavedCampaigns,
} from "./contract/methods/bookmarks";

export {
  verifyCampaign,
  updatePlatformFee,
  updateAdmin,
  initiateAdminTransfer,
  acceptAdminTransfer,
  cancelAdminTransfer,
  verifyCampaigns,
  batchVerifyMilestones,
} from "./contract/methods/admin";

export {
  getApproveVotes,
  getRejectVotes,
  hasVoted,
  getDelegate,
  delegateVotes,
  undelegateVotes,
  castDelegatedVote,
  getMinVotesQuorum,
  getApprovalThresholdBps,
  isCommentCensured,
  setPersonalCap,
  removePersonalCap,
  voteOnCampaign,
  verifyCampaignWithVotes,
} from "./contract/methods/voting";

export {
  getCampaignReserve,
  claimReserve,
} from "./contract/methods/vesting";

export type {
  CampaignReserve,
} from "./contract/methods/vesting";

export {
  addCampaignTag,
  getCampaignTags,
  getCampaignsByTag,
} from "./contract/methods/tags";

export {
  checkSettlementStatus,
  getCancellationPenaltyBps,
} from "./contract/methods/settlement";

export type {
  SettlementStatus,
} from "./contract/methods/settlement";

export {
  adminCancelCampaign,
  censureComment,
  uncensureComment,
  getCensuredCommentCount,
} from "./contract/methods/moderation";

export {
  normalizeProofHash,
  recordProofOfImpact,
  getProofOfImpact,
} from "./contract/methods/proofOfImpact";

export type {
  ProofOfImpact,
} from "./contract/methods/proofOfImpact";

export {
  getCampaignStats,
  getTotalContributorsCount,
} from "./contract/methods/campaignStats";

export type {
  ContractCampaignStats,
} from "./contract/methods/campaignStats";

export {
  pausePlatform,
  unpausePlatform,
  emergencyPausePlatform,
  resumeCampaign,
  getEmergencyPauseSigners,
} from "./contract/methods/incidents";

// Exposed for targeted unit tests of XDR decoding behavior.
export const __testUtils = {
  decodeCampaign,
  isSequenceCurrent,
};

// ---------------------------------------------------------------------------
// Re-exports from specialized modules
// ---------------------------------------------------------------------------

export {
  setVotingParams,
  setMinVotingBalance,
  setCategoryVotingThreshold,
  removeCategoryVotingThreshold,
  purgeVotingState,
} from "./contractClient.governance";

export {
  setCampaignFeeOverride,
  setCategoryDurationCap,
  removeCategoryDurationCap,
  setMinCampaignFundingGoal,
  setMaxCampaignFundingGoal,
  setMaxContributionPerTx,
  setCancellationPenaltyBps,
  setVestingParams,
} from "./contractClient.limits-fees";
