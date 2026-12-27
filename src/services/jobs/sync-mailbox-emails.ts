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

const describe = (mailbox: string, s: MailboxSyncSummary) =>
  `${mailbox}: ${s.read} read, ${s.recorded} recorded, ${s.attached} added to rows logged by hand, ${s.duplicate} already there, ${s.noVolunteer} without a volunteer, ${s.ownCopy} copies of our own mail outside Sent skipped, ${s.failed} failed`;

export async function syncMailboxEmails(
  fastify: FastifyInstance,
  mailboxes: MailboxAccount[] = configuredMailboxes(),
  openReader: OpenReader = openFromEnv,
  { reportIdle = true }: { reportIdle?: boolean } = {},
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
  const lines: string[] = [];
  let isIdle = true;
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
        lines.push(describe(account.user, summary));
        isIdle &&= summary.read === 0;
      } finally {
        await reader.close();
      }
    } catch (err) {
      logger.error(
        `mailbox sync: ${account.user} failed: ${err instanceof Error ? err.message : "error"}`,
      );
      lines.push(`${account.user}: failed, see the logs`);
      isIdle = false;
    }
  }
  const report = `Mailbox sync: ${lines.join("; ")}`;
  logger.info(report);
  if (isIdle && !reportIdle) {
    return;
  }
  await fastify.notify.activity(report).catch(() => undefined);
}
