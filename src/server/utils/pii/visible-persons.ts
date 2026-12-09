import { FastifyRequest } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import User from "../../../data/entity/user.entity";
import { getActiveAgentMemberships } from "../data/get-agent-memberships";
import { getCallerAgentIds } from "../data/get-caller-agent-ids";
import { getCallerOrganizationScope } from "../data/get-caller-organization-scope";
import { resolveGroupCoordinatorScope } from "../data/group-scope";
import { getSharingPeerAgentIds } from "../data/live-sharing-agents";
import { getNeed4deedAgentId } from "../data/need4deed-agent";
import { resolveOwnedVolunteerScope } from "../data/owned-volunteer-scope";
import { platformPoolSql, withoutPlatformAgent } from "../data/platform-pool";

export interface CallerVisibility {
  userId: number;
  role: UserRole;
  personIds: Set<number>;
  opportunityIds: Set<number>;
  agentIds: Set<number>;
  matchedAgentIds: Set<number>;
  ownerAgentIds: Set<number>;
  orgScopeAgentIds?: Set<number>;
  need4deedAgentId?: number | null;
  excludePlatformPool?: boolean;
}

export const VISIBLE_MATCH_STATUSES = [
  OpportunityVolunteerStatusType.MATCHED,
  OpportunityVolunteerStatusType.ACTIVE,
];

export function anonymousVisibility(): CallerVisibility {
  return {
    userId: 0,
    role: UserRole.USER,
    personIds: new Set<number>(),
    opportunityIds: new Set<number>(),
    agentIds: new Set<number>(),
    matchedAgentIds: new Set<number>(),
    ownerAgentIds: new Set<number>(),
    orgScopeAgentIds: new Set<number>(),
  };
}

export function isOrgScopedOnlyVolunteer(
  volunteer: {
    personId?: number | null;
    person?: { id: number } | null;
    ownerAgentId?: number | null;
    ownerAgent?: { id: number } | null;
  },
  ctx: CallerVisibility | null | undefined,
): boolean {
  if (!ctx?.orgScopeAgentIds?.size) {
    return false;
  }
  const personId = volunteer.personId ?? volunteer.person?.id;
  if (
    personId !== null &&
    personId !== undefined &&
    ctx.personIds.has(personId)
  ) {
    return false;
  }
  const ownerAgentId = volunteer.ownerAgentId ?? volunteer.ownerAgent?.id;
  return (
    ownerAgentId !== null &&
    ownerAgentId !== undefined &&
    ctx.orgScopeAgentIds.has(ownerAgentId)
  );
}

