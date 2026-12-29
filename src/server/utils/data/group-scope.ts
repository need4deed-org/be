import { FastifyRequest } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  UserRole,
} from "need4deed-sdk";
import { EntityManager } from "typeorm";
import { UnauthorizedError } from "../../../config";
import { getCallerAgentIds } from "./get-caller-agent-ids";
import { isStaffRole } from "./is-staff-role";

export interface GroupCoordinatorScope {
  groupIds: number[];
  groupAgentIds: number[];
  ownAgentIds: number[];
  agentIds: number[];
  adminAgentIds: number[];
  groupAgentSets: number[][];
}

export const CALLER_GROUP_MEMBERSHIPS_SQL = `
  FROM volunteer_group vg
  JOIN agent a
    ON vg.agent_id = a.id
    OR (vg.organization_id IS NOT NULL AND vg.organization_id = a.organization_id)
  JOIN agent_person ap ON ap.agent_id = a.id
 WHERE ap.person_id = $1`;

type GroupMembershipRow = {
  group_id: number;
  agent_id: number | null;
  organization_id: number | null;
  role: AgentRoleType;
};

export async function resolveGroupCoordinatorScope(
  request: FastifyRequest,
  txManager?: EntityManager,
): Promise<GroupCoordinatorScope | null> {
  if (request.groupCoordinatorScope !== undefined && !txManager) {
    return request.groupCoordinatorScope;
  }

  const user = request.authUser;
  if (!user || !user.personId || user.role !== UserRole.AGENT) {
    request.groupCoordinatorScope = null;
    return null;
  }

  const manager =
    txManager ?? request.server?.db?.volunteerGroupRepository?.manager;
  if (!manager) {
    request.groupCoordinatorScope = null;
    return null;
  }

  const rows: GroupMembershipRow[] = await manager.query(
    `SELECT vg.id AS group_id, vg.agent_id, vg.organization_id, ap.role::text AS role
      ${CALLER_GROUP_MEMBERSHIPS_SQL}
        AND ap.status::text = $2
        AND a.engagement_status::text != $3`,
    [
      user.personId,
      AgentMembershipStatus.ACTIVE,
      AgentEngagementStatusType.INACTIVE,
    ],
  );

  if (rows.length === 0) {
    request.groupCoordinatorScope = null;
    return null;
  }

  const groupIds = [...new Set(rows.map((row) => Number(row.group_id)))];
  const groupAgentIdSet = new Set<number>();
  const adminAgentIdSet = new Set<number>();
  const orgIds = new Set<number>();
  const adminOrgIds = new Set<number>();
  const orgGroupIds = new Map<number, number>();
  const groupAgentsByGroupId = new Map<number, Set<number>>();

  const addAgentToGroup = (groupId: number, agentId: number) => {
    let set = groupAgentsByGroupId.get(groupId);
    if (!set) {
      set = new Set<number>();
      groupAgentsByGroupId.set(groupId, set);
    }
    set.add(agentId);
  };

  for (const row of rows) {
    const groupId = Number(row.group_id);
    const isManager = row.role === AgentRoleType.MANAGER;
    if (row.agent_id !== null) {
      const id = Number(row.agent_id);
      groupAgentIdSet.add(id);
      addAgentToGroup(groupId, id);
      if (isManager) {
        adminAgentIdSet.add(id);
      }
    }
    if (row.organization_id !== null) {
      const orgId = Number(row.organization_id);
      orgIds.add(orgId);
      orgGroupIds.set(orgId, groupId);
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
    getCallerAgentIds(request, user.personId, txManager),
  ]);

  for (const agent of orgAgents) {
    const id = Number(agent.id);
    const orgId = Number(agent.organization_id);
    groupAgentIdSet.add(id);
    const groupId = orgGroupIds.get(orgId);
    if (groupId !== undefined) {
      addAgentToGroup(groupId, id);
    }
    if (adminOrgIds.has(orgId)) {
      adminAgentIdSet.add(id);
    }
  }

  const groupAgentIds = [...groupAgentIdSet];
  const ownAgentIds = directAgentIds;
  const agentIds = [...new Set([...groupAgentIds, ...ownAgentIds])];
  const groupAgentSets = [...groupAgentsByGroupId.values()].map((set) => [
    ...set,
  ]);

  const scope: GroupCoordinatorScope = {
    groupIds,
    groupAgentIds,
    ownAgentIds,
    agentIds,
    adminAgentIds: [...adminAgentIdSet],
    groupAgentSets,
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

export function isAgentInGroup(
  scope: GroupCoordinatorScope,
  agentId: number | null | undefined,
): boolean {
  return (
    agentId !== null &&
    agentId !== undefined &&
    scope.groupAgentIds.includes(agentId)
  );
}

export function getGroupAgentIdsForAgent(
  scope: GroupCoordinatorScope,
  agentId: number | null | undefined,
): number[] | null {
  if (agentId === null || agentId === undefined) {
    return null;
  }
  return scope.groupAgentSets.find((ids) => ids.includes(agentId)) ?? null;
}

export function areAgentsInSameGroup(
  scope: GroupCoordinatorScope,
  firstAgentId: number | null | undefined,
  secondAgentId: number | null | undefined,
): boolean {
  if (
    firstAgentId === null ||
    firstAgentId === undefined ||
    secondAgentId === null ||
    secondAgentId === undefined
  ) {
    return false;
  }
  return scope.groupAgentSets.some(
    (ids) => ids.includes(firstAgentId) && ids.includes(secondAgentId),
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
