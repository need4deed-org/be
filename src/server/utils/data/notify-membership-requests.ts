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
    const titles = new Map(agents.map((agent) => [agent.id, agent.title]));
    for (const agentId of agentIds) {
      fastify.notify
        .arrival(
          getMembershipRequestNotificationText(
            titles.get(agentId) ?? "unknown",
            agentId,
          ),
        )
        .catch((err) => warn([agentId], err));
    }
  } catch (err) {
    warn(agentIds, err);
  }
}
