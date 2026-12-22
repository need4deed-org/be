import { ImapFlow } from "imapflow";

export interface MailboxMessage {
  uid: number;
  source: Buffer;
}

export interface MailboxReader {
  folders(): Promise<string[]>;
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

const SKIPPED_SPECIAL_USE = new Set(["\\Drafts", "\\Trash", "\\Junk"]);
const SKIPPED_NAMES = new Set(["drafts", "trash", "spam", "junk"]);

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
  const name = path.split(/[./]/).pop() ?? path;
  return !SKIPPED_NAMES.has(name.toLowerCase());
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
  await client.connect();
  let openedCount = 0;

  return {
    async folders() {
      const list = await client.list();
      return list.filter(isReadFolder).map(({ path }) => path);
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
      for await (const message of client.fetch(
        `${lastUid + 1}:*`,
        { uid: true, source: true },
        { uid: true },
      )) {
        if (message.uid > lastUid && message.source) {
          yield { uid: message.uid, source: message.source };
        }
      }
    },
    async close() {
      await client.logout().catch(() => undefined);
    },
  };
}
