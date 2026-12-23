import { FastifyInstance } from "fastify";
import {
  CommunicationType,
  VolunteerStateCommunicationType,
} from "need4deed-sdk";
import Communication from "../../../data/entity/communication.entity";

export async function markVolunteerBriefed(
  fastify: FastifyInstance,
  communication: Pick<
    Communication,
    "communicationType" | "volunteerId" | "remindOn"
  >,
): Promise<void> {
  if (
    communication.communicationType !== CommunicationType.BRIEF ||
    !communication.volunteerId ||
    communication.remindOn
  ) {
    return;
  }
  await fastify.db.volunteerRepository.update(
    { id: communication.volunteerId },
    { statusCommunication: VolunteerStateCommunicationType.BRIEFED },
  );
}
