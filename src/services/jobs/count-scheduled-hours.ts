import { FastifyInstance } from "fastify";
import {
  ActivityLogSource,
  BerlinDate,
  OpportunityType,
  OpportunityVolunteerStatusType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { EntityManager, In, IsNull, LessThanOrEqual, Not, Raw } from "typeorm";
import ActivityLog from "../../data/entity/m2m/activity-log.entity";
import OpportunityVolunteer from "../../data/entity/m2m/opportunity-volunteer";
import Timeslot from "../../data/entity/time/timeslot.entity";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";
import { lockParents } from "../../data/subscribers/opportunity-volunteer.subscriber";
import { getIsoDay } from "../../data/utils/by-day-code";
import { lockMatch } from "../../server/utils/data/assert-date-not-counted";
import { isVolunteerDeactivated } from "../../server/utils/data/is-volunteer-deactivated";
import {
  parseWeeklyRrule,
  startedStatus,
} from "../../server/utils/data/match-schedule";
import {
  berlinDateOf,
  isoWeekdayOf,
  shiftBerlinDate,
  weeksBetween,
} from "./berlin-dates";
import { reportCronFailure } from "./report-cron-failure";

const JOB = "countScheduledHours";

const PAUSED = [
  VolunteerStateEngagementType.TEMP_UNAVAILABLE,
  VolunteerStateEngagementType.INACTIVE,
];

type WeeklySlot = { isoDays: number[]; interval: number; hours: number };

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

  const matches = await repository.find({
    select: { id: true },
    where: {
      status: In([
        OpportunityVolunteerStatusType.ACTIVE,
        OpportunityVolunteerStatusType.PAST,
      ]),
      startedOn: Not(IsNull()),
      id: Raw(
        (alias) =>
          `EXISTS (SELECT 1 FROM "public"."opportunity_volunteer_timeslot" "link" WHERE "link"."opportunity_volunteer_id" = ${alias})`,
      ),
      ...scope,
    },
    order: { id: "ASC" },
  });
  let added = 0;
  for (const { id } of matches) {
    try {
      added += await repository.manager.transaction((manager) =>
        countMatch(manager, id, yesterday, now),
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

async function countMatch(
  manager: EntityManager,
  id: number,
  yesterday: BerlinDate,
  now: Date,
): Promise<number> {
  await lockMatch(manager, id);
  const match = await manager.findOneOrFail(OpportunityVolunteer, {
    select: {
      id: true,
      status: true,
      volunteerId: true,
      startedOn: true,
      endedOn: true,
    },
    where: { id },
    relations: { timeslots: { timeslot: true } },
  });
  const { startedOn, endedOn, status } = match;
  const isOpen = status === OpportunityVolunteerStatusType.ACTIVE;
  const isEnded = status === OpportunityVolunteerStatusType.PAST && endedOn;
  if (!startedOn || !(isOpen || isEnded)) {
    return 0;
  }
  const until = endedOn && endedOn < yesterday ? endedOn : yesterday;
  const [{ first, last }]: {
    first: BerlinDate | null;
    last: BerlinDate | null;
  }[] = await manager.query(
    `SELECT to_char(min("date"), 'YYYY-MM-DD') AS "first",
              to_char(max("date"), 'YYYY-MM-DD') AS "last"
         FROM "public"."activity_log"
        WHERE "opportunity_volunteer_id" = $1 AND "source" = 'schedule'`,
    [id],
  );
  const isNew = (date: BerlinDate) =>
    !first || !last || date < first || date > last;
  const slots = (match.timeslots ?? []).flatMap(({ timeslot }) =>
    weeklySlot(timeslot),
  );
  const rows: [BerlinDate, number][] = [];
  for (let date = startedOn; date <= until; date = shiftBerlinDate(date, 1)) {
    const hours = isNew(date) ? hoursOn(slots, startedOn, date) : 0;
    if (hours > 0) {
      rows.push([date, hours]);
    }
  }
  if (!rows.length) {
    return 0;
  }

  const manual: { date: BerlinDate }[] = await manager.query(
    `SELECT to_char("date", 'YYYY-MM-DD') AS "date"
       FROM "public"."activity_log"
      WHERE "opportunity_volunteer_id" = $1 AND "source" = 'manual'
        AND "date" BETWEEN $2 AND $3`,
    [id, startedOn, until],
  );
  const taken = new Set(manual.map(({ date }) => date));
  const missing = rows.filter(([date]) => !taken.has(date));
  if (!missing.length) {
    return 0;
  }

  const pausedAfter = (await isPaused(manager, match.volunteerId))
    ? (last ?? shiftBerlinDate(yesterday, -1))
    : null;
  const inserted: unknown[] = await manager.query(
    `INSERT INTO "public"."activity_log"
            ("opportunity_volunteer_id", "date", "hours", "source", "skipped_at")
     SELECT $1, t."date", t."hours", 'schedule',
            CASE WHEN t."date" > $4::date THEN $5::timestamptz END
       FROM unnest($2::date[], $3::numeric[]) AS t("date", "hours")
     ON CONFLICT DO NOTHING
     RETURNING "id"`,
    [
      id,
      missing.map(([date]) => date),
      missing.map(([, hours]) => hours),
      pausedAfter,
      now,
    ],
  );
  return inserted.length;
}

async function isPaused(
  manager: EntityManager,
  volunteerId: number,
): Promise<boolean> {
  const volunteer = await manager.findOne(Volunteer, {
    select: { id: true, statusEngagement: true },
    where: { id: volunteerId },
  });
  return (
    (volunteer?.statusEngagement !== undefined &&
      PAUSED.includes(volunteer.statusEngagement)) ||
    (await isVolunteerDeactivated(manager, volunteerId))
  );
}

function weeklySlot({ rrule, start, end }: Timeslot): WeeklySlot[] {
  const rule = parseWeeklyRrule(rrule ?? "");
  const hours =
    Math.round(
      ((new Date(end).getTime() - new Date(start).getTime()) / 3_600_000) * 100,
    ) / 100;
  if (!rule || !(hours > 0)) {
    return [];
  }
  return [
    { isoDays: rule.days.map(getIsoDay), interval: rule.interval, hours },
  ];
}

function hoursOn(
  slots: WeeklySlot[],
  startedOn: BerlinDate,
  date: BerlinDate,
): number {
  const isoDay = isoWeekdayOf(date);
  const week = weeksBetween(startedOn, date);
  return slots
    .filter(
      ({ isoDays, interval }) =>
        isoDays.includes(isoDay) && week % interval === 0,
    )
    .reduce((sum, { hours }) => Math.round((sum + hours) * 100) / 100, 0);
}
