import { FastifyInstance } from "fastify";
import { In, IsNull, LessThan, MoreThan } from "typeorm";
import User from "../../data/entity/user.entity";
import logger from "../../logger";
import { deletePendingUser } from "../../server/utils/data/assert-email-available";
import { reportCronFailure } from "./report-cron-failure";

export const UNVERIFIED_REGISTRATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const BATCH_SIZE = 500;
const JOB = "pruneUnverifiedRegistrations";

export interface PruneUnverifiedRegistrationsScope {
  now?: Date;
  userIds?: number[];
}

export async function pruneUnverifiedRegistrations(
  fastify: FastifyInstance,
  { now = new Date(), userIds }: PruneUnverifiedRegistrationsScope = {},
): Promise<number> {
  const cutoff = new Date(now.getTime() - UNVERIFIED_REGISTRATION_RETENTION_MS);
  const manager = fastify.db.userRepository.manager;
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
      },
      relations: ["person"],
      order: { id: "ASC" },
      take: BATCH_SIZE,
    });
    for (const user of batch) {
      try {
        const deleted = await manager.transaction((tx) =>
          deletePendingUser(tx, user),
        );
        pruned += deleted ? 1 : 0;
      } catch (err) {
        await reportCronFailure(
          fastify,
          JOB,
          `user ${user.id}`,
          err,
          "not pruned",
        );
      }
    }
    if (batch.length < BATCH_SIZE) {
      break;
    }
    afterId = batch[batch.length - 1].id;
  }
  logger.info(`scheduler: pruned ${pruned} unverified registrations`);
  return pruned;
}
