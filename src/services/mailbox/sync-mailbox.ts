import { createHash } from "node:crypto";
import { FastifyInstance } from "fastify";
import { AddressObject, ParsedMail, simpleParser } from "mailparser";
import { ContactMethodType, ContactType } from "need4deed-sdk";
import { EntityManager, In, QueryFailedError } from "typeorm";
import { berlinTimeZone, DeactivatedVolunteerError } from "../../config";
import Communication from "../../data/entity/communication.entity";
import EmailMessage from "../../data/entity/email-message.entity";
import MailboxSyncState from "../../data/entity/mailbox-sync-state.entity";
import logger from "../../logger";
import { assertVolunteerNotErased } from "../../server/utils/data/is-volunteer-deactivated";
import { resolveNeed4deedAgentId } from "../../server/utils/data/need4deed-agent";
import { withoutQuotedHistory } from "./email-text";
import { MailboxReader } from "./imap-reader";

export interface MailboxSyncSummary {
  read: number;
  recorded: number;
  duplicate: number;
  noVolunteer: number;
  ownCopy: number;
  attached: number;
  opportunityRecorded: number;
  opportunityAttached: number;
  failed: number;
}

export const emptySummary = (): MailboxSyncSummary => ({
  read: 0,
  recorded: 0,
  duplicate: 0,
  noVolunteer: 0,
  ownCopy: 0,
  attached: 0,
  opportunityRecorded: 0,
  opportunityAttached: 0,
  failed: 0,
});

const CHECKPOINT_EVERY = 100;

type Outcome =
  | "recorded"
  | "attached"
  | "opportunityRecorded"
  | "opportunityAttached"
  | "duplicate"
  | "noVolunteer"
  | "ownCopy";

interface SyncContext {
  mailbox: string;
  isSentFolder: boolean;
  ownAddresses: Set<string>;
  sentOnlyAddresses: Set<string>;
  volunteerByEmail: () => Promise<Map<string, number[]>>;
}

const addressesOf = (field?: AddressObject | AddressObject[]): string[] =>
  (Array.isArray(field) ? field : field ? [field] : [])
    .flatMap(({ value }) => value)
    .map(({ address }) => address?.trim().toLowerCase())
    .filter((address): address is string => Boolean(address));

const referencesOf = (parsed: ParsedMail): string[] => [
  ...(parsed.inReplyTo ? [parsed.inReplyTo] : []),
  ...(Array.isArray(parsed.references)
    ? parsed.references
    : parsed.references
      ? [parsed.references]
      : []),
];

function fallbackMessageId(
  from: string,
  to: string[],
  cc: string[],
  rawDate: string,
  subject: string,
): string {
  const hash = createHash("sha256")
    .update([from, to.join(","), cc.join(","), rawDate, subject].join("|"))
    .digest("hex");
  return `<generated-${hash}@need4deed.org>`;
}

export async function loadVolunteerEmails(
  fastify: FastifyInstance,
): Promise<Map<string, number[]>> {
  const manager = fastify.db.volunteerRepository.manager;
  const need4deedAgentId = await resolveNeed4deedAgentId(manager);
  const rows: { id: number; email: string }[] = await manager.query(
    `SELECT v.id, lower(trim(p.email)) AS email
       FROM volunteer v JOIN person p ON p.id = v.person_id
      WHERE p.email IS NOT NULL AND trim(p.email) <> ''
        AND (v.owner_agent_id IS NULL OR v.owner_agent_id = $1)
      ORDER BY v.id`,
    [need4deedAgentId],
  );
  const byEmail = new Map<string, number[]>();
  rows.forEach(({ id, email }) => {
    byEmail.set(email, [...(byEmail.get(email) ?? []), Number(id)]);
  });
  return byEmail;
}

async function findTarget(
  fastify: FastifyInstance,
  parsed: ParsedMail,
  {
    from,
    recipients,
    isSent,
  }: { from: string; recipients: string[]; isSent: boolean },
  { volunteerByEmail }: SyncContext,
): Promise<{ volunteerId: number; opportunityId?: number } | null> {
  const byEmail = await volunteerByEmail();
  const addressed = (isSent ? recipients : [from]).flatMap(
    (address) => byEmail.get(address) ?? [],
  );
  const references = referencesOf(parsed);
  if (references.length > 0) {
    const threadEmails = await fastify.db.emailMessageRepository.find({
      where: { messageId: In(references) },
      relations: { communication: true },
      order: { sentAt: "DESC" },
    });
    const fitting = threadEmails.filter(
      ({ communication }) =>
        communication?.volunteerId &&
        (addressed.length === 0 ||
          addressed.includes(communication.volunteerId)),
    );
    const original =
      fitting.find(({ messageId }) => messageId === parsed.inReplyTo) ??
      fitting[0];
    if (original?.communication) {
      return {
        volunteerId: original.communication.volunteerId,
        opportunityId: original.communication.opportunityId ?? undefined,
      };
    }
  }
  return addressed.length > 0 ? { volunteerId: addressed[0] } : null;
}

