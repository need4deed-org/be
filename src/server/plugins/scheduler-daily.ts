import { FastifyInstance } from "fastify";
import fp from "fastify-plugin";
import { berlinToday, isWorkingDay } from "need4deed-sdk";
import cron from "node-cron";
import { berlinTimeZone } from "../../config";
import logger from "../../logger";
import { activateDueOnetimers } from "../../services/jobs/activate-due-onetimers";
import { countScheduledHours } from "../../services/jobs/count-scheduled-hours";
import { eraseAccompaniedContact } from "../../services/jobs/erase-accompanied-contact";
import { pruneRefreshSessions } from "../../services/jobs/prune-refresh-sessions";
import { pruneUnverifiedRegistrations } from "../../services/jobs/prune-unverified-registrations";
import {
  recordStatisticsSnapshots,
  recordStatisticsStatusEvents,
} from "../../services/jobs/record-statistics-events";
import { releaseLapsedOnetimerEngagement } from "../../services/jobs/release-lapsed-onetimer-engagement";
import { scanAccompanyNotFound } from "../../services/jobs/scan-accompany-not-found";
import { scanCheckIns } from "../../services/jobs/scan-check-ins";
import { scanExpiredOnetimers } from "../../services/jobs/scan-expired-onetimers";
import { scanPostMatchCheckup } from "../../services/jobs/scan-post-match-checkup";
import { scanRegularUpdate } from "../../services/jobs/scan-regular-update";
import { scanStalePending } from "../../services/jobs/scan-stale-pending";
import { sendCommunicationReminders } from "../../services/jobs/send-communication-reminders";
import { syncMailboxEmails } from "../../services/jobs/sync-mailbox-emails";
import { runNamedCronJobs, runWithAdvisoryLock } from "../utils";

const SCHEDULER_LOCK_ID = 20240707;
const ACCOMPANY_NOT_FOUND_LOCK_ID = 20261020;
export const MAILBOX_SYNC_LOCK_ID = 20261227;

const CRON_SCHEDULE_DAILY = process.env.CRON_SCHEDULE_DAILY || "0 6 * * *";
const CRON_SCHEDULE_ACCOMPANY_NOT_FOUND =
  process.env.CRON_SCHEDULE_ACCOMPANY_NOT_FOUND || "0 10 * * *";

async function schedulerDailyPlugin(fastify: FastifyInstance): Promise<void> {
  const syncMailboxOnce = async (reportIdle: boolean) => {
    await runWithAdvisoryLock(
      () => syncMailboxEmails(fastify, undefined, undefined, { reportIdle }),
      MAILBOX_SYNC_LOCK_ID,
    );
  };

  const task = cron.schedule(
    CRON_SCHEDULE_DAILY,
    async () => {
      try {
        logger.info("scheduler: running daily scans");

        await runWithAdvisoryLock(
          () =>
            runNamedCronJobs(
              [
                {
                  name: "recordStatisticsSnapshots",
                  run: () => recordStatisticsSnapshots(fastify),
                },
                {
                  name: "recordStatisticsStatusEvents",
                  run: () => recordStatisticsStatusEvents(fastify),
                },
                {
                  name: "activateDueOnetimers",
                  run: () => activateDueOnetimers(fastify),
                },
                {
                  name: "scanExpiredOnetimers",
                  run: () => scanExpiredOnetimers(fastify),
                },
                {
                  name: "releaseLapsedOnetimerEngagement",
                  run: () => releaseLapsedOnetimerEngagement(fastify),
                },
                {
                  name: "scanStalePending",
                  run: () => scanStalePending(fastify),
                },
                {
                  name: "scanPostMatchCheckup",
                  run: () => scanPostMatchCheckup(fastify),
                },
                {
                  name: "scanRegularUpdate",
                  run: () => scanRegularUpdate(fastify),
                },
                {
                  name: "countScheduledHours",
                  run: async () => {
                    await countScheduledHours(fastify);
                  },
                },
                {
                  name: "scanCheckIns",
                  run: async () => {
                    await scanCheckIns(fastify);
                  },
                },
                {
                  name: "sendCommunicationReminders",
                  run: async () => {
                    await sendCommunicationReminders(fastify);
                  },
                },
                {
                  name: "pruneRefreshSessions",
                  run: () => pruneRefreshSessions(fastify),
                },
                {
                  name: "eraseAccompaniedContact",
                  run: () => eraseAccompaniedContact(fastify),
                },
                {
                  name: "pruneUnverifiedRegistrations",
                  run: async () => {
                    await pruneUnverifiedRegistrations(fastify);
                  },
                },
                {
                  name: "syncMailboxEmails",
                  run: () => syncMailboxOnce(true),
                },
              ],
              { sequential: true },
            ),
          SCHEDULER_LOCK_ID,
        );
      } catch (err) {
        logger.error(
          { err },
          "scheduler: unhandled error in daily cron callback",
        );
      }
    },
    { timezone: berlinTimeZone },
  );
  const tasks = [task];
  fastify.addHook("onClose", () => tasks.forEach((t) => t.stop()));

  const mailboxSyncSchedule = process.env.CRON_SCHEDULE_MAILBOX_SYNC;
  if (mailboxSyncSchedule && !cron.validate(mailboxSyncSchedule)) {
    logger.error(
      { schedule: mailboxSyncSchedule },
      "scheduler: CRON_SCHEDULE_MAILBOX_SYNC is not a valid cron expression — extra mailbox sync not scheduled",
    );
  } else if (mailboxSyncSchedule) {
    tasks.push(
      cron.schedule(
        mailboxSyncSchedule,
        async () => {
          try {
            await syncMailboxOnce(false);
          } catch (err) {
            logger.error(
              { err },
              "scheduler: unhandled error in mailbox sync cron callback",
            );
          }
        },
        { timezone: berlinTimeZone },
      ),
    );
  }

  if (!cron.validate(CRON_SCHEDULE_ACCOMPANY_NOT_FOUND)) {
    logger.error(
      { schedule: CRON_SCHEDULE_ACCOMPANY_NOT_FOUND },
      "scheduler: CRON_SCHEDULE_ACCOMPANY_NOT_FOUND is not a valid cron expression — accompany-not-found scan not scheduled",
    );
    return;
  }

  const accompanyNotFoundTask = cron.schedule(
    CRON_SCHEDULE_ACCOMPANY_NOT_FOUND,
    async () => {
      try {
        if (!isWorkingDay(berlinToday())) {
          return;
        }
        await runWithAdvisoryLock(
          () =>
            runNamedCronJobs(
              [
                {
                  name: "recordStatisticsStatusEvents",
                  run: () => recordStatisticsStatusEvents(fastify),
                },
                {
                  name: "scanAccompanyNotFound",
                  run: () => scanAccompanyNotFound(fastify),
                },
              ],
              { sequential: true },
            ),
          ACCOMPANY_NOT_FOUND_LOCK_ID,
        );
      } catch (err) {
        logger.error(
          { err },
          "scheduler: unhandled error in accompany-not-found cron callback",
        );
      }
    },
    { timezone: berlinTimeZone },
  );
  tasks.push(accompanyNotFoundTask);
}

export default fp(schedulerDailyPlugin, {
  name: "scheduler-daily",
  dependencies: ["typeorm-plugin", "notify"],
});
