import {
  ActivityLogSource,
  BerlinDate,
  OpportunityType,
  OpportunityVolunteerStatusType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { EntityManager } from "typeorm";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Timeslot from "../../../data/entity/time/timeslot.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { getIsoDay } from "../../../data/utils/by-day-code";
import {
  isoWeekdayOf,
  shiftBerlinDate,
  weeksBetween,
} from "../../../services/jobs/berlin-dates";
import { lockMatch } from "./assert-date-not-counted";
import { isVolunteerDeactivated } from "./is-volunteer-deactivated";
import { parseWeeklyRrule } from "./weekly-rrule";

const PAUSED = [
  VolunteerStateEngagementType.TEMP_UNAVAILABLE,
  VolunteerStateEngagementType.INACTIVE,
];

type WeeklySlot = { isoDays: number[]; interval: number; hours: number };

const latest = (date: BerlinDate, other?: BerlinDate | null) =>
  other && other > date ? other : date;

const earliest = (date: BerlinDate, other: BerlinDate | null) =>
  other && other < date ? other : date;

export async function countMatchHours(
  manager: EntityManager,
  id: number,
  {
    yesterday,
    now,
    range,
  }: {
    yesterday: BerlinDate;
    now: Date;
    range?: { from: BerlinDate; until: BerlinDate };
  },
): Promise<number> {
  await lockMatch(manager, id);
  const match = await manager.findOneOrFail(OpportunityVolunteer, {
    select: {
      id: true,
      status: true,
      volunteerId: true,
      startedOn: true,
      endedOn: true,
      countedThrough: true,
      opportunity: { id: true, type: true },
    },
    where: { id },
    relations: { timeslots: { timeslot: true }, opportunity: true },
  });
  const { startedOn, endedOn, status, countedThrough } = match;
  const isOpen = status === OpportunityVolunteerStatusType.ACTIVE;
  const isEnded = status === OpportunityVolunteerStatusType.PAST && endedOn;
  if (
    !startedOn ||
    !(isOpen || isEnded) ||
    match.opportunity.type !== OpportunityType.REGULAR
  ) {
    return 0;
  }
  const until = earliest(earliest(yesterday, endedOn), range?.until ?? null);
  const firstDay =
    range?.from ??
    (countedThrough
      ? shiftBerlinDate(countedThrough, 1)
      : (await manager.exists(ActivityLog, {
            where: {
              opportunityVolunteerId: id,
              source: ActivityLogSource.MANUAL,
            },
          }))
        ? yesterday
        : startedOn);
  const from = latest(startedOn, firstDay);
  if (from > until) {
    if (!range && (!countedThrough || countedThrough < until)) {
      await setCountedThrough(manager, id, until);
    }
    return 0;
  }

  const slots = (match.timeslots ?? []).flatMap(({ timeslot }) =>
    weeklySlot(timeslot),
  );
  const rows: [BerlinDate, number][] = [];
  for (let date = from; date <= until; date = shiftBerlinDate(date, 1)) {
    const hours = hoursOn(slots, startedOn, date);
    if (hours > 0) {
      rows.push([date, hours]);
    }
  }
  const existing: { date: BerlinDate }[] = await manager.query(
    `SELECT to_char("date", 'YYYY-MM-DD') AS "date"
       FROM "public"."activity_log"
      WHERE "opportunity_volunteer_id" = $1 AND "date" BETWEEN $2 AND $3`,
    [id, from, until],
  );
  const taken = new Set(existing.map(({ date }) => date));
  const missing = rows.filter(([date]) => !taken.has(date));

  let inserted: unknown[] = [];
  if (missing.length) {
    const pausedAfter =
      !range && (await isPaused(manager, match.volunteerId))
        ? (countedThrough ?? shiftBerlinDate(yesterday, -1))
        : null;
    inserted = await manager.query(
      `INSERT INTO "public"."activity_log"
              ("opportunity_volunteer_id", "date", "hours", "source", "skipped_at")
       SELECT $1, t."date", t."hours", 'schedule', CASE WHEN t."date" > $4::date THEN $5::timestamptz END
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
  }
  if (!range) {
    await setCountedThrough(manager, id, until);
  }
  return inserted.length;
}

export const setCountedThrough = (
  manager: EntityManager,
  id: number,
  date: BerlinDate,
) =>
  manager.query(
    `UPDATE "public"."opportunity_volunteer" SET "counted_through" = $2 WHERE "id" = $1`,
    [id, date],
  );

export async function isPaused(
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
