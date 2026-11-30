import { FastifyInstance } from "fastify";
import { In } from "typeorm";
import logger from "../../../logger";
import { getMembershipRequestNotificationText } from "../common";

const warn = (agentIds: number[], err: unknown) =>
  logger.warn(
    `membership request notice failed for agents ${agentIds.join(",")}: ${err instanceof Error ? err.message : err}`,
  );

// the membership is already committed, so a failed notice never fails the request
export async function notifyMembershipRequests(
  fastify: FastifyInstance,
  agentIds: number[],
): Promise<void> {
  try {
    const agents = await fastify.db.agentRepository.find({
      select: { id: true, title: true },
      where: { id: In(agentIds) },
    });
    for (const agent of agents) {
      fastify.notify
        .arrival(getMembershipRequestNotificationText(agent.title, agent.id))
        .catch((err) => warn([agent.id], err));
    }
  } catch (err) {
    warn(agentIds, err);
  }
}
