import { ActivityLogSource } from "need4deed-sdk";
import { EntityManager, IsNull } from "typeorm";
import { ConflictError } from "../../../config";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";

export async function assertDateNotCounted(
  manager: EntityManager,
  opportunityVolunteerId: number,
  date: Date | string,
): Promise<void> {
  // Locks the match so a concurrent counted row for the same date waits for this write.
  await manager.findOne(OpportunityVolunteer, {
    where: { id: opportunityVolunteerId },
    lock: { mode: "pessimistic_write" },
  });
  const counted = await manager.exists(ActivityLog, {
    where: {
      opportunityVolunteerId,
      date: date as Date,
      source: ActivityLogSource.SCHEDULE,
      skippedAt: IsNull(),
    },
  });
  if (counted) {
    throw new ConflictError(
      "Hours for this date are already counted from the schedule; edit that entry instead.",
    );
  }
}
