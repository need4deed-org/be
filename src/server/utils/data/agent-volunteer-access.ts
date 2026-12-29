import { FastifyRequest } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { EntityManager, In, Not } from "typeorm";
import { NotFoundError, UnauthorizedError } from "../../../config";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { resolveVolunteerVisibility } from "../pii/volunteer-visibility";
import { isInactive } from "./assert-agent-can-create-match";
import { getActiveAgentMemberships } from "./get-agent-memberships";
import { getCallerAgentIds } from "./get-caller-agent-ids";
import {
  CALLER_GROUP_MEMBERSHIPS_SQL,
  isAgentAdminInGroupScope,
  resolveGroupCoordinatorScope,
} from "./group-scope";
import { isStaffRole } from "./is-staff-role";
import {
  getNeed4deedAgentId,
  resolveNeed4deedAgentId,
} from "./need4deed-agent";
import { ngoOwnerId, withoutPlatformAgent } from "./platform-pool";

export const MATCHED_VOLUNTEER_STATUSES = [
  OpportunityVolunteerStatusType.MATCHED,
  OpportunityVolunteerStatusType.ACTIVE,
  OpportunityVolunteerStatusType.PAST,
];

export type AgentVolunteerAccess = {
  directAgentIds: number[];
  activeAgentIds: number[];
  volunteerOwnerId: number | null;
  ownsDirectly: boolean;
  ownsVolunteer: boolean;
  canManageVolunteer: boolean;
  matchedOpportunityIds: number[];
  directMatchedOpportunityIds: number[];
  matchedOpportunityAgentIds: number[];
  isMatched: boolean;
};

export async function getActiveCallerAgentIds(
  request: FastifyRequest,
  manager?: EntityManager,
): Promise<number[]> {
  const personId = request.authUser?.personId;
  if (personId === null || personId === undefined) {
    return [];
  }
  const memberships = await getActiveAgentMemberships(
    personId,
    undefined,
    manager,
  );
  return [
    ...new Set(
      memberships
        .filter(({ agent }) => !isInactive(agent))
        .map(({ agentId }) => agentId),
    ),
  ];
}

export async function resolveAgentVolunteerAccess(
  request: FastifyRequest,
  volunteerId: number,
  preloadedVolunteer?: Pick<Volunteer, "ownerAgentId"> | null,
  manager?: EntityManager,
): Promise<AgentVolunteerAccess> {
  const [directAgentIds, groupScope, need4deedAgentId] = await Promise.all([
    getActiveCallerAgentIds(request, manager),
    resolveGroupCoordinatorScope(request, manager),
    manager ? resolveNeed4deedAgentId(manager) : getNeed4deedAgentId(request),
  ]);

  const db = manager
    ? {
        agentRepository: manager.getRepository(Agent),
        volunteerRepository: manager.getRepository(Volunteer),
        opportunityVolunteerRepository:
          manager.getRepository(OpportunityVolunteer),
      }
    : request.server.db;
  const activeGroupAgentIds = groupScope?.groupAgentIds.length
    ? (
        await db.agentRepository.find({
          select: { id: true },
          where: {
            id: In(groupScope.groupAgentIds),
            engagementStatus: Not(AgentEngagementStatusType.INACTIVE),
          },
        })
      ).map(({ id }) => id)
    : [];

  const activeGroupAgentIdSet = new Set(activeGroupAgentIds);
  const activeAdminGroupAgentIds =
    groupScope?.adminAgentIds.filter((id) => activeGroupAgentIdSet.has(id)) ??
    [];
  const activeAgentIds = [
    ...new Set([...directAgentIds, ...activeGroupAgentIds]),
  ];

  if (activeAgentIds.length === 0) {
    return {
      directAgentIds,
      activeAgentIds,
      volunteerOwnerId: null,
      ownsDirectly: false,
      ownsVolunteer: false,
      canManageVolunteer: false,
      matchedOpportunityIds: [],
      directMatchedOpportunityIds: [],
      matchedOpportunityAgentIds: [],
      isMatched: false,
    };
  }

  const directOwnerAgentIds = withoutPlatformAgent(
    directAgentIds,
    need4deedAgentId,
  );
  const ownerAgentIds = withoutPlatformAgent(activeAgentIds, need4deedAgentId);
  const manageOwnerAgentIds = withoutPlatformAgent(
    [...new Set([...directAgentIds, ...activeAdminGroupAgentIds])],
    need4deedAgentId,
  );

  const [volunteer, matches] = await Promise.all([
    preloadedVolunteer !== undefined
      ? preloadedVolunteer
      : db.volunteerRepository.findOne({
          select: { id: true, ownerAgentId: true },
          where: { id: volunteerId },
        }),
    db.opportunityVolunteerRepository.find({
      select: {
        id: true,
        opportunityId: true,
        opportunity: { id: true, agentId: true },
      },
      relations: { opportunity: true },
      where: {
        volunteerId,
        status: In(MATCHED_VOLUNTEER_STATUSES),
        opportunity: { agentId: In(activeAgentIds) },
      },
    }),
  ]);

  const volunteerOwnerId = ngoOwnerId(
    volunteer?.ownerAgentId,
    need4deedAgentId,
  );
  const ownsDirectly =
    volunteerOwnerId !== null && directOwnerAgentIds.includes(volunteerOwnerId);
  const ownsVolunteer =
    volunteerOwnerId !== null && ownerAgentIds.includes(volunteerOwnerId);
  const canManageVolunteer =
    volunteerOwnerId !== null && manageOwnerAgentIds.includes(volunteerOwnerId);
  const matchedOpportunityIds = matches.map(
    ({ opportunityId }) => opportunityId,
  );
  const directAgentIdSet = new Set(directAgentIds);
  const directMatchedOpportunityIds = matches
    .filter(
      ({ opportunity }) =>
        typeof opportunity?.agentId === "number" &&
        directAgentIdSet.has(opportunity.agentId),
    )
    .map(({ opportunityId }) => opportunityId);
  const matchedOpportunityAgentIds = [
    ...new Set(
      matches
        .map(({ opportunity }) => opportunity?.agentId)
        .filter((agentId): agentId is number => typeof agentId === "number"),
    ),
  ];

  return {
    directAgentIds,
    activeAgentIds,
    volunteerOwnerId,
    ownsDirectly,
    ownsVolunteer,
    canManageVolunteer,
    matchedOpportunityIds,
    directMatchedOpportunityIds,
    matchedOpportunityAgentIds,
    isMatched: matchedOpportunityIds.length > 0,
  };
}

