import { FastifyInstance } from "fastify";
import {
  ActivityLogSource,
  OpportunityType,
  OpportunityVolunteerStatusType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Deal from "../../../data/entity/deal.entity";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import OpportunityVolunteerTimeslot from "../../../data/entity/m2m/opportunity-volunteer-timeslot";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import Timeslot from "../../../data/entity/time/timeslot.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { createServer } from "../../../server";
import {
  updateMatchSchedule,
  wallClockToDate,
} from "../../../server/utils/data/match-schedule";
import { countScheduledHours } from "../../../services/jobs/count-scheduled-hours";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

type Slot = [rrule: string, start: string, end: string];

describe("countScheduledHours", () => {
  const suffix = randomNumericSuffix();
  const minute = String((Number(suffix) % 50) + 5).padStart(2, "0");
  const at = (hour: string) => `${hour}:${minute}`;
  const now = new Date("2026-12-22T05:00:00Z");

  let fastify: FastifyInstance;
  let postcodeId: number;
  const persons: Person[] = [];
  const deals: Deal[] = [];
  const volunteers: Volunteer[] = [];
  const opportunities: Opportunity[] = [];
  const timeslots: Timeslot[] = [];

  const newMatch = async (
    status: OpportunityVolunteerStatusType,
    dates: { startedOn: string; endedOn?: string },
    slots: Slot[],
    statusEngagement?: VolunteerStateEngagementType,
    type: OpportunityType = OpportunityType.REGULAR,
  ): Promise<OpportunityVolunteer> => {
    const n = volunteers.length;
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Count", lastName: `Hours${n} ${suffix}` }),
    );
    persons.push(person);
    const volunteerDeal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId }),
    );
    const opportunityDeal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.OPPORTUNITY, postcodeId }),
    );
    deals.push(volunteerDeal, opportunityDeal);
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ personId: person.id, dealId: volunteerDeal.id }),
    );
    volunteers.push(volunteer);
    const opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Count hours ${n} ${suffix}`,
        type,
        dealId: opportunityDeal.id,
      }),
    );
    opportunities.push(opportunity);
    const match = await fastify.db.opportunityVolunteerRepository.save(
      new OpportunityVolunteer({
        opportunityId: opportunity.id,
        volunteerId: volunteer.id,
        status,
      }),
    );
    await fastify.db.opportunityVolunteerRepository.query(
      `UPDATE "public"."opportunity_volunteer"
          SET "started_on" = $2, "ended_on" = $3, "counted_through" = CAST($2 AS date) - 1
        WHERE "id" = $1`,
      [match.id, dates.startedOn, dates.endedOn ?? null],
    );
    if (statusEngagement) {
      await fastify.db.volunteerRepository.update(volunteer.id, {
        statusEngagement,
      });
    }
    const manager = fastify.db.opportunityVolunteerRepository.manager;
    for (const [rrule, start, end] of slots) {
      const timeslot = await manager.save(
        new Timeslot({
          rrule,
          start: wallClockToDate(start),
          end: wallClockToDate(end),
        }),
      );
      timeslots.push(timeslot);
      await manager.save(
        new OpportunityVolunteerTimeslot({
          opportunityVolunteerId: match.id,
          timeslotId: timeslot.id,
        }),
      );
    }
    return match;
  };

  const rowsOf = async ({ id }: OpportunityVolunteer) =>
    (
      await fastify.db.activityLogRepository.find({
        where: { opportunityVolunteerId: id },
        order: { date: "ASC" },
      })
    ).map(({ date, hours, source, skippedAt }) => ({
      date: String(date),
      hours,
      source,
      skipped: skippedAt !== null,
    }));

  const counted = (date: string, hours: number, skipped = false) => ({
    date,
    hours,
    source: ActivityLogSource.SCHEDULE,
    skipped,
  });

  const statusOf = async ({ id }: OpportunityVolunteer) =>
    (await fastify.db.opportunityVolunteerRepository.findOneByOrFail({ id }))
      .status;

  const run = (
    at: Date = now,
    only: OpportunityVolunteer | OpportunityVolunteer[],
  ) =>
    countScheduledHours(
      fastify,
      at,
      [only].flat().map(({ volunteerId }) => volunteerId),
    );

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    postcodeId = (await firstSeeded(fastify.db.postcodeRepository)).id;
  });

  afterAll(async () => {
    if (!fastify) {
      return;
    }
    const volunteerIds = volunteers.map(({ id }) => id);
    const manager = fastify.db.opportunityVolunteerRepository.manager;
    const links = await manager.find(OpportunityVolunteerTimeslot, {
      where: { opportunityVolunteer: { volunteerId: In(volunteerIds) } },
    });
    await fastify.db.opportunityVolunteerRepository.delete({
      volunteerId: In(volunteerIds),
    });
    await manager.delete(Timeslot, {
      id: In([
        ...timeslots.map(({ id }) => id),
        ...links.map(({ timeslotId }) => timeslotId),
      ]),
    });
    await fastify.db.opportunityRepository.delete({
      id: In(opportunities.map(({ id }) => id)),
    });
    await fastify.db.volunteerRepository.delete({ id: In(volunteerIds) });
    await fastify.db.personRepository.delete({
      id: In(persons.map(({ id }) => id)),
    });
    await fastify.db.dealRepository.delete({
      id: In(deals.map(({ id }) => id)),
    });
    await fastify.close();
  });

  it("counts every slot from the start date up to yesterday and the end date, once", async () => {
    const twoSlots = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-01" },
      [
        ["FREQ=WEEKLY;BYDAY=TH;", at("15"), at("18")],
        ["FREQ=WEEKLY;BYDAY=TH;", at("19"), at("20")],
      ],
    );
    const ended = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-01", endedOn: "2026-12-09" },
      [["FREQ=WEEKLY;BYDAY=MO,WE;", at("10"), at("12")]],
    );
    const biweekly = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-11-25" },
      [["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;", at("09"), at("23")]],
    );

    expect(await run(now, [twoSlots, ended, biweekly])).toBe(8);
    expect(await rowsOf(twoSlots)).toEqual([
      counted("2026-12-03", 4),
      counted("2026-12-10", 4),
      counted("2026-12-17", 4),
    ]);
    expect(await rowsOf(ended)).toEqual([
      counted("2026-12-02", 2),
      counted("2026-12-07", 2),
      counted("2026-12-09", 2),
    ]);
    expect(await rowsOf(biweekly)).toEqual([
      counted("2026-12-07", 14),
      counted("2026-12-21", 14),
    ]);

    expect(await run(now, [twoSlots, ended, biweekly])).toBe(0);
  });

  it("leaves dates with a manual entry or a skipped row alone", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-01" },
      [["FREQ=WEEKLY;BYDAY=TH;", at("15"), at("18")]],
    );
    await run(new Date("2026-12-05T05:00:00Z"), match);
    await fastify.db.activityLogRepository.save(
      new ActivityLog({
        opportunityVolunteerId: match.id,
        date: "2026-12-10" as unknown as Date,
        hours: 2,
        source: ActivityLogSource.MANUAL,
      }),
    );
    await fastify.db.activityLogRepository.update(
      {
        opportunityVolunteerId: match.id,
        date: "2026-12-03" as unknown as Date,
      },
      { skippedAt: now },
    );

    expect(await run(now, match)).toBe(1);
    expect(await rowsOf(match)).toEqual([
      counted("2026-12-03", 3, true),
      {
        date: "2026-12-10",
        hours: 2,
        source: ActivityLogSource.MANUAL,
        skipped: false,
      },
      counted("2026-12-17", 3),
    ]);
  });

  it("skips every new day while the volunteer is paused, even after a missed run", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-07" },
      [["FREQ=WEEKLY;BYDAY=MO;", at("10"), at("12")]],
    );
    expect(await run(new Date("2026-12-15T05:00:00Z"), match)).toBe(2);
    await fastify.db.volunteerRepository.update(match.volunteerId, {
      statusEngagement: VolunteerStateEngagementType.TEMP_UNAVAILABLE,
    });

    expect(await run(new Date("2026-12-29T05:00:00Z"), match)).toBe(2);
    expect(await rowsOf(match)).toEqual([
      counted("2026-12-07", 2),
      counted("2026-12-14", 2),
      counted("2026-12-21", 2, true),
      counted("2026-12-28", 2, true),
    ]);
  });
  it("doesn't refill days a date correction brings back", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-10" },
      [["FREQ=WEEKLY;BYDAY=TH;", at("15"), at("18")]],
    );
    await run(now, match);
    const reschedule = (patch: {
      startedOn?: string;
      endedOn?: string | null;
    }) =>
      fastify.db.opportunityVolunteerRepository.manager.transaction((manager) =>
        updateMatchSchedule(manager, match.id, patch, undefined, now),
      );
    await reschedule({ endedOn: "2026-12-12" });
    expect((await rowsOf(match)).map(({ date }) => date)).toEqual([
      "2026-12-10",
    ]);
    await reschedule({ endedOn: null, startedOn: "2026-12-01" });

    expect(await rowsOf(match)).toEqual([counted("2026-12-10", 3)]);
    expect(await run(now, match)).toBe(0);
  });

  it("doesn't count the time a reopened match was inactive", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-01" },
      [["FREQ=WEEKLY;BYDAY=TH;", at("15"), at("18")]],
    );
    await run(new Date("2026-12-05T05:00:00Z"), match);
    const repository = fastify.db.opportunityVolunteerRepository;
    for (const status of [
      OpportunityVolunteerStatusType.PAST,
      OpportunityVolunteerStatusType.ACTIVE,
    ]) {
      await repository.save({ id: match.id, status });
    }

    const { countedThrough } = await repository.findOneByOrFail({
      id: match.id,
    });
    expect(countedThrough! > "2026-12-05").toBe(true);
  });

  it("applies a changed schedule from the first day not yet counted", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-01" },
      [["FREQ=WEEKLY;BYDAY=TH;", at("15"), at("18")]],
    );
    await run(new Date("2026-12-20T05:00:00Z"), match);
    await fastify.db.opportunityVolunteerRepository.manager.transaction(
      (manager) =>
        updateMatchSchedule(
          manager,
          match.id,
          {
            slots: [
              {
                rrule: "FREQ=WEEKLY;BYDAY=FR;",
                start: at("10"),
                end: at("11"),
              },
            ],
          },
          undefined,
          new Date("2026-12-20T10:00:00Z"),
        ),
    );

    await run(new Date("2026-12-29T05:00:00Z"), match);
    expect(await rowsOf(match)).toEqual([
      counted("2026-12-03", 3),
      counted("2026-12-10", 3),
      counted("2026-12-17", 3),
      counted("2026-12-25", 1),
    ]);
  });

  it("doesn't back-fill first slots that come with an earlier start", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-01" },
      [],
    );
    await fastify.db.opportunityVolunteerRepository.manager.transaction(
      (manager) =>
        updateMatchSchedule(
          manager,
          match.id,
          {
            startedOn: "2026-11-24",
            slots: [
              {
                rrule: "FREQ=WEEKLY;BYDAY=TH;",
                start: at("15"),
                end: at("18"),
              },
            ],
          },
          undefined,
          now,
        ),
    );

    await run(now, match);
    expect(await rowsOf(match)).toEqual([]);
  });

  it("back-fills a match started through the schedule route, but not first slots on an active one", async () => {
    const thursday = [
      { rrule: "FREQ=WEEKLY;BYDAY=TH;", start: at("15"), end: at("18") },
    ];
    const starting = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-30" },
      [],
    );
    const running = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-03-01" },
      [],
    );
    const patch = (
      match: OpportunityVolunteer,
      body: Parameters<typeof updateMatchSchedule>[2],
    ) =>
      fastify.db.opportunityVolunteerRepository.manager.transaction((manager) =>
        updateMatchSchedule(manager, match.id, body, undefined, now),
      );
    await patch(starting, { startedOn: "2026-12-01", slots: thursday });
    await patch(running, { slots: thursday });
    await run(now, starting);
    await run(now, running);

    expect(await statusOf(starting)).toBe(
      OpportunityVolunteerStatusType.ACTIVE,
    );
    expect((await rowsOf(starting)).map(({ date }) => date)).toEqual([
      "2026-12-03",
      "2026-12-10",
      "2026-12-17",
    ]);
    expect(await rowsOf(running)).toEqual([]);
  });

  it("refuses to reopen an end date through the schedule, or start a paused volunteer's match", async () => {
    const ended = await newMatch(
      OpportunityVolunteerStatusType.PAST,
      { startedOn: "2026-12-01", endedOn: "2026-12-15" },
      [],
    );
    const paused = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-30" },
      [],
      VolunteerStateEngagementType.TEMP_UNAVAILABLE,
    );
    const patch = (
      match: OpportunityVolunteer,
      body: Parameters<typeof updateMatchSchedule>[2],
    ) =>
      fastify.db.opportunityVolunteerRepository.manager.transaction((manager) =>
        updateMatchSchedule(manager, match.id, body, undefined, now),
      );

    await expect(patch(ended, { endedOn: "2027-01-31" })).rejects.toThrow(
      /reopen it first/,
    );
    await expect(patch(ended, { endedOn: null })).rejects.toThrow(
      /reopen it first/,
    );
    await expect(patch(paused, { startedOn: "2026-12-01" })).rejects.toThrow(
      /paused or deactivated/,
    );
  });

  it("counts from activation, not back to a late start or over a restart", async () => {
    const late = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-20" },
      [["FREQ=WEEKLY;BYDAY=SU;", at("10"), at("12")]],
    );
    const reverted = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-11-01" },
      [["FREQ=WEEKLY;BYDAY=TH;", at("15"), at("18")]],
    );
    await fastify.db.activityLogRepository.save(
      new ActivityLog({
        opportunityVolunteerId: reverted.id,
        date: "2026-11-05" as unknown as Date,
        hours: 3,
        source: ActivityLogSource.SCHEDULE,
      }),
    );
    await fastify.db.opportunityVolunteerRepository.manager.transaction(
      (manager) =>
        updateMatchSchedule(
          manager,
          reverted.id,
          { startedOn: "2026-11-01" },
          undefined,
          now,
        ),
    );

    await run(now, [late, reverted]);
    expect(await statusOf(late)).toBe(OpportunityVolunteerStatusType.ACTIVE);
    expect(await rowsOf(late)).toEqual([]);
    expect(await statusOf(reverted)).toBe(
      OpportunityVolunteerStatusType.ACTIVE,
    );
    expect((await rowsOf(reverted)).map(({ date }) => date)).toEqual([
      "2026-11-05",
    ]);
  });

  it("doesn't count the time a matched match waited before it was set to past", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-01" },
      [["FREQ=WEEKLY;BYDAY=TH;", at("15"), at("18")]],
    );
    await fastify.db.activityLogRepository.save(
      new ActivityLog({
        opportunityVolunteerId: match.id,
        date: "2026-12-03" as unknown as Date,
        hours: 3,
        source: ActivityLogSource.SCHEDULE,
      }),
    );
    await fastify.db.opportunityVolunteerRepository.update(match.id, {
      countedThrough: "2026-12-05",
    });
    await fastify.db.opportunityVolunteerRepository.save(
      { id: match.id, status: OpportunityVolunteerStatusType.PAST },
      { data: { now } },
    );

    expect(await run(new Date("2026-12-29T05:00:00Z"), match)).toBe(0);
    expect((await rowsOf(match)).map(({ date }) => date)).toEqual([
      "2026-12-03",
    ]);
  });

  it("counts an ended match's pending days when it is reopened before the job ran", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-14" },
      [["FREQ=WEEKLY;BYDAY=MO;", at("10"), at("12")]],
    );
    const repository = fastify.db.opportunityVolunteerRepository;
    await repository.save(
      { id: match.id, status: OpportunityVolunteerStatusType.PAST },
      { data: { now: new Date("2026-12-21T12:00:00Z") } },
    );
    await repository.save(
      { id: match.id, status: OpportunityVolunteerStatusType.ACTIVE },
      { data: { now: new Date("2026-12-22T04:30:00Z") } },
    );

    expect((await rowsOf(match)).map(({ date }) => date)).toEqual([
      "2026-12-14",
      "2026-12-21",
    ]);
  });

  it("counts the end day of a match started through the route on its last day", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-30", endedOn: "2026-12-30" },
      [["FREQ=WEEKLY;BYDAY=MO,TU;", at("10"), at("12")]],
    );
    await fastify.db.opportunityVolunteerRepository.manager.transaction(
      (manager) =>
        updateMatchSchedule(
          manager,
          match.id,
          { startedOn: "2026-12-14", endedOn: "2026-12-22" },
          undefined,
          now,
        ),
    );
    await run(new Date("2026-12-23T05:00:00Z"), match);

    expect(await statusOf(match)).toBe(OpportunityVolunteerStatusType.PAST);
    expect((await rowsOf(match)).map(({ date }) => date)).toEqual([
      "2026-12-14",
      "2026-12-15",
      "2026-12-21",
      "2026-12-22",
    ]);
  });

  it("counts a one-day match the job starts on its day, not an ended match's later end", async () => {
    const oneDay = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-22", endedOn: "2026-12-22" },
      [["FREQ=WEEKLY;BYDAY=TU;", at("10"), at("12")]],
    );
    const ended = await newMatch(
      OpportunityVolunteerStatusType.PAST,
      { startedOn: "2026-12-01", endedOn: "2026-12-05" },
      [["FREQ=WEEKLY;BYDAY=TH;", at("15"), at("18")]],
    );
    await fastify.db.opportunityVolunteerRepository.update(ended.id, {
      countedThrough: "2026-12-05",
    });
    await fastify.db.opportunityVolunteerRepository.manager.transaction(
      (manager) =>
        updateMatchSchedule(
          manager,
          ended.id,
          { endedOn: "2026-12-20" },
          undefined,
          now,
        ),
    );

    await run(now, [oneDay, ended]);
    await run(new Date("2026-12-23T05:00:00Z"), [oneDay, ended]);
    expect(await statusOf(oneDay)).toBe(OpportunityVolunteerStatusType.PAST);
    expect(await rowsOf(oneDay)).toEqual([counted("2026-12-22", 2)]);
    expect(await rowsOf(ended)).toEqual([]);
    expect(await countScheduledHours(fastify, now, [])).toBe(0);
  });

  it("starts a match without counted_through at yesterday", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-01" },
      [["FREQ=WEEKLY;BYDAY=MO,TH;", at("15"), at("18")]],
    );
    await fastify.db.opportunityVolunteerRepository.update(match.id, {
      countedThrough: null,
    });

    expect(await run(now, match)).toBe(1);
    expect((await rowsOf(match)).map(({ date }) => date)).toEqual([
      "2026-12-21",
    ]);
  });

  it("only lets the start of a biweekly schedule move by whole intervals", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-11-30" },
      [["FREQ=WEEKLY;INTERVAL=2;BYDAY=MO;", at("10"), at("11")]],
    );
    await run(now, match);
    const move = (startedOn: string) =>
      fastify.db.opportunityVolunteerRepository.manager.transaction((manager) =>
        updateMatchSchedule(manager, match.id, { startedOn }, undefined, now),
      );

    await expect(move("2026-11-23")).rejects.toThrow(/2-week steps/);
    await move("2026-11-16");
    expect(await run(now, match)).toBe(0);
    expect((await rowsOf(match)).map(({ date }) => date)).toEqual([
      "2026-11-30",
      "2026-12-14",
    ]);
  });

  it("never counts a past match without an end date", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.PAST,
      { startedOn: "2026-12-01" },
      [["FREQ=WEEKLY;BYDAY=TH;", at("15"), at("18")]],
    );
    await fastify.db.opportunityVolunteerRepository.query(
      `UPDATE "public"."opportunity_volunteer" SET "ended_on" = NULL WHERE "id" = $1`,
      [match.id],
    );

    expect(await run(now, match)).toBe(0);
    expect(await rowsOf(match)).toEqual([]);
  });
  it("clears the dates of a match ended before it started", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2099-01-10", endedOn: "2099-03-01" },
      [["FREQ=WEEKLY;BYDAY=TH;", at("15"), at("18")]],
    );
    const row = await fastify.db.opportunityVolunteerRepository.findOneByOrFail(
      {
        id: match.id,
      },
    );
    row.status = OpportunityVolunteerStatusType.PAST;
    await fastify.db.opportunityVolunteerRepository.save(row);

    expect(
      await fastify.db.opportunityVolunteerRepository.findOneByOrFail({
        id: match.id,
      }),
    ).toMatchObject({ startedOn: null, endedOn: null });
  });

  it("ends an active match once its end date arrives", async () => {
    const match = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      { startedOn: "2026-12-01", endedOn: "2026-12-22" },
      [["FREQ=WEEKLY;BYDAY=MO;", at("10"), at("11")]],
    );

    await run(now, match);
    expect(await statusOf(match)).toBe(OpportunityVolunteerStatusType.PAST);
    expect(await run(new Date("2026-12-23T05:00:00Z"), match)).toBe(0);
    expect((await rowsOf(match)).map(({ date }) => date)).toEqual([
      "2026-12-07",
      "2026-12-14",
      "2026-12-21",
    ]);
  });

  it("leaves matched matches alone when they have counted hours, aren't regular, or the volunteer is paused", async () => {
    const reverted = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-01" },
      [],
    );
    await fastify.db.activityLogRepository.save(
      new ActivityLog({
        opportunityVolunteerId: reverted.id,
        date: "2026-12-03" as unknown as Date,
        hours: 3,
        source: ActivityLogSource.SCHEDULE,
      }),
    );
    const onetimer = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-01" },
      [],
      undefined,
      OpportunityType.EVENTS,
    );

    const paused = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-01" },
      [],
      VolunteerStateEngagementType.TEMP_UNAVAILABLE,
    );

    await run(now, [reverted, onetimer, paused]);
    expect(await statusOf(paused)).toBe(OpportunityVolunteerStatusType.MATCHED);
    expect(await statusOf(reverted)).toBe(
      OpportunityVolunteerStatusType.MATCHED,
    );
    expect(await statusOf(onetimer)).toBe(
      OpportunityVolunteerStatusType.MATCHED,
    );
  });

  it("activates a matched match on its start date and counts from then", async () => {
    const started = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-20" },
      [["FREQ=WEEKLY;BYDAY=SU;", at("10"), at("12")]],
    );
    const ended = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-14", endedOn: "2026-12-16" },
      [["FREQ=WEEKLY;BYDAY=FR;", at("10"), at("11")]],
    );
    const endsToday = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-21", endedOn: "2026-12-22" },
      [],
    );
    const upcoming = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { startedOn: "2026-12-23" },
      [["FREQ=WEEKLY;BYDAY=WE;", at("10"), at("11")]],
    );

    expect(
      await run(new Date("2026-12-20T05:00:00Z"), [
        started,
        ended,
        endsToday,
        upcoming,
      ]),
    ).toBe(0);
    expect(await run(now, [started, ended, endsToday, upcoming])).toBe(1);
    expect(await statusOf(started)).toBe(OpportunityVolunteerStatusType.ACTIVE);
    expect(await rowsOf(started)).toEqual([counted("2026-12-20", 2)]);
    expect(await statusOf(ended)).toBe(OpportunityVolunteerStatusType.PAST);
    expect(await rowsOf(ended)).toEqual([]);
    expect(
      await fastify.db.opportunityVolunteerRepository.findOneByOrFail({
        id: endsToday.id,
      }),
    ).toMatchObject({
      status: OpportunityVolunteerStatusType.PAST,
      endedOn: "2026-12-22",
    });
    expect(await statusOf(upcoming)).toBe(
      OpportunityVolunteerStatusType.MATCHED,
    );
    expect(await rowsOf(upcoming)).toEqual([]);
  });
});
