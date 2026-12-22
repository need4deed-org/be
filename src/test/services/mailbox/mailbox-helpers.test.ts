import { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import {
  configuredMailboxes,
  syncMailboxEmails,
} from "../../../services/jobs/sync-mailbox-emails";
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

describe("syncMailboxEmails", () => {
  it("still reads the other mailbox when one can't log in", async () => {
    const reports: string[] = [];
    const fastify = {
      notify: { activity: async (text: string) => void reports.push(text) },
    } as unknown as FastifyInstance;
    const opened: string[] = [];
    await syncMailboxEmails(
      fastify,
      [
        { user: "volunteer@x", password: "a", importOnly: true },
        { user: "coordinators@x", password: "b", importOnly: false },
      ],
      async ({ user }) => {
        opened.push(user);
        if (user === "volunteer@x") {
          throw new Error("auth failed");
        }
        return {
          folders: async () => [],
          open: async () => ({ uidValidity: "1" }),
          messagesAfter: async function* () {},
          close: async () => undefined,
        };
      },
    );
    expect(opened).toEqual(["volunteer@x", "coordinators@x"]);
    expect(reports[0]).toContain("volunteer@x: failed");
    expect(reports[0]).toContain("coordinators@x: 0 read");
  });
});
