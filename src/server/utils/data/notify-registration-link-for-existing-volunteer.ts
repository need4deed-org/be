import { FastifyInstance } from "fastify";
import VolunteerAgentLink from "../../../data/entity/volunteer/volunteer-agent-link.entity";
import logger from "../../../logger";
import { escapeMrkdwn } from "../../../services/notify/transports/slack-email";
import { findLinkableAgent } from "./ngo-registration-token";

// the volunteer never confirmed sharing an existing profile with the NGO, so a coordinator decides
export async function notifyRegistrationLinkForExistingVolunteer(
  fastify: FastifyInstance,
  volunteerId: number,
  agentId: number,
): Promise<void> {
  try {
    const agent = await findLinkableAgent(fastify, agentId);
    if (!agent) {
      return;
    }
    const manager = fastify.db.volunteerRepository.manager;
    const [volunteer, linked] = await Promise.all([
      fastify.db.volunteerRepository.findOne({
        where: { id: volunteerId },
        select: { id: true, ownerAgentId: true },
      }),
      manager.existsBy(VolunteerAgentLink, { volunteerId, agentId: agent.id }),
    ]);
    if (!volunteer || volunteer.ownerAgentId === agent.id || linked) {
      return;
    }
    const owner = volunteer.ownerAgentId
      ? `owned by NGO id:${volunteer.ownerAgentId}`
      : "no owning NGO";
    await fastify.notify.arrival(
      `Volunteer ${volunteerId} (${owner}) already had a profile and signed up again through the registration link of ${escapeMrkdwn(agent.title)} (id:${agent.id}); not connected to that NGO — connect them if they want it.`,
    );
  } catch (err) {
    logger.warn(
      `verify-email: registration-link notice failed for volunteer ${volunteerId}: ${err instanceof Error ? err.message : err}`,
    );
  }
}
