import { FastifyRequest } from "fastify";
import { EntityManager } from "typeorm";
import { getActiveAgentMemberships } from "./get-agent-memberships";

export async function getCallerAgentIds(
  request: FastifyRequest,
  personId: number | null | undefined,
  manager?: EntityManager,
): Promise<number[]> {
  if (request.callerAgentIds && !manager) {
    return request.callerAgentIds;
  }

  if (personId === null || personId === undefined) {
    return [];
  }

  const memberships = await getActiveAgentMemberships(
    personId,
    undefined,
    manager,
  );
  const agentIds = [...new Set(memberships.map((m) => m.agentId))];

  request.callerAgentIds = agentIds;
  return agentIds;
}
