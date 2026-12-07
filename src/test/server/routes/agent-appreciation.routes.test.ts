import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  AppreciationStatusType,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
  VolunteerStateAppreciationType,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Appreciation from "../../../data/entity/volunteer/appreciation.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

type AgentKey = "home" | "other" | "dormant";
type OpportunityKey = "home" | "homeUnmatched" | "other" | "dormant";
type Caller =
  | "home"
  | "colleague"
  | "other"
  | "dormant"
  | "coordinator"
  | "volunteer";
type VolunteerKey =
  | "owned"
  | "matched"
  | "lapsed"
  | "pending"
  | "stranger"
  | "dormantOwned";

const MEMBERSHIPS: Partial<Record<Caller, AgentKey>> = {
  home: "home",
  colleague: "home",
  other: "other",
  dormant: "dormant",
};

const ROLES: Record<Caller, UserRole> = {
  home: UserRole.AGENT,
  colleague: UserRole.AGENT,
  other: UserRole.AGENT,
  dormant: UserRole.AGENT,
  coordinator: UserRole.COORDINATOR,
  volunteer: UserRole.VOLUNTEER,
};

describe("NGO users appreciate their own and matched volunteers (be#1456)", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();

  const agents = {} as Record<AgentKey, Agent>;
  const opportunities = {} as Record<OpportunityKey, Opportunity>;
  const volunteers = {} as Record<VolunteerKey, Volunteer>;
  const cookies = {} as Record<Caller, string>;
  const userIds = {} as Record<Caller, number>;
  const persons: Person[] = [];
  const deals: Deal[] = [];

  const body = (opportunityId?: number) => ({
    title: VolunteerStateAppreciationType.T_SHIRT,
    status: AppreciationStatusType.PENDING,
    dateDue: "2026-12-24T00:00:00.000Z",
    ...(opportunityId !== undefined && { opportunityId }),
  });

  const list = (as: Caller, volunteer: VolunteerKey) =>
    fastify.inject({
      method: "GET",
      url: `/volunteer/${volunteers[volunteer].id}/appreciation`,
      cookies: { [accessCookieName]: cookies[as] },
    });

  const create = (
    as: Caller,
    volunteer: VolunteerKey,
    opportunity?: OpportunityKey,
  ) =>
    fastify.inject({
      method: "POST",
      url: `/volunteer/${volunteers[volunteer].id}/appreciation`,
      cookies: { [accessCookieName]: cookies[as] },
      payload: body(opportunity && opportunities[opportunity].id),
    });

  const patch = (as: Caller, id: number, payload: object) =>
    fastify.inject({
      method: "PATCH",
      url: `/appreciation/${id}`,
      cookies: { [accessCookieName]: cookies[as] },
      payload,
    });

  const remove = (as: Caller, id: number) =>
    fastify.inject({
      method: "DELETE",
      url: `/appreciation/${id}`,
      cookies: { [accessCookieName]: cookies[as] },
    });

  const seed = (
    by: Caller,
    volunteer: VolunteerKey,
    opportunity: OpportunityKey,
  ) =>
    fastify.db.appreciationRepository.save(
      new Appreciation({
        ...body(),
        dateDue: new Date(body().dateDue),
        volunteerId: volunteers[volunteer].id,
        opportunityId: opportunities[opportunity].id,
        userId: userIds[by],
      }),
    );

  const listedIds = async (as: Caller, volunteer: VolunteerKey) => {
    const res = await list(as, volunteer);
    expect(res.statusCode).toBe(200);
    return (res.json().data as { id: number }[]).map(({ id }) => id);
  };

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    const postcode = await firstSeeded(fastify.db.postcodeRepository);

    for (const key of ["home", "other", "dormant"] as AgentKey[]) {
      agents[key] = await fastify.db.agentRepository.save(
        new Agent({
          title: `Appreciation Agent ${key} ${suffix}`,
          engagementStatus:
            key === "dormant"
              ? AgentEngagementStatusType.INACTIVE
              : AgentEngagementStatusType.ACTIVE,
        }),
      );
    }

    const opportunityAgents: Record<OpportunityKey, AgentKey> = {
      home: "home",
      homeUnmatched: "home",
      other: "other",
      dormant: "dormant",
    };
    for (const [key, agentKey] of Object.entries(opportunityAgents) as [
      OpportunityKey,
      AgentKey,
    ][]) {
      const deal = await fastify.db.dealRepository.save(
        new Deal({ type: DealType.OPPORTUNITY, postcodeId: postcode.id }),
      );
      deals.push(deal);
      opportunities[key] = await fastify.db.opportunityRepository.save(
        new Opportunity({
          title: `Appreciation Opportunity ${key} ${suffix}`,
          type: OpportunityType.REGULAR,
          status: OpportunityStatusType.ACTIVE,
          agentId: agents[agentKey].id,
          dealId: deal.id,
        }),
      );
    }

    const pwHash = await hashPassword(PASSWORD);
    for (const caller of Object.keys(ROLES) as Caller[]) {
      const person = await fastify.db.personRepository.save(
        new Person({
          firstName: "Appreciator",
          lastName: `${caller}${suffix}`,
        }),
      );
      persons.push(person);
      const email = `appreciation-${caller}-${suffix}@test.need4deed.org`;
      const user = await fastify.db.userRepository.save(
        new User({
          email,
          password: pwHash,
          role: ROLES[caller],
          isActive: true,
          personId: person.id,
        }),
      );
      userIds[caller] = user.id;
      const agentKey = MEMBERSHIPS[caller];
      if (agentKey) {
        await fastify.db.agentPersonRepository.save(
          new AgentPerson({
            agentId: agents[agentKey].id,
            personId: person.id,
            role: AgentRoleType.VOLUNTEER_COORDINATOR,
            status: AgentMembershipStatus.ACTIVE,
          }),
        );
      }
      const res = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: PASSWORD },
      });
      cookies[caller] = res.cookies.find((c) => c.name === accessCookieName)
        ?.value as string;
    }

    const owners: Record<VolunteerKey, number | null> = {
      owned: agents.home.id,
      matched: null,
      lapsed: null,
      pending: null,
      stranger: null,
      dormantOwned: agents.dormant.id,
    };
    for (const [key, ownerAgentId] of Object.entries(owners) as [
      VolunteerKey,
      number | null,
    ][]) {
      const person = await fastify.db.personRepository.save(
        new Person({ firstName: `Appreciated ${key}`, lastName: `${suffix}` }),
      );
      persons.push(person);
      const deal = await fastify.db.dealRepository.save(
        new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
      );
      deals.push(deal);
      volunteers[key] = await fastify.db.volunteerRepository.save(
        new Volunteer({ dealId: deal.id, personId: person.id, ownerAgentId }),
      );
    }

    const matches: [
      VolunteerKey,
      OpportunityKey,
      OpportunityVolunteerStatusType,
    ][] = [
      ["matched", "home", OpportunityVolunteerStatusType.MATCHED],
      ["matched", "other", OpportunityVolunteerStatusType.ACTIVE],
      ["lapsed", "home", OpportunityVolunteerStatusType.PAST],
      ["pending", "home", OpportunityVolunteerStatusType.PENDING],
    ];
    for (const [volunteer, opportunity, status] of matches) {
      await fastify.db.opportunityVolunteerRepository.save(
        new OpportunityVolunteer({
          volunteerId: volunteers[volunteer].id,
          opportunityId: opportunities[opportunity].id,
          status,
        }),
      );
    }
  });

  afterAll(async () => {
    const volunteerIds = Object.values(volunteers).map(({ id }) => id);
    await fastify.db.appreciationRepository.delete({
      volunteerId: In(volunteerIds),
    });
    await fastify.db.opportunityVolunteerRepository.delete({
      volunteerId: In(volunteerIds),
    });
    await fastify.db.volunteerRepository.delete({ id: In(volunteerIds) });
    await fastify.db.opportunityRepository.delete({
      id: In(Object.values(opportunities).map(({ id }) => id)),
    });
    await fastify.db.dealRepository.delete({
      id: In(deals.map(({ id }) => id)),
    });
    const personIds = persons.map(({ id }) => id);
    await fastify.db.agentPersonRepository.delete({ personId: In(personIds) });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.agentRepository.delete({
      id: In(Object.values(agents).map(({ id }) => id)),
    });
    await fastify.close();
  });

  describe("GET /volunteer/:id/appreciation", () => {
    it("shows every row of a volunteer the NGO owns", async () => {
      const own = await seed("coordinator", "owned", "home");
      const elsewhere = await seed("coordinator", "owned", "other");
      expect(await listedIds("home", "owned")).toEqual([own.id, elsewhere.id]);
    });

    it("shows a matched volunteer's rows only on the opportunities they are matched with", async () => {
      const onHome = await seed("coordinator", "matched", "home");
      const onOther = await seed("other", "matched", "other");
      await seed("home", "matched", "homeUnmatched");
      expect(await listedIds("home", "matched")).toEqual([onHome.id]);
      expect(await listedIds("other", "matched")).toEqual([onOther.id]);
      expect(await listedIds("coordinator", "matched")).toHaveLength(3);
    });

    it("lists nothing for a pending or unrelated volunteer", async () => {
      await seed("coordinator", "pending", "home");
      await seed("coordinator", "stranger", "other");
      expect(await listedIds("home", "pending")).toEqual([]);
      expect(await listedIds("home", "stranger")).toEqual([]);
    });

    it("lists nothing to members of an inactive NGO", async () => {
      await seed("coordinator", "dormantOwned", "dormant");
      expect(await listedIds("dormant", "dormantOwned")).toEqual([]);
    });
  });

  describe("POST /volunteer/:id/appreciation", () => {
    it("adds one for a volunteer the NGO owns, without an opportunity", async () => {
      const res = await create("home", "owned");
      expect(res.statusCode).toBe(201);
      expect(res.json().data.userId).toBe(userIds.home);
    });

    it("adds one for a matched volunteer on the matched opportunity", async () => {
      const res = await create("home", "matched", "home");
      expect(res.statusCode).toBe(201);
      expect(res.json().data.opportunityId).toBe(opportunities.home.id);
    });

    it("adds one for a volunteer whose match is past", async () => {
      expect((await create("home", "lapsed", "home")).statusCode).toBe(201);
    });

    it("400s an id in the body and leaves that row alone", async () => {
      const target = await seed("coordinator", "matched", "other");
      const res = await fastify.inject({
        method: "POST",
        url: `/volunteer/${volunteers.owned.id}/appreciation`,
        cookies: { [accessCookieName]: cookies.home },
        payload: { ...body(), id: target.id },
      });
      expect(res.statusCode).toBe(400);
      expect(
        await fastify.db.appreciationRepository.findOneByOrFail({
          id: target.id,
        }),
      ).toMatchObject({
        volunteerId: volunteers.matched.id,
        userId: userIds.coordinator,
      });
    });

    it("400s a matched volunteer without an opportunity", async () => {
      expect((await create("home", "matched")).statusCode).toBe(400);
    });

    it("403s a matched volunteer on another of the NGO's opportunities", async () => {
      expect(
        (await create("home", "matched", "homeUnmatched")).statusCode,
      ).toBe(403);
    });

    it("404s another NGO's opportunity", async () => {
      expect((await create("home", "matched", "other")).statusCode).toBe(404);
      expect((await create("home", "owned", "other")).statusCode).toBe(404);
    });

    it("403s pending and unrelated volunteers", async () => {
      expect((await create("home", "pending", "home")).statusCode).toBe(403);
      expect((await create("home", "stranger", "home")).statusCode).toBe(403);
    });

    it("403s members of an inactive NGO", async () => {
      expect(
        (await create("dormant", "dormantOwned", "dormant")).statusCode,
      ).toBe(403);
    });

    it("403s other roles", async () => {
      expect((await create("volunteer", "stranger")).statusCode).toBe(403);
    });

    it("keeps letting a coordinator add one for any volunteer", async () => {
      expect(
        (await create("coordinator", "stranger", "other")).statusCode,
      ).toBe(201);
    });
  });

  describe("PATCH and DELETE /appreciation/:id", () => {
    const delivered = { dateDelivery: "2026-12-20T00:00:00.000Z" };

    it("lets the NGO user edit and delete a row they created", async () => {
      const { id } = await seed("home", "matched", "home");
      const res = await patch("home", id, delivered);
      expect(res.statusCode).toBe(200);
      expect(res.json().data.status).toBe(AppreciationStatusType.RECEIVED);
      expect((await remove("home", id)).statusCode).toBe(200);
      expect(await fastify.db.appreciationRepository.existsBy({ id })).toBe(
        false,
      );
    });

    it("404s rows someone else created, even a colleague in the same NGO", async () => {
      const byColleague = await seed("colleague", "owned", "home");
      const byCoordinator = await seed("coordinator", "owned", "home");
      for (const { id } of [byColleague, byCoordinator]) {
        expect((await patch("home", id, delivered)).statusCode).toBe(404);
        expect((await remove("home", id)).statusCode).toBe(404);
      }
    });

    it("400s an id or userId in the body and leaves both rows alone", async () => {
      const own = await seed("home", "owned", "home");
      const target = await seed("coordinator", "matched", "other");
      const res = await patch("home", own.id, {
        ...delivered,
        id: target.id,
        userId: userIds.colleague,
      });
      expect(res.statusCode).toBe(400);
      expect(
        await fastify.db.appreciationRepository.findOneByOrFail({
          id: own.id,
        }),
      ).toMatchObject({ dateDelivery: null, userId: userIds.home });
      expect(
        await fastify.db.appreciationRepository.findOneByOrFail({
          id: target.id,
        }),
      ).toMatchObject({ dateDelivery: null, userId: userIds.coordinator });
    });

    it("400s moving a row to another volunteer", async () => {
      const { id } = await seed("home", "owned", "home");
      const res = await patch("home", id, {
        volunteerId: volunteers.matched.id,
      });
      expect(res.statusCode).toBe(400);
    });

    it("404s moving a row to another NGO's opportunity", async () => {
      const { id } = await seed("home", "owned", "home");
      const res = await patch("home", id, {
        opportunityId: opportunities.other.id,
      });
      expect(res.statusCode).toBe(404);
    });

    it("403s once the volunteer is no longer matched with the NGO", async () => {
      const { id } = await seed("home", "lapsed", "home");
      await fastify.db.opportunityVolunteerRepository.update(
        {
          volunteerId: volunteers.lapsed.id,
          opportunityId: opportunities.home.id,
        },
        { status: OpportunityVolunteerStatusType.PENDING },
      );
      expect((await patch("home", id, delivered)).statusCode).toBe(403);
      expect((await remove("home", id)).statusCode).toBe(403);
    });

    it("403s other roles", async () => {
      const { id } = await seed("coordinator", "stranger", "other");
      expect((await patch("volunteer", id, delivered)).statusCode).toBe(403);
      expect((await remove("volunteer", id)).statusCode).toBe(403);
    });

    it("keeps letting a coordinator edit an NGO user's row", async () => {
      const { id } = await seed("home", "matched", "home");
      expect((await patch("coordinator", id, delivered)).statusCode).toBe(200);
    });
  });
});
