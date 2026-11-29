import { FastifyInstance } from "fastify";
import { EntityManager, In, IsNull, LessThan, MoreThan, Not } from "typeorm";
import Person from "../../data/entity/person.entity";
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

async function pruneIfStillUnverified(
  tx: EntityManager,
  userId: number,
  cutoff: Date,
): Promise<boolean> {
  const user = await tx.findOne(User, {
    where: {
      id: userId,
      isActive: false,
      deactivatedAt: IsNull(),
      createdAt: LessThan(cutoff),
    },
    lock: { mode: "pessimistic_write" },
  });
  const person = user?.personId
    ? await tx.findOneBy(Person, { id: user.personId })
    : null;
  if (!user || !person || person.email) {
    return false;
  }
  user.person = person;
  return deletePendingUser(tx, user);
}

// self-registration creates the Person email-less; it gets the email only at verification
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
  try {
    for (;;) {
      const batch = await manager.find(User, {
        where: {
          id: userIds
            ? In(userIds.filter((id) => id > afterId))
            : MoreThan(afterId),
          isActive: false,
          deactivatedAt: IsNull(),
          createdAt: LessThan(cutoff),
          personId: Not(IsNull()),
          person: { email: IsNull() },
        },
        select: { id: true },
        order: { id: "ASC" },
        take: batchSize,
      });
      for (const { id } of batch) {
        try {
          const deleted = await manager.transaction((tx) =>
            pruneIfStillUnverified(tx, id, cutoff),
          );
          pruned += deleted ? 1 : 0;
        } catch (err) {
          failed.push(id);
          logger.warn(
            `${JOB}: user ${id} not pruned: ${err instanceof Error ? err.message : err}`,
          );
        }
      }
      if (batch.length < batchSize) {
        break;
      }
      afterId = batch[batch.length - 1].id;
    }
  } finally {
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
  }
  return pruned;
}
