import { FastifyInstance } from "fastify";
import {
  ActivityLogSource,
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { berlinDateOf } from "../../../services/jobs/berlin-dates";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

type Caller = "coordinator" | "ngo";

describe("match schedule and counted hours", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  let ngo: Agent;
  let postcodeId: number;
  const persons: Person[] = [];
  const deals: Deal[] = [];
  const volunteers: Volunteer[] = [];
  const opportunities: Opportunity[] = [];
  const cookies = {} as Record<Caller, string>;
  const userIds = {} as Record<Caller, number>;

  const call = (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    as: Caller = "coordinator",
    payload?: object,
  ) =>
    fastify.inject({
      method,
      url,
      payload,
      cookies: { [accessCookieName]: cookies[as] },
    });

  const newMatch = async (
    status = OpportunityVolunteerStatusType.MATCHED,
  ): Promise<OpportunityVolunteer> => {
    const n = volunteers.length;
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Schedule", lastName: `V${n}${suffix}` }),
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
        title: `Schedule ${n} ${suffix}`,
        type: OpportunityType.REGULAR,
        agentId: ngo.id,
        dealId: opportunityDeal.id,
      }),
    );
    opportunities.push(opportunity);
    return fastify.db.opportunityVolunteerRepository.save(
      new OpportunityVolunteer({
        opportunityId: opportunity.id,
        volunteerId: volunteer.id,
        status,
      }),
    );
  };

  const reload = (id: number) =>
    fastify.db.opportunityVolunteerRepository.findOneByOrFail({ id });

  const countedRow = (opportunityVolunteerId: number, date: string) =>
    fastify.db.activityLogRepository.save(
      new ActivityLog({
        opportunityVolunteerId,
        date: date as unknown as Date,
        hours: 3,
        source: ActivityLogSource.SCHEDULE,
      }),
    );

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    postcodeId = (await firstSeeded(fastify.db.postcodeRepository)).id;

    ngo = await fastify.db.agentRepository.save(
      new Agent({
        title: `Schedule NGO ${suffix}`,
        engagementStatus: AgentEngagementStatusType.ACTIVE,
      }),
    );

    const pwHash = await hashPassword(PASSWORD);
    const roles: Record<Caller, UserRole> = {
      coordinator: UserRole.COORDINATOR,
      ngo: UserRole.AGENT,
    };
    for (const caller of Object.keys(roles) as Caller[]) {
      const person = await fastify.db.personRepository.save(
        new Person({ firstName: "Caller", lastName: `${caller}${suffix}` }),
      );
      persons.push(person);
      if (caller === "ngo") {
        await fastify.db.agentPersonRepository.save(
          new AgentPerson({
            agentId: ngo.id,
            personId: person.id,
            role: AgentRoleType.VOLUNTEER_COORDINATOR,
            status: AgentMembershipStatus.ACTIVE,
          }),
        );
      }
      const email = `match-schedule-${caller}-${suffix}@test.need4deed.org`;
      const user = await fastify.db.userRepository.save(
        new User({
          email,
          password: pwHash,
          role: roles[caller],
          isActive: true,
          personId: person.id,
        }),
      );
      userIds[caller] = user.id;
      const res = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: PASSWORD },
      });
      cookies[caller] = res.cookies.find((c) => c.name === accessCookieName)
        ?.value as string;
    }
  });

  afterAll(async () => {
    if (!fastify) {
      return;
    }
    await fastify.db.opportunityVolunteerRepository.delete({
      volunteerId: In(volunteers.map(({ id }) => id)),
    });
    await fastify.db.opportunityRepository.delete({
      id: In(opportunities.map(({ id }) => id)),
    });
    await fastify.db.volunteerRepository.delete({
      id: In(volunteers.map(({ id }) => id)),
    });
    const personIds = persons.map(({ id }) => id);
    await fastify.db.agentPersonRepository.delete({ personId: In(personIds) });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.dealRepository.delete({
      id: In(deals.map(({ id }) => id)),
    });
    await fastify.db.agentRepository.delete({ id: ngo.id });
    await fastify.close();
  });

  describe("lifecycle dates", () => {
    it("records when a match is made, not when it is suggested", async () => {
      const pending = await newMatch(OpportunityVolunteerStatusType.PENDING);
      expect((await reload(pending.id)).matchedAt).toBeNull();

      const matched = await newMatch();
      const row = await reload(matched.id);
      expect(row.matchedAt).toBeInstanceOf(Date);
      expect(row.startedOn).toBeNull();
    });

    it("stamps the start date on activation and the end date when it ends", async () => {
      const match = await newMatch();
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}`,
        "coordinator",
        {
          status: OpportunityVolunteerStatusType.ACTIVE,
        },
      );
      expect(res.statusCode).toBe(204);
      const active = await reload(match.id);
      expect(active.startedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.PAST,
      });
      const past = await reload(match.id);
      expect(past.endedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(past.matchedAt?.getTime()).toBe(active.matchedAt?.getTime());

      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.ACTIVE,
      });
      expect((await reload(match.id)).endedOn).toBeNull();
    });

    it("ends a match that never started without an end date", async () => {
      const match = await newMatch();
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.PAST,
      });
      expect((await reload(match.id)).endedOn).toBeNull();
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        {
          slots: [
            { rrule: "FREQ=WEEKLY;BYDAY=TU", start: "09:00", end: "10:00" },
          ],
        },
      );
      expect(res.statusCode).toBe(200);
    });

    it("forgets the match date when the match goes back to a suggestion", async () => {
      const match = await newMatch();
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.PENDING,
      });
      expect((await reload(match.id)).matchedAt).toBeNull();
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.MATCHED,
      });
      expect((await reload(match.id)).matchedAt).toBeInstanceOf(Date);
    });

    it("clears an old end date and a future start when a match becomes active", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      const { startedOn } = await reload(match.id);
      await countedRow(match.id, startedOn as string);
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.PAST,
      });
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.MATCHED,
      });
      expect((await reload(match.id)).endedOn).not.toBeNull();
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.ACTIVE,
      });
      expect((await reload(match.id)).endedOn).toBeNull();

      const future = await newMatch();
      await call(
        "PATCH",
        `/opportunity-volunteer/${future.id}/schedule`,
        "coordinator",
        { startedOn: "2099-01-01" },
      );
      await call(
        "PATCH",
        `/opportunity-volunteer/${future.id}`,
        "coordinator",
        {
          status: OpportunityVolunteerStatusType.ACTIVE,
        },
      );
      const active = await reload(future.id);
      expect(active.startedOn).not.toBe("2099-01-01");
      expect(active.startedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it("returns the dates on the volunteer's matches", async () => {
      const match = await newMatch();
      const res = await call(
        "GET",
        `/volunteer/${match.volunteerId}/opportunity-linked`,
      );
      expect(res.statusCode).toBe(200);
      const [entry] = res.json().data;
      expect(entry.matchedAt).toEqual(expect.any(String));
      expect(entry.startedOn).toBeNull();
      expect(entry.endedOn).toBeNull();
    });
  });

  describe("PATCH /opportunity-volunteer/:id/schedule", () => {
    it("sets the dates and slots, and activates the match", async () => {
      const match = await newMatch();
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        {
          startedOn: "2026-11-05",
          slots: [
            { rrule: "FREQ=WEEKLY;BYDAY=TH", start: "15:00", end: "18:00" },
            {
              rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=SA,MO",
              start: "10:30",
              end: "12:00",
            },
          ],
        },
      );
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({
        startedOn: "2026-11-05",
        endedOn: null,
        slots: expect.arrayContaining([
          { rrule: "FREQ=WEEKLY;BYDAY=TH;", start: "15:00", end: "18:00" },
          {
            rrule: "FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,SA;",
            start: "10:30",
            end: "12:00",
          },
        ]),
      });
      expect((await reload(match.id)).status).toBe(
        OpportunityVolunteerStatusType.ACTIVE,
      );

      const read = await call(
        "GET",
        `/opportunity-volunteer/${match.id}/schedule`,
      );
      expect(read.json().slots).toHaveLength(2);
    });

    it("lets the opportunity's NGO set the schedule", async () => {
      const match = await newMatch();
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "ngo",
        { startedOn: "2026-12-01" },
      );
      expect(res.statusCode).toBe(200);
    });

    it.each([
      [
        "an end before the start",
        { startedOn: "2026-12-10", endedOn: "2026-12-01" },
      ],
      ["an end without a start", { endedOn: "2026-12-01" }],
      [
        "a slot that ends before it starts",
        {
          slots: [
            { rrule: "FREQ=WEEKLY;BYDAY=TH", start: "18:00", end: "15:00" },
          ],
        },
      ],
      [
        "a rule that is not weekly",
        { slots: [{ rrule: "FREQ=DAILY", start: "15:00", end: "18:00" }] },
      ],
      ["an empty patch", {}],
      ["a start date long ago", { startedOn: "1926-12-01" }],
    ])("rejects %s", async (_case, payload) => {
      const match = await newMatch();
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        payload,
      );
      expect(res.statusCode).toBe(400);
    });

    it("keeps a start date on an active match", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: null },
      );
      expect(res.statusCode).toBe(400);
    });

    it("sets slots on an active match that predates start dates", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      await fastify.db.opportunityVolunteerRepository.query(
        `UPDATE "public"."opportunity_volunteer" SET "started_on" = NULL WHERE "id" = $1`,
        [match.id],
      );
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        {
          slots: [
            { rrule: "FREQ=WEEKLY;BYDAY=WE", start: "16:00", end: "17:00" },
          ],
        },
      );
      expect(res.statusCode).toBe(200);
    });

    it("won't start a match that is only suggested", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.PENDING);
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2026-12-01" },
      );
      expect(res.statusCode).toBe(400);
      expect((await reload(match.id)).status).toBe(
        OpportunityVolunteerStatusType.PENDING,
      );
    });

    it("keeps one slot when the same slot is sent twice", async () => {
      const match = await newMatch();
      const minute = String(Number(suffix) % 60).padStart(2, "0");
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        {
          slots: [
            {
              rrule: "FREQ=WEEKLY;BYDAY=FR",
              start: `07:${minute}`,
              end: "08:59",
            },
            {
              rrule: "FREQ=WEEKLY;BYDAY=FR;",
              start: `07:${minute}`,
              end: "08:59",
            },
          ],
        },
      );
      expect(res.statusCode).toBe(200);
      expect(res.json().slots).toHaveLength(1);
    });

    it("won't clear the start date of a match with counted hours", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      await countedRow(match.id, "2026-12-16");
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.PAST,
      });
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: null, endedOn: null },
      );
      expect(res.statusCode).toBe(400);
      expect(
        await fastify.db.activityLogRepository.countBy({
          opportunityVolunteerId: match.id,
        }),
      ).toBe(1);
    });

    it("doesn't restart a match when only its slots change", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.MATCHED,
      });
      const back = await reload(match.id);
      expect(back.startedOn).toBeNull();
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "ngo",
        {
          slots: [
            { rrule: "FREQ=WEEKLY;BYDAY=MO", start: "08:00", end: "09:00" },
          ],
        },
      );
      expect(res.statusCode).toBe(200);
      expect((await reload(match.id)).status).toBe(
        OpportunityVolunteerStatusType.MATCHED,
      );
    });

    it("drops counted hours outside the new dates and keeps manual ones", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2026-11-01" },
      );
      const early = await countedRow(match.id, "2026-11-05");
      const kept = await countedRow(match.id, "2026-11-19");
      const late = await countedRow(match.id, "2026-12-03");
      const manual = await fastify.db.activityLogRepository.save(
        new ActivityLog({
          opportunityVolunteerId: match.id,
          date: "2026-11-06" as unknown as Date,
          hours: 2,
        }),
      );

      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2026-11-10", endedOn: "2026-11-30" },
      );
      expect(res.statusCode).toBe(200);
      const left = await fastify.db.activityLogRepository.findBy({
        opportunityVolunteerId: match.id,
      });
      expect(left.map(({ id }) => id).sort()).toEqual(
        [kept.id, manual.id].sort(),
      );
      expect(left.map(({ id }) => id)).not.toContain(early.id);
      expect(left.map(({ id }) => id)).not.toContain(late.id);

      const slotsOnly = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "ngo",
        {
          slots: [
            { rrule: "FREQ=WEEKLY;BYDAY=TH", start: "15:00", end: "18:00" },
          ],
        },
      );
      expect(slotsOnly.statusCode).toBe(200);
      expect(
        await fastify.db.activityLogRepository.countBy({
          opportunityVolunteerId: match.id,
        }),
      ).toBe(2);
    });

    it("won't move an active match's start into the future", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2099-01-01" },
      );
      expect(res.statusCode).toBe(400);
    });

    it("ends a matched match whose dates are both past", async () => {
      const match = await newMatch();
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2026-11-01", endedOn: "2026-11-30" },
      );
      expect(res.statusCode).toBe(200);
      const row = await reload(match.id);
      expect(row.status).toBe(OpportunityVolunteerStatusType.PAST);
      expect(row.endedOn).toBe("2026-11-30");
    });

    it("doesn't give a match that never started an end date", async () => {
      const match = await newMatch();
      await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2099-01-01" },
      );
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.PAST,
      });
      expect((await reload(match.id)).endedOn).toBeNull();
    });

    it("keeps a planned end date when a start date activates the match", async () => {
      const match = await newMatch();
      await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2099-01-01", endedOn: "2099-06-30" },
      );
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2026-12-20" },
      );
      expect(res.json().endedOn).toBe("2099-06-30");
      expect((await reload(match.id)).status).toBe(
        OpportunityVolunteerStatusType.ACTIVE,
      );
    });

    it("keeps skipped days skipped when the dates move", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2026-11-01" },
      );
      const skippedDay = await countedRow(match.id, "2026-11-05");
      await call("PATCH", `/activity-log/${skippedDay.id}`, "coordinator", {
        skipped: true,
      });
      await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2026-11-10" },
      );
      const row = await fastify.db.activityLogRepository.findOneBy({
        id: skippedDay.id,
      });
      expect(row?.skippedAt).toBeInstanceOf(Date);
      const restore = await call(
        "PATCH",
        `/activity-log/${skippedDay.id}`,
        "coordinator",
        { skipped: false },
      );
      expect(restore.statusCode).toBe(409);
    });

    it("rejects overlapping slots and marks when a changed schedule applies from", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      const schedule = (slots: object[]) =>
        call(
          "PATCH",
          `/opportunity-volunteer/${match.id}/schedule`,
          "coordinator",
          { slots },
        );
      const overlap = await schedule([
        { rrule: "FREQ=WEEKLY;BYDAY=TH;", start: "10:00", end: "12:00" },
        { rrule: "FREQ=WEEKLY;BYDAY=MO,TH;", start: "11:00", end: "13:00" },
      ]);
      expect(overlap.statusCode).toBe(400);

      const thursday = [
        { rrule: "FREQ=WEEKLY;BYDAY=TH;", start: "10:00", end: "12:00" },
      ];
      const friday = [
        { rrule: "FREQ=WEEKLY;BYDAY=FR;", start: "10:00", end: "12:00" },
      ];
      expect((await schedule(thursday)).statusCode).toBe(200);
      expect((await reload(match.id)).scheduleFrom).toBeNull();
      await fastify.db.opportunityVolunteerRepository.update(match.id, {
        startedOn: "2026-12-01",
      });
      await countedRow(match.id, "2026-12-03");
      const dayBefore = berlinDateOf(new Date());
      expect((await schedule(friday)).statusCode).toBe(200);
      const dayAfter = berlinDateOf(new Date());
      expect([dayBefore, dayAfter]).toContain(
        (await reload(match.id)).scheduleFrom,
      );
      await fastify.db.opportunityVolunteerRepository.update(match.id, {
        scheduleFrom: "2026-01-01",
      });
      expect((await schedule(friday)).statusCode).toBe(200);
      expect((await reload(match.id)).scheduleFrom).toBe("2026-01-01");
    });

    it("ends early a match with a planned end date", async () => {
      const match = await newMatch();
      await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2026-12-20", endedOn: "2099-06-30" },
      );
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.PAST,
      });
      const row = await reload(match.id);
      expect(row.endedOn).not.toBe("2099-06-30");
      expect(row.endedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    });

    it("leaves a match matched when its start date is still ahead", async () => {
      const match = await newMatch();
      const res = await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2099-01-01" },
      );
      expect(res.statusCode).toBe(200);
      expect((await reload(match.id)).status).toBe(
        OpportunityVolunteerStatusType.MATCHED,
      );
    });

    it("keeps the dates of a match with counted hours that goes back to matched", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      const { startedOn } = await reload(match.id);
      const counted = await countedRow(match.id, startedOn as string);
      await call("PATCH", `/opportunity-volunteer/${match.id}`, "coordinator", {
        status: OpportunityVolunteerStatusType.MATCHED,
      });
      expect((await reload(match.id)).startedOn).toBe(startedOn);
      await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "ngo",
        {
          slots: [
            { rrule: "FREQ=WEEKLY;BYDAY=SU", start: "11:00", end: "12:00" },
          ],
        },
      );
      const row = await fastify.db.activityLogRepository.findOneByOrFail({
        id: counted.id,
      });
      expect(row.skippedAt).toBeNull();
    });
  });

  describe("counted hours on the activity log", () => {
    it("records manual entries with who made them", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      const res = await call(
        "POST",
        `/opportunity-volunteer/${match.id}/activity-log`,
        "coordinator",
        { date: "2026-12-02", hours: 2 },
      );
      expect(res.statusCode).toBe(201);
      expect(res.json().data).toMatchObject({
        source: "manual",
        skippedAt: null,
        createdByUserId: userIds.coordinator,
        updatedByUserId: userIds.coordinator,
      });
    });

    it("refuses a manual entry on a date already counted", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      await countedRow(match.id, "2026-12-03");
      const res = await call(
        "POST",
        `/opportunity-volunteer/${match.id}/activity-log`,
        "coordinator",
        { date: "2026-12-03", hours: 2 },
      );
      expect(res.statusCode).toBe(409);
    });

    it("refuses to move a manual entry onto a date already counted", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      await countedRow(match.id, "2026-12-08");
      const manual = await fastify.db.activityLogRepository.save(
        new ActivityLog({
          opportunityVolunteerId: match.id,
          date: "2026-12-09" as unknown as Date,
          hours: 2,
        }),
      );
      const res = await call(
        "PATCH",
        `/activity-log/${manual.id}`,
        "coordinator",
        { date: "2026-12-08" },
      );
      expect(res.statusCode).toBe(409);
    });

    it("skips and restores counted hours and leaves skipped ones out of the total", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2026-12-01" },
      );
      const counted = await countedRow(match.id, "2026-12-10");
      await countedRow(match.id, "2026-12-17");

      const skip = await call("PATCH", `/activity-log/${counted.id}`, "ngo", {
        skipped: true,
      });
      expect(skip.statusCode).toBe(200);
      expect(skip.json().data.skippedAt).toEqual(expect.any(String));
      expect(skip.json().data.updatedByUserId).toBe(userIds.ngo);

      const list = await call(
        "GET",
        `/opportunity-volunteer/${match.id}/activity-log`,
      );
      expect(list.json().totalHours).toBe(3);
      expect(list.json().count).toBe(2);

      const restore = await call(
        "PATCH",
        `/activity-log/${counted.id}`,
        "coordinator",
        { skipped: false },
      );
      expect(restore.json().data.skippedAt).toBeNull();

      const unknown = await call(
        "PATCH",
        `/activity-log/${counted.id}`,
        "coordinator",
        { skipped: null },
      );
      expect(unknown.statusCode).toBe(400);
    });

    it("keeps counted hours from being deleted, re-dated or skipped together with an edit", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      const counted = await countedRow(match.id, "2026-12-11");

      expect(
        (await call("DELETE", `/activity-log/${counted.id}`)).statusCode,
      ).toBe(400);
      expect(
        (
          await call("PATCH", `/activity-log/${counted.id}`, "coordinator", {
            date: "2026-12-12",
          })
        ).statusCode,
      ).toBe(400);
      expect(
        (
          await call("PATCH", `/activity-log/${counted.id}`, "coordinator", {
            skipped: true,
            hours: 1,
          })
        ).statusCode,
      ).toBe(400);

      const edit = await call(
        "PATCH",
        `/activity-log/${counted.id}`,
        "coordinator",
        { date: "2026-12-11", hours: 2.5 },
      );
      expect(edit.statusCode).toBe(200);
      expect(edit.json().data).toMatchObject({
        hours: 2.5,
        source: "schedule",
      });
    });

    it("won't restore counted hours over a manual entry for that date", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      await call(
        "PATCH",
        `/opportunity-volunteer/${match.id}/schedule`,
        "coordinator",
        { startedOn: "2026-12-01" },
      );
      const counted = await countedRow(match.id, "2026-12-14");
      await call("PATCH", `/activity-log/${counted.id}`, "coordinator", {
        skipped: true,
      });
      const manual = await call(
        "POST",
        `/opportunity-volunteer/${match.id}/activity-log`,
        "coordinator",
        { date: "2026-12-14", hours: 2 },
      );
      expect(manual.statusCode).toBe(201);
      const restore = await call(
        "PATCH",
        `/activity-log/${counted.id}`,
        "coordinator",
        { skipped: false },
      );
      expect(restore.statusCode).toBe(409);
    });

    it("refuses to skip a manual entry", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      const manual = await fastify.db.activityLogRepository.save(
        new ActivityLog({
          opportunityVolunteerId: match.id,
          date: "2026-12-04" as unknown as Date,
          hours: 2,
        }),
      );
      const res = await call(
        "PATCH",
        `/activity-log/${manual.id}`,
        "coordinator",
        { skipped: true },
      );
      expect(res.statusCode).toBe(400);
    });

    it("can't count the same date twice from the schedule", async () => {
      const match = await newMatch(OpportunityVolunteerStatusType.ACTIVE);
      await countedRow(match.id, "2026-12-15");
      await expect(countedRow(match.id, "2026-12-15")).rejects.toThrow();
    });
  });
});
