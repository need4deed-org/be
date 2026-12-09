import { FastifyRequest } from "fastify";
import { AgentEngagementStatusType } from "need4deed-sdk";
import { In, Not } from "typeorm";
import { dataSource } from "../../../data/data-source";
import Agent from "../../../data/entity/opportunity/agent.entity";
import { getRepository } from "../../../data/utils";
import { getCallerAgentIds } from "./get-caller-agent-ids";
import { getActiveOrganizationMemberships } from "./get-organization-memberships";
import { getNeed4deedAgentId } from "./need4deed-agent";
import { withoutPlatformAgent } from "./platform-pool";

export type CallerOrganizationScope = {
  organizationIds: number[];
  agentIds: number[];
};

export async function getCallerOrganizationScope(
  request: FastifyRequest,
  personId: number | null | undefined,
): Promise<CallerOrganizationScope> {
  if (request.callerOrganizationScope) {
    return request.callerOrganizationScope;
  }

  if (personId === null || personId === undefined) {
    return { organizationIds: [], agentIds: [] };
  }

  const memberships = await getActiveOrganizationMemberships(personId);
  const organizationIds = [
    ...new Set(memberships.map((m) => m.organizationId)),
  ];

  if (organizationIds.length === 0) {
    const empty: CallerOrganizationScope = {
      organizationIds: [],
      agentIds: [],
    };
    request.callerOrganizationScope = empty;
    return empty;
  }

  const [agents, need4deedAgentId] = await Promise.all([
    getRepository(dataSource, Agent).find({
      select: { id: true },
      where: {
        organizationId: In(organizationIds),
        unclaimed: false,
        engagementStatus: Not(AgentEngagementStatusType.INACTIVE),
      },
    }),
    getNeed4deedAgentId(request),
  ]);

  const scope: CallerOrganizationScope = {
    organizationIds,
    agentIds: withoutPlatformAgent(
      agents.map(({ id }) => id),
      need4deedAgentId,
    ),
  };
  request.callerOrganizationScope = scope;
  return scope;
}

export async function getCallerReadableAgentIds(
  request: FastifyRequest,
  personId: number | null | undefined,
): Promise<number[]> {
  const [directAgentIds, orgScope] = await Promise.all([
    getCallerAgentIds(request, personId),
    getCallerOrganizationScope(request, personId),
  ]);
  return [...new Set([...directAgentIds, ...orgScope.agentIds])];
}
