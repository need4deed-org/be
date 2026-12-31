import { ActivityLogSource } from "need4deed-sdk";
import { EntityManager, IsNull } from "typeorm";
import { ConflictError } from "../../../config";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";

export async function lockMatch(
  manager: EntityManager,
  opportunityVolunteerId: number,
): Promise<void> {
  // Locks the match so a concurrent write of the other kind for the same date waits for this one.
  await manager.findOne(OpportunityVolunteer, {
    where: { id: opportunityVolunteerId },
    lock: { mode: "pessimistic_write" },
  });
}

export async function assertDateNotCounted(
  manager: EntityManager,
  opportunityVolunteerId: number,
  date: Date | string,
): Promise<void> {
  await lockMatch(manager, opportunityVolunteerId);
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

export async function assertNoManualEntry(
  manager: EntityManager,
  opportunityVolunteerId: number,
  date: Date | string,
): Promise<void> {
  await lockMatch(manager, opportunityVolunteerId);
  const manual = await manager.exists(ActivityLog, {
    where: {
      opportunityVolunteerId,
      date: date as Date,
      source: ActivityLogSource.MANUAL,
    },
  });
  if (manual) {
    throw new ConflictError(
      "Hours for this date were added by hand; remove that entry before restoring the counted one.",
    );
  }
}

export async function assertWithinMatchDates(
  manager: EntityManager,
  opportunityVolunteerId: number,
  date: Date | string,
): Promise<void> {
  const match = await manager.findOne(OpportunityVolunteer, {
    select: { id: true, startedOn: true, endedOn: true },
    where: { id: opportunityVolunteerId },
  });
  const day = String(date).slice(0, 10);
  if (
    !match?.startedOn ||
    day < match.startedOn ||
    (match.endedOn && day > match.endedOn)
  ) {
    throw new ConflictError(
      "This date is outside the match's start and end dates; change those first.",
    );
  }
}
