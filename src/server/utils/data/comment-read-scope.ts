import { FastifyRequest } from "fastify";
import { EntityTableName, UserRole } from "need4deed-sdk";
import { Equal, FindOptionsWhere, Raw } from "typeorm";
import Comment from "../../../data/entity/comment.entity";
import {
  findHiddenFromStaff,
  resolveStaffVolunteerScope,
} from "../pii/volunteer-visibility";
import { getCallerAgentIds } from "./get-caller-agent-ids";
import { isStaffRole } from "./is-staff-role";
import { andIntoWhere } from "./merge-into-where";
import { getNeed4deedAgentId } from "./need4deed-agent";
import { withoutPlatformAgent } from "./platform-pool";

type AgentReadScope = {
  userId: number;
  personId: number | null;
  ownerAgentIds: number[];
};
type CommentReadScope = "all" | "none" | AgentReadScope;

export async function resolveCommentReadScope(
  request: FastifyRequest,
): Promise<CommentReadScope> {
  const { authUser } = request;
  if (isStaffRole(authUser?.role)) {
    return "all";
  }
  if (!authUser || authUser.role !== UserRole.AGENT) {
    return "none";
  }
  return {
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

// NGO members read only comments tagging them on their own volunteers, plus their own: other notes stay staff-only.
export function commentReadWhere(
  base: FindOptionsWhere<Comment>,
  { userId, personId, ownerAgentIds }: AgentReadScope,
): FindOptionsWhere<Comment>[] {
  const authored = { ...base };
  andIntoWhere(authored, "userId", Equal(userId));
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
  return [taggedOnOwned, authored];
}
