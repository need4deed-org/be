import {
  ActivityLogSource,
  ApiMatchSchedulePatch,
  ApiMatchScheduleSlot,
  BerlinDate,
  OpportunityVolunteerStatusType,
} from "need4deed-sdk";
import { Brackets, EntityManager } from "typeorm";
import { BadRequestError, NotFoundError } from "../../../config";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import OpportunityVolunteerTimeslot from "../../../data/entity/m2m/opportunity-volunteer-timeslot";
import Timeslot from "../../../data/entity/time/timeslot.entity";
import { lockParents } from "../../../data/subscribers/opportunity-volunteer.subscriber";
import { BY_DAY_CODES } from "../../../data/utils/by-day-code";
import {
  berlinDateOf,
  shiftBerlinDate,
  weeksBetween,
} from "../../../services/jobs/berlin-dates";
import { countMatchHours, isPaused } from "./count-match-hours";
import { parseWeeklyRrule } from "./weekly-rrule";

const WALL_CLOCK_DAY = [2024, 0, 1] as const;

const EARLIEST_START = "2020-01-01";

export function normalizeWeeklyRrule(rrule: string): string {
  const parsed = parseWeeklyRrule(rrule);
  if (!parsed) {
    throw new BadRequestError(`Not a weekly schedule rule: ${rrule}`);
  }
  const { days, interval } = parsed;
  const byDay = BY_DAY_CODES.filter((code) => days.includes(code)).join(",");
  return `FREQ=WEEKLY;${interval > 1 ? `INTERVAL=${interval};` : ""}BYDAY=${byDay};`;
}

export function wallClockToDate(time: string): Date {
  const [hours, minutes] = time.split(":").map(Number);
  return new Date(...WALL_CLOCK_DAY, hours, minutes);
}

