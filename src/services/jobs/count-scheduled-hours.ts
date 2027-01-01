import { FastifyInstance } from "fastify";
import {
  ActivityLogSource,
  BerlinDate,
  OpportunityType,
  OpportunityVolunteerStatusType,
} from "need4deed-sdk";
import { EntityManager, In, LessThanOrEqual, Raw } from "typeorm";
import ActivityLog from "../../data/entity/m2m/activity-log.entity";
import OpportunityVolunteer from "../../data/entity/m2m/opportunity-volunteer";
import { lockParents } from "../../data/subscribers/opportunity-volunteer.subscriber";
import {
  countMatchHours,
  isPaused,
  setCountedThrough,
} from "../../server/utils/data/count-match-hours";
import { startedStatus } from "../../server/utils/data/match-schedule";
import { berlinDateOf, shiftBerlinDate } from "./berlin-dates";
import { reportCronFailure } from "./report-cron-failure";

const JOB = "countScheduledHours";

const CATCH_UP_DAYS = 7;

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
          activate(manager, id, today, now),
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
          end(manager, id, today, now),
        )
      ) {
        ended++;
      }
    } catch (err) {
      await reportCronFailure(fastify, JOB, `match ${id}`, err, "not ended");
    }
  }

  const query = repository
    .createQueryBuilder("match")
    .select("match.id")
    .innerJoin("match.opportunity", "opportunity")
    .where("opportunity.type = :regular", { regular: OpportunityType.REGULAR })
    .andWhere("match.startedOn IS NOT NULL")
    .andWhere(
      "(match.status = :active OR (match.status = :past AND match.endedOn IS NOT NULL))",
      {
        active: OpportunityVolunteerStatusType.ACTIVE,
        past: OpportunityVolunteerStatusType.PAST,
      },
    )
    .andWhere(
      "(match.countedThrough IS NULL OR match.countedThrough < LEAST(CAST(:yesterday AS date), COALESCE(match.endedOn, CAST(:yesterday AS date))))",
      { yesterday },
    )
    .andWhere(
      `EXISTS (SELECT 1 FROM "public"."opportunity_volunteer_timeslot" "link" WHERE "link"."opportunity_volunteer_id" = "match"."id")`,
    )
    .orderBy("match.id", "ASC");
  if (volunteerIds) {
    query.andWhere("match.volunteerId IN (:...volunteerIds)", { volunteerIds });
  }
  const matches = await query.getMany();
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

const activate = async (
  manager: EntityManager,
  id: number,
  today: BerlinDate,
  now: Date,
) => {
  const status = await transition(manager, id, now, async (match) => {
    if (
      (await isPaused(manager, match.volunteerId)) ||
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
  if (status) {
    const { startedOn } = await manager.findOneOrFail(OpportunityVolunteer, {
      select: { id: true, startedOn: true },
      where: { id },
    });
    const catchUpFrom = shiftBerlinDate(today, -CATCH_UP_DAYS);
    await setCountedThrough(
      manager,
      id,
      shiftBerlinDate(
        startedOn && startedOn > catchUpFrom ? startedOn : today,
        -1,
      ),
    );
  }
  return Boolean(status);
};

const end = async (
  manager: EntityManager,
  id: number,
  today: BerlinDate,
  now: Date,
) =>
  Boolean(
    await transition(manager, id, now, async (match) =>
      match.status === OpportunityVolunteerStatusType.ACTIVE &&
      match.endedOn &&
      match.endedOn <= today
        ? OpportunityVolunteerStatusType.PAST
        : null,
    ),
  );

async function transition(
  manager: EntityManager,
  id: number,
  now: Date,
  next: (
    match: OpportunityVolunteer,
  ) => Promise<OpportunityVolunteerStatusType | null>,
): Promise<OpportunityVolunteerStatusType | null> {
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
  if (status) {
    match.status = status;
    await manager.save(match, { data: { now } });
  }
  return status;
}