export async function assertCanReadVolunteerSection(
  request: FastifyRequest,
  volunteerId: number,
): Promise<AgentVolunteerAccess | null> {
  const role = request.authUser?.role;
  if (isStaffRole(role)) {
    return null;
  }
  if (role === UserRole.VOLUNTEER) {
    const personId = request.authUser?.personId;
    if (personId === undefined || personId === null) {
      throw new UnauthorizedError();
    }
    const isSelf = await request.server.db.volunteerRepository.existsBy({
      id: volunteerId,
      personId,
    });
    if (!isSelf) {
      throw new UnauthorizedError();
    }
    return null;
  }
  if (role === UserRole.AGENT) {
    const access = await resolveAgentVolunteerAccess(request, volunteerId);
    if (access.ownsVolunteer || access.isMatched) {
      return access;
    }
  }
  throw new UnauthorizedError();
}

export async function assertCanManageOwnedVolunteer(
  request: FastifyRequest,
  volunteerId: number,
): Promise<number | null> {
  const role = request.authUser?.role;
  if (isStaffRole(role)) {
    return null;
  }
  if (role === UserRole.AGENT) {
    const { canManageVolunteer, volunteerOwnerId } =
      await resolveAgentVolunteerAccess(request, volunteerId);
    if (canManageVolunteer) {
      return volunteerOwnerId;
    }
  }
  throw new UnauthorizedError();
}

export async function assertAgentCanManageMatchHours(
  request: FastifyRequest,
  match: {
    status: OpportunityVolunteerStatusType;
    opportunity?: {
      agentId?: number | null;
      agent?: Pick<Agent, "engagementStatus"> | null;
    } | null;
  },
  notFound: NotFoundError,
): Promise<void> {
  const opportunityAgentId = match.opportunity?.agentId;
  const groupScope = await resolveGroupCoordinatorScope(request);
  const canManageOpportunity =
    opportunityAgentId !== null &&
    opportunityAgentId !== undefined &&
    (groupScope !== null
      ? groupScope.ownAgentIds.includes(opportunityAgentId) ||
        isAgentAdminInGroupScope(groupScope, opportunityAgentId)
      : (await getCallerAgentIds(request, request.authUser?.personId)).includes(
          opportunityAgentId,
        ));
  if (!canManageOpportunity) {
    throw notFound;
  }
  if (isInactive(match.opportunity?.agent)) {
    throw new UnauthorizedError("This NGO is inactive.");
  }
  if (!MATCHED_VOLUNTEER_STATUSES.includes(match.status)) {
    throw new UnauthorizedError();
  }
}

export async function hasActivePastMatch(
  request: FastifyRequest,
  volunteerId: number,
): Promise<boolean> {
  if (request.authUser?.role !== UserRole.AGENT) {
    return false;
  }
  const visibility = await resolveVolunteerVisibility(request);
  if (!visibility || visibility.agentIds.size === 0) {
    return false;
  }
  return request.server.db.opportunityVolunteerRepository.exists({
    where: {
      volunteerId,
      status: OpportunityVolunteerStatusType.PAST,
      opportunity: {
        agentId: In([...visibility.agentIds]),
        agent: { engagementStatus: Not(AgentEngagementStatusType.INACTIVE) },
      },
    },
  });
}

export async function lockCallerAgentAccess(
  manager: EntityManager,
  personId: number,
  ownerAgentId: number | null,
): Promise<Pick<Agent, "id" | "engagementStatus"> | null> {
  await manager.query(
    `SELECT vg.id ${CALLER_GROUP_MEMBERSHIPS_SQL} ORDER BY vg.id FOR SHARE OF vg`,
    [personId],
  );
  const memberAgentIds: number[] = (
    await manager.query(
      `SELECT DISTINCT "agent_id" FROM "public"."agent_person" WHERE "person_id" = $1 AND "status" = $2`,
      [personId, AgentMembershipStatus.ACTIVE],
    )
  ).map((row: { agent_id: number }) => Number(row.agent_id));
  const agentIds = [
    ...new Set([
      ...memberAgentIds,
      ...(ownerAgentId === null ? [] : [ownerAgentId]),
    ]),
  ];
  const agents: { id: number; engagement_status: string }[] = agentIds.length
    ? await manager.query(
        `SELECT "id", "engagement_status" FROM "public"."agent" WHERE "id" = ANY($1) ORDER BY "id" FOR SHARE`,
        [agentIds],
      )
    : [];
  await manager.query(
    `SELECT "id" FROM "public"."agent_person" WHERE "person_id" = $1 AND "status" = $2 ORDER BY "id" FOR SHARE`,
    [personId, AgentMembershipStatus.ACTIVE],
  );
  const owner = agents.find((agent) => Number(agent.id) === ownerAgentId);
  return owner
    ? {
        id: Number(owner.id),
        engagementStatus: owner.engagement_status as Agent["engagementStatus"],
      }
    : null;
}
