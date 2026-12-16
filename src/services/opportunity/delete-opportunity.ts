import { FastifyInstance, FastifyRequest } from "fastify";
import {
  ApiOpportunityDeleteOutcome,
  EntityTableName,
  OpportunityStatusType,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { EntityManager } from "typeorm";
import { NotFoundError, UnauthorizedError } from "../../config";
import { dataSource } from "../../data/data-source";
import Comment from "../../data/entity/comment.entity";
import Deal from "../../data/entity/deal.entity";
import OpportunityVolunteer from "../../data/entity/m2m/opportunity-volunteer";
import Accompanying from "../../data/entity/opportunity/accompanying.entity";
import Onetimer from "../../data/entity/opportunity/onetimer.entity";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import { lockParents } from "../../data/subscribers/opportunity-volunteer.subscriber";
import {
  logMatchChangeSafely,
  updateOpportunityMatching,
  updateVolunteerMatching,
} from "../../data/utils";
import {
  deleteAddressIfUnshared,
  getCallerAgentIds,
  isAgentAdminInGroupScope,
  isAgentInGroup,
  isInactive,
  isStaffRole,
  resolveGroupCoordinatorScope,
} from "../../server/utils";
import { setOpportunityStatus } from "../../server/utils/data/set-opportunity-status";
import {
  deleteMatch,
  syncEngagementForMatchChange,
} from "../../server/utils/data/sync-volunteer-engagement";

const ENGAGED_STATUSES = [
  OpportunityVolunteerStatusType.MATCHED,
  OpportunityVolunteerStatusType.ACTIVE,
  OpportunityVolunteerStatusType.PAST,
];

export type DeletableOpportunity = {
  opportunity: Opportunity;
  closeIfEngaged: boolean;
};

export async function assertCanDeleteOpportunity(
  fastify: FastifyInstance,
  request: FastifyRequest,
  id: number,
): Promise<DeletableOpportunity> {
  const isStaff = isStaffRole(request.authUser?.role);
  if (!isStaff && request.authUser?.role !== UserRole.AGENT) {
    throw new UnauthorizedError("Permission denied");
  }

  const opportunity = await fastify.db.opportunityRepository.findOne({
    where: { id },
    relations: { agent: true },
    select: {
      id: true,
      agentId: true,
      dealId: true,
      accompanyingId: true,
      onetimerId: true,
      addressId: true,
      title: true,
      agent: { id: true, engagementStatus: true },
    },
  });

  if (!opportunity) {
    throw new NotFoundError(`Opportunity (id:${id}) not found.`);
  }
  if (!isStaff) {
    await assertNgoCanDeleteOpportunity(request, opportunity);
  }

  return { opportunity, closeIfEngaged: !isStaff };
}

async function assertNgoCanDeleteOpportunity(
  request: FastifyRequest,
  { id, agentId, agent }: Opportunity,
): Promise<void> {
  const groupScope = await resolveGroupCoordinatorScope(request);
  const ownAgentIds =
    groupScope?.ownAgentIds ??
    (await getCallerAgentIds(request, request.authUser?.personId));
  const isOwn = !!agentId && ownAgentIds.includes(agentId);
  const isManaged =
    groupScope !== null && isAgentAdminInGroupScope(groupScope, agentId);

  if (!isOwn && !isManaged) {
    if (groupScope !== null && isAgentInGroup(groupScope, agentId)) {
      throw new UnauthorizedError("Permission denied");
    }
    throw new NotFoundError(`Opportunity (id:${id}) not found.`);
  }
  if (isInactive(agent)) {
    throw new UnauthorizedError("This NGO is inactive.");
  }
}

export async function deleteOpportunity(
  { opportunity, closeIfEngaged }: DeletableOpportunity,
  actorUserId: number | undefined,
): Promise<ApiOpportunityDeleteOutcome> {
  const { id, dealId, accompanyingId, onetimerId } = opportunity;
  let unlinkedVolunteerIds: number[] = [];

  const outcome = await dataSource.manager.transaction(
    async (manager): Promise<ApiOpportunityDeleteOutcome> => {
      const locked = await manager.findOne(Opportunity, {
        select: { id: true, status: true, addressId: true },
        where: { id },
        lock: { mode: "pessimistic_write" },
      });
      if (!locked) {
        throw new NotFoundError(`Opportunity (id:${id}) not found.`);
      }
      const readLinks = () =>
        manager.find(OpportunityVolunteer, {
          where: { opportunityId: id },
          order: { volunteerId: "ASC", id: "ASC" },
        });
      const isEngaged = ({ status }: OpportunityVolunteer) =>
        ENGAGED_STATUSES.includes(status);

      let links = await readLinks();
      if (closeIfEngaged && links.some(isEngaged)) {
        await lockParents(
          { manager, queryRunner: manager.queryRunner! },
          {
            opportunityIds: [],
            volunteerIds: [
              ...new Set(links.map(({ volunteerId }) => volunteerId)),
            ],
          },
        );
        links = await readLinks();
        if (links.some(isEngaged)) {
          unlinkedVolunteerIds = await closeOpportunity(
            manager,
            locked,
            links,
            actorUserId,
          );
          return "closed";
        }
      }

      await manager.delete(Comment, {
        entityType: EntityTableName.OPPORTUNITY,
        entityId: id,
      });
      await manager.delete(Opportunity, { id });
      if (dealId) {
        await manager.delete(Deal, { id: dealId });
      }
      if (accompanyingId) {
        await manager.delete(Accompanying, { id: accompanyingId });
      }
      if (onetimerId) {
        await manager.delete(Onetimer, { id: onetimerId });
      }
      if (locked.addressId) {
        await deleteAddressIfUnshared(locked.addressId, manager);
      }
      // the cascade bypasses OpportunityVolunteerSubscriber
      for (const link of links) {
        await syncEngagementForMatchChange(
          manager,
          link.volunteerId,
          link.status,
          undefined,
        );
        await logMatchChangeSafely(manager, {
          volunteerId: link.volunteerId,
          opportunityId: id,
          from: link.status,
          actorUserId,
          title: opportunity.title,
          skipOpportunityLog: true,
        });
      }
      unlinkedVolunteerIds = links.map(({ volunteerId }) => volunteerId);
      return "deleted";
    },
  );

  await Promise.all(
    unlinkedVolunteerIds.map((volunteerId) =>
      updateVolunteerMatching(volunteerId),
    ),
  );
  if (outcome === "closed") {
    await updateOpportunityMatching(id);
  }
  return outcome;
}

async function closeOpportunity(
  manager: EntityManager,
  { id, status }: Pick<Opportunity, "id" | "status">,
  links: OpportunityVolunteer[],
  actorUserId: number | undefined,
): Promise<number[]> {
  await setOpportunityStatus(
    manager,
    id,
    status,
    OpportunityStatusType.PAST,
    actorUserId,
  );

  const removedVolunteerIds: number[] = [];
  for (const link of links) {
    if (link.status === OpportunityVolunteerStatusType.PENDING) {
      await deleteMatch(manager, link, actorUserId);
      removedVolunteerIds.push(link.volunteerId);
    } else if (link.status !== OpportunityVolunteerStatusType.PAST) {
      await manager.save(
        Object.assign(link, { status: OpportunityVolunteerStatusType.PAST }),
        { data: { actorUserId } },
      );
    }
  }
  return removedVolunteerIds;
}