async function claimManualRow(
  manager: EntityManager,
  {
    volunteerId,
    opportunityId,
  }: { volunteerId: number; opportunityId?: number },
  sentAt: Date,
): Promise<{ id: number; opportunityId: number | null } | null> {
  const [row]: { id: number; opportunity_id: number | null }[] =
    await manager.query(
      `SELECT c.id, c.opportunity_id
       FROM communication c
      WHERE c.volunteer_id = $1
        AND c.contact_type = $2
        AND c.contact_method = $3
        AND c.communication_type IS NULL
        AND c.remind_on IS NULL
        AND ($6::int IS NULL OR c.opportunity_id IS NULL OR c.opportunity_id = $6)
        AND NOT EXISTS (SELECT 1 FROM email_message e WHERE e.communication_id = c.id)
        AND (c.date AT TIME ZONE $4)::date = ($5::timestamptz AT TIME ZONE $4)::date
      ORDER BY c.date, c.id
      LIMIT 1
      FOR UPDATE SKIP LOCKED`,
      [
        volunteerId,
        ContactType.TEXT_EMAIL,
        ContactMethodType.EMAIL,
        berlinTimeZone,
        sentAt,
        opportunityId ?? null,
      ],
    );
  if (!row) {
    return null;
  }
  await manager.query(
    `UPDATE communication
        SET date = $2, opportunity_id = COALESCE(opportunity_id, $3)
      WHERE id = $1`,
    [row.id, sentAt, opportunityId ?? null],
  );
  return { id: row.id, opportunityId: row.opportunity_id };
}

const isUniqueViolation = (err: unknown) =>
  err instanceof QueryFailedError &&
  (err as QueryFailedError & { code?: string }).code === "23505";

class UnreadableEmailError extends Error {
  name = "UnreadableEmailError";
}

const withoutNul = (value: string) => value.replaceAll("\u0000", "");

const RETRYABLE_SQL_STATE = /^(08|25006|40|53|57|58|55P03|XX)/;

const isRetryable = (err: unknown) => {
  if (err instanceof UnreadableEmailError) {
    return false;
  }
  if (err instanceof QueryFailedError) {
    const { severity, code } = err.driverError as {
      severity?: string;
      code?: string;
    };
    return !severity || RETRYABLE_SQL_STATE.test(code ?? "");
  }
  return true;
};

