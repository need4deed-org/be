import { FastifyRequest } from "fastify";
import { UserRole } from "need4deed-sdk";
import { NotFoundError } from "../../../config";
import { assertAgentMemberOrStaffOr404 } from "./agent-membership";
import { assertAgentVisible } from "./assert-agent-visible";
import { getCallerAgentIds } from "./get-caller-agent-ids";
import { shouldMaskInactiveAgentData } from "./mask-inactive-agent";

export async function resolveExportAgentIds(
  request: FastifyRequest,
  agentId: number,
  requested: number | number[] | undefined,
): Promise<number[]> {
  const { agentRepository } = request.server.db;
  const agent = await agentRepository.findOneBy({ id: agentId });
  if (!agent) {
    throw new NotFoundError(`Agent (id:${agentId}) not found.`);
  }
  const role = request.authUser?.role;
  assertAgentVisible(agent, role);
  await assertAgentMemberOrStaffOr404(request, agentId);

  const scope = agent.organizationId
    ? await agentRepository.find({
        select: { id: true, engagementStatus: true },
        where: { organizationId: agent.organizationId },
      })
    : [agent];
  const callerAgentIds =
    role === UserRole.AGENT
      ? await getCallerAgentIds(request, request.authUser?.personId)
      : null;
  const requestedIds = requested === undefined ? null : [requested].flat();

  return scope
    .filter(
      (candidate) =>
        !shouldMaskInactiveAgentData(candidate, role) &&
        (!callerAgentIds || callerAgentIds.includes(candidate.id)) &&
        (!requestedIds || requestedIds.includes(candidate.id)),
    )
    .map(({ id }) => id);
}
