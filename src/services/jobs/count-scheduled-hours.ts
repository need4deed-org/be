import { FastifyInstance } from "fastify";
import {
  BerlinDate,
  OpportunityVolunteerStatusType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { EntityManager, In, IsNull, LessThanOrEqual, Not } from "typeorm";
import OpportunityVolunteer from "../../data/entity/m2m/opportunity-volunteer";
import Timeslot from "../../data/entity/time/timeslot.entity";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";
import { lockParents } from "../../data/subscribers/opportunity-volunteer.subscriber";
import { getIsoDay, isByDayCode } from "../../data/utils/by-day-code";
import { lockMatch } from "../../server/utils/data/assert-date-not-counted";
import { isVolunteerDeactivated } from "../../server/utils/data/is-volunteer-deactivated";
import { startedStatus } from "../../server/utils/data/match-schedule";
import { berlinDateOf } from "./berlin-dates";
import { reportCronFailure } from "./report-cron-failure";

const JOB = "countScheduledHours";

const DAY_MS = 24 * 60 * 60 * 1000;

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
  const yesterday = shiftDate(today, -1);
  const scope = volunteerIds ? { volunteerId: In(volunteerIds) } : {};
  const repository = fastify.db.opportunityVolunteerRepository;

  const due = await repository.find({
    select: { id: true },
    where: {
      status: OpportunityVolunteerStatusType.MATCHED,
      startedOn: LessThanOrEqual(today),
      ...scope,
    },
    order: { id: "ASC" },
  });
  for (const { id } of due) {
    try {
      await repository.manager.transaction((manager) =>
        activate(manager, id, today),
      );
    } catch (err) {
      await reportCronFailure(fastify, JOB, `activating match ${id}`, err);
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
      timeslots: { id: Not(IsNull()) },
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
      await reportCronFailure(fastify, JOB, `match ${id}`, err);
    }
  }
  fastify.log.info(
    `${JOB}: activated ${due.length} match(es), added ${added} day(s)`,
  );
  return added;
}

async function activate(
  manager: EntityManager,
  id: number,
  today: BerlinDate,
): Promise<void> {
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
  if (
    match.status !== OpportunityVolunteerStatusType.MATCHED ||
    !match.startedOn ||
    match.startedOn > today
  ) {
    return;
  }
  match.status = startedStatus(match.endedOn, today);
  await manager.save(match);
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
  const { startedOn, endedOn } = match;
  const isCounted =
    match.status === OpportunityVolunteerStatusType.ACTIVE ||
    match.status === OpportunityVolunteerStatusType.PAST;
  const until = endedOn && endedOn < yesterday ? endedOn : yesterday;
  if (!isCounted || !startedOn || until < startedOn) {
    return 0;
  }
  const slots = (match.timeslots ?? []).flatMap(({ timeslot }) =>
    weeklySlot(timeslot),
  );
  const rows: [BerlinDate, number][] = [];
  for (let date = startedOn; date <= until; date = shiftDate(date, 1)) {
    const hours = hoursOn(slots, startedOn, date);
    if (hours > 0) {
      rows.push([date, hours]);
    }
  }
  if (!rows.length) {
    return 0;
  }

  const existing: { date: BerlinDate }[] = await manager.query(
    `SELECT to_char("date", 'YYYY-MM-DD') AS "date"
       FROM "public"."activity_log"
      WHERE "opportunity_volunteer_id" = $1 AND "date" BETWEEN $2 AND $3`,
    [id, startedOn, until],
  );
  const taken = new Set(existing.map(({ date }) => date));
  const missing = rows.filter(([date]) => !taken.has(date));
  if (!missing.length) {
    return 0;
  }

  const skippedAt = (await isPaused(manager, match.volunteerId)) ? now : null;
  const inserted: unknown[] = await manager.query(
    `INSERT INTO "public"."activity_log"
            ("opportunity_volunteer_id", "date", "hours", "source", "skipped_at")
     SELECT $1, t."date", t."hours", 'schedule', $4
       FROM unnest($2::date[], $3::numeric[]) AS t("date", "hours")
     ON CONFLICT DO NOTHING
     RETURNING "id"`,
    [
      id,
      missing.map(([date]) => date),
      missing.map(([, hours]) => hours),
      skippedAt,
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
  const parts = new Map(
    (rrule ?? "")
      .split(";")
      .filter(Boolean)
      .map((part) => part.split("=") as [string, string]),
  );
  const isoDays = (parts.get("BYDAY") ?? "")
    .split(",")
    .filter(isByDayCode)
    .map(getIsoDay);
  const interval = Number(parts.get("INTERVAL") ?? 1);
  const hours =
    Math.round(
      ((new Date(end).getTime() - new Date(start).getTime()) / 3_600_000) * 100,
    ) / 100;
  if (parts.get("FREQ") !== "WEEKLY" || !isoDays.length || !(hours > 0)) {
    return [];
  }
  return [{ isoDays, interval, hours }];
}

function hoursOn(
  slots: WeeklySlot[],
  startedOn: BerlinDate,
  date: BerlinDate,
): number {
  const isoDay = isoDayOf(date);
  const week = Math.floor(
    (dayNumber(date) - isoDay - (dayNumber(startedOn) - isoDayOf(startedOn))) /
      7,
  );
  return slots
    .filter(
      ({ isoDays, interval }) =>
        isoDays.includes(isoDay) && week % interval === 0,
    )
    .reduce((sum, { hours }) => Math.round((sum + hours) * 100) / 100, 0);
}

const dayNumber = (date: BerlinDate) =>
  Date.parse(`${date}T00:00:00Z`) / DAY_MS;

const isoDayOf = (date: BerlinDate) =>
  ((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7) + 1;

const shiftDate = (date: BerlinDate, days: number): BerlinDate =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS)
    .toISOString()
    .slice(0, 10);
