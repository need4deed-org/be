import { FastifyRequest } from "fastify";
import {
  AgentEngagementStatusType,
  ApiOpportunityVolunteerPost,
  OpportunityVolunteerStatusType,
} from "need4deed-sdk";
import {
  BadRequestError,
  NotFoundError,
  UnauthorizedError,
} from "../../../config";
import Agent from "../../../data/entity/opportunity/agent.entity";
import { getCallerAgentIds } from "./get-caller-agent-ids";
import {
  areAgentsInSameGroup,
  GroupCoordinatorScope,
  resolveGroupCoordinatorScope,
} from "./group-scope";
import { getLiveSharingAgentIds } from "./live-sharing-agents";
import { getNeed4deedAgentId } from "./need4deed-agent";
import { OPEN_OPPORTUNITY_STATUSES } from "./open-opportunity-statuses";
import { ngoOwnerId } from "./platform-pool";

type Suggestion = Pick<
  ApiOpportunityVolunteerPost,
  "opportunityId" | "volunteerId" | "status" | "emailNote"
>;
type OwnedVolunteer = {
  directAgentIds: number[];
  groupScope: GroupCoordinatorScope | null;
  ownerAgentId: number;
};

export const AGENT_MATCH_STATUSES = new Set([
  OpportunityVolunteerStatusType.MATCHED,
  OpportunityVolunteerStatusType.ACTIVE,
]);

export const AGENT_SETTABLE_STATUSES = new Set([
  OpportunityVolunteerStatusType.ACTIVE,
  OpportunityVolunteerStatusType.PAST,
]);

export const AGENT_REMOVABLE_STATUSES = new Set([
  OpportunityVolunteerStatusType.PENDING,
  OpportunityVolunteerStatusType.MATCHED,
  OpportunityVolunteerStatusType.ACTIVE,
]);

export const isInactive = (
  agent: Pick<Agent, "engagementStatus"> | null | undefined,
) => agent?.engagementStatus === AgentEngagementStatusType.INACTIVE;

async function findOwnedVolunteer(
  request: FastifyRequest,
  volunteerId: number,
): Promise<OwnedVolunteer | null> {
  const [directAgentIds, groupScope, volunteer, need4deedAgentId] =
    await Promise.all([
      getCallerAgentIds(request, request.authUser?.personId),
      resolveGroupCoordinatorScope(request),
      request.server.db.volunteerRepository.findOne({
        relations: { ownerAgent: true },
        select: {
          id: true,
          ownerAgentId: true,
          ownerAgent: { id: true, engagementStatus: true },
        },
        where: { id: volunteerId },
      }),
      getNeed4deedAgentId(request),
    ]);
  const accessibleAgentIds = groupScope ? groupScope.agentIds : directAgentIds;
  const ownerAgentId = ngoOwnerId(volunteer?.ownerAgentId, need4deedAgentId);
  if (
    !volunteer ||
    !ownerAgentId ||
    !accessibleAgentIds.includes(ownerAgentId)
  ) {
    return null;
  }
  if (isInactive(volunteer.ownerAgent)) {
    throw new UnauthorizedError("This NGO is inactive.");
  }
  return { directAgentIds, groupScope, ownerAgentId };
}

function findOpportunity(request: FastifyRequest, opportunityId: number) {
  return request.server.db.opportunityRepository.findOne({
    relations: { agent: true },
    select: {
      id: true,
      agentId: true,
      status: true,
      agent: { id: true, engagementStatus: true },
    },
    where: { id: opportunityId },
  });
}

async function reachesOpportunity(
  request: FastifyRequest,
  { directAgentIds, groupScope, ownerAgentId }: OwnedVolunteer,
  opportunity: Awaited<ReturnType<typeof findOpportunity>>,
): Promise<boolean> {
  const opportunityAgentId = opportunity?.agentId;
  if (!opportunityAgentId) {
    return false;
  }
  const sameGroup =
    groupScope !== null &&
    areAgentsInSameGroup(groupScope, ownerAgentId, opportunityAgentId);
  const bothDirect =
    directAgentIds.includes(ownerAgentId) &&
    directAgentIds.includes(opportunityAgentId);
  if (sameGroup || bothDirect) {
    if (isInactive(opportunity.agent)) {
      throw new UnauthorizedError("This NGO is inactive.");
    }
    return true;
  }
  const sharing = await getLiveSharingAgentIds(request, [
    ownerAgentId,
    opportunityAgentId,
  ]);
  return sharing.includes(ownerAgentId) && sharing.includes(opportunityAgentId);
}

export async function assertAgentCanCreateMatch(
  request: FastifyRequest,
  { opportunityId, volunteerId, status, emailNote }: Suggestion,
): Promise<void> {
  const [owned, opportunity] = await Promise.all([
    findOwnedVolunteer(request, volunteerId),
    findOpportunity(request, opportunityId),
  ]);
  if (!owned) {
    throw new NotFoundError(`Volunteer (id:${volunteerId}) not found.`);
  }
  if (
    !opportunity ||
    !(await reachesOpportunity(request, owned, opportunity))
  ) {
    throw new NotFoundError(`Opportunity (id:${opportunityId}) not found.`);
  }
  const sameOwnerOrSameGroup =
    opportunity.agentId === owned.ownerAgentId ||
    (owned.groupScope !== null &&
      areAgentsInSameGroup(
        owned.groupScope,
        opportunity.agentId,
        owned.ownerAgentId,
      ));
  if (
    status !== OpportunityVolunteerStatusType.PENDING &&
    !(sameOwnerOrSameGroup && AGENT_MATCH_STATUSES.has(status))
  ) {
    throw new UnauthorizedError("Permission denied");
  }
  if (emailNote?.trim()) {
    throw new BadRequestError("emailNote is only available to coordinators.");
  }
  if (!OPEN_OPPORTUNITY_STATUSES.includes(opportunity.status)) {
    throw new BadRequestError("Opportunity is no longer open.");
  }
}

export async function isOwnersPendingSuggestion(
  request: FastifyRequest,
  {
    volunteerId,
    opportunityId,
    status,
  }: Pick<Suggestion, "volunteerId" | "opportunityId" | "status">,
): Promise<boolean> {
  if (status !== OpportunityVolunteerStatusType.PENDING) {
    return false;
  }
  const [owned, opportunity] = await Promise.all([
    findOwnedVolunteer(request, volunteerId),
    findOpportunity(request, opportunityId),
  ]);
  return !!owned && reachesOpportunity(request, owned, opportunity);
}
