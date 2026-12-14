import { FastifyInstance, FastifyRequest } from "fastify";
import { EntityTableName } from "need4deed-sdk";
import { NotFoundError, UnauthorizedError } from "../../config";
import { dataSource } from "../../data/data-source";
import Comment from "../../data/entity/comment.entity";
import Deal from "../../data/entity/deal.entity";
import Accompanying from "../../data/entity/opportunity/accompanying.entity";
import Onetimer from "../../data/entity/opportunity/onetimer.entity";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import {
  logMatchChangeSafely,
  updateVolunteerMatching,
} from "../../data/utils";
import {
  assertCoordinatorOrGroupCoordinator,
  deleteAddressIfUnshared,
  isAgentAdminInGroupScope,
  isAgentInGroup,
  isInactive,
  lockOwnerAddressId,
} from "../../server/utils";
import { syncEngagementForMatchChange } from "../../server/utils/data/sync-volunteer-engagement";

export async function assertCanDeleteOpportunity(
  fastify: FastifyInstance,
  request: FastifyRequest,
  id: number,
): Promise<Opportunity> {
  const groupScope = await assertCoordinatorOrGroupCoordinator(request);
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
    if (isInactive(opportunity.agent)) {
      throw new UnauthorizedError("This NGO is inactive.");
    }
  }

  return opportunity;
}

export async function deleteOpportunity(
  fastify: FastifyInstance,
  opportunity: Opportunity,
  actorUserId: number | undefined,
): Promise<void> {
  const { id, dealId, accompanyingId, onetimerId } = opportunity;

  const links = await fastify.db.opportunityVolunteerRepository.find({
    where: { opportunityId: id },
  });
  const linkedVolunteerIds = links.map((ov) => ov.volunteerId);

  await dataSource.manager.transaction(async (manager) => {
    const addressId = await lockOwnerAddressId(
      { entity: Opportunity, id },
      manager,
    );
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
  });

  await Promise.all(
    linkedVolunteerIds.map((vId) => updateVolunteerMatching(vId)),
  );
}
