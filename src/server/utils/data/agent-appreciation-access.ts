import { FastifyRequest } from "fastify";
import {
  AgentEngagementStatusType,
  OpportunityVolunteerStatusType,
} from "need4deed-sdk";
import { FindOptionsWhere, In, Not } from "typeorm";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../../config";
import Appreciation from "../../../data/entity/volunteer/appreciation.entity";
import { getCallerAgentIds } from "./get-caller-agent-ids";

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
  const memberOf = await getCallerAgentIds(request, request.authUser?.personId);
  if (memberOf.length === 0) {
    return [];
  }
  const agents = await request.server.db.agentRepository.find({
    select: { id: true },
    where: {
      id: In(memberOf),
      engagementStatus: Not(AgentEngagementStatusType.INACTIVE),
    },
  });
  return agents.map(({ id }) => id);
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
  request: FastifyRequest,
  volunteerId: number,
  access: AgentAppreciationAccess,
): FindOptionsWhere<Appreciation>[] {
  if (access.ownsVolunteer) {
    return [{ volunteerId }];
  }
  return [
    { volunteerId, opportunity: { agentId: In(access.agentIds) } },
    { volunteerId, userId: request.authUser?.id },
  ];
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
