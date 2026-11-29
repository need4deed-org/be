import { FastifyInstance } from "fastify";
import { In, IsNull, LessThan } from "typeorm";
import User from "../../data/entity/user.entity";
import logger from "../../logger";
import { deletePersonIfCreatedWith } from "../../server/utils/data/assert-email-available";

export const UNVERIFIED_REGISTRATION_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;
const BATCH_SIZE = 500;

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
  const stale = await manager.find(User, {
    where: {
      isActive: false,
      deactivatedAt: IsNull(),
      createdAt: LessThan(cutoff),
      ...(userIds ? { id: In(userIds) } : {}),
    },
    relations: ["person"],
    order: { id: "ASC" },
    take: BATCH_SIZE,
  });

  let pruned = 0;
  for (const user of stale) {
    try {
      await manager.transaction(async (tx) => {
        const { affected } = await tx.delete(User, {
          id: user.id,
          isActive: false,
          deactivatedAt: IsNull(),
        });
        if (affected && user.person) {
          await deletePersonIfCreatedWith(tx, user.person, user);
        }
        pruned += affected ? 1 : 0;
      });
    } catch (err) {
      logger.warn(
        `scheduler: could not prune unverified user ${user.id}: ${err instanceof Error ? err.message : err}`,
      );
    }
  }
  logger.info(`scheduler: pruned ${pruned} unverified registrations`);
  return pruned;
}
