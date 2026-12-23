import { OpportunityStatusType } from "need4deed-sdk";
import { EntityManager } from "typeorm";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import { logOpportunityChanges } from "../../../data/utils/log-opportunity-change";
import { engagementChangeDetail } from "./engagement-change-detail";

export async function setOpportunityStatus(
  manager: EntityManager,
  opportunityId: number,
  from: OpportunityStatusType,
  to: OpportunityStatusType,
  actorUserId?: number,
): Promise<void> {
  if (from === to) {
    return;
  }
  await manager.update(Opportunity, { id: opportunityId }, { status: to });
  await logOpportunityChanges(
    manager,
    opportunityId,
    [{ type: "status-changed", detail: engagementChangeDetail(from, to) }],
    actorUserId,
  );
}
