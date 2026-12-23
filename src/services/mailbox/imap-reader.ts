import { ImapFlow } from "imapflow";
import logger from "../../logger";

export interface MailboxMessage {
  uid: number;
  source: Buffer;
  receivedAt?: Date;
}

export interface MailboxFolder {
  path: string;
  isSent: boolean;
}

export interface MailboxReader {
  folders(): Promise<MailboxFolder[]>;
  open(folder: string): Promise<{ uidValidity: string }>;
  messagesAfter(lastUid: number): AsyncIterable<MailboxMessage>;
  close(): Promise<void>;
}

export interface ImapAccount {
  host: string;
  port: number;
  user: string;
  password: string;
}

const FETCH_WINDOW = 100;

const SKIPPED_SPECIAL_USE = new Set(["\\Drafts", "\\Trash", "\\Junk"]);
const SKIPPED_NAMES = new Set(["drafts", "trash", "spam", "junk"]);
const SENT_NAMES = new Set(["sent", "sent items", "sent messages", "gesendet"]);

const folderName = (path: string) =>
  (path.split(/[./]/).pop() ?? path).toLowerCase();

export function isSentFolder({
  path,
  specialUse,
}: {
  path: string;
  specialUse?: string;
}): boolean {
  return specialUse === "\\Sent" || SENT_NAMES.has(folderName(path));
}

export function isReadFolder({
  path,
  specialUse,
  flags,
}: {
  path: string;
  specialUse?: string;
  flags?: Set<string>;
}): boolean {
  if (flags?.has("\\Noselect")) {
    return false;
  }
  if (specialUse && SKIPPED_SPECIAL_USE.has(specialUse)) {
    return false;
  }
  return !SKIPPED_NAMES.has(folderName(path));
}

export async function openImapReader({
  host,
  port,
  user,
  password,
}: ImapAccount): Promise<MailboxReader> {
  const client = new ImapFlow({
    host,
    port,
    secure: port === 993,
    auth: { user, pass: password },
    logger: false,
  });
  client.on("error", (err: Error & { code?: string }) => {
    logger.error(`mailbox sync: IMAP connection error ${err.code ?? err.name}`);
  });
  await client.connect();
  let openedCount = 0;

  return {
    async folders() {
      const list = await client.list();
      return list
        .filter(isReadFolder)
        .map((folder) => ({ path: folder.path, isSent: isSentFolder(folder) }));
    },
    async open(folder) {
      const mailbox = await client.mailboxOpen(folder, { readOnly: true });
      openedCount = mailbox.exists;
      return { uidValidity: String(mailbox.uidValidity) };
    },
    async *messagesAfter(lastUid) {
      if (openedCount === 0) {
        return;
      }
      const uids = (
        await client.fetchAll(`${lastUid + 1}:*`, { uid: true }, { uid: true })
      )
        .map(({ uid }) => uid)
        .filter((uid) => uid > lastUid)
        .sort((a, b) => a - b);
      for (let start = 0; start < uids.length; start += FETCH_WINDOW) {
        for await (const message of client.fetch(
          uids.slice(start, start + FETCH_WINDOW).join(","),
          { uid: true, source: true, internalDate: true },
          { uid: true },
        )) {
          if (message.source) {
            yield {
              uid: message.uid,
              source: message.source,
              receivedAt:
                message.internalDate instanceof Date &&
                !Number.isNaN(message.internalDate.getTime())
                  ? message.internalDate
                  : undefined,
            };
          }
        }
      }
    },
    async close() {
      await client.logout().catch(() => undefined);
    },
  };
}
