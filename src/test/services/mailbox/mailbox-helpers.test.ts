import { FastifyInstance } from "fastify";
import { describe, expect, it } from "vitest";
import {
  configuredMailboxes,
  syncMailboxEmails,
} from "../../../services/jobs/sync-mailbox-emails";
import { withoutQuotedHistory } from "../../../services/mailbox/email-text";
import {
  isReadFolder,
  isSentFolder,
} from "../../../services/mailbox/imap-reader";

describe("isSentFolder", () => {
  it("knows Sent by its special use or its name", () => {
    expect(isSentFolder({ path: "Sent", specialUse: "\\Sent" })).toBe(true);
    expect(isSentFolder({ path: "Postausgang", specialUse: "\\Sent" })).toBe(
      true,
    );
    expect(isSentFolder({ path: "INBOX.Gesendet" })).toBe(true);
    expect(isSentFolder({ path: "INBOX" })).toBe(false);
    expect(isSentFolder({ path: "Archives", specialUse: "\\Archive" })).toBe(
      false,
    );
  });
});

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

  it("cuts Outlook headers and an On … wrote: line that wraps", () => {
    expect(
      withoutQuotedHistory(
        "Passt.\n\nVon: need4deed <c@x>\nGesendet: Montag, 14. Dezember 2026\nBetreff: Termin",
      ),
    ).toBe("Passt.");
    expect(
      withoutQuotedHistory(
        "Thanks\n\nFrom: need4deed <c@x>\nSent: Monday, December 14, 2026\nHi",
      ),
    ).toBe("Thanks");
    expect(
      withoutQuotedHistory(
        "Klar.\n\nOn Mon, 14 Dec 2026 at 10:00, need4deed <\nc@x> wrote:\n> Hi",
      ),
    ).toBe("Klar.");
    expect(withoutQuotedHistory("Von: Montag bis Freitag geht es")).toBe(
      "Von: Montag bis Freitag geht es",
    );
    const plain =
      "Am Montag kann ich leider nicht.\nDie Leiterin schrieb mir gestern:\nalles gut";
    expect(withoutQuotedHistory(plain)).toBe(plain);
    expect(
      withoutQuotedHistory(
        "Hallo,\nAm 24. Dezember kann ich leider nicht.\nDie Leiterin schrieb mir gestern:\nalles gut",
      ),
    ).toBe(
      "Hallo,\nAm 24. Dezember kann ich leider nicht.\nDie Leiterin schrieb mir gestern:\nalles gut",
    );
    expect(
      withoutQuotedHistory(
        "Hi,\nOn Friday I can come at 10.\nOn Mon, 1 Dec 2026 Anna wrote:\n> Hallo",
      ),
    ).toBe("Hi,\nOn Friday I can come at 10.");
  });

  it("cuts mailto headers, headers without an address and ones wrapped after an initial", () => {
    expect(
      withoutQuotedHistory(
        "Ja gerne.\n\nAm Mo., 5. Jan. 2026 um 10:00 Uhr schrieb Anna Müller <anna@x.de<mailto:anna@x.de>>:\nHallo",
      ),
    ).toBe("Ja gerne.");
    expect(
      withoutQuotedHistory(
        "Sure.\n\nOn Mon, 5 Jan 2026 at 10:00, Anna Smith via Need4Deed\nwrote:\n> Hi",
      ),
    ).toBe("Sure.");
    expect(
      withoutQuotedHistory(
        "Sure.\n\nOn Mon, Jan 5, 2026 at 10:00 AM Anna J.\nSmith <anna@x.de> wrote:\nHi there",
      ),
    ).toBe("Sure.");
  });

  it("handles a very long line quickly", () => {
    const line = `On ${"1 wrote x ".repeat(5000)}`;
    const started = Date.now();
    withoutQuotedHistory(`Hi\n${line}\n${line}`);
    expect(Date.now() - started).toBeLessThan(200);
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
      notify: { arrival: async (text: string) => void reports.push(text) },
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

  it("skips copies of coordinators@ mail outside Sent in the daily run", async () => {
    const reports: string[] = [];
    const fastify = {
      notify: { arrival: async (text: string) => void reports.push(text) },
      db: {
        mailboxSyncStateRepository: {
          findOneBy: async () => null,
          save: async () => ({ id: 1 }),
        },
      },
    } as unknown as FastifyInstance;
    const copy = Buffer.from(
      "From: coordinators@x\r\nTo: lena@example.com\r\nSubject: Neu\r\n\r\nText",
    );
    await syncMailboxEmails(
      fastify,
      [{ user: "coordinators@x", password: "b", importOnly: false }],
      async () => ({
        folders: async () => [{ path: "INBOX", isSent: false }],
        open: async () => ({ uidValidity: "1" }),
        messagesAfter: async function* () {
          yield { uid: 1, source: copy };
        },
        close: async () => undefined,
      }),
    );
    expect(reports[0]).toContain("1 copies of our own mail");
  });

  it("stays quiet on Slack when told to skip a run that read nothing, but not on a failure", async () => {
    const reports: string[] = [];
    const fastify = {
      notify: { arrival: async (text: string) => void reports.push(text) },
    } as unknown as FastifyInstance;
    const idle = async () => ({
      folders: async () => [],
      open: async () => ({ uidValidity: "1" }),
      messagesAfter: async function* () {},
      close: async () => undefined,
    });
    const account = { user: "dev@x", password: "a", importOnly: false };
    await syncMailboxEmails(fastify, [account], idle, { reportIdle: false });
    expect(reports).toEqual([]);
    await syncMailboxEmails(fastify, [account], idle);
    expect(reports).toEqual([
      "Mailbox sync, volunteers: dev@x: 0 read, 0 recorded, 0 added to rows logged by hand, 0 already there, 0 without a volunteer, 0 copies of our own mail outside Sent skipped, 0 failed",
      "Mailbox sync, opportunities: dev@x: 0 recorded, 0 added to rows logged by hand",
    ]);
    await syncMailboxEmails(
      fastify,
      [account],
      async () => {
        throw new Error("auth failed");
      },
      { reportIdle: false },
    );
    expect(reports.slice(2)).toEqual([
      "Mailbox sync, volunteers: dev@x: failed, see the logs",
    ]);
  });
});
