import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  AgentVolunteerSearchType,
  OpportunityStatusType,
  OpportunityType,
  UserRole,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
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

describe("#new-volunteers-opportunities notice on profile edits by volunteers and agents (be#971)", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const coordinatorEmail = `coordinator-edit-alert-${suffix}@test.need4deed.org`;
  const volunteerEmail = `volunteer-edit-alert-${suffix}@test.need4deed.org`;
  const agentEmail = `agent-edit-alert-${suffix}@test.need4deed.org`;
  const agentTitle = `EditAlert agent ${suffix}`;
  const opportunityTitle = `EditAlert opportunity ${suffix}`;

  const deals: Deal[] = [];
  let volunteerPerson: Person;
  let volunteer: Volunteer;
  let agentPerson: Person;
  let agent: Agent;
  let opportunity: Opportunity;
  let coordinatorCookie: string;
  let volunteerCookie: string;
  let agentCookie: string;
  let editNotice: ReturnType<typeof vi.spyOn>;

  async function login(email: string): Promise<string> {
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    return res.cookies.find((cookie) => cookie.name === accessCookieName)!
      .value;
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const { id: postcodeId } = await firstSeeded(fastify.db.postcodeRepository);
    const password = await hashPassword(PASSWORD);

    const volunteerDeal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId }),
    );
    deals.push(volunteerDeal);
    volunteerPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "EditAlert", lastName: `Volunteer-${suffix}` }),
    );
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: volunteerDeal.id, personId: volunteerPerson.id }),
    );

    agent = await fastify.db.agentRepository.save(
      new Agent({
        title: agentTitle,
        engagementStatus: AgentEngagementStatusType.ACTIVE,
      }),
    );
    const opportunityDeal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.OPPORTUNITY, postcodeId }),
    );
    deals.push(opportunityDeal);
    opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: opportunityTitle,
        type: OpportunityType.REGULAR,
        status: OpportunityStatusType.NEW,
        agentId: agent.id,
        dealId: opportunityDeal.id,
      }),
    );

    agentPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "EditAlert", lastName: `Agent-${suffix}` }),
    );
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: agentPerson.id,
        role: AgentRoleType.SOCIAL_WORKER,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );

    await fastify.db.userRepository.save([
      new User({
        email: coordinatorEmail,
        password,
        role: UserRole.COORDINATOR,
        isActive: true,
      }),
      new User({
        email: volunteerEmail,
        password,
        role: UserRole.VOLUNTEER,
        isActive: true,
        personId: volunteerPerson.id,
      }),
      new User({
        email: agentEmail,
        password,
        role: UserRole.AGENT,
        isActive: true,
        personId: agentPerson.id,
      }),
    ]);

    coordinatorCookie = await login(coordinatorEmail);
    volunteerCookie = await login(volunteerEmail);
    agentCookie = await login(agentEmail);

    editNotice = vi.spyOn(fastify.notify, "arrival").mockResolvedValue();
  });

  afterEach(() => {
    editNotice.mockClear();
  });

  afterAll(async () => {
    editNotice?.mockRestore();
    await fastify.db.userRepository.delete({ email: coordinatorEmail });
    await fastify.db.userRepository.delete({ email: volunteerEmail });
    await fastify.db.userRepository.delete({ email: agentEmail });
    if (opportunity) {
      await fastify.db.opportunityRepository.delete({ id: opportunity.id });
    }
    if (volunteer) {
      await fastify.db.volunteerRepository.delete({ id: volunteer.id });
    }
    for (const deal of deals) {
      await fastify.db.dealRepository.delete({ id: deal.id });
    }
    if (agentPerson) {
      await fastify.db.agentPersonRepository.delete({
        personId: agentPerson.id,
      });
      await fastify.db.personRepository.delete({ id: agentPerson.id });
    }
    if (volunteerPerson) {
      await fastify.db.personRepository.delete({ id: volunteerPerson.id });
    }
    if (agent) {
      await fastify.db.agentRepository.delete({ id: agent.id });
    }
    await fastify?.close();
  });

  it("alerts when a volunteer edits their own profile", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/volunteer/${volunteer.id}?language=en`,
      cookies: { [accessCookieName]: volunteerCookie },
      payload: { infoAbout: "Updated by the volunteer" },
    });
    expect(res.statusCode).toBe(200);

    expect(editNotice).toHaveBeenCalledTimes(1);
    const [text] = editNotice.mock.lastCall ?? [];
    expect(text).toContain(volunteerPerson.name);
    expect(text).toContain(`id:${volunteer.id}`);
  });

  it("does not alert need4deed when an NGO-owned volunteer edits their own profile", async () => {
    const { infoAbout } = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    await fastify.db.volunteerRepository.update(
      { id: volunteer.id },
      { ownerAgentId: agent.id },
    );
    try {
      const res = await fastify.inject({
        method: "PATCH",
        url: `/volunteer/${volunteer.id}?language=en`,
        cookies: { [accessCookieName]: volunteerCookie },
        payload: { infoAbout: "Updated by an NGO-owned volunteer" },
      });
      expect(res.statusCode).toBe(200);
      expect(editNotice).not.toHaveBeenCalled();
    } finally {
      await fastify.db.volunteerRepository.update(
        { id: volunteer.id },
        { ownerAgentId: null, infoAbout },
      );
    }
  });

  it("does not alert when a volunteer re-saves unchanged values", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/volunteer/${volunteer.id}?language=en`,
      cookies: { [accessCookieName]: volunteerCookie },
      payload: { infoAbout: "Updated by the volunteer" },
    });
    expect(res.statusCode).toBe(200);

    expect(editNotice).not.toHaveBeenCalled();
  });

  it("does not alert when a volunteer's patch writes nothing", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/volunteer/${volunteer.id}?language=en`,
      cookies: { [accessCookieName]: volunteerCookie },
      payload: { statusEngagement: VolunteerStateEngagementType.INACTIVE },
    });
    expect(res.statusCode).toBe(200);

    expect(editNotice).not.toHaveBeenCalled();
  });

  it("does not alert when a coordinator edits a volunteer", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/volunteer/${volunteer.id}?language=en`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { statusEngagement: VolunteerStateEngagementType.ACTIVE },
    });
    expect(res.statusCode).toBe(200);

    expect(editNotice).not.toHaveBeenCalled();
  });

  it("alerts when an agent edits their NGO's opportunity", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/opportunity/${opportunity.id}`,
      cookies: { [accessCookieName]: agentCookie },
      payload: { statusOpportunity: OpportunityStatusType.SEARCHING },
    });
    expect(res.statusCode).toBe(204);

    expect(editNotice).toHaveBeenCalledTimes(1);
    const [text] = editNotice.mock.lastCall ?? [];
    expect(text).toContain(opportunityTitle);
    expect(text).toContain(`id:${opportunity.id}`);
    expect(text).toContain(agentTitle);
  });

  it("does not alert when an agent re-saves unchanged values", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/opportunity/${opportunity.id}`,
      cookies: { [accessCookieName]: agentCookie },
      payload: { statusOpportunity: OpportunityStatusType.SEARCHING },
    });
    expect(res.statusCode).toBe(204);

    expect(editNotice).not.toHaveBeenCalled();
  });

  it("does not alert when an agent's patch is empty", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/opportunity/${opportunity.id}`,
      cookies: { [accessCookieName]: agentCookie },
      payload: {},
    });
    expect(res.statusCode).toBe(204);

    expect(editNotice).not.toHaveBeenCalled();
  });

  it("rolls back a volunteer's edit and sends no alert when a later step fails", async () => {
    const where = { id: volunteer.id };
    const before = await fastify.db.volunteerRepository.findOneByOrFail(where);
    const res = await fastify.inject({
      method: "PATCH",
      url: `/volunteer/${volunteer.id}?language=en`,
      cookies: { [accessCookieName]: volunteerCookie },
      payload: {
        infoAbout: "This change should roll back",
        activities: [{ id: 999999999, title: "Missing activity" }],
      },
    });
    expect(res.statusCode).toBe(400);
    const after = await fastify.db.volunteerRepository.findOneByOrFail(where);
    expect(after.infoAbout).toBe(before.infoAbout);
    expect(editNotice).not.toHaveBeenCalled();
  });

  it("alerts when an agent edits the title in a language other than the original", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/opportunity/${opportunity.id}?language=en`,
      cookies: { [accessCookieName]: agentCookie },
      payload: { title: `EditAlert English title ${suffix}` },
    });
    expect(res.statusCode).toBe(204);

    expect(editNotice).toHaveBeenCalledTimes(1);
  });

  it("does not alert when only the side effect on the agent's search status changes", async () => {
    await fastify.db.agentRepository.update(
      { id: agent.id },
      { searchStatus: AgentVolunteerSearchType.NOT_NEEDED },
    );

    const res = await fastify.inject({
      method: "PATCH",
      url: `/opportunity/${opportunity.id}`,
      cookies: { [accessCookieName]: agentCookie },
      payload: { statusOpportunity: OpportunityStatusType.SEARCHING },
    });
    expect(res.statusCode).toBe(204);

    expect(
      (await fastify.db.agentRepository.findOneByOrFail({ id: agent.id }))
        .searchStatus,
    ).toBe(AgentVolunteerSearchType.SEARCHING);
    expect(editNotice).not.toHaveBeenCalled();
  });

  it("rolls back an agent's edit when a later step fails and doesn't alert", async () => {
    const before = await fastify.db.opportunityRepository.findOneByOrFail({
      id: opportunity.id,
    });
    const res = await fastify.inject({
      method: "PATCH",
      url: `/opportunity/${opportunity.id}`,
      cookies: { [accessCookieName]: agentCookie },
      payload: {
        statusOpportunity: OpportunityStatusType.ACTIVE,
        activities: [{ id: 999999999, title: "Missing activity" }],
      },
    });
    expect(res.statusCode).toBe(400);
    const after = await fastify.db.opportunityRepository.findOneByOrFail({
      id: opportunity.id,
    });
    expect(after.status).toBe(before.status);
    expect(editNotice).not.toHaveBeenCalled();
  });

  it("does not alert when a coordinator edits an opportunity", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/opportunity/${opportunity.id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { statusOpportunity: OpportunityStatusType.NEW },
    });
    expect(res.statusCode).toBe(204);

    expect(editNotice).not.toHaveBeenCalled();
  });
});
