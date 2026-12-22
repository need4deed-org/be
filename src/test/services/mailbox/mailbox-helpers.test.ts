import { describe, expect, it } from "vitest";
import { configuredMailboxes } from "../../../services/jobs/sync-mailbox-emails";
import { withoutQuotedHistory } from "../../../services/mailbox/email-text";
import { isReadFolder } from "../../../services/mailbox/imap-reader";

describe("isReadFolder", () => {
  it("reads Inbox, Sent, Archives and own folders, not drafts, trash or spam", () => {
    expect(isReadFolder({ path: "INBOX" })).toBe(true);
    expect(isReadFolder({ path: "Sent", specialUse: "\\Sent" })).toBe(true);
    expect(isReadFolder({ path: "Archives", specialUse: "\\Archive" })).toBe(
      true,
    );
    expect(isReadFolder({ path: "INBOX/Ehrenamtliche" })).toBe(true);
    expect(isReadFolder({ path: "Drafts", specialUse: "\\Drafts" })).toBe(
      false,
    );
    expect(isReadFolder({ path: "Trash" })).toBe(false);
    expect(isReadFolder({ path: "Spam", specialUse: "\\Junk" })).toBe(false);
    expect(
      isReadFolder({ path: "Shared", flags: new Set(["\\Noselect"]) }),
    ).toBe(false);
  });
});

describe("withoutQuotedHistory", () => {
  it("keeps the new text above the quote", () => {
    expect(
      withoutQuotedHistory("Danke!\n\nOn Mon, 1 Dec 2026 Anna wrote:\n> Hallo"),
    ).toBe("Danke!");
    expect(withoutQuotedHistory("Gern.\n> zitiert")).toBe("Gern.");
  });

  it("keeps the whole text when there is nothing above the quote", () => {
    expect(withoutQuotedHistory("> nur Zitat")).toBe("> nur Zitat");
  });
});

describe("configuredMailboxes", () => {
  it("reads coordinators@ every day and volunteer@ only for the import", () => {
    expect(
      configuredMailboxes({
        IMAP_COORDINATORS_USER: "coordinators@need4deed.org",
        IMAP_COORDINATORS_PASS: "a",
        IMAP_VOLUNTEER_USER: "volunteer@need4deed.org",
        IMAP_VOLUNTEER_PASS: "b",
      }).map(({ user, importOnly }) => [user, importOnly]),
    ).toEqual([
      ["coordinators@need4deed.org", false],
      ["volunteer@need4deed.org", true],
    ]);
  });

  it("skips a mailbox without credentials", () => {
    expect(configuredMailboxes({ IMAP_VOLUNTEER_USER: "v@x" })).toEqual([]);
  });
});
