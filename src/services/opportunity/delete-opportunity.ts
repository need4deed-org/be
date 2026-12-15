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
  updateVolunteerMatching,
} from "../../data/utils";
import {
  assertAgentOwnsOpportunity,
  deleteAddressIfUnshared,
  isAgentAdminInGroupScope,
  isAgentInGroup,
  isInactive,
  isStaffRole,
  lockOwnerAddressId,
  resolveGroupCoordinatorScope,
} from "../../server/utils";
import { setOpportunityStatus } from "../../server/utils/data/set-opportunity-status";
import { syncEngagementForMatchChange } from "../../server/utils/data/sync-volunteer-engagement";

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
  const groupScope = isStaff
    ? null
    : await resolveGroupCoordinatorScope(request);
  const isNgoMember =
    !isStaff &&
    groupScope === null &&
    request.authUser?.role === UserRole.AGENT;
  if (!isStaff && groupScope === null && !isNgoMember) {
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
  if (groupScope !== null) {
    if (!isAgentInGroup(groupScope, opportunity.agentId)) {
      if (
        opportunity.agentId !== null &&
        opportunity.agentId !== undefined &&
        groupScope.ownAgentIds.includes(opportunity.agentId)
      ) {
        throw new UnauthorizedError("Permission denied");
      }
      throw new NotFoundError(`Opportunity (id:${id}) not found.`);
    }
    if (!isAgentAdminInGroupScope(groupScope, opportunity.agentId)) {
      throw new UnauthorizedError("Permission denied");
    }
  }
  if (isNgoMember) {
    await assertAgentOwnsOpportunity(request, id, opportunity.agentId);
  }
  if (!isStaff && isInactive(opportunity.agent)) {
    throw new UnauthorizedError("This NGO is inactive.");
  }

  return { opportunity, closeIfEngaged: isNgoMember };
}

export async function deleteOpportunity(
  { opportunity, closeIfEngaged }: DeletableOpportunity,
  actorUserId: number | undefined,
): Promise<ApiOpportunityDeleteOutcome> {
  const { id, dealId, accompanyingId, onetimerId } = opportunity;
  let deletedLinks: OpportunityVolunteer[] = [];

  const outcome = await dataSource.manager.transaction(
    async (manager): Promise<ApiOpportunityDeleteOutcome> => {
      const addressId = await lockOwnerAddressId(
        { entity: Opportunity, id },
        manager,
      );
      const links = await manager.find(OpportunityVolunteer, {
        where: { opportunityId: id },
        order: { volunteerId: "ASC", id: "ASC" },
      });

      if (
        closeIfEngaged &&
        links.some(({ status }) => ENGAGED_STATUSES.includes(status))
      ) {
        await closeOpportunity(manager, id, links, actorUserId);
        return "closed";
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
      if (addressId) {
        await deleteAddressIfUnshared(addressId, manager);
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
      deletedLinks = links;
      return "deleted";
    },
  );

  await Promise.all(
    deletedLinks.map(({ volunteerId }) => updateVolunteerMatching(volunteerId)),
  );
  return outcome;
}

async function closeOpportunity(
  manager: EntityManager,
  id: number,
  links: OpportunityVolunteer[],
  actorUserId: number | undefined,
): Promise<void> {
  await lockParents(
    { manager, queryRunner: manager.queryRunner! },
    {
      opportunityIds: [],
      volunteerIds: [...new Set(links.map(({ volunteerId }) => volunteerId))],
    },
  );
  const { status } = await manager.findOneOrFail(Opportunity, {
    select: { id: true, status: true },
    where: { id },
  });
  await setOpportunityStatus(manager, id, status, OpportunityStatusType.PAST);

  const options = { data: { actorUserId } };
  for (const link of links) {
    if (link.status === OpportunityVolunteerStatusType.PENDING) {
      await manager.remove(link, options);
    } else if (link.status !== OpportunityVolunteerStatusType.PAST) {
      await manager.save(
        Object.assign(link, { status: OpportunityVolunteerStatusType.PAST }),
        options,
      );
    }
  }
}
