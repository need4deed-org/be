import { FastifyRequest } from "fastify";
import { FindOptionsWhere, In } from "typeorm";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../../config";
import Appreciation from "../../../data/entity/volunteer/appreciation.entity";
import { resolveAgentVolunteerAccess } from "./agent-volunteer-access";

export type AgentAppreciationAccess = {
  agentIds: number[];
  ownsVolunteer: boolean;
  matchedOpportunityIds: number[];
};

export const hasAppreciationAccess = ({
  ownsVolunteer,
  matchedOpportunityIds,
}: AgentAppreciationAccess) =>
  ownsVolunteer || matchedOpportunityIds.length > 0;

export async function resolveAgentAppreciationAccess(
  request: FastifyRequest,
  volunteerId: number,
): Promise<AgentAppreciationAccess> {
  const access = await resolveAgentVolunteerAccess(request, volunteerId);
  return {
    agentIds: access.directAgentIds,
    ownsVolunteer: access.ownsDirectly,
    matchedOpportunityIds: access.directMatchedOpportunityIds,
  };
}

export function agentAppreciationWhere(
  volunteerId: number,
  access: AgentAppreciationAccess,
): FindOptionsWhere<Appreciation> {
  return access.ownsVolunteer
    ? { volunteerId }
    : { volunteerId, opportunityId: In(access.matchedOpportunityIds) };
}

export async function assertAgentCanAppreciate(
  request: FastifyRequest,
  volunteerId: number,
  opportunityId: number | null | undefined,
): Promise<void> {
  const access = await resolveAgentAppreciationAccess(request, volunteerId);
  if (!hasAppreciationAccess(access)) {
    throw new UnauthorizedError("Permission denied");
  }
  if (opportunityId === null || opportunityId === undefined) {
    if (!access.ownsVolunteer) {
      throw new BadRequestError(
        "opportunityId is required for a volunteer your NGO doesn't own.",
      );
    }
    return;
  }
  const isOwnOpportunity =
    await request.server.db.opportunityRepository.existsBy({
      id: opportunityId,
      agentId: In(access.agentIds),
    });
  if (!isOwnOpportunity) {
    throw new NotFoundError(`Opportunity (id:${opportunityId}) not found.`);
  }
  if (
    !access.ownsVolunteer &&
    !access.matchedOpportunityIds.includes(opportunityId)
  ) {
    throw new UnauthorizedError("Permission denied");
  }
}