export async function recordEmail(
  fastify: FastifyInstance,
  source: Buffer,
  context: SyncContext,
  receivedAt?: Date,
): Promise<Outcome> {
  const parsed = await simpleParser(source).catch(() => {
    throw new UnreadableEmailError();
  });
  const from = addressesOf(parsed.from)[0] ?? "";
  if (!context.isSentFolder && context.sentOnlyAddresses.has(from)) {
    return "ownCopy";
  }
  const to = addressesOf(parsed.to);
  const cc = addressesOf(parsed.cc);
  const bcc = addressesOf(parsed.bcc);
  const subject = withoutNul(parsed.subject?.trim() ?? "");
  const rawDate =
    parsed.headerLines.find(({ key }) => key === "date")?.line ?? "";
  const messageId =
    parsed.messageId?.trim() ||
    fallbackMessageId(from, to, cc, rawDate, subject);

  if (await fastify.db.emailMessageRepository.existsBy({ messageId })) {
    return "duplicate";
  }

  const isSent = context.ownAddresses.has(from);
  const target = await findTarget(
    fastify,
    parsed,
    { from, recipients: [...to, ...cc, ...bcc], isSent },
    context,
  );
  if (!target) {
    return "noVolunteer";
  }

  const hasReadableDate = !Number.isNaN(
    Date.parse(rawDate.replace(/^date:\s*/i, "")),
  );
  const sentAt =
    (hasReadableDate ? parsed.date : undefined) ?? receivedAt ?? new Date();
  const rawText = withoutNul(parsed.text ?? "");
  const text = referencesOf(parsed).length
    ? withoutQuotedHistory(rawText)
    : rawText.trim();
  let outcome: Outcome = "recorded";
  try {
    await fastify.db.communicationRepository.manager.transaction(
      async (manager) => {
        await assertVolunteerNotErased(manager, target.volunteerId);
        const manual = await claimManualRow(manager, target, sentAt);
        const isAboutOpportunity = Boolean(
          manual?.opportunityId ?? target.opportunityId,
        );
        outcome = manual
          ? isAboutOpportunity
            ? "opportunityAttached"
            : "attached"
          : isAboutOpportunity
            ? "opportunityRecorded"
            : "recorded";
        const communicationId =
          manual?.id ??
          (
            await manager.getRepository(Communication).save(
              new Communication({
                contactType: ContactType.TEXT_EMAIL,
                contactMethod: ContactMethodType.EMAIL,
                date: sentAt,
                volunteerId: target.volunteerId,
                opportunityId: target.opportunityId,
              }),
            )
          ).id;
        await manager.getRepository(EmailMessage).save(
          new EmailMessage({
            communicationId,
            direction: isSent ? "sent" : "received",
            messageId,
            inReplyTo: parsed.inReplyTo ?? null,
            subject,
            text,
            fromAddress: from,
            toAddresses: to,
            ccAddresses: cc,
            mailbox: context.mailbox,
            sentAt,
          }),
        );
      },
    );
  } catch (err) {
    if (isUniqueViolation(err)) {
      return "duplicate";
    }
    if (err instanceof DeactivatedVolunteerError) {
      return "noVolunteer";
    }
    throw err;
  }
  return outcome;
}

export async function syncMailbox(
  fastify: FastifyInstance,
  reader: MailboxReader,
  {
    mailbox,
    ownAddresses,
    sentOnlyAddresses,
    importOnly,
  }: {
    mailbox: string;
    ownAddresses: Set<string>;
    sentOnlyAddresses: Set<string>;
    importOnly: boolean;
  },
): Promise<MailboxSyncSummary> {
  const summary = emptySummary();
  let volunteers: Promise<Map<string, number[]>> | undefined;
  const shared = {
    mailbox,
    ownAddresses,
    sentOnlyAddresses,
    volunteerByEmail: () =>
      (volunteers ??= loadVolunteerEmails(fastify).catch((err) => {
        volunteers = undefined;
        throw err;
      })),
  };
  const folders = (await reader.folders()).sort(
    (a, b) => Number(b.isSent) - Number(a.isSent),
  );
  for (const { path: folder, isSent: isSentFolder } of folders) {
    const context: SyncContext = { ...shared, isSentFolder };
    const states = fastify.db.mailboxSyncStateRepository;
    const state = await states.findOneBy({ mailbox, folder });
    if (importOnly && state) {
      continue;
    }
    const { uidValidity } = await reader.open(folder);
    let lastUid = state?.uidValidity === uidValidity ? state.lastUid : 0;
    let stateId = state?.id;
    let isHeld = false;
    let sinceCheckpoint = 0;
    const checkpoint = async () => {
      const saved = await states.save(
        new MailboxSyncState({
          id: stateId,
          mailbox,
          folder,
          uidValidity,
          lastUid,
          syncedAt: new Date(),
        }),
      );
      stateId = saved.id;
      sinceCheckpoint = 0;
    };
    for await (const { uid, source, receivedAt } of reader.messagesAfter(
      lastUid,
    )) {
      summary.read += 1;
      try {
        summary[await recordEmail(fastify, source, context, receivedAt)] += 1;
      } catch (err) {
        summary.failed += 1;
        isHeld ||= isRetryable(err);
        const code = (err as { code?: unknown }).code;
        logger.error(
          `mailbox sync: ${mailbox} ${folder} uid ${uid} not recorded: ${err instanceof Error ? err.name : "error"}${typeof code === "string" ? ` ${code}` : ""}`,
        );
      }
      if (!isHeld) {
        lastUid = Math.max(lastUid, uid);
        sinceCheckpoint += 1;
        if (!importOnly && sinceCheckpoint >= CHECKPOINT_EVERY) {
          await checkpoint();
        }
      }
    }
    if (!importOnly || !isHeld) {
      await checkpoint();
    }
  }
  return summary;
}
