import { FastifyRequest } from "fastify";
import { OpportunityVolunteerStatusType } from "need4deed-sdk";
import { FindOptionsWhere, In } from "typeorm";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../../config";
import Appreciation from "../../../data/entity/volunteer/appreciation.entity";
import { isInactive } from "./assert-agent-can-create-match";
import { getActiveAgentMemberships } from "./get-agent-memberships";

const APPRECIABLE_MATCH_STATUSES = [
  OpportunityVolunteerStatusType.MATCHED,
  OpportunityVolunteerStatusType.ACTIVE,
  OpportunityVolunteerStatusType.PAST,
];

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

async function getActiveCallerAgentIds(
  request: FastifyRequest,
): Promise<number[]> {
  const personId = request.authUser?.personId;
  if (personId === null || personId === undefined) {
    return [];
  }
  const memberships = await getActiveAgentMemberships(personId);
  return [
    ...new Set(
      memberships
        .filter(({ agent }) => !isInactive(agent))
        .map(({ agentId }) => agentId),
    ),
  ];
}

export async function resolveAgentAppreciationAccess(
  request: FastifyRequest,
  volunteerId: number,
): Promise<AgentAppreciationAccess> {
  const agentIds = await getActiveCallerAgentIds(request);
  if (agentIds.length === 0) {
    return { agentIds, ownsVolunteer: false, matchedOpportunityIds: [] };
  }
  const { db } = request.server;
  const [ownsVolunteer, matches] = await Promise.all([
    db.volunteerRepository.existsBy({
      id: volunteerId,
      ownerAgentId: In(agentIds),
    }),
    db.opportunityVolunteerRepository.find({
      select: { id: true, opportunityId: true },
      where: {
        volunteerId,
        status: In(APPRECIABLE_MATCH_STATUSES),
        opportunity: { agentId: In(agentIds) },
      },
    }),
  ]);
  return {
    agentIds,
    ownsVolunteer,
    matchedOpportunityIds: matches.map(({ opportunityId }) => opportunityId),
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
