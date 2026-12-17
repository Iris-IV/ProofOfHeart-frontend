/**
 * Unit tests for voteOnCampaign address validation (#2028).
 *
 * Before this fix voteOnCampaign had no call to validateStellarAddress, so an
 * invalid voter string either propagated to new Address() — which throws a
 * generic SDK error — or, in mock mode, silently returned a mock hash.  The
 * fix adds validateStellarAddress(voter) before the USE_MOCKS branch so the
 * check runs unconditionally.
 *
 * Tests run in mock mode (NEXT_PUBLIC_USE_MOCKS=true) so no RPC node is
 * needed; we only care that the guard fires before any network IO.
 */

import { voteOnCampaign } from "./contractClient";
import { ContractErrorException } from "../utils/contractErrors";

const VALID_ADDRESS = "GAAZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN";

beforeAll(() => {
  process.env.NEXT_PUBLIC_USE_MOCKS = "true";
});

afterAll(() => {
  delete process.env.NEXT_PUBLIC_USE_MOCKS;
});

describe("voteOnCampaign — voter address validation", () => {
  it("accepts a valid Stellar address and returns a mock hash", async () => {
    const hash = await voteOnCampaign(1, VALID_ADDRESS, true);
    expect(typeof hash).toBe("string");
    expect(hash.length).toBeGreaterThan(0);
  });

  it.each([
    ["empty string", ""],
    ["too short", "GABC"],
    ["wrong prefix (lowercase)", "gaazi4tcr3ty5ojhctjc2a4qsy6cjwjh5iajtgkin2er7lbnvkoccwn"],
    ["starts with S (secret key)", "SAEZI4TCR3TY5OJHCTJC2A4QSY6CJWJH5IAJTGKIN2ER7LBNVKOCCWN"],
    ["random non-address string", "not-an-address"],
    ["numeric string", "12345"],
  ])("rejects invalid voter address — %s", async (_label, invalidAddress) => {
    await expect(voteOnCampaign(1, invalidAddress, true)).rejects.toBeInstanceOf(
      ContractErrorException,
    );
  });

  it("rejects the same invalid address for a reject vote", async () => {
    await expect(voteOnCampaign(1, "bad-address", false)).rejects.toBeInstanceOf(
      ContractErrorException,
    );
  });
});
