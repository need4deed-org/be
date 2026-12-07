import { FastifyInstance } from "fastify";
import {
  AgentMembershipStatus,
  AgentRoleType,
  ApiStatisticsGet,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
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
import { ensureNeed4deedAgent } from "../../data/need4deed-agent-fixture";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";
const IN_1983 = "1983-06-15T12:00:00Z";
const YEAR_1983 = "granularity=year&from=1983-01-01&to=1984-01-01";
const { MATCHED, ACTIVE, PENDING } = OpportunityVolunteerStatusType;

// Rows are back-dated to 1983 so parallel test files never land in this period.
async function backdate(table: string, id: number) {
  await dataSource.query(
    `UPDATE ${table} SET created_at = $1::timestamptz WHERE id = $2`,
    [IN_1983, id],
  );
}

describe("per-NGO statistics for NGO-owned volunteers (be#1483)", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  let need4deedAgentId: number;
  let ngoA: Agent;
  let ngoB: Agent;
  const cookies = {} as Record<"coordinator" | "admin" | "agent", string>;
  const created = {
    persons: [] as number[],
    deals: [] as number[],
    volunteers: [] as number[],
    opportunities: [] as number[],
  };

  const get = (url: string, cookie = cookies.admin) =>
    fastify.inject({
      method: "GET",
      url,
      cookies: { [accessCookieName]: cookie },
    });

  const getData = async (url: string): Promise<ApiStatisticsGet> => {
    const response = await get(url);
    expect(response.statusCode, response.body).toBe(200);
    return response.json().data;
  };

  async function login(role: UserRole, agentId?: number) {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Owned stats", lastName: `${role}${suffix}` }),
    );
    created.persons.push(person.id);
    const user = await fastify.db.userRepository.save(
      new User({
        email: `owned-stats-${role}-${suffix}@test.need4deed.org`,
        password: await hashPassword(PASSWORD),
        role,
        isActive: true,
        personId: person.id,
      }),
    );
    if (agentId) {
      await fastify.db.agentPersonRepository.save(
        new AgentPerson({
          agentId,
          personId: person.id,
          role: AgentRoleType.VOLUNTEER_COORDINATOR,
          status: AgentMembershipStatus.ACTIVE,
        }),
      );
    }
    const response = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email: user.email, password: PASSWORD },
    });
    return response.cookies.find(({ name }) => name === accessCookieName)
      ?.value as string;
  }

  async function createVolunteer(ownerAgentId: number | null) {
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    created.deals.push(deal.id);
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Owned", lastName: `Volunteer ${suffix}` }),
    );
    created.persons.push(person.id);
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: person.id, ownerAgentId }),
    );
    created.volunteers.push(volunteer.id);
    await backdate("volunteer", volunteer.id);
    return volunteer;
  }

  async function createOpportunity(agentId: number, type: OpportunityType) {
    const opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Owned stats ${randomNumericSuffix()}`,
        type,
        agentId,
      }),
    );
    created.opportunities.push(opportunity.id);
    await backdate("opportunity", opportunity.id);
    return opportunity;
  }

  async function createMatch(
    opportunity: Opportunity,
    volunteer: Volunteer,
    status: OpportunityVolunteerStatusType,
  ) {
    const match = await dataSource.getRepository(OpportunityVolunteer).save(
      new OpportunityVolunteer({
        opportunityId: opportunity.id,
        volunteerId: volunteer.id,
        status,
      }),
    );
    await backdate("opportunity_volunteer", match.id);
  }

  beforeAll(async () => {
    need4deedAgentId = await ensureNeed4deedAgent();
    fastify = await createServer();
    await fastify.ready();

    ngoA = await fastify.db.agentRepository.save(
      new Agent({ title: `Owned Stats NGO A ${suffix}` }),
    );
    ngoB = await fastify.db.agentRepository.save(
      new Agent({ title: `Owned Stats NGO B ${suffix}` }),
    );
    cookies.coordinator = await login(UserRole.COORDINATOR);
    cookies.admin = await login(UserRole.ADMIN);
    cookies.agent = await login(UserRole.AGENT, ngoA.id);

    const ownedA1 = await createVolunteer(ngoA.id);
    await createVolunteer(ngoA.id);
    const ownedB = await createVolunteer(ngoB.id);
    const need4deedOwned = await createVolunteer(need4deedAgentId);
    await createVolunteer(null);

    const regularA = await createOpportunity(ngoA.id, OpportunityType.REGULAR);
    const eventsA = await createOpportunity(ngoA.id, OpportunityType.EVENTS);
    const regularB = await createOpportunity(ngoB.id, OpportunityType.REGULAR);
    await createMatch(regularA, ownedA1, MATCHED);
    await createMatch(eventsA, ownedA1, ACTIVE);
    await createMatch(regularB, ownedB, PENDING);
    await createMatch(regularB, need4deedOwned, MATCHED);
  });

  afterAll(async () => {
    await fastify.db.opportunityVolunteerRepository.delete({
      volunteerId: In(created.volunteers),
    });
    await fastify.db.volunteerRepository.delete({ id: In(created.volunteers) });
    await fastify.db.opportunityRepository.delete({
      id: In(created.opportunities),
    });
    await fastify.db.dealRepository.delete({ id: In(created.deals) });
    await fastify.db.agentPersonRepository.delete({
      personId: In(created.persons),
    });
    await fastify.db.userRepository.delete({ personId: In(created.persons) });
    await fastify.db.personRepository.delete({ id: In(created.persons) });
    await fastify.db.agentRepository.delete({ id: In([ngoA.id, ngoB.id]) });
    await fastify.close();
  });

  it("counts owned volunteers per NGO, leaving out need4deed's own NGO and platform volunteers", async () => {
    const data = await getData(
      `/statistics/owned-volunteers?${YEAR_1983}&groupBy=agent`,
    );
    expect(data.allowedGroupBy).toEqual(["none", "agent", "volunteer-type"]);
    expect(data.periods[0].counts).toMatchObject({
      [ngoA.id]: 2,
      [ngoB.id]: 1,
    });
    expect(data.periods[0].counts).not.toHaveProperty(String(need4deedAgentId));
    expect(data.groups).toEqual(
      expect.arrayContaining([
        { key: String(ngoA.id), title: { en: ngoA.title, de: ngoA.title } },
        { key: String(ngoB.id), title: { en: ngoB.title, de: ngoB.title } },
      ]),
    );
  });

  it("counts matched owned volunteers once per NGO and period, like matched-volunteers", async () => {
    const byAgent = await getData(
      `/statistics/owned-volunteer-matches?${YEAR_1983}&groupBy=agent`,
    );
    expect(byAgent.allowedGroupBy).toEqual([
      "none",
      "agent",
      "opportunity-type",
    ]);
    expect(byAgent.periods[0].counts[ngoA.id]).toBe(1);
    expect(byAgent.periods[0].counts).not.toHaveProperty(String(ngoB.id));
    expect(byAgent.periods[0].counts).not.toHaveProperty(
      String(need4deedAgentId),
    );

    const byType = await getData(
      `/statistics/owned-volunteer-matches?${YEAR_1983}&groupBy=opportunity-type`,
    );
    expect(
      byType.periods[0].counts[OpportunityType.REGULAR],
    ).toBeGreaterThanOrEqual(1);
    expect(
      byType.periods[0].counts[OpportunityType.EVENTS],
    ).toBeGreaterThanOrEqual(1);
  });

  it("groups opportunity metrics by the opportunity's NGO", async () => {
    const data = await getData(
      `/statistics/requests?${YEAR_1983}&groupBy=agent`,
    );
    expect(data.allowedGroupBy).toContain("agent");
    expect(data.periods[0].counts).toMatchObject({
      [ngoA.id]: 2,
      [ngoB.id]: 1,
    });
    expect(data.groups.map(({ key }) => key)).toEqual(
      expect.arrayContaining([String(ngoA.id), String(ngoB.id)]),
    );
  });

  it("400s the agent group-by on a metric that has no NGO", async () => {
    const response = await get(
      `/statistics/lead-from?${YEAR_1983}&groupBy=agent`,
    );
    expect(response.statusCode).toBe(400);
  });

  it("is for admins only", async () => {
    const url = `/statistics/owned-volunteers?${YEAR_1983}&groupBy=agent`;
    expect((await get(url, cookies.admin)).statusCode).toBe(200);
    expect((await get(url, cookies.coordinator)).statusCode).toBe(403);
    expect((await get(url, cookies.agent)).statusCode).toBe(403);
  });
});
