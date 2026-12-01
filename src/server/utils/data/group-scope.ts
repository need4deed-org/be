import { FastifyRequest } from "fastify";
import { AgentMembershipStatus, AgentRoleType, UserRole } from "need4deed-sdk";
import { UnauthorizedError } from "../../../config";
import { getCallerAgentIds } from "./get-caller-agent-ids";
import { isStaffRole } from "./is-staff-role";

export interface GroupCoordinatorScope {
  groupIds: number[];
  agentIds: number[];
  adminAgentIds: number[];
  isGroupAdmin: boolean;
}

type GroupMembershipRow = {
  group_id: number;
  agent_id: number | null;
  organization_id: number | null;
  role: AgentRoleType;
};

export async function resolveGroupCoordinatorScope(
  request: FastifyRequest,
): Promise<GroupCoordinatorScope | null> {
  if (request.groupCoordinatorScope !== undefined) {
    return request.groupCoordinatorScope;
  }

  const user = request.authUser;
  if (!user || !user.personId || user.role !== UserRole.AGENT) {
    request.groupCoordinatorScope = null;
    return null;
  }

  const manager = request.server?.db?.volunteerGroupRepository?.manager;
  if (!manager) {
    request.groupCoordinatorScope = null;
    return null;
  }

  const rows: GroupMembershipRow[] = await manager.query(
    `SELECT vg.id AS group_id, vg.agent_id, vg.organization_id, ap.role::text AS role
       FROM volunteer_group vg
       JOIN agent a
         ON vg.agent_id = a.id
         OR (vg.organization_id IS NOT NULL AND vg.organization_id = a.organization_id)
       JOIN agent_person ap ON ap.agent_id = a.id
      WHERE ap.person_id = $1 AND ap.status::text = $2`,
    [user.personId, AgentMembershipStatus.ACTIVE],
  );

  if (rows.length === 0) {
    request.groupCoordinatorScope = null;
    return null;
  }

  const groupIds = [...new Set(rows.map((row) => Number(row.group_id)))];
  const agentIdSet = new Set<number>();
  const adminAgentIdSet = new Set<number>();
  const orgIds = new Set<number>();
  const adminOrgIds = new Set<number>();

  for (const row of rows) {
    const isManager = row.role === AgentRoleType.MANAGER;
    if (row.agent_id !== null) {
      const id = Number(row.agent_id);
      agentIdSet.add(id);
      if (isManager) {
        adminAgentIdSet.add(id);
      }
    }
    if (row.organization_id !== null) {
      const orgId = Number(row.organization_id);
      orgIds.add(orgId);
      if (isManager) {
        adminOrgIds.add(orgId);
      }
    }
  }

  const [orgAgents, directAgentIds] = await Promise.all([
    orgIds.size > 0
      ? (manager.query(
          "SELECT id, organization_id FROM agent WHERE organization_id = ANY($1)",
          [[...orgIds]],
        ) as Promise<{ id: number; organization_id: number }[]>)
      : Promise.resolve([]),
    getCallerAgentIds(request, user.personId),
  ]);

  for (const agent of orgAgents) {
    const id = Number(agent.id);
    agentIdSet.add(id);
    if (adminOrgIds.has(Number(agent.organization_id))) {
      adminAgentIdSet.add(id);
    }
  }
  for (const id of directAgentIds) {
    agentIdSet.add(id);
  }

  const scope: GroupCoordinatorScope = {
    groupIds,
    agentIds: [...agentIdSet],
    adminAgentIds: [...adminAgentIdSet],
    isGroupAdmin: adminAgentIdSet.size > 0,
  };
  request.groupCoordinatorScope = scope;
  return scope;
}

export function isAgentInGroupScope(
  scope: GroupCoordinatorScope,
  agentId: number | null | undefined,
): boolean {
  return (
    agentId !== null &&
    agentId !== undefined &&
    scope.agentIds.includes(agentId)
  );
}

export function isAgentAdminInGroupScope(
  scope: GroupCoordinatorScope,
  agentId: number | null | undefined,
): boolean {
  return (
    agentId !== null &&
    agentId !== undefined &&
    scope.adminAgentIds.includes(agentId)
  );
}

export async function isCoordinatorOrGroupCoordinator(
  request: FastifyRequest,
): Promise<boolean> {
  if (isStaffRole(request.authUser?.role)) {
    return true;
  }
  return (await resolveGroupCoordinatorScope(request)) !== null;
}

export async function assertCoordinatorOrGroupCoordinator(
  request: FastifyRequest,
): Promise<GroupCoordinatorScope | null> {
  if (isStaffRole(request.authUser?.role)) {
    return null;
  }
  const groupScope = await resolveGroupCoordinatorScope(request);
  if (!groupScope) {
    throw new UnauthorizedError("Permission denied");
  }
  return groupScope;
}
