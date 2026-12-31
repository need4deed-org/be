import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  CommunicationType,
  ContactMethodType,
  ContactType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Deal from "../../../data/entity/deal.entity";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { createServer } from "../../../server";
import {
  addDays,
  berlinDateOf,
  monthsAgo,
} from "../../../services/jobs/berlin-dates";
import { scanCheckIns } from "../../../services/jobs/scan-check-ins";
import { ensureNeed4deedAgent } from "../../data/need4deed-agent-fixture";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

describe("scanCheckIns", () => {
  const suffix = randomNumericSuffix();
  const now = new Date("2026-12-22T05:00:00Z");
  const today = berlinDateOf(now);

  let fastify: FastifyInstance;
  let otherNgo: Agent;
  let postcodeId: number;
  let need4deedAgentId: number;
  const persons: Person[] = [];
  const deals: Deal[] = [];
  const volunteers: Volunteer[] = [];
  const opportunities: Opportunity[] = [];

  const newMatch = async (
    status: OpportunityVolunteerStatusType,
    dates: { matchedAt?: Date; startedOn?: string },
    ownerAgentId: number | null = null,
    type: OpportunityType = OpportunityType.REGULAR,
  ): Promise<OpportunityVolunteer> => {
    const n = volunteers.length;
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Check", lastName: `In${n} ${suffix}` }),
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
      new Volunteer({
        personId: person.id,
        dealId: volunteerDeal.id,
        ownerAgentId,
      }),
    );
    volunteers.push(volunteer);
    const opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Check-in ${n} ${suffix}`,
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
          SET "matched_at" = $2, "started_on" = $3
        WHERE "id" = $1`,
      [match.id, dates.matchedAt ?? null, dates.startedOn ?? null],
    );
    return match;
  };

  const checkInsOf = (match: OpportunityVolunteer) =>
    fastify.db.communicationRepository.findBy({
      volunteerId: match.volunteerId,
      opportunityId: match.opportunityId,
    });

  const run = (at: Date = now) =>
    scanCheckIns(
      fastify,
      at,
      volunteers.map(({ id }) => id),
    );

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    postcodeId = (await firstSeeded(fastify.db.postcodeRepository)).id;
    need4deedAgentId = await ensureNeed4deedAgent();
    otherNgo = await fastify.db.agentRepository.save(
      new Agent({
        title: `Check-in NGO ${suffix}`,
        engagementStatus: AgentEngagementStatusType.ACTIVE,
      }),
    );
  });

  afterAll(async () => {
    if (!fastify) {
      return;
    }
    const volunteerIds = volunteers.map(({ id }) => id);
    await fastify.db.communicationRepository.delete({
      volunteerId: In(volunteerIds),
    });
    await fastify.db.opportunityVolunteerRepository.delete({
      volunteerId: In(volunteerIds),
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
    await fastify.db.agentRepository.delete({ id: otherNgo.id });
    await fastify.close();
  });

  it("plans a call 1 month after the match and 3 and 6 months after the start, once", async () => {
    const oneMonth = await newMatch(OpportunityVolunteerStatusType.MATCHED, {
      matchedAt: monthsAgo(1, now),
    });
    const threeMonths = await newMatch(OpportunityVolunteerStatusType.ACTIVE, {
      matchedAt: monthsAgo(4, now),
      startedOn: berlinDateOf(monthsAgo(3, now)),
    });
    const sixMonths = await newMatch(OpportunityVolunteerStatusType.ACTIVE, {
      matchedAt: monthsAgo(7, now),
      startedOn: berlinDateOf(monthsAgo(6, now)),
    });

    expect(await run()).toBe(3);
    for (const [match, type] of [
      [oneMonth, CommunicationType.CHECK_IN_1M],
      [threeMonths, CommunicationType.CHECK_IN_3M],
      [sixMonths, CommunicationType.CHECK_IN_6M],
    ] as const) {
      const [checkIn, ...rest] = await checkInsOf(match);
      expect(rest).toHaveLength(0);
      expect(checkIn).toMatchObject({
        communicationType: type,
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.PHONE,
        remindOn: today,
        userId: null,
      });
    }

    expect(await run()).toBe(0);
    expect(await run(addDays(now, 1))).toBe(0);
  });

  it("covers month-end days that have no counterpart a month later", async () => {
    const lastOfMonth = await newMatch(OpportunityVolunteerStatusType.MATCHED, {
      matchedAt: new Date("2027-01-30T10:00:00Z"),
    });
    const startedLate = await newMatch(OpportunityVolunteerStatusType.ACTIVE, {
      matchedAt: new Date("2026-11-01T10:00:00Z"),
      startedOn: "2026-11-30",
    });
    for (const day of ["2027-02-28", "2027-03-01"]) {
      await run(new Date(`${day}T05:00:00Z`));
    }
    expect(await checkInsOf(lastOfMonth)).toHaveLength(1);
    expect(await checkInsOf(startedLate)).toHaveLength(1);
    expect(await run(new Date("2027-03-02T05:00:00Z"))).toBe(0);
  });

  it("plans again for a new match with the same opportunity", async () => {
    const match = await newMatch(OpportunityVolunteerStatusType.MATCHED, {
      matchedAt: monthsAgo(1, now),
    });
    await fastify.db.communicationRepository.save(
      fastify.db.communicationRepository.create({
        volunteerId: match.volunteerId,
        opportunityId: match.opportunityId,
        communicationType: CommunicationType.CHECK_IN_1M,
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.PHONE,
      }),
    );
    await fastify.db.communicationRepository.query(
      `UPDATE "public"."communication" SET "date" = $1 WHERE "volunteer_id" = $2`,
      [monthsAgo(5, now), match.volunteerId],
    );
    await run();
    expect(await checkInsOf(match)).toHaveLength(2);
  });

  it("leaves out matches outside the window or in the wrong status", async () => {
    const tooOld = await newMatch(OpportunityVolunteerStatusType.MATCHED, {
      matchedAt: monthsAgo(2, now),
    });
    const tooNew = await newMatch(OpportunityVolunteerStatusType.MATCHED, {
      matchedAt: addDays(now, -10),
    });
    const alreadyActive = await newMatch(
      OpportunityVolunteerStatusType.ACTIVE,
      {
        matchedAt: monthsAgo(1, now),
        startedOn: berlinDateOf(addDays(now, -20)),
      },
    );
    const dayBefore = await newMatch(OpportunityVolunteerStatusType.ACTIVE, {
      matchedAt: monthsAgo(4, now),
      startedOn: berlinDateOf(monthsAgo(3, addDays(now, -1))),
    });
    const oneTimer = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { matchedAt: monthsAgo(1, now) },
      null,
      OpportunityType.EVENTS,
    );
    const ended = await newMatch(OpportunityVolunteerStatusType.PAST, {
      matchedAt: monthsAgo(4, now),
      startedOn: berlinDateOf(monthsAgo(3, now)),
    });

    await run();
    for (const match of [
      tooOld,
      tooNew,
      alreadyActive,
      dayBefore,
      oneTimer,
      ended,
    ]) {
      expect(await checkInsOf(match)).toHaveLength(0);
    }
  });

  it("covers need4deed's own volunteers and skips those another NGO owns", async () => {
    const owned = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { matchedAt: monthsAgo(1, now) },
      otherNgo.id,
    );
    const ours = await newMatch(
      OpportunityVolunteerStatusType.MATCHED,
      { matchedAt: monthsAgo(1, now) },
      need4deedAgentId,
    );
    await run();
    expect(await checkInsOf(owned)).toHaveLength(0);
    expect(await checkInsOf(ours)).toHaveLength(1);
  });

  it("skips volunteers who are no longer engaged", async () => {
    const match = await newMatch(OpportunityVolunteerStatusType.MATCHED, {
      matchedAt: monthsAgo(1, now),
    });
    await fastify.db.volunteerRepository.update(match.volunteerId, {
      statusEngagement: VolunteerStateEngagementType.INACTIVE,
    });
    await run();
    expect(await checkInsOf(match)).toHaveLength(0);
  });
});