export function dateToWallClock(date: Date, isEnd = false): string {
  const d = new Date(date);
  const nextDay = d.getDate() !== WALL_CLOCK_DAY[2];
  const hours = isEnd && nextDay ? 24 : d.getHours();
  return `${String(hours).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

export function dtoMatchScheduleSlot(timeslot: Timeslot): ApiMatchScheduleSlot {
  return {
    rrule: timeslot.rrule,
    start: dateToWallClock(timeslot.start),
    end: dateToWallClock(timeslot.end, true),
  };
}

async function getOrCreateSlotTimeslot(
  manager: EntityManager,
  slot: ApiMatchScheduleSlot,
): Promise<Timeslot> {
  const start = wallClockToDate(slot.start);
  const end = wallClockToDate(slot.end);
  if (end <= start) {
    throw new BadRequestError(
      `A slot must end after it starts: ${slot.start}-${slot.end}`,
    );
  }
  const where = { rrule: normalizeWeeklyRrule(slot.rrule), start, end };
  await manager.query("SELECT pg_advisory_xact_lock(hashtext('timeslot'))");
  const existing = await manager.findOne(Timeslot, { where });
  return existing ?? manager.save(new Timeslot(where));
}

export const startedStatus = (
  endedOn: BerlinDate | null,
  today: BerlinDate,
): OpportunityVolunteerStatusType =>
  endedOn && endedOn <= today
    ? OpportunityVolunteerStatusType.PAST
    : OpportunityVolunteerStatusType.ACTIVE;

const slotKey = ({ rrule, start, end }: ApiMatchScheduleSlot) =>
  `${normalizeWeeklyRrule(rrule)} ${start}-${end}`;

async function assertWholeIntervals(
  manager: EntityManager,
  id: number,
  from: BerlinDate,
  to: BerlinDate,
  nextSlots?: ApiMatchScheduleSlot[],
): Promise<void> {
  const rrules =
    nextSlots?.map(({ rrule }) => rrule) ??
    (
      await manager.find(OpportunityVolunteerTimeslot, {
        where: { opportunityVolunteerId: id },
        relations: { timeslot: true },
      })
    ).map(({ timeslot }) => timeslot.rrule ?? "");
  const weeks = Math.abs(weeksBetween(from, to));
  const interval = rrules
    .map((rrule) => parseWeeklyRrule(rrule)?.interval ?? 1)
    .find((n) => weeks % n !== 0);
  if (interval) {
    throw new BadRequestError(
      `This schedule repeats every ${interval} weeks; move the start date by whole ${interval}-week steps so the counted weeks stay the same.`,
    );
  }
}

function assertNoOverlap(slots: ApiMatchScheduleSlot[]): void {
  const unique = new Map(slots.map((slot) => [slotKey(slot), slot]));
  const parsed = [...unique.values()].map((slot) => ({
    slot,
    days: parseWeeklyRrule(slot.rrule)?.days ?? [],
  }));
  for (const [i, a] of parsed.entries()) {
    for (const b of parsed.slice(i + 1)) {
      if (
        a.days.some((day) => b.days.includes(day)) &&
        a.slot.start < b.slot.end &&
        b.slot.start < a.slot.end
      ) {
        throw new BadRequestError(
          `Slots overlap: ${a.slot.start}-${a.slot.end} and ${b.slot.start}-${b.slot.end}`,
        );
      }
    }
  }
}

export async function updateMatchSchedule(
  manager: EntityManager,
  id: number,
  patch: ApiMatchSchedulePatch,
  actorUserId: number | undefined,
  now: Date = new Date(),
): Promise<void> {
  await manager.query(
    "SELECT pg_advisory_xact_lock(hashtext('match-schedule'), $1)",
    [id],
  );
  const parents = await manager.findOne(OpportunityVolunteer, {
    select: { id: true, opportunityId: true, volunteerId: true },
    where: { id },
  });
  if (!parents) {
    throw new NotFoundError(`OpportunityVolunteer id:${id} not found`);
  }
  await lockParents(
    { manager, queryRunner: manager.queryRunner! },
    {
      opportunityIds: [parents.opportunityId],
      volunteerIds: [parents.volunteerId],
    },
  );
  const match = await manager.findOneOrFail(OpportunityVolunteer, {
    where: { id },
    lock: { mode: "for_no_key_update" },
  });
  const startedOn: BerlinDate | null =
    patch.startedOn !== undefined ? patch.startedOn : match.startedOn;
  const endedOn: BerlinDate | null =
    patch.endedOn !== undefined ? patch.endedOn : match.endedOn;
  if (patch.startedOn && patch.startedOn < EARLIEST_START) {
    throw new BadRequestError(
      `A start date can't be before ${EARLIEST_START}.`,
    );
  }
  if (endedOn && !startedOn) {
    throw new BadRequestError("Set a start date before an end date.");
  }
  if (startedOn && endedOn && endedOn < startedOn) {
    throw new BadRequestError("The end date can't be before the start date.");
  }
  if (patch.startedOn === null && match.startedOn) {
    if (match.status === OpportunityVolunteerStatusType.ACTIVE) {
      throw new BadRequestError("An active match needs a start date.");
    }
    const hasCounted = await manager.exists(ActivityLog, {
      where: { opportunityVolunteerId: id, source: ActivityLogSource.SCHEDULE },
    });
    if (hasCounted) {
      throw new BadRequestError(
        "This match has hours counted from its schedule; move the start date instead of clearing it.",
      );
    }
  }
  if (
    match.status === OpportunityVolunteerStatusType.ACTIVE &&
    patch.startedOn &&
    patch.startedOn > berlinDateOf(now)
  ) {
    throw new BadRequestError(
      "An active match can't start in the future; set it back to matched first.",
    );
  }
  if (
    match.status === OpportunityVolunteerStatusType.PENDING &&
    patch.startedOn
  ) {
    throw new BadRequestError(
      "A suggested match needs to be matched before it can start.",
    );
  }

  const today = berlinDateOf(now);
  const previousStart = match.startedOn;
  const previousStatus = match.status;
  const previousEnd = match.endedOn;
  const previousCountedThrough = match.countedThrough;
  if (previousStart && startedOn && startedOn !== previousStart) {
    const hasCounted = await manager.exists(ActivityLog, {
      where: { opportunityVolunteerId: id, source: ActivityLogSource.SCHEDULE },
    });
    if (hasCounted) {
      await assertWholeIntervals(
        manager,
        id,
        previousStart,
        startedOn,
        patch.slots,
      );
    }
  }
  if (patch.slots) {
    assertNoOverlap(patch.slots);
  }
  if (
    match.status === OpportunityVolunteerStatusType.PAST &&
    patch.endedOn !== undefined &&
    patch.endedOn !== match.endedOn &&
    (!patch.endedOn || patch.endedOn > today)
  ) {
    throw new BadRequestError(
      "An ended match can't get a future end date; reopen it first.",
    );
  }

  match.startedOn = startedOn;
  match.endedOn = endedOn;
  if (
    patch.startedOn &&
    patch.startedOn <= today &&
    match.status === OpportunityVolunteerStatusType.MATCHED
  ) {
    match.status = startedStatus(endedOn, today);
  }
  const startsNow =
    match.status !== OpportunityVolunteerStatusType.MATCHED &&
    previousStatus === OpportunityVolunteerStatusType.MATCHED;
  if (startsNow && (await isPaused(manager, match.volunteerId))) {
    throw new BadRequestError(
      "This volunteer is paused or deactivated; make them available before the match starts.",
    );
  }
  if (
    patch.slots &&
    (previousStatus === OpportunityVolunteerStatusType.ACTIVE ||
      previousStatus === OpportunityVolunteerStatusType.PAST)
  ) {
    await countMatchHours(manager, id, {
      yesterday: shiftBerlinDate(today, -1),
      now,
    });
    const { countedThrough } = await manager.findOneOrFail(
      OpportunityVolunteer,
      { select: { id: true, countedThrough: true }, where: { id } },
    );
    match.countedThrough = countedThrough;
  }
  const restarts =
    startsNow &&
    (await manager.exists(ActivityLog, {
      where: { opportunityVolunteerId: id, source: ActivityLogSource.SCHEDULE },
    }));
  await manager.save(match, { data: { actorUserId, now } });

  if (patch.slots) {
    const timeslots: Timeslot[] = [];
    for (const slot of patch.slots) {
      timeslots.push(await getOrCreateSlotTimeslot(manager, slot));
    }
    await manager.delete(OpportunityVolunteerTimeslot, {
      opportunityVolunteerId: id,
    });
    const timeslotIds = [...new Set(timeslots.map((t) => t.id))];
    await manager.save(
      timeslotIds.map(
        (timeslotId) =>
          new OpportunityVolunteerTimeslot({
            opportunityVolunteerId: id,
            timeslotId,
          }),
      ),
    );
  }

  const yesterday = shiftBerlinDate(today, -1);
  const datesChanged =
    patch.startedOn !== undefined || patch.endedOn !== undefined;
  if (match.startedOn && datesChanged) {
    await manager
      .createQueryBuilder()
      .delete()
      .from(ActivityLog)
      .where("opportunity_volunteer_id = :id", { id })
      .andWhere("source = :source", { source: ActivityLogSource.SCHEDULE })
      .andWhere("skipped_at IS NULL")
      .andWhere(
        new Brackets((qb) => {
          qb.where("date < :startedOn", { startedOn: match.startedOn });
          if (match.endedOn) {
            qb.orWhere("date > :endedOn", { endedOn: match.endedOn });
          }
        }),
      )
      .execute();
  }

  if (startsNow && startedOn && !restarts) {
    await countMatchHours(manager, id, {
      yesterday,
      now,
      range: { from: startedOn, until: yesterday },
    });
  } else if (previousStart && startedOn && startedOn < previousStart) {
    await countMatchHours(manager, id, {
      yesterday,
      now,
      range: { from: startedOn, until: shiftBerlinDate(previousStart, -1) },
    });
  }
  if (
    previousEnd &&
    previousCountedThrough &&
    previousCountedThrough > previousEnd &&
    (!endedOn || endedOn > previousEnd)
  ) {
    await countMatchHours(manager, id, {
      yesterday,
      now,
      range: {
        from: shiftBerlinDate(previousEnd, 1),
        until: previousCountedThrough,
      },
    });
  }
}

export async function loadMatchSchedule(manager: EntityManager, id: number) {
  const match = await manager.findOne(OpportunityVolunteer, {
    where: { id },
    relations: { timeslots: { timeslot: true } },
    order: { timeslots: { id: "ASC" } },
  });
  if (!match) {
    throw new NotFoundError(`OpportunityVolunteer id:${id} not found`);
  }
  return {
    startedOn: match.startedOn ?? null,
    endedOn: match.endedOn ?? null,
    slots: (match.timeslots ?? []).map(({ timeslot }) =>
      dtoMatchScheduleSlot(timeslot),
    ),
  };
}
