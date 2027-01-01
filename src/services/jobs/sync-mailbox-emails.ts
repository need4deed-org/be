import { FastifyInstance } from "fastify";
import { emailFromNotify, emailFromVolunteer } from "../../config/constants";
import logger from "../../logger";
import { Env } from "../../server/utils";
import { MailboxReader, openImapReader } from "../mailbox/imap-reader";
import { MailboxSyncSummary, syncMailbox } from "../mailbox/sync-mailbox";

interface MailboxAccount {
  user: string;
  password: string;
  importOnly: boolean;
}

export function configuredMailboxes(env: Env = process.env): MailboxAccount[] {
  return [
    {
      user: env.IMAP_COORDINATORS_USER ?? "",
      password: env.IMAP_COORDINATORS_PASS ?? "",
      importOnly: false,
    },
    {
      user: env.IMAP_VOLUNTEER_USER ?? "",
      password: env.IMAP_VOLUNTEER_PASS ?? "",
      importOnly: true,
    },
  ].filter(({ user, password }) => user && password);
}

type OpenReader = (account: MailboxAccount) => Promise<MailboxReader>;

const openFromEnv: OpenReader = ({ user, password }) =>
  openImapReader({
    host: process.env.IMAP_HOST || "mail.infomaniak.com",
    port: Number(process.env.IMAP_PORT) || 993,
    user,
    password,
  });

const describeCounts = (mailbox: string, counts: [number, string][]) => {
  const happened = counts.filter(([count]) => count > 0);
  return happened.length
    ? [
        `${mailbox}: ${happened.map(([count, label]) => `${count} ${label}`).join(", ")}`,
      ]
    : [];
};

const describeVolunteers = (mailbox: string, s: MailboxSyncSummary) =>
  describeCounts(mailbox, [
    [s.read, "read"],
    [s.recorded, "recorded"],
    [s.attached, "added to rows logged by hand"],
    [s.duplicate, "already there"],
    [s.noVolunteer, "without a volunteer"],
    [s.ownCopy, "copies of our own mail outside Sent skipped"],
    [s.failed, "failed"],
  ]);

const describeOpportunities = (mailbox: string, s: MailboxSyncSummary) =>
  describeCounts(mailbox, [
    [s.opportunityRecorded, "recorded"],
    [s.opportunityAttached, "added to rows logged by hand"],
  ]);

export async function syncMailboxEmails(
  fastify: FastifyInstance,
  mailboxes: MailboxAccount[] = configuredMailboxes(),
  openReader: OpenReader = openFromEnv,
): Promise<void> {
  if (mailboxes.length === 0) {
    logger.info("mailbox sync: no IMAP credentials, nothing to read");
    return;
  }
  const normalized = (addresses: string[]) =>
    new Set(addresses.map((address) => address.trim().toLowerCase()));
  const ownAddresses = normalized([
    emailFromNotify,
    emailFromVolunteer,
    ...mailboxes.map(({ user }) => user),
  ]);
  const sentOnlyAddresses = normalized([
    emailFromNotify,
    ...mailboxes
      .filter(({ importOnly }) => !importOnly)
      .map(({ user }) => user),
  ]);
  const volunteerLines: string[] = [];
  const opportunityLines: string[] = [];
  for (const account of mailboxes) {
    try {
      const reader = await openReader(account);
      try {
        const summary = await syncMailbox(fastify, reader, {
          mailbox: account.user.toLowerCase(),
          ownAddresses,
          sentOnlyAddresses,
          importOnly: account.importOnly,
        });
        volunteerLines.push(...describeVolunteers(account.user, summary));
        opportunityLines.push(...describeOpportunities(account.user, summary));
      } finally {
        await reader.close();
      }
    } catch (err) {
      logger.error(
        `mailbox sync: ${account.user} failed: ${err instanceof Error ? err.message : "error"}`,
      );
      volunteerLines.push(`${account.user}: failed, see the logs`);
    }
  }
  const reports = [
    ...(volunteerLines.length
      ? [`Mailbox sync, volunteers: ${volunteerLines.join("; ")}`]
      : []),
    ...(opportunityLines.length
      ? [`Mailbox sync, opportunities: ${opportunityLines.join("; ")}`]
      : []),
  ];
  if (reports.length === 0) {
    logger.info("mailbox sync: nothing new");
    return;
  }
  reports.forEach((report) => logger.info(report));
  for (const report of reports) {
    await fastify.notify.arrival(report).catch(() => undefined);
  }
}
