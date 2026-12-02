import { FastifyRequest } from "fastify";
import { AgentMembershipStatus, AgentRoleType, UserRole } from "need4deed-sdk";
import { NotFoundError, UnauthorizedError } from "../../../config";
import { getCallerAgentIds } from "./get-caller-agent-ids";
import {
  isAgentAdminInGroupScope,
  isAgentInGroup,
  isAgentInGroupScope,
  resolveGroupCoordinatorScope,
} from "./group-scope";
import { isStaffRole } from "./is-staff-role";

const AGENT_SCOPED_ROLES: readonly UserRole[] = [
  UserRole.COORDINATOR,
  UserRole.AGENT,
  UserRole.ADMIN,
];

export function assertRoleIn(
  request: FastifyRequest,
  roles: readonly UserRole[] = AGENT_SCOPED_ROLES,
): void {
  const role = request.authUser?.role;
  if (!role || !roles.includes(role)) {
    throw new UnauthorizedError();
  }
}

export async function isActiveAgentMember(
  request: FastifyRequest,
  agentId: number | null | undefined,
): Promise<boolean> {
  if (agentId === null || agentId === undefined) {
    return false;
  }
  const groupScope = await resolveGroupCoordinatorScope(request);
  if (groupScope !== null) {
    return isAgentInGroupScope(groupScope, agentId);
  }
  const agentIds = await getCallerAgentIds(request, request.authUser?.personId);
  return agentIds.includes(agentId);
}

async function isAgentMemberOrStaff(
  request: FastifyRequest,
  agentId: number | null | undefined,
): Promise<boolean> {
  const groupScope = await resolveGroupCoordinatorScope(request);
  if (groupScope !== null) {
    return isAgentInGroupScope(groupScope, agentId);
  }
  const role = request.authUser?.role;
  if (isStaffRole(role)) {
    return true;
  }
  return role === UserRole.AGENT && isActiveAgentMember(request, agentId);
}

export async function assertAgentMemberOrStaffOr403(
  request: FastifyRequest,
  agentId: number | null | undefined,
  message: string,
): Promise<void> {
  if (!(await isAgentMemberOrStaff(request, agentId))) {
    throw new UnauthorizedError(message);
  }
}

export async function isAgentManager(
  request: FastifyRequest,
  agentId: number,
): Promise<boolean> {
  const personId = request.authUser?.personId;
  if (!personId) {
    return false;
  }
  const groupScope = await resolveGroupCoordinatorScope(request);
  if (groupScope !== null && isAgentInGroup(groupScope, agentId)) {
    return isAgentAdminInGroupScope(groupScope, agentId);
  }
  return request.server.db.agentPersonRepository.existsBy({
    agentId,
    personId,
    status: AgentMembershipStatus.ACTIVE,
    role: AgentRoleType.MANAGER,
  });
}

export async function assertAgentMemberOrStaffOr404(
  request: FastifyRequest,
  agentId: number,
): Promise<void> {
  if (!(await isAgentMemberOrStaff(request, agentId))) {
    throw new NotFoundError(`Agent (id:${agentId}) not found.`);
  }
}
