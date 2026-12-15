import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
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
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

describe("DELETE /opportunity/:id by an NGO member", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const agentIds: number[] = [];
  const personIds: number[] = [];
  const dealIds: number[] = [];
  const volunteerIds: number[] = [];
  const opportunityIds: number[] = [];

  let agent: Agent;
  let inactiveAgent: Agent;
  let ngoCookie: string;
  let inactiveNgoCookie: string;
  let matched: Volunteer;
  let pending: Volunteer;
  let past: Volunteer;

  const createAgent = async (
    title: string,
    engagementStatus?: AgentEngagementStatusType,
  ) => {
    const saved = await fastify.db.agentRepository.save(
      new Agent({ title: `${title} ${suffix}`, engagementStatus }),
    );
    agentIds.push(saved.id);
    return saved;
  };

  const createVolunteer = async () => {
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    dealIds.push(deal.id);
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Volunteer" }),
    );
    personIds.push(person.id);
    const saved = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: person.id }),
    );
    volunteerIds.push(saved.id);
    return saved;
  };

  const createOpportunity = async (
    owner: Agent,
    links: [Volunteer, OpportunityVolunteerStatusType][] = [],
  ) => {
    const saved = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Test Opportunity (ngo delete) ${suffix}`,
        type: OpportunityType.REGULAR,
        status: OpportunityStatusType.ACTIVE,
        agentId: owner.id,
      }),
    );
    opportunityIds.push(saved.id);
    for (const [volunteer, status] of links) {
      await fastify.db.opportunityVolunteerRepository.save(
        new OpportunityVolunteer({
          opportunityId: saved.id,
          volunteerId: volunteer.id,
          status,
        }),
      );
    }
    return saved;
  };

  const createNgoLogin = async (owner: Agent, label: string) => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Agent" }),
    );
    personIds.push(person.id);
    const email = `agent-ngo-del-${label}-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role: UserRole.AGENT,
        isActive: true,
        personId: person.id,
      }),
    );
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({ agentId: owner.id, personId: person.id }),
    );
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    const cookie = res.cookies.find((c) => c.name === accessCookieName);
    expect(cookie).toBeDefined();
    return cookie!.value;
  };

  const deleteAs = (cookie: string, id: number) =>
    fastify.inject({
      method: "DELETE",
      url: `/opportunity/${id}`,
      cookies: { [accessCookieName]: cookie },
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    agent = await createAgent("Test Agent (ngo delete)");
    inactiveAgent = await createAgent(
      "Test Inactive Agent (ngo delete)",
      AgentEngagementStatusType.INACTIVE,
    );
    ngoCookie = await createNgoLogin(agent, "own");
    inactiveNgoCookie = await createNgoLogin(inactiveAgent, "inactive");
    matched = await createVolunteer();
    pending = await createVolunteer();
    past = await createVolunteer();
  });

  afterAll(async () => {
    await fastify.db.opportunityVolunteerRepository
      .createQueryBuilder()
      .delete()
      .where("volunteer_id IN (:...volunteerIds)", { volunteerIds })
      .execute();
    for (const id of opportunityIds) {
      await fastify.db.opportunityRepository.delete({ id });
    }
    for (const id of volunteerIds) {
      await fastify.db.volunteerRepository.delete({ id });
    }
    for (const id of dealIds) {
      await fastify.db.dealRepository.delete({ id });
    }
    for (const id of personIds) {
      await fastify.db.agentPersonRepository.delete({ personId: id });
      await fastify.db.userRepository.delete({ personId: id });
      await fastify.db.personRepository.delete({ id });
    }
    for (const id of agentIds) {
      await fastify.db.agentRepository.delete({ id });
    }
    await fastify.close();
  });

  it("deletes its own opportunity that only has pending suggestions", async () => {
    const opportunity = await createOpportunity(agent, [
      [pending, OpportunityVolunteerStatusType.PENDING],
    ]);

    const res = await deleteAs(ngoCookie, opportunity.id);

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ outcome: "deleted" });
    expect(
      await fastify.db.opportunityRepository.findOneBy({ id: opportunity.id }),
    ).toBeNull();
    expect(
      await fastify.db.opportunityVolunteerRepository.findBy({
        opportunityId: opportunity.id,
      }),
    ).toEqual([]);
  });

  it("closes its own opportunity with matched volunteers instead of deleting it", async () => {
    const opportunity = await createOpportunity(agent, [
      [matched, OpportunityVolunteerStatusType.MATCHED],
      [pending, OpportunityVolunteerStatusType.PENDING],
      [past, OpportunityVolunteerStatusType.PAST],
    ]);

    const res = await deleteAs(ngoCookie, opportunity.id);

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ outcome: "closed" });
    const closed = await fastify.db.opportunityRepository.findOneByOrFail({
      id: opportunity.id,
    });
    expect(closed.status).toBe(OpportunityStatusType.PAST);
    const links = await fastify.db.opportunityVolunteerRepository.find({
      where: { opportunityId: opportunity.id },
      order: { volunteerId: "ASC" },
    });
    expect(
      links.map(({ volunteerId, status }) => ({ volunteerId, status })),
    ).toEqual([
      { volunteerId: matched.id, status: OpportunityVolunteerStatusType.PAST },
      { volunteerId: past.id, status: OpportunityVolunteerStatusType.PAST },
    ]);
  });

  it("closes its own opportunity whose volunteers are all past", async () => {
    const opportunity = await createOpportunity(agent, [
      [past, OpportunityVolunteerStatusType.PAST],
    ]);

    const res = await deleteAs(ngoCookie, opportunity.id);

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ outcome: "closed" });
    expect(
      (
        await fastify.db.opportunityRepository.findOneByOrFail({
          id: opportunity.id,
        })
      ).status,
    ).toBe(OpportunityStatusType.PAST);
  });

  it("403s an inactive NGO deleting its own opportunity", async () => {
    const opportunity = await createOpportunity(inactiveAgent);

    const res = await deleteAs(inactiveNgoCookie, opportunity.id);

    expect(res.statusCode).toBe(403);
    expect(
      await fastify.db.opportunityRepository.findOneBy({ id: opportunity.id }),
    ).not.toBeNull();
  });
});
