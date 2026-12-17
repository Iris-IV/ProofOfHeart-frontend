jest.mock("@stellar/stellar-sdk", () => {
  const nativeToScVal = (value: unknown, opts: { type: string }) => ({
    __native: value,
    toXDR: () => Buffer.from(`${opts.type}:${String(value)}`),
  });

  return {
    nativeToScVal,
    scValToNative: (value: { __native?: unknown }) => value?.__native,
    rpc: { Server: jest.fn() },
  };
});

import type { QueryClient } from "@tanstack/react-query";
import { invalidateQueriesForEvent, invalidateQueriesForEvents } from "@/lib/cacheInvalidation";
import { CONTRACT_EVENTS } from "@/lib/contractEvents";

function makeEvent(topicName: string, campaignId: number, contributor?: string) {
  const topic: unknown[] = [{ __native: topicName }, { __native: campaignId }];
  if (contributor !== undefined) {
    topic.push({ __native: contributor });
  }
  return { topic } as Parameters<typeof invalidateQueriesForEvent>[1];
}

describe("cacheInvalidation", () => {
  let queryClient: {
    invalidateQueries: jest.MockedFunction<QueryClient["invalidateQueries"]>;
  };

  beforeEach(() => {
    queryClient = {
      invalidateQueries: jest.mocked(jest.fn<QueryClient["invalidateQueries"]>()),
    };
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe("invalidateQueriesForEvent", () => {
    it("invalidates campaign + contribution + revenue keys on contribution_made when wallet matches", () => {
      const event = makeEvent(CONTRACT_EVENTS.CONTRIBUTION_MADE, 5, "GABCD");
      invalidateQueriesForEvent(queryClient, event, "GABCD");

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 5],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaignUpdates", 5],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaignComments", 5],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["contributions", "GABCD"],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["revenueSharing", 5, "GABCD"],
      });
    });

    it("skips contribution invalidation on contribution_made when wallet does not match", () => {
      const event = makeEvent(CONTRACT_EVENTS.CONTRIBUTION_MADE, 5, "GOTHER");
      invalidateQueriesForEvent(queryClient, event, "GABCD");

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 5],
      });
      expect(queryClient.invalidateQueries).not.toHaveBeenCalledWith({
        queryKey: ["contributions", "GOTHER"],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["revenueSharing", 5, "GABCD"],
      });
    });

    it("skips user-scoped invalidation on contribution_made when currentWalletAddress is null", () => {
      const event = makeEvent(CONTRACT_EVENTS.CONTRIBUTION_MADE, 5, "GOTHER");
      invalidateQueriesForEvent(queryClient, event, null);

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 5],
      });
      expect(queryClient.invalidateQueries).not.toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: expect.arrayContaining(["contributions"]),
        }),
      );
      expect(queryClient.invalidateQueries).not.toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: expect.arrayContaining(["revenueSharing"]),
        }),
      );
    });

    it("invalidates campaign + contributions + revenue on withdrawal", () => {
      const event = makeEvent(CONTRACT_EVENTS.WITHDRAWAL, 10);
      invalidateQueriesForEvent(queryClient, event, "GABCD");

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 10],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["contributions", "GABCD"],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["revenueSharing", 10, "GABCD"],
      });
    });

    it("invalidates campaign + contributions + revenue on withdrawal_fee_paid", () => {
      const event = makeEvent(CONTRACT_EVENTS.WITHDRAWAL_FEE_PAID, 10);
      invalidateQueriesForEvent(queryClient, event, "GABCD");

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 10],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["contributions", "GABCD"],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["revenueSharing", 10, "GABCD"],
      });
    });

    it("invalidates campaign + campaigns list on campaign_cancelled", () => {
      const event = makeEvent(CONTRACT_EVENTS.CAMPAIGN_CANCELLED, 3);
      invalidateQueriesForEvent(queryClient, event, null);

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 3],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaigns"],
      });
    });

    it("invalidates campaign only on refund_claimed when contributor does not match", () => {
      const event = makeEvent(CONTRACT_EVENTS.REFUND_CLAIMED, 5, "GOTHER");
      invalidateQueriesForEvent(queryClient, event, "GABCD");

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 5],
      });
      expect(queryClient.invalidateQueries).not.toHaveBeenCalledWith({
        queryKey: ["contributions", "GOTHER"],
      });
      expect(queryClient.invalidateQueries).not.toHaveBeenCalledWith({
        queryKey: ["contributions", "GABCD"],
      });
    });

    it("invalidates campaign + contributions on refund_claimed when contributor matches", () => {
      const event = makeEvent(CONTRACT_EVENTS.REFUND_CLAIMED, 5, "GABCD");
      invalidateQueriesForEvent(queryClient, event, "GABCD");

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 5],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["contributions", "GABCD"],
      });
    });

    it("invalidates campaign + campaigns list on campaign_vote_cast", () => {
      const event = makeEvent(CONTRACT_EVENTS.CAMPAIGN_VOTE_CAST, 7);
      invalidateQueriesForEvent(queryClient, event, null);

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 7],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaigns"],
      });
    });

    it("invalidates campaign + active revenueSharing on revenue_deposited", () => {
      const event = makeEvent(CONTRACT_EVENTS.REVENUE_DEPOSITED, 12);
      invalidateQueriesForEvent(queryClient, event, null);

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 12],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: ["revenueSharing", 12],
          type: "active",
        }),
      );
    });

    it("invalidates campaign + campaigns list + admin on campaign_verified", () => {
      const event = makeEvent(CONTRACT_EVENTS.CAMPAIGN_VERIFIED, 7);
      invalidateQueriesForEvent(queryClient, event, null);

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 7],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaigns"],
      });
      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["admin"],
      });
    });

    it("does not invalidate any query for an unknown event topic", () => {
      const event = makeEvent("some_random_topic", 5);
      invalidateQueriesForEvent(queryClient, event, null);

      expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
    });

    it("does nothing when topic is too short to extract a campaign id", () => {
      const event = { topic: [{ __native: "contribution_made" }] } as unknown as Parameters<
        typeof invalidateQueriesForEvent
      >[1];
      invalidateQueriesForEvent(queryClient, event, null);

      expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
    });

    it("does not invalidate contributions when contributor address cannot be extracted", () => {
      const event = {
        topic: [{ __native: "contribution_made" }, { __native: 7 }],
      } as unknown as Parameters<typeof invalidateQueriesForEvent>[1];
      invalidateQueriesForEvent(queryClient, event, "GABCD");

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 7],
      });
      expect(queryClient.invalidateQueries).not.toHaveBeenCalledWith(
        expect.objectContaining({
          queryKey: expect.arrayContaining(["revenueSharing"]),
        }),
      );
    });
  });

  describe("invalidateQueriesForEvents", () => {
    it("processes each event and deduplicates by campaign id", () => {
      const e1 = makeEvent(CONTRACT_EVENTS.CONTRIBUTION_MADE, 7, "GABCD");
      const e2 = makeEvent(CONTRACT_EVENTS.CONTRIBUTION_MADE, 7, "GOTHER");
      const e3 = makeEvent(CONTRACT_EVENTS.WITHDRAWAL, 8);

      invalidateQueriesForEvents(queryClient, [e1, e2, e3], "GABCD");

      const campaign7Calls = queryClient.invalidateQueries.mock.calls.filter(
        ([arg]) =>
          (arg as { queryKey: unknown[] }).queryKey?.[0] === "campaign" &&
          (arg as { queryKey: unknown[] }).queryKey?.[1] === 7,
      );
      expect(campaign7Calls).toHaveLength(1);

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 8],
      });
    });

    it("silently skips events that have no campaign id", () => {
      const valid = makeEvent(CONTRACT_EVENTS.CONTRIBUTION_MADE, 7, "GABCD");
      const invalid = { topic: [] } as unknown as Parameters<typeof invalidateQueriesForEvent>[1];

      invalidateQueriesForEvents(queryClient, [valid, invalid], "GABCD");

      expect(queryClient.invalidateQueries).toHaveBeenCalledWith({
        queryKey: ["campaign", 7],
      });
    });
  });
});
