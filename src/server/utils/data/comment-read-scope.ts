import { FastifyRequest } from "fastify";
import {
  AgentMembershipStatus,
  EntityTableName,
  UserRole,
} from "need4deed-sdk";
import { Equal, FindOptionsWhere, In, Raw } from "typeorm";
import Comment from "../../../data/entity/comment.entity";
import {
  findHiddenFromStaff,
  resolveStaffVolunteerScope,
} from "../pii/volunteer-visibility";
import { getCallerAgentIds } from "./get-caller-agent-ids";
import { resolveGroupCoordinatorScope } from "./group-scope";
import { isStaffRole } from "./is-staff-role";
import { andIntoWhere } from "./merge-into-where";
import { getNeed4deedAgentId } from "./need4deed-agent";
import { withoutPlatformAgent } from "./platform-pool";

type AgentReadScope = {
  kind: "agent";
  userId: number;
  personId: number | null;
  ownerAgentIds: number[];
};
type GroupReadScope = {
  kind: "group";
  userId: number;
  agentIds: number[];
};
export type CommentReadScope = "all" | "none" | AgentReadScope | GroupReadScope;

export async function resolveCommentReadScope(
  request: FastifyRequest,
): Promise<CommentReadScope> {
  const { authUser } = request;
  const groupScope = await resolveGroupCoordinatorScope(request);
  if (groupScope !== null && authUser) {
    return {
      kind: "group",
      userId: authUser.id,
      agentIds: groupScope.agentIds,
    };
  }
  if (isStaffRole(authUser?.role)) {
    return "all";
  }
  if (!authUser || authUser.role !== UserRole.AGENT) {
    return "none";
  }
  return {
    kind: "agent",
    userId: authUser.id,
    personId: authUser.personId ?? null,
    ownerAgentIds: withoutPlatformAgent(
      await getCallerAgentIds(request, authUser.personId),
      await getNeed4deedAgentId(request),
    ),
  };
}

export async function staffCommentWhere(
  request: FastifyRequest,
  base: FindOptionsWhere<Comment>,
): Promise<FindOptionsWhere<Comment>> {
  const where = { ...base };
  const scope = await resolveStaffVolunteerScope(request);
  if (!scope) {
    return where;
  }
  andIntoWhere(
    where,
    "id",
    Raw(
      (column) =>
        `${column} NOT IN (SELECT c.id FROM comment c JOIN volunteer v ON v.id = c.entity_id WHERE c.entity_type = :hiddenCommentEntityType AND v.owner_agent_id IS DISTINCT FROM :hiddenCommentVisibleOwner AND v.owner_agent_id IS NOT NULL)`,
      {
        hiddenCommentEntityType: EntityTableName.VOLUNTEER,
        hiddenCommentVisibleOwner: scope.need4deedAgentId,
      },
    ),
  );
  return where;
}

export async function isCommentTargetVisible(
  request: FastifyRequest,
  { entityType, entityId }: Pick<Comment, "entityType" | "entityId">,
): Promise<boolean> {
  if (entityType !== EntityTableName.VOLUNTEER || !entityId) {
    return true;
  }
  return !(await findHiddenFromStaff(request, [entityId])).has(entityId);
}

// NGO members read their team's comments and comments tagging them on their own volunteers, plus their own: Need4Deed's notes stay staff-only.
export function commentReadWhere(
  base: FindOptionsWhere<Comment>,
  scope: AgentReadScope | GroupReadScope,
): FindOptionsWhere<Comment>[] {
  const authored = { ...base };
  andIntoWhere(authored, "userId", Equal(scope.userId));

  if (scope.kind === "group") {
    if (scope.agentIds.length === 0) {
      return [authored];
    }
    const onGroupVolunteers = { ...base };
    andIntoWhere(
      onGroupVolunteers,
      "entityType",
      Equal(EntityTableName.VOLUNTEER),
    );
    andIntoWhere(
      onGroupVolunteers,
      "entityId",
      Raw(
        (column) =>
          `${column} IN (SELECT id FROM volunteer WHERE owner_agent_id = ANY(:groupCommentAgentIds))`,
        { groupCommentAgentIds: scope.agentIds },
      ),
    );

    const onGroupOpportunities = { ...base };
    andIntoWhere(
      onGroupOpportunities,
      "entityType",
      Equal(EntityTableName.OPPORTUNITY),
    );
    andIntoWhere(
      onGroupOpportunities,
      "entityId",
      Raw(
        (column) =>
          `${column} IN (SELECT id FROM opportunity WHERE agent_id = ANY(:groupCommentOppAgentIds))`,
        { groupCommentOppAgentIds: scope.agentIds },
      ),
    );

    const onGroupAgents = { ...base };
    andIntoWhere(onGroupAgents, "entityType", Equal(EntityTableName.AGENT));
    andIntoWhere(onGroupAgents, "entityId", In(scope.agentIds));

    return [onGroupVolunteers, onGroupOpportunities, onGroupAgents, authored];
  }

  const { personId, ownerAgentIds } = scope;
  if (!personId || ownerAgentIds.length === 0) {
    return [authored];
  }
  const taggedOnOwned = { ...base };
  andIntoWhere(taggedOnOwned, "entityType", Equal(EntityTableName.VOLUNTEER));
  andIntoWhere(
    taggedOnOwned,
    "entityId",
    Raw(
      (column) =>
        `${column} IN (SELECT id FROM volunteer WHERE owner_agent_id = ANY(:commentOwnerAgentIds))`,
      { commentOwnerAgentIds: ownerAgentIds },
    ),
  );
  andIntoWhere(
    taggedOnOwned,
    "id",
    Raw(
      (column) =>
        `${column} IN (SELECT comment_id FROM comment_person WHERE person_id = :commentReaderPersonId)`,
      { commentReaderPersonId: personId },
    ),
  );
  const teamOnOwned = { ...base };
  andIntoWhere(teamOnOwned, "entityType", Equal(EntityTableName.VOLUNTEER));
  andIntoWhere(
    teamOnOwned,
    "entityId",
    Raw(
      (column) =>
        `${column} IN (SELECT id FROM volunteer WHERE owner_agent_id = ANY(:commentTeamAgentIds))`,
      { commentTeamAgentIds: ownerAgentIds },
    ),
  );
  andIntoWhere(
    teamOnOwned,
    "userId",
    Raw(
      (column) =>
        `${column} IN (SELECT u.id FROM "user" u JOIN agent_person ap ON ap.person_id = u.person_id WHERE ap.agent_id = ANY(:commentTeamAgentIds) AND ap.status = :commentTeamActive)`,
      {
        commentTeamAgentIds: ownerAgentIds,
        commentTeamActive: AgentMembershipStatus.ACTIVE,
      },
    ),
  );
  return [taggedOnOwned, teamOnOwned, authored];
}
