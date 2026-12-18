describe("contractClient decodeCampaign with POH_EXT blob (#1965)", () => {
  beforeEach(() => {
    jest.resetModules();
  });

  it("parses valid POH_EXT metadata and ignores malformed POH_EXT payloads", async () => {
    const validExt = JSON.stringify({
      coverImageUrl: "https://example.com/cover.png",
      milestones: [{ targetAmount: "5000000", description: "Phase 1" }],
      tags: ["medical", "urgent"],
    });

    const baseCampaign = {
      id: 1,
      creator: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAC",
      title: "Test Campaign",
      funding_goal: 10000000n,
      deadline: 1800000000,
      amount_raised: 2500000n,
      status: 1,
      category: 0,
      is_verified: false,
      created_at: 1700000000,
      updated_at: 1700000000,
    };

    const { decodeCampaign } = await import("@/lib/contractClient");

    const withValidExt = decodeCampaign({
      ...baseCampaign,
      description: `Clean description\n\n===POH_EXT===\n${validExt}`,
    } as unknown as Parameters<typeof decodeCampaign>[0]);

    expect(withValidExt.description).toBe("Clean description");
    expect(withValidExt.cover_image_url).toBe("https://example.com/cover.png");
    expect(withValidExt.tags).toEqual(["medical", "urgent"]);
    expect(withValidExt.milestones).toEqual([
      { targetAmount: 5000000n, description: "Phase 1" },
    ]);

    const warnSpy = jest.spyOn(console, "warn").mockImplementation(() => {});
    const withInvalidExt = decodeCampaign({
      ...baseCampaign,
      description: "Clean description\n\n===POH_EXT===\n{not-valid-json",
    } as unknown as Parameters<typeof decodeCampaign>[0]);
    warnSpy.mockRestore();

    expect(withInvalidExt.description).toBe("Clean description");
    expect(withInvalidExt.cover_image_url).toBeUndefined();
    expect(withInvalidExt.milestones).toBeUndefined();
  });
});
