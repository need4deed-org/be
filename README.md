# Awesome Project Build with TypeORM

Steps to run this project:

1. Run `npm i` command
2. Setup database settings inside `data-source.ts` file
3. Run `npm start` command

## Running tests

The suite runs against a real Postgres. The easiest way to run it is the throwaway test DB (needs Docker):

```bash
yarn test:db:up && yarn test:db:seed && yarn test:db
yarn test:db:down
```

See the Testing section of [CLAUDE.md](CLAUDE.md) for details.

## Testing the mailbox sync on dev

Dev never reads the real coordinators@ or volunteer@ mailboxes. It reads one staging mailbox,
`dev@need4deed.org` (`test@need4deed.org` is its alias, which also gets dev's dry-run emails),
every 10 minutes (`CRON_SCHEDULE_MAILBOX_SYNC`).

1. Register on dev.need4deed.org as a volunteer with your own email address.
2. To test attaching: as a coordinator, log an email contact (method email) for that volunteer by hand today, with no type and no reminder.
3. Write from your address to test@need4deed.org, then reply from dev@need4deed.org.
4. Within 10 minutes both emails show in the volunteer's communication tracker. The first one the sync reads (your dev@ reply, if both arrive in the same run) is attached to the row from step 2; the other is a new row.

Only mail whose other party is a dev volunteer is stored. The rest of dev@ is counted as
"without a volunteer" and dropped, and dry-run copies from coordinators@ are skipped.
