import { FastifyInstance } from "fastify";
import { In, IsNull, LessThan, MoreThan } from "typeorm";
import User from "../../data/entity/user.entity";
import logger from "../../logger";
import { deletePendingUser } from "../../server/utils/data/assert-email-available";
import { reportCronFailure } from "./report-cron-failure";

export const UNVERIFIED_REGISTRATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const JOB = "pruneUnverifiedRegistrations";

export interface PruneUnverifiedRegistrationsScope {
  now?: Date;
  userIds?: number[];
  batchSize?: number;
}

// only self-registrations whose Person still has no email: that Person is created email-less and gets it at verification
export async function pruneUnverifiedRegistrations(
  fastify: FastifyInstance,
  {
    now = new Date(),
    userIds,
    batchSize = 500,
  }: PruneUnverifiedRegistrationsScope = {},
): Promise<number> {
  const cutoff = new Date(now.getTime() - UNVERIFIED_REGISTRATION_RETENTION_MS);
  const manager = fastify.db.userRepository.manager;
  const failed: number[] = [];
  let pruned = 0;
  let afterId = 0;
  for (;;) {
    const batch = await manager.find(User, {
      where: {
        id: userIds
          ? In(userIds.filter((id) => id > afterId))
          : MoreThan(afterId),
        isActive: false,
        deactivatedAt: IsNull(),
        createdAt: LessThan(cutoff),
        person: { email: IsNull() },
      },
      relations: ["person"],
      order: { id: "ASC" },
      take: batchSize,
    });
    for (const user of batch) {
      try {
        const deleted = await manager.transaction((tx) =>
          deletePendingUser(tx, user),
        );
        pruned += deleted ? 1 : 0;
      } catch (err) {
        failed.push(user.id);
        logger.warn(
          `${JOB}: user ${user.id} not pruned: ${err instanceof Error ? err.message : err}`,
        );
      }
    }
    if (batch.length < batchSize) {
      break;
    }
    afterId = batch[batch.length - 1].id;
  }
  if (failed.length) {
    await reportCronFailure(
      fastify,
      JOB,
      `${failed.length} user(s) (${failed.slice(0, 20).join(", ")})`,
      new Error("delete failed; see logs"),
      "not pruned",
    ).catch((err) => logger.error(`${JOB}: failure alert not sent: ${err}`));
  }
  logger.info(`scheduler: pruned ${pruned} unverified registrations`);
  return pruned;
}
