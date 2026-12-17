import { validateForm } from "@/lib/campaignValidation";

// Shared valid defaults so each test only varies what it cares about.
const valid = {
  title: "Save the Reef",
  description: "A campaign description",
  descriptionEs: "",
  creatorEmail: "",
  fundingGoal: "100",
  durationDays: "30",
  hasRevenueSharing: false,
  revenueSharePercentage: 0,
  coverImageUrl: "",
};

function validate(title: string) {
  return validateForm(
    title,
    valid.description,
    valid.descriptionEs,
    valid.creatorEmail,
    valid.fundingGoal,
    valid.durationDays,
    valid.hasRevenueSharing,
    valid.revenueSharePercentage,
    valid.coverImageUrl,
  );
}

describe("[Testing] Byte-length validation for non-ASCII titles (#1971)", () => {
  // Each emoji (e.g. 🚀) is 1 character but 4 UTF-8 bytes.
  // 25 emoji = 25 chars but 100 bytes → exactly at the limit → valid.
  it("accepts 25 emoji characters (100 UTF-8 bytes, exactly at the limit)", () => {
    const title = "🚀".repeat(25); // 25 × 4 = 100 bytes
    expect(validate(title).title).toBeUndefined();
  });

  // 26 emoji = 26 chars but 104 bytes → over the 100-byte limit → invalid.
  it("rejects 26 emoji characters (104 UTF-8 bytes, over the 100-byte limit)", () => {
    const title = "🚀".repeat(26); // 26 × 4 = 104 bytes
    expect(validate(title).title).toBe("validationTitleTooLong");
  });

  // A CJK character (e.g. 中) is 1 character but 3 UTF-8 bytes.
  // 33 CJK chars = 99 bytes → valid.
  it("accepts 33 CJK characters (99 UTF-8 bytes)", () => {
    const title = "中".repeat(33); // 33 × 3 = 99 bytes
    expect(validate(title).title).toBeUndefined();
  });

  // 34 CJK chars = 102 bytes → invalid.
  it("rejects 34 CJK characters (102 UTF-8 bytes, over the 100-byte limit)", () => {
    const title = "中".repeat(34); // 34 × 3 = 102 bytes
    expect(validate(title).title).toBe("validationTitleTooLong");
  });

  // 100 ASCII characters = 100 bytes → valid (character count equals byte count for ASCII).
  it("accepts exactly 100 ASCII characters (100 bytes)", () => {
    const title = "a".repeat(100);
    expect(validate(title).title).toBeUndefined();
  });

  // 101 ASCII characters = 101 bytes → invalid.
  it("rejects 101 ASCII characters (101 bytes)", () => {
    const title = "a".repeat(101);
    expect(validate(title).title).toBe("validationTitleTooLong");
  });

  // A mixed title: 24 ASCII + 1 emoji = 24 + 4 = 28 bytes → valid.
  it("accepts a mixed ASCII + emoji title within 100 bytes", () => {
    const title = "Community Project ".padEnd(24, "x") + "🌍"; // 24 + 4 = 28 bytes
    expect(validate(title).title).toBeUndefined();
  });

  // Edge: title is exactly 1 byte → valid.
  it("accepts a single ASCII character", () => {
    expect(validate("A").title).toBeUndefined();
  });

  // Edge: empty title → required error, not too-long.
  it("reports required error for an empty title", () => {
    expect(validate("").title).toBe("validationTitleRequired");
  });
});