export async function resolveCallerVisibility(
  request: FastifyRequest,
  user: User,
): Promise<CallerVisibility> {
  const visibility: CallerVisibility = {
    ...anonymousVisibility(),
    userId: user.id,
    role: user.role,
  };
  const {
    personIds,
    opportunityIds,
    agentIds,
    matchedAgentIds,
    ownerAgentIds,
  } = visibility;
  const personId = user.personId ?? undefined;

  if (user.role === UserRole.USER || !personId) {
    return visibility;
  }

  personIds.add(personId);

  if (user.role === UserRole.VOLUNTEER) {
    const [rows, ownedScope]: [
      { opportunity_id: number; agent_id: number | null }[],
      Awaited<ReturnType<typeof resolveOwnedVolunteerScope>>,
    ] = await Promise.all([
      request.server.db.agentPersonRepository.manager.query(
        `SELECT ov.opportunity_id, o.agent_id
           FROM opportunity_volunteer ov
           JOIN volunteer v ON v.id = ov.volunteer_id
           JOIN opportunity o ON o.id = ov.opportunity_id
          WHERE v.person_id = $1
            AND ov.status = ANY($2)`,
        [personId, VISIBLE_MATCH_STATUSES],
      ),
      resolveOwnedVolunteerScope(request, user),
    ]);
    rows.forEach((r) => {
      opportunityIds.add(Number(r.opportunity_id));
      if (r.agent_id !== null) {
        matchedAgentIds.add(Number(r.agent_id));
      }
    });
    if (ownedScope) {
      matchedAgentIds.add(ownedScope.ownerAgentId);
    }
    return visibility;
  }

  if (user.role !== UserRole.AGENT) {
    return visibility;
  }

  const agentPersonRepository = request.server.db.agentPersonRepository;
  const [groupScope, orgScope, need4deedAgentId] = await Promise.all([
    resolveGroupCoordinatorScope(request),
    getCallerOrganizationScope(request, personId),
    getNeed4deedAgentId(request),
  ]);
  visibility.need4deedAgentId = need4deedAgentId;
  let callerAgentIds: number[];
  let hasActiveDirectNgo = groupScope !== null;
  if (groupScope) {
    callerAgentIds = groupScope.agentIds;
  } else if (orgScope.organizationIds.length > 0) {
    const memberships = await getActiveAgentMemberships(personId);
    callerAgentIds = [...new Set(memberships.map((m) => m.agentId))];
    request.callerAgentIds ??= callerAgentIds;
    hasActiveDirectNgo = memberships.some(
      (m) => m.agent?.engagementStatus !== AgentEngagementStatusType.INACTIVE,
    );
  } else {
    callerAgentIds = await getCallerAgentIds(request, personId);
  }
  callerAgentIds.forEach((id) => agentIds.add(id));

  if (orgScope.organizationIds.length > 0) {
    if (!hasActiveDirectNgo) {
      visibility.excludePlatformPool = true;
    }
    withoutPlatformAgent(orgScope.agentIds, need4deedAgentId).forEach((id) => {
      ownerAgentIds.add(id);
      if (!agentIds.has(id)) {
        visibility.orgScopeAgentIds!.add(id);
      }
    });
    if (
      visibility.orgScopeAgentIds!.size > 0 &&
      agentIds.size > 0 &&
      !visibility.excludePlatformPool
    ) {
      const sharing = await getSharingPeerAgentIds(request, [...agentIds]);
      sharing.forEach((id) => visibility.orgScopeAgentIds!.delete(id));
    }
  }

  if (agentIds.size === 0) {
    return visibility;
  }

  const members = await agentPersonRepository.find({
    where: { agentId: In([...agentIds]), status: AgentMembershipStatus.ACTIVE },
  });
  members.forEach((m) => personIds.add(m.personId));

  const ownedAgentIds = withoutPlatformAgent(agentIds, need4deedAgentId);
  ownedAgentIds.forEach((id) => ownerAgentIds.add(id));

  const rows: { id: number; person_id: number | null }[] =
    await agentPersonRepository.manager.query(
      `SELECT o.id, v.person_id
         FROM opportunity o
         LEFT JOIN opportunity_volunteer ov ON ov.opportunity_id = o.id
         LEFT JOIN volunteer v ON v.id = ov.volunteer_id
          AND (${platformPoolSql("v.owner_agent_id", need4deedAgentId)}
               OR v.owner_agent_id = ANY($3)
               OR ov.status = ANY($2))
        WHERE o.agent_id = ANY($1)`,
      [[...agentIds], VISIBLE_MATCH_STATUSES, ownedAgentIds],
    );
  rows.forEach((r) => {
    opportunityIds.add(Number(r.id));
    if (r.person_id !== null) {
      personIds.add(Number(r.person_id));
    }
  });

  const owned: { person_id: number | null }[] =
    await agentPersonRepository.manager.query(
      `SELECT person_id FROM volunteer WHERE owner_agent_id = ANY($2)
       UNION
       SELECT v.person_id FROM volunteer v
         JOIN volunteer_agent_link l ON l.volunteer_id = v.id
        WHERE l.agent_id = ANY($1)`,
      [[...agentIds], ownedAgentIds],
    );
  owned.forEach((r) => {
    if (r.person_id !== null) {
      personIds.add(Number(r.person_id));
    }
  });

  return visibility;
}
