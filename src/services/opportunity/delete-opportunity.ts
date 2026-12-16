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
import { ONETIMER_TERMINAL_OPPORTUNITY_STATUSES } from "../../server/utils/data/onetimer-statuses";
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
      agent: { id: true, title: true, engagementStatus: true },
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

export type OpportunityDeletion = {
  outcome: ApiOpportunityDeleteOutcome;
  changed: boolean;
};

export async function deleteOpportunity(
  { opportunity, closeIfEngaged }: DeletableOpportunity,
  actorUserId: number | undefined,
): Promise<OpportunityDeletion> {
  const { id, dealId, accompanyingId, onetimerId } = opportunity;
  let unlinkedVolunteerIds: number[] = [];

  const deletion = await dataSource.manager.transaction(
    async (manager): Promise<OpportunityDeletion> => {
      const locked = await manager.findOne(Opportunity, {
        select: { id: true, status: true, addressId: true, agentId: true },
        where: { id },
        lock: { mode: "pessimistic_write" },
      });
      const movedAway =
        closeIfEngaged && locked?.agentId !== opportunity.agentId;
      if (!locked || movedAway) {
        throw new NotFoundError(`Opportunity (id:${id}) not found.`);
      }
      const readLinks = () =>
        manager.find(OpportunityVolunteer, {
          where: { opportunityId: id },
          order: { volunteerId: "ASC", id: "ASC" },
        });
      const isEngaged = ({ status }: OpportunityVolunteer) =>
        ENGAGED_STATUSES.includes(status);

      await lockParents(
        { manager, queryRunner: manager.queryRunner! },
        {
          opportunityIds: [],
          volunteerIds: [
            ...new Set(
              (await readLinks()).map(({ volunteerId }) => volunteerId),
            ),
          ],
        },
      );
      const links = await readLinks();
      if (closeIfEngaged && links.some(isEngaged)) {
        const closing = await closeOpportunity(
          manager,
          locked,
          links,
          actorUserId,
        );
        unlinkedVolunteerIds = closing.removedVolunteerIds;
        return { outcome: "closed", changed: closing.changed };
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
      return { outcome: "deleted", changed: true };
    },
  );

  await Promise.all(
    unlinkedVolunteerIds.map((volunteerId) =>
      updateVolunteerMatching(volunteerId),
    ),
  );
  if (deletion.outcome === "closed" && deletion.changed) {
    await updateOpportunityMatching(id);
  }
  return deletion;
}

async function closeOpportunity(
  manager: EntityManager,
  { id, status }: Pick<Opportunity, "id" | "status">,
  links: OpportunityVolunteer[],
  actorUserId: number | undefined,
): Promise<{ removedVolunteerIds: number[]; changed: boolean }> {
  const statusChanges =
    !ONETIMER_TERMINAL_OPPORTUNITY_STATUSES.includes(status);
  const linksChanged = links.some(
    ({ status: linkStatus }) =>
      linkStatus !== OpportunityVolunteerStatusType.PAST,
  );
  if (statusChanges) {
    await setOpportunityStatus(
      manager,
      id,
      status,
      OpportunityStatusType.PAST,
      actorUserId,
    );
  }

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
  return { removedVolunteerIds, changed: statusChanges || linksChanged };
}
