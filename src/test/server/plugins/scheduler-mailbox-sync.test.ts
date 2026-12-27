import { FastifyInstance } from "fastify";
import cron from "node-cron";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { dataSource } from "../../../data/data-source";
import { createServer } from "../../../server";
import { MAILBOX_SYNC_LOCK_ID } from "../../../server/plugins/scheduler-daily";
import * as scanStalePending from "../../../services/jobs/scan-stale-pending";
import * as syncMailboxEmails from "../../../services/jobs/sync-mailbox-emails";

const MAILBOX_SYNC = "*/10 * * * *";

vi.setConfig({ testTimeout: 30_000, hookTimeout: 30_000 });

describe("extra mailbox sync schedule", () => {
  let fastify: FastifyInstance;
  const callbacks = new Map<string, () => Promise<void>>();
  const sync = vi
    .spyOn(syncMailboxEmails, "syncMailboxEmails")
    .mockResolvedValue(undefined);
  const scan = vi
    .spyOn(scanStalePending, "scanStalePending")
    .mockResolvedValue(undefined);

  beforeAll(async () => {
    vi.stubEnv("CRON_SCHEDULE_MAILBOX_SYNC", MAILBOX_SYNC);
    const schedule = vi.spyOn(cron, "schedule");
    fastify = await createServer({ scheduler: true });
    await fastify.ready();
    for (const [expression, callback] of schedule.mock.calls) {
      callbacks.set(expression as string, callback as () => Promise<void>);
    }
  });

  beforeEach(() => {
    sync.mockClear();
    scan.mockClear();
  });

  afterAll(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fastify?.close();
  });

  it("runs only the mailbox sync, reporting to Slack only when something happened", async () => {
    await callbacks.get(MAILBOX_SYNC)!();

    expect(sync).toHaveBeenCalledTimes(1);
    expect(sync.mock.calls[0][3]).toEqual({ reportIdle: false });
    expect(scan).not.toHaveBeenCalled();
  });

  it("skips a run while another one holds the mailbox sync lock", async () => {
    const holder = dataSource.createQueryRunner();
    await holder.connect();
    try {
      await holder.query("SELECT pg_advisory_lock($1)", [MAILBOX_SYNC_LOCK_ID]);
      await callbacks.get(MAILBOX_SYNC)!();
      expect(sync).not.toHaveBeenCalled();
    } finally {
      await holder.query("SELECT pg_advisory_unlock($1)", [
        MAILBOX_SYNC_LOCK_ID,
      ]);
      await holder.release();
    }
  });
});
