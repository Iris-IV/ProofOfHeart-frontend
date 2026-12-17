describe("contractClient getCampaignReserve decoding (#1966)", () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it("decodes CampaignReserve amount, release_timestamp, and released flag", async () => {
    const mockGetCampaignReserve = jest
      .fn()
      .mockResolvedValueOnce({
        amount: 25000000n,
        release_timestamp: 1800000000n,
        released: false,
      })
      .mockResolvedValueOnce(null);

    jest.doMock("@/lib/generatedContractClient", () => ({
      getCampaignReserve: mockGetCampaignReserve,
    }));

    process.env.NEXT_PUBLIC_USE_MOCKS = "false";
    const { getCampaignReserve } = await import("@/lib/contractClient");

    const reserve = await getCampaignReserve(42);
    expect(reserve).toEqual({
      amount: 25000000n,
      release_timestamp: 1800000000,
      released: false,
    });

    const missing = await getCampaignReserve(999);
    expect(missing).toBeNull();
  });
});
