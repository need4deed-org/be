import { FastifyInstance } from "fastify";
import {
  CommunicationType,
  ContactMethodType,
  ContactType,
} from "need4deed-sdk";
import { In, QueryFailedError } from "typeorm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import Deal from "../../../data/entity/deal.entity";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Person from "../../../data/entity/person.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { createServer } from "../../../server";
import {
  isSentFolder,
  MailboxMessage,
  MailboxReader,
} from "../../../services/mailbox/imap-reader";
import { syncMailbox } from "../../../services/mailbox/sync-mailbox";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

type Folders = Record<
  string,
  { uidValidity: string; messages: MailboxMessage[] }
>;

const fakeReader = (folders: Folders): MailboxReader => {
  let current = "";
  return {
    folders: async () =>
      Object.keys(folders).map((path) => ({
        path,
        isSent: isSentFolder({ path }),
      })),
    open: async (folder) => {
      current = folder;
      return { uidValidity: folders[folder].uidValidity };
    },
    messagesAfter: async function* (lastUid) {
      for (const message of folders[current].messages) {
        if (message.uid > lastUid) {
          yield message;
        }
      }
    },
    close: async () => undefined,
  };
};

describe("mailbox sync", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const coordinators = `coordinators-${suffix}@test.need4deed.org`;
  const volunteerBox = `volunteer-${suffix}@test.need4deed.org`;
  const ownAddresses = new Set([coordinators, volunteerBox]);
  const volunteerEmail = `lena-${suffix}@example.com`;
  const ngoOwnedEmail = `owned-${suffix}@example.com`;
  const persons: Person[] = [];
  const volunteers: Volunteer[] = [];
  let volunteer: Volunteer;
  let ngo: Agent;
  let messageCounter = 0;

  const raw = ({
    from,
    to,
    cc,
    bcc,
    subject = "Hallo",
    body = "Text",
    date = "Tue, 15 Dec 2026 10:30:00 +0100",
    messageId = `<msg-${suffix}-${++messageCounter}@example.com>`,
    inReplyTo,
  }: {
    from: string;
    to: string;
    cc?: string;
    bcc?: string;
    subject?: string;
    body?: string;
    date?: string;
    messageId?: string | null;
    inReplyTo?: string;
  }) =>
    Buffer.from(
      [
        `From: ${from}`,
        `To: ${to}`,
        ...(cc ? [`Cc: ${cc}`] : []),
        ...(bcc ? [`Bcc: ${bcc}`] : []),
        `Subject: ${subject}`,
        `Date: ${date}`,
        ...(messageId ? [`Message-ID: ${messageId}`] : []),
        ...(inReplyTo ? [`In-Reply-To: ${inReplyTo}`] : []),
        "Content-Type: text/plain; charset=utf-8",
        "",
        body,
      ].join("\r\n"),
    );

  const createVolunteer = async (email: string, ownerAgentId?: number) => {
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Mail", lastName: `Sync ${suffix}`, email }),
    );
    persons.push(person);
    const created = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: person.id, ownerAgentId }),
    );
    volunteers.push(created);
    return created;
  };

  const sync = (folders: Folders, mailbox = coordinators, importOnly = false) =>
    syncMailbox(fastify, fakeReader(folders), {
      mailbox,
      ownAddresses,
      sentOnlyAddresses: new Set([coordinators]),
      importOnly,
    });

  const emailsOf = (volunteerId: number) =>
    fastify.db.emailMessageRepository.find({
      where: { communication: { volunteerId } },
      relations: { communication: true },
      order: { sentAt: "ASC" },
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    volunteer = await createVolunteer(volunteerEmail);
    ngo = await fastify.db.agentRepository.save(
      new Agent({ title: `Mail sync NGO ${suffix}` }),
    );
    await createVolunteer(ngoOwnedEmail, ngo.id);
  });

  beforeEach(async () => {
    await fastify.db.communicationRepository.delete({
      volunteerId: In(volunteers.map(({ id }) => id)),
    });
    await fastify.db.mailboxSyncStateRepository.delete({
      mailbox: In([coordinators, volunteerBox]),
    });
  });

  afterAll(async () => {
    await fastify.db.mailboxSyncStateRepository.delete({
      mailbox: In([coordinators, volunteerBox]),
    });
    for (const { id, dealId } of volunteers) {
      await fastify.db.communicationRepository.delete({ volunteerId: id });
      await fastify.db.volunteerRepository.delete({ id });
      await fastify.db.dealRepository.delete({ id: dealId });
    }
    for (const { id } of persons) {
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.db.agentRepository.delete({ id: ngo.id });
    await fastify.close();
  });

  it("records mail from and to a volunteer as normal email rows with the email's date", async () => {
    const summary = await sync({
      INBOX: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: volunteerEmail,
              to: coordinators,
              subject: "Frage",
            }),
          },
        ],
      },
      Sent: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: coordinators,
              to: volunteerEmail,
              subject: "Antwort",
              date: "Wed, 16 Dec 2026 09:00:00 +0100",
            }),
          },
        ],
      },
    });

    expect(summary).toEqual({
      read: 2,
      recorded: 2,
      duplicate: 0,
      noVolunteer: 0,
      ownCopy: 0,
      attached: 0,
      opportunityRecorded: 0,
      opportunityAttached: 0,
      failed: 0,
    });
    const emails = await emailsOf(volunteer.id);
    expect(
      emails.map(({ direction, subject }) => [direction, subject]),
    ).toEqual([
      ["received", "Frage"],
      ["sent", "Antwort"],
    ]);
    expect(emails[0].communication).toMatchObject({
      contactType: ContactType.TEXT_EMAIL,
      contactMethod: ContactMethodType.EMAIL,
      userId: null,
    });
    expect(emails[0].communication?.date.toISOString()).toBe(
      "2026-12-15T09:30:00.000Z",
    );
    expect(emails[1].mailbox).toBe(coordinators);
  });

  it("records our own email only from Sent, so cc copies and automatic emails are skipped", async () => {
    const messageId = `<cc-${suffix}@example.com>`;
    const mail = raw({
      from: coordinators,
      to: volunteerEmail,
      cc: volunteerBox,
      messageId,
    });
    const automatic = raw({
      from: coordinators,
      to: volunteerEmail,
      cc: volunteerBox,
      subject: "Neue Möglichkeit für Dich",
    });
    const first = await sync({
      Sent: { uidValidity: "1", messages: [{ uid: 1, source: mail }] },
      Archives: { uidValidity: "1", messages: [{ uid: 7, source: mail }] },
    });
    const second = await sync(
      {
        INBOX: {
          uidValidity: "1",
          messages: [
            { uid: 3, source: mail },
            { uid: 4, source: automatic },
          ],
        },
      },
      volunteerBox,
      true,
    );

    expect(first).toMatchObject({ recorded: 1, ownCopy: 1 });
    expect(second).toMatchObject({ recorded: 0, ownCopy: 2 });
    const emails = await emailsOf(volunteer.id);
    expect(emails.map(({ messageId }) => messageId)).toEqual([messageId]);
    expect(emails[0].ccAddresses).toEqual([volunteerBox]);
  });

  it("records mail written from volunteer@ with coordinators@ in cc from the coordinators inbox", async () => {
    const messageId = `<from-volunteer-box-${suffix}@example.com>`;
    const summary = await sync({
      INBOX: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: volunteerBox,
              to: volunteerEmail,
              cc: coordinators,
              messageId,
            }),
          },
        ],
      },
    });
    expect(summary).toMatchObject({ recorded: 1, ownCopy: 0 });
    const stored = await fastify.db.emailMessageRepository.findOneByOrFail({
      messageId,
    });
    expect(stored.direction).toBe("sent");
  });

  it("links a reply to the email it answers and cuts the quoted history", async () => {
    const original = `<original-${suffix}@need4deed.org>`;
    const opportunity = await firstSeeded(fastify.db.opportunityRepository);
    const communication = await fastify.db.communicationRepository.save({
      contactType: ContactType.TEXT_EMAIL,
      contactMethod: ContactMethodType.EMAIL,
      volunteerId: volunteer.id,
      opportunityId: opportunity.id,
    });
    await fastify.db.emailMessageRepository.save({
      communicationId: communication.id,
      direction: "sent",
      messageId: original,
      subject: "Hast Du Zeit?",
      text: "Hast Du nächste Woche Zeit?",
      fromAddress: coordinators,
      toAddresses: [volunteerEmail],
      ccAddresses: [],
      mailbox: coordinators,
      sentAt: new Date(),
    });

    const summary = await sync({
      INBOX: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: `Other Address <other-${suffix}@example.com>`,
              to: coordinators,
              subject: "Re: Hast Du Zeit?",
              inReplyTo: original,
              body: "Ja, gerne!\r\n\r\nAm 15.12.2026 schrieb need4deed <x@y>:\r\n> Hast Du nächste Woche Zeit?",
            }),
          },
        ],
      },
    });

    const reply = (await emailsOf(volunteer.id)).find(
      ({ direction }) => direction === "received",
    );
    expect(reply?.text).toBe("Ja, gerne!");
    expect(reply?.inReplyTo).toBe(original);
    expect(reply?.communication?.opportunityId).toBe(opportunity.id);
    expect(summary).toMatchObject({ recorded: 0, opportunityRecorded: 1 });
  });

  it("files a reply from another volunteer under the sender, not the thread", async () => {
    const otherEmail = `max-${suffix}@example.com`;
    const other = await createVolunteer(otherEmail);
    const original = `<thread-${suffix}@need4deed.org>`;
    await sync({
      Sent: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: coordinators,
              to: volunteerEmail,
              messageId: original,
            }),
          },
        ],
      },
      INBOX: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: otherEmail,
              to: coordinators,
              inReplyTo: original,
            }),
          },
        ],
      },
    });
    expect(await emailsOf(volunteer.id)).toHaveLength(1);
    expect(await emailsOf(other.id)).toHaveLength(1);
  });

  it("matches a volunteer in Bcc of a sent email", async () => {
    await sync({
      Sent: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: coordinators,
              to: coordinators,
              bcc: volunteerEmail,
            }),
          },
        ],
      },
    });
    expect(await emailsOf(volunteer.id)).toHaveLength(1);
  });

  it("counts an email added to a logged row about an opportunity under opportunities", async () => {
    const logged = await createVolunteer(`opp-row-${suffix}@example.com`);
    const opportunity = await firstSeeded(fastify.db.opportunityRepository);
    await fastify.db.communicationRepository.save({
      contactType: ContactType.TEXT_EMAIL,
      contactMethod: ContactMethodType.EMAIL,
      date: new Date("2026-12-15T07:00:00Z"),
      volunteerId: logged.id,
      opportunityId: opportunity.id,
    });

    const summary = await sync({
      Sent: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: coordinators,
              to: `opp-row-${suffix}@example.com`,
            }),
          },
        ],
      },
    });

    expect(summary).toMatchObject({
      attached: 0,
      opportunityAttached: 1,
      recorded: 0,
    });
  });

  it("adds an email to the row a coordinator logged by hand that day, once", async () => {
    const logged = await createVolunteer(`logged-${suffix}@example.com`);
    const coordinator = await firstSeeded(fastify.db.userRepository);
    const manualRow = (date: string, communicationType?: CommunicationType) =>
      fastify.db.communicationRepository.save({
        contactType: ContactType.TEXT_EMAIL,
        contactMethod: ContactMethodType.EMAIL,
        communicationType,
        date: new Date(date),
        volunteerId: logged.id,
        userId: coordinator.id,
      });
    const sameDay = await manualRow("2026-12-15T07:00:00Z");
    const automatic = await manualRow(
      "2026-12-15T06:00:00Z",
      CommunicationType.STATUS_UPDATE,
    );
    const dayBefore = await manualRow("2026-12-14T22:00:00Z");
    const mail = (subject: string) =>
      raw({ from: coordinators, to: `logged-${suffix}@example.com`, subject });

    const summary = await sync({
      Sent: {
        uidValidity: "1",
        messages: [
          { uid: 1, source: mail("Erste") },
          { uid: 2, source: mail("Zweite") },
        ],
      },
    });

    expect(summary).toMatchObject({ attached: 1, recorded: 1 });
    const rows = await fastify.db.communicationRepository.find({
      where: { volunteerId: logged.id },
      relations: { email: true },
      order: { id: "ASC" },
    });
    expect(rows).toHaveLength(4);
    const byId = new Map(rows.map((row) => [row.id, row]));
    expect(byId.get(sameDay.id)).toMatchObject({
      userId: coordinator.id,
      email: { subject: "Erste" },
    });
    expect(byId.get(sameDay.id)?.date.toISOString()).toBe(
      "2026-12-15T09:30:00.000Z",
    );
    expect(byId.get(sameDay.id)?.opportunityId).toBeNull();
    expect(byId.get(automatic.id)?.email).toBeNull();
    expect(byId.get(dayBefore.id)?.email).toBeNull();
    expect(rows.at(-1)?.email?.subject).toBe("Zweite");
  });

  it("leaves planned rows alone and lets our own sent email take a logged row before a reply", async () => {
    const address = `planned-${suffix}@example.com`;
    const planner = await createVolunteer(address);
    const coordinator = await firstSeeded(fastify.db.userRepository);
    const row = (remindOn?: string) =>
      fastify.db.communicationRepository.save({
        contactType: ContactType.TEXT_EMAIL,
        contactMethod: ContactMethodType.EMAIL,
        date: new Date("2026-12-15T07:00:00Z"),
        volunteerId: planner.id,
        userId: coordinator.id,
        remindOn,
      });
    const planned = await row("2026-12-22");
    const logged = await row();

    await sync({
      INBOX: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: address,
              to: coordinators,
              subject: "Antwort",
              date: "Tue, 15 Dec 2026 12:00:00 +0100",
            }),
          },
        ],
      },
      Sent: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({ from: coordinators, to: address, subject: "Frage" }),
          },
        ],
      },
    });

    const rows = await fastify.db.communicationRepository.find({
      where: { volunteerId: planner.id },
      relations: { email: true },
    });
    const byId = new Map(rows.map((one) => [one.id, one]));
    expect(byId.get(planned.id)?.email).toBeNull();
    expect(byId.get(logged.id)?.email?.subject).toBe("Frage");
    expect(rows).toHaveLength(3);
  });

  it("undoes the claim when the email turns out to be stored already", async () => {
    const address = `rollback-${suffix}@example.com`;
    const owner = await createVolunteer(address);
    const coordinator = await firstSeeded(fastify.db.userRepository);
    const messageId = `<rollback-${suffix}@example.com>`;
    const mail = raw({ from: coordinators, to: address, messageId });
    await sync({
      Sent: { uidValidity: "1", messages: [{ uid: 1, source: mail }] },
    });
    const manual = await fastify.db.communicationRepository.save({
      contactType: ContactType.TEXT_EMAIL,
      contactMethod: ContactMethodType.EMAIL,
      date: new Date("2026-12-15T07:00:00Z"),
      volunteerId: owner.id,
      userId: coordinator.id,
    });
    await fastify.db.mailboxSyncStateRepository.delete({
      mailbox: coordinators,
    });
    const original = fastify.db.emailMessageRepository.existsBy.bind(
      fastify.db.emailMessageRepository,
    );
    fastify.db.emailMessageRepository.existsBy = async () => false;
    try {
      const summary = await sync({
        Sent: { uidValidity: "1", messages: [{ uid: 1, source: mail }] },
      });
      expect(summary).toMatchObject({ duplicate: 1, attached: 0 });
    } finally {
      fastify.db.emailMessageRepository.existsBy = original;
    }
    const after = await fastify.db.communicationRepository.findOne({
      where: { id: manual.id },
      relations: { email: true },
    });
    expect(after?.email).toBeNull();
    expect(after?.date.toISOString()).toBe("2026-12-15T07:00:00.000Z");
  });

  it("skips mail without a volunteer, internal forwards and NGO-owned volunteers", async () => {
    const summary = await sync({
      INBOX: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: `stranger-${suffix}@example.com`,
              to: coordinators,
            }),
          },
          {
            uid: 2,
            source: raw({
              from: volunteerBox,
              to: coordinators,
              subject: "Fwd: Frage",
            }),
          },
          { uid: 3, source: raw({ from: ngoOwnedEmail, to: coordinators }) },
        ],
      },
    });
    expect(summary).toEqual({
      read: 3,
      recorded: 0,
      duplicate: 0,
      noVolunteer: 3,
      ownCopy: 0,
      attached: 0,
      opportunityRecorded: 0,
      opportunityAttached: 0,
      failed: 0,
    });
  });

  it("gives mail without a Message-ID a stable key, so a rerun adds nothing", async () => {
    const mail = raw({
      from: volunteerEmail,
      to: coordinators,
      messageId: null,
    });
    const folders = {
      INBOX: { uidValidity: "1", messages: [{ uid: 1, source: mail }] },
    };
    await sync(folders);
    await fastify.db.mailboxSyncStateRepository.delete({
      mailbox: coordinators,
    });
    const rerun = await sync(folders);

    expect(rerun).toMatchObject({ read: 1, duplicate: 1, recorded: 0 });
    const emails = await emailsOf(volunteer.id);
    expect(emails).toHaveLength(1);
    expect(emails[0].messageId).toMatch(
      /^<generated-[0-9a-f]{64}@need4deed\.org>$/,
    );
  });

  it("keeps the generated key stable when the Date header can't be read", async () => {
    const mail = raw({
      from: volunteerEmail,
      to: coordinators,
      messageId: null,
      date: "garbage",
    });
    const folders = {
      INBOX: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: mail,
            receivedAt: new Date("2025-03-01T08:00:00.000Z"),
          },
        ],
      },
    };
    await sync(folders);
    await fastify.db.mailboxSyncStateRepository.delete({
      mailbox: coordinators,
    });
    expect(await sync(folders)).toMatchObject({ duplicate: 1, recorded: 0 });
    expect((await emailsOf(volunteer.id))[0].sentAt.toISOString()).toBe(
      "2025-03-01T08:00:00.000Z",
    );
  });

  it("reads only new mail on the next run, and volunteer@ only once", async () => {
    const one = {
      uid: 1,
      source: raw({ from: volunteerEmail, to: coordinators }),
    };
    const two = {
      uid: 2,
      source: raw({ from: volunteerEmail, to: coordinators }),
    };
    await sync({ INBOX: { uidValidity: "1", messages: [one] } });
    const next = await sync({
      INBOX: { uidValidity: "1", messages: [one, two] },
    });
    expect(next).toMatchObject({ read: 1, recorded: 1 });

    const three = {
      uid: 1,
      source: raw({ from: volunteerEmail, to: volunteerBox }),
    };
    const four = {
      uid: 2,
      source: raw({ from: volunteerEmail, to: volunteerBox }),
    };
    const imported = await sync(
      { INBOX: { uidValidity: "9", messages: [three] } },
      volunteerBox,
      true,
    );
    const again = await sync(
      { INBOX: { uidValidity: "9", messages: [three, four] } },
      volunteerBox,
      true,
    );
    expect(imported).toMatchObject({ read: 1, recorded: 1 });
    expect(again).toMatchObject({ read: 0, recorded: 0 });
  });

  it("counts an email that can't be recorded and goes on with the next", async () => {
    const original = fastify.db.emailMessageRepository.existsBy.bind(
      fastify.db.emailMessageRepository,
    );
    let calls = 0;
    fastify.db.emailMessageRepository.existsBy = async (where) => {
      calls += 1;
      if (calls === 1) {
        throw new Error("db hiccup");
      }
      return original(where);
    };
    const first = raw({ from: volunteerEmail, to: coordinators });
    const second = raw({ from: volunteerEmail, to: coordinators });
    try {
      const summary = await sync({
        INBOX: {
          uidValidity: "1",
          messages: [
            { uid: 1, source: first },
            { uid: 2, source: second },
          ],
        },
      });
      expect(summary).toMatchObject({ read: 2, recorded: 1, failed: 1 });
    } finally {
      fastify.db.emailMessageRepository.existsBy = original;
    }
    const retried = await sync({
      INBOX: {
        uidValidity: "1",
        messages: [
          { uid: 1, source: first },
          { uid: 2, source: second },
        ],
      },
    });
    expect(retried).toMatchObject({ read: 2, recorded: 1, duplicate: 1 });
  });

  it("leaves an import folder open when an email failed, so the next import run retries it", async () => {
    const original = fastify.db.emailMessageRepository.existsBy.bind(
      fastify.db.emailMessageRepository,
    );
    fastify.db.emailMessageRepository.existsBy = async () => {
      throw new Error("db hiccup");
    };
    const folders = {
      INBOX: {
        uidValidity: "1",
        messages: [
          { uid: 1, source: raw({ from: volunteerEmail, to: volunteerBox }) },
        ],
      },
    };
    try {
      expect(await sync(folders, volunteerBox, true)).toMatchObject({
        failed: 1,
      });
    } finally {
      fastify.db.emailMessageRepository.existsBy = original;
    }
    expect(await sync(folders, volunteerBox, true)).toMatchObject({
      recorded: 1,
    });
    expect(await sync(folders, volunteerBox, true)).toMatchObject({ read: 0 });
  });

  it("holds the folder on a dropped connection, passes a mail Postgres rejects", async () => {
    const original = fastify.db.emailMessageRepository.existsBy.bind(
      fastify.db.emailMessageRepository,
    );
    const runWith = async (driverError: object) => {
      await fastify.db.mailboxSyncStateRepository.delete({
        mailbox: coordinators,
      });
      fastify.db.emailMessageRepository.existsBy = async () => {
        throw new QueryFailedError("SELECT", [], driverError as Error);
      };
      try {
        await sync({
          INBOX: {
            uidValidity: "1",
            messages: [
              {
                uid: 1,
                source: raw({ from: volunteerEmail, to: coordinators }),
              },
            ],
          },
        });
      } finally {
        fastify.db.emailMessageRepository.existsBy = original;
      }
      return fastify.db.mailboxSyncStateRepository.findOneBy({
        mailbox: coordinators,
        folder: "INBOX",
      });
    };
    expect(
      (await runWith(Object.assign(new Error("EPIPE"), { code: "EPIPE" })))
        ?.lastUid,
    ).toBe(0);
    expect(
      (
        await runWith(
          Object.assign(new Error("index row size"), {
            code: "54000",
            severity: "ERROR",
          }),
        )
      )?.lastUid,
    ).toBe(1);
  });

  it("drops NUL characters that Postgres can't store", async () => {
    const summary = await sync({
      INBOX: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: volunteerEmail,
              to: coordinators,
              body: "Hallo\u0000Welt",
            }),
          },
        ],
      },
    });
    expect(summary).toMatchObject({ recorded: 1, failed: 0 });
    expect((await emailsOf(volunteer.id))[0].text).toBe("HalloWelt");
  });

  it("keeps a reply on the thread's volunteer when two volunteers share the address", async () => {
    const twin = await createVolunteer(volunteerEmail);
    const original = `<twin-${suffix}@need4deed.org>`;
    const communication = await fastify.db.communicationRepository.save({
      contactType: ContactType.TEXT_EMAIL,
      contactMethod: ContactMethodType.EMAIL,
      volunteerId: twin.id,
    });
    await fastify.db.emailMessageRepository.save({
      communicationId: communication.id,
      direction: "sent",
      messageId: original,
      subject: "Hallo",
      text: "Hallo",
      fromAddress: coordinators,
      toAddresses: [volunteerEmail],
      ccAddresses: [],
      mailbox: coordinators,
      sentAt: new Date(),
    });
    await sync({
      INBOX: {
        uidValidity: "1",
        messages: [
          {
            uid: 1,
            source: raw({
              from: volunteerEmail,
              to: coordinators,
              inReplyTo: original,
            }),
          },
        ],
      },
    });
    expect(await emailsOf(twin.id)).toHaveLength(2);
    expect(await emailsOf(volunteer.id)).toHaveLength(0);
  });

  it("starts a folder over when its UIDVALIDITY changed, without duplicates", async () => {
    const mail = {
      uid: 5,
      source: raw({ from: volunteerEmail, to: coordinators }),
    };
    await sync({ INBOX: { uidValidity: "1", messages: [mail] } });
    const renumbered = await sync({
      INBOX: { uidValidity: "2", messages: [{ ...mail, uid: 1 }] },
    });
    expect(renumbered).toMatchObject({ read: 1, duplicate: 1 });
  });
});
