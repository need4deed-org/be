import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentRoleType,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  MockInstance,
  vi,
} from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { createVolunteerGroup } from "../../../server/utils/data/volunteer-group";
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

  let organization: Organization;
  let groupId: number;
  let agent: Agent;
  let inactiveAgent: Agent;
  let groupedAgent: Agent;
  let peerAgent: Agent;
  let ngoCookie: string;
  let inactiveNgoCookie: string;
  let groupedMemberCookie: string;
  let groupManagerCookie: string;
  let arrival: MockInstance;
  let passwordHash: string;
  let matched: Volunteer;
  let pending: Volunteer;
  let past: Volunteer;

  const createAgent = async (
    title: string,
    { engagementStatus, organizationId }: Partial<Agent> = {},
  ) => {
    const saved = await fastify.db.agentRepository.save(
      new Agent({
        title: `${title} ${suffix}`,
        engagementStatus,
        organizationId,
      }),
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

  const createNgoLogin = async (
    owner: Agent,
    label: string,
    role?: AgentRoleType,
  ) => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Agent" }),
    );
    personIds.push(person.id);
    const email = `agent-ngo-del-${label}-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: passwordHash,
        role: UserRole.AGENT,
        isActive: true,
        personId: person.id,
      }),
    );
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({ agentId: owner.id, personId: person.id, role }),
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
    arrival = vi.spyOn(fastify.notify, "arrival").mockResolvedValue(undefined);
    passwordHash = await hashPassword(PASSWORD);

    agent = await createAgent("Test Agent (ngo delete)");
    inactiveAgent = await createAgent("Test Inactive Agent (ngo delete)", {
      engagementStatus: AgentEngagementStatusType.INACTIVE,
    });
    organization = await fastify.db.organizationRepository.save(
      new Organization({ title: `Test Träger (ngo delete) ${suffix}` }),
    );
    groupedAgent = await createAgent("Test Grouped Agent (ngo delete)", {
      organizationId: organization.id,
    });
    peerAgent = await createAgent("Test Peer Agent (ngo delete)", {
      organizationId: organization.id,
    });
    ({ id: groupId } = await createVolunteerGroup(
      fastify.db.volunteerGroupRepository.manager,
      {
        title: `Test Group (ngo delete) ${suffix}`,
        organizationId: organization.id,
      },
    ));
    ngoCookie = await createNgoLogin(agent, "own");
    inactiveNgoCookie = await createNgoLogin(inactiveAgent, "inactive");
    groupedMemberCookie = await createNgoLogin(groupedAgent, "grouped");
    groupManagerCookie = await createNgoLogin(
      groupedAgent,
      "manager",
      AgentRoleType.MANAGER,
    );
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
    await fastify.db.volunteerGroupRepository.delete({ id: groupId });
    for (const id of agentIds) {
      await fastify.db.agentRepository.delete({ id });
    }
    await fastify.db.organizationRepository.delete({ id: organization.id });
    await fastify.close();
  });

  it("deletes its own opportunity that only has pending suggestions", async () => {
    const opportunity = await createOpportunity(agent, [
      [pending, OpportunityVolunteerStatusType.PENDING],
    ]);

    const res = await deleteAs(ngoCookie, opportunity.id);

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ outcome: "deleted" });
    expect(arrival).toHaveBeenCalledWith(
      expect.stringContaining(
        `(id:${opportunity.id}) of NGO "${agent.title}" was deleted by NGO user id:`,
      ),
    );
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
    expect(arrival).toHaveBeenCalledWith(
      expect.stringContaining(
        `(id:${opportunity.id}) of NGO "${agent.title}" was closed by NGO user id:`,
      ),
    );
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
    const ngoUser = await fastify.db.userRepository.findOneByOrFail({
      email: `agent-ngo-del-own-${suffix}@test.need4deed.org`,
    });
    const statusChanges = await fastify.db.opportunityAuditLogRepository.findBy(
      { opportunityId: opportunity.id, type: "status-changed" },
    );
    expect(statusChanges.map(({ actorUserId }) => actorUserId)).toEqual([
      ngoUser.id,
    ]);
    const removal = await fastify.db.volunteerAuditLogRepository.findBy({
      volunteerId: pending.id,
      type: "opportunity_status_changed",
    });
    expect(
      removal.some(({ detail }) =>
        detail.startsWith(`Removed from opportunity "${opportunity.title}"`),
      ),
    ).toBe(true);
  });

  it("answers closed again for an already closed opportunity and changes nothing", async () => {
    const opportunity = await createOpportunity(agent, [
      [matched, OpportunityVolunteerStatusType.MATCHED],
    ]);
    await deleteAs(ngoCookie, opportunity.id);
    arrival.mockClear();

    const res = await deleteAs(ngoCookie, opportunity.id);

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ outcome: "closed" });
    expect(arrival).not.toHaveBeenCalled();
    const links = await fastify.db.opportunityVolunteerRepository.findBy({
      opportunityId: opportunity.id,
    });
    expect(links.map(({ status }) => status)).toEqual([
      OpportunityVolunteerStatusType.PAST,
    ]);
  });

  it("lets a plain member of a grouped NGO close its own opportunity", async () => {
    const opportunity = await createOpportunity(groupedAgent, [
      [matched, OpportunityVolunteerStatusType.ACTIVE],
    ]);

    const res = await deleteAs(groupedMemberCookie, opportunity.id);

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ outcome: "closed" });
  });

  it("403s a plain member of a grouped NGO on a peer NGO's opportunity", async () => {
    const opportunity = await createOpportunity(peerAgent);

    const res = await deleteAs(groupedMemberCookie, opportunity.id);

    expect(res.statusCode).toBe(403);
  });

  it("closes, not deletes, a matched opportunity of an NGO a group manager manages", async () => {
    const opportunity = await createOpportunity(peerAgent, [
      [matched, OpportunityVolunteerStatusType.MATCHED],
    ]);

    const res = await deleteAs(groupManagerCookie, opportunity.id);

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

  it("lets a group manager delete an unmatched opportunity of a managed NGO", async () => {
    const opportunity = await createOpportunity(peerAgent);

    const res = await deleteAs(groupManagerCookie, opportunity.id);

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toEqual({ outcome: "deleted" });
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

  it("keeps an inactive opportunity's status when closing it", async () => {
    const opportunity = await createOpportunity(agent, [
      [past, OpportunityVolunteerStatusType.PAST],
    ]);
    await fastify.db.opportunityRepository.update(
      { id: opportunity.id },
      { status: OpportunityStatusType.INACTIVE },
    );

    const res = await deleteAs(ngoCookie, opportunity.id);

    expect(res.json().data).toEqual({ outcome: "closed" });
    expect(
      (
        await fastify.db.opportunityRepository.findOneByOrFail({
          id: opportunity.id,
        })
      ).status,
    ).toBe(OpportunityStatusType.INACTIVE);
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
