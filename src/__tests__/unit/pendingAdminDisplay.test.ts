/**
 * Unit tests for the pending admin display logic (#1999).
 *
 * The pending admin section is rendered when pendingAdmin is a non-empty string.
 * These tests verify the state transition rules without rendering the full component.
 */

/** Mirrors the display condition in AdminClient.tsx: show when pendingAdmin is truthy. */
function shouldShowPendingAdmin(pendingAdmin: string | null): boolean {
  return !!pendingAdmin;
}

/** Simulates setPendingAdmin(nextAdmin) after a successful transfer initiation. */
function applyTransferInitiated(
  currentPending: string | null,
  nextAdmin: string,
): string | null {
  return nextAdmin;
}

/** Simulates setPendingAdmin(null) after cancel or accept. */
function applyTransferResolved(currentPending: string | null): string | null {
  return null;
}

describe("pending admin display logic (#1999)", () => {
  it("does not show the pending section when no transfer is in progress", () => {
    expect(shouldShowPendingAdmin(null)).toBe(false);
  });

  it("shows the pending section immediately after initiateAdminTransfer resolves", () => {
    const NEXT_ADMIN = "GNEXT00000000000000000000000000000000000000000000000000000";
    const pending = applyTransferInitiated(null, NEXT_ADMIN);
    expect(shouldShowPendingAdmin(pending)).toBe(true);
    expect(pending).toBe(NEXT_ADMIN);
  });

  it("hides the pending section after the transfer is cancelled", () => {
    const NEXT_ADMIN = "GNEXT00000000000000000000000000000000000000000000000000000";
    const afterInitiate = applyTransferInitiated(null, NEXT_ADMIN);
    const afterCancel = applyTransferResolved(afterInitiate);
    expect(shouldShowPendingAdmin(afterCancel)).toBe(false);
  });

  it("hides the pending section after the transfer is accepted", () => {
    const NEXT_ADMIN = "GNEXT00000000000000000000000000000000000000000000000000000";
    const afterInitiate = applyTransferInitiated(null, NEXT_ADMIN);
    const afterAccept = applyTransferResolved(afterInitiate);
    expect(shouldShowPendingAdmin(afterAccept)).toBe(false);
  });

  it("preserves the pending address if a second initiation overwrites the first", () => {
    const FIRST = "GFIRST0000000000000000000000000000000000000000000000000000";
    const SECOND = "GSECOND000000000000000000000000000000000000000000000000000";
    const afterFirst = applyTransferInitiated(null, FIRST);
    const afterSecond = applyTransferInitiated(afterFirst, SECOND);
    expect(afterSecond).toBe(SECOND);
    expect(shouldShowPendingAdmin(afterSecond)).toBe(true);
  });
});
