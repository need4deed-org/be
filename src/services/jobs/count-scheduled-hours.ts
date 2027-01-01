import { FastifyInstance } from "fastify";
import {
  ActivityLogSource,
  BerlinDate,
  OpportunityType,
  OpportunityVolunteerStatusType,
} from "need4deed-sdk";
import {
  EntityManager,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
  Not,
  Raw,
} from "typeorm";
import ActivityLog from "../../data/entity/m2m/activity-log.entity";
import OpportunityVolunteer from "../../data/entity/m2m/opportunity-volunteer";
import { lockParents } from "../../data/subscribers/opportunity-volunteer.subscriber";
import { countMatchHours } from "../../server/utils/data/count-match-hours";
import { startedStatus } from "../../server/utils/data/match-schedule";
import {
  berlinDateOf,
  berlinDayBoundaries,
  shiftBerlinDate,
} from "./berlin-dates";
import { reportCronFailure } from "./report-cron-failure";

const startOfBerlinDay = (date: string) =>
  berlinDayBoundaries(new Date(`${date}T00:00:00`)).startOfDay;

const JOB = "countScheduledHours";

const RECENT_DAYS = 35;

export async function countScheduledHours(
  fastify: FastifyInstance,
  now: Date = new Date(),
  volunteerIds?: number[],
): Promise<number> {
  const today = berlinDateOf(now);
  const yesterday = shiftBerlinDate(today, -1);
  const scope = {
    opportunity: { type: OpportunityType.REGULAR },
    ...(volunteerIds ? { volunteerId: In(volunteerIds) } : {}),
  };
  const repository = fastify.db.opportunityVolunteerRepository;

  const due = await repository.find({
    select: { id: true },
    where: {
      status: OpportunityVolunteerStatusType.MATCHED,
      startedOn: LessThanOrEqual(today),
      id: Raw((alias) => `NOT EXISTS (${scheduleRowsOf(alias)})`),
      ...scope,
    },
    order: { id: "ASC" },
  });
  let activated = 0;
  for (const { id } of due) {
    try {
      if (
        await repository.manager.transaction((manager) =>
          activate(manager, id, today),
        )
      ) {
        activated++;
      }
    } catch (err) {
      await reportCronFailure(
        fastify,
        JOB,
        `match ${id}`,
        err,
        "not activated",
      );
    }
  }

  const ending = await repository.find({
    select: { id: true },
    where: {
      status: OpportunityVolunteerStatusType.ACTIVE,
      endedOn: LessThanOrEqual(today),
      ...scope,
    },
    order: { id: "ASC" },
  });
  let ended = 0;
  for (const { id } of ending) {
    try {
      if (
        await repository.manager.transaction((manager) =>
          end(manager, id, today),
        )
      ) {
        ended++;
      }
    } catch (err) {
      await reportCronFailure(fastify, JOB, `match ${id}`, err, "not ended");
    }
  }

  const counted = {
    startedOn: Not(IsNull()),
    id: Raw(
      (alias) =>
        `EXISTS (SELECT 1 FROM "public"."opportunity_volunteer_timeslot" "link" WHERE "link"."opportunity_volunteer_id" = ${alias})`,
    ),
    ...scope,
  };
  const recently = shiftBerlinDate(today, -RECENT_DAYS);
  const matches = await repository.find({
    select: { id: true },
    where: [
      { ...counted, status: OpportunityVolunteerStatusType.ACTIVE },
      {
        ...counted,
        status: OpportunityVolunteerStatusType.PAST,
        endedOn: MoreThanOrEqual(recently),
      },
      {
        ...counted,
        status: OpportunityVolunteerStatusType.PAST,
        updatedAt: MoreThanOrEqual(startOfBerlinDay(recently)),
      },
    ],
    order: { id: "ASC" },
  });
  let added = 0;
  for (const { id } of matches) {
    try {
      added += await repository.manager.transaction((manager) =>
        countMatchHours(manager, id, { yesterday, now }),
      );
    } catch (err) {
      await reportCronFailure(
        fastify,
        JOB,
        `match ${id}`,
        err,
        "hours not counted",
      );
    }
  }
  fastify.log.info(
    `${JOB}: activated ${activated} and ended ${ended} match(es), added ${added} day(s)`,
  );
  return added;
}

const scheduleRowsOf = (alias: string) =>
  `SELECT 1 FROM "public"."activity_log" "row" WHERE "row"."opportunity_volunteer_id" = ${alias} AND "row"."source" = 'schedule'`;

const activate = (manager: EntityManager, id: number, today: BerlinDate) =>
  transition(manager, id, async (match) => {
    if (
      match.status !== OpportunityVolunteerStatusType.MATCHED ||
      !match.startedOn ||
      match.startedOn > today ||
      (await manager.exists(ActivityLog, {
        where: {
          opportunityVolunteerId: id,
          source: ActivityLogSource.SCHEDULE,
        },
      }))
    ) {
      return null;
    }
    return startedStatus(match.endedOn, today);
  });

const end = (manager: EntityManager, id: number, today: BerlinDate) =>
  transition(manager, id, async (match) =>
    match.status === OpportunityVolunteerStatusType.ACTIVE &&
    match.endedOn &&
    match.endedOn <= today
      ? OpportunityVolunteerStatusType.PAST
      : null,
  );

async function transition(
  manager: EntityManager,
  id: number,
  next: (
    match: OpportunityVolunteer,
  ) => Promise<OpportunityVolunteerStatusType | null>,
): Promise<boolean> {
  const { opportunityId, volunteerId } = await manager.findOneOrFail(
    OpportunityVolunteer,
    {
      select: { id: true, opportunityId: true, volunteerId: true },
      where: { id },
    },
  );
  await lockParents(
    { manager, queryRunner: manager.queryRunner! },
    { opportunityIds: [opportunityId], volunteerIds: [volunteerId] },
  );
  const match = await manager.findOneOrFail(OpportunityVolunteer, {
    where: { id },
    lock: { mode: "for_no_key_update" },
  });
  const status = await next(match);
  if (!status) {
    return false;
  }
  match.status = status;
  await manager.save(match);
  return true;
}
