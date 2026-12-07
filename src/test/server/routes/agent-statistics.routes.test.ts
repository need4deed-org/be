import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  ApiAgentStatisticsGet,
  CSV_UTF8_BOM,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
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
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";
const RANGE = "from=2025-01-01&to=2025-04-01";
const { PENDING, MATCHED, ACTIVE } = OpportunityVolunteerStatusType;

type AgentKey = "home" | "sibling" | "outsider";
type Caller = "home" | "traeger" | "outsider" | "coordinator";

const MEMBERSHIPS: Record<Exclude<Caller, "coordinator">, AgentKey[]> = {
  home: ["home"],
  traeger: ["home", "sibling"],
  outsider: ["outsider"],
};

describe("NGO statistics (be#1498)", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  let organization: Organization;
  const agents = {} as Record<AgentKey, Agent>;
  const cookies = {} as Record<Caller, string>;
  const created = {
    persons: [] as number[],
    deals: [] as number[],
    volunteers: [] as number[],
    opportunities: [] as number[],
  };

  const get = (caller: Caller, url: string) =>
    fastify.inject({
      method: "GET",
      url,
      cookies: { [accessCookieName]: cookies[caller] },
    });

  const statistics = async (
    caller: Caller,
    query = RANGE,
    agent: AgentKey = "home",
  ): Promise<ApiAgentStatisticsGet> => {
    const res = await get(
      caller,
      `/agent/${agents[agent].id}/statistics?${query}`,
    );
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data;
  };

  const setCreatedAt = (table: string, id: number, at: string) =>
    dataSource.query(
      `UPDATE ${table} SET created_at = $1::timestamptz WHERE id = $2`,
      [at, id],
    );

  async function createPerson(firstName: string) {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName, lastName: `Stats ${suffix}` }),
    );
    created.persons.push(person.id);
    return person;
  }

  async function createVolunteer(owner: AgentKey | null, at: string) {
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    created.deals.push(deal.id);
    const person = await createPerson("Volunteer");
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({
        dealId: deal.id,
        personId: person.id,
        ownerAgentId: owner ? agents[owner].id : null,
      }),
    );
    created.volunteers.push(volunteer.id);
    await setCreatedAt("volunteer", volunteer.id, at);
    return volunteer;
  }

  async function createOpportunity(
    agent: AgentKey,
    status: OpportunityStatusType,
    at: string,
  ) {
    const opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Stats ${randomNumericSuffix()}`,
        type: OpportunityType.REGULAR,
        status,
        agentId: agents[agent].id,
      }),
    );
    created.opportunities.push(opportunity.id);
    await setCreatedAt("opportunity", opportunity.id, at);
    return opportunity;
  }

  async function createMatch(
    opportunity: Opportunity,
    volunteer: Volunteer,
    status: OpportunityVolunteerStatusType,
    at: string,
    hours: [string, number][] = [],
  ) {
    const match = await fastify.db.opportunityVolunteerRepository.save(
      new OpportunityVolunteer({
        opportunityId: opportunity.id,
        volunteerId: volunteer.id,
        status,
      }),
    );
    await setCreatedAt("opportunity_volunteer", match.id, at);
    for (const [date, logged] of hours) {
      await dataSource.getRepository(ActivityLog).save(
        new ActivityLog({
          opportunityVolunteerId: match.id,
          date: new Date(date),
          hours: logged,
        }),
      );
    }
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    organization = await fastify.db.organizationRepository.save(
      new Organization({ title: `Stats Träger ${suffix}` }),
    );
    for (const key of ["home", "sibling", "outsider"] as AgentKey[]) {
      agents[key] = await fastify.db.agentRepository.save(
        new Agent({
          title: `Stats ${key} ${suffix}`,
          engagementStatus: AgentEngagementStatusType.ACTIVE,
          organizationId: key === "outsider" ? undefined : organization.id,
        }),
      );
    }

    const pwHash = await hashPassword(PASSWORD);
    for (const caller of [
      "home",
      "traeger",
      "outsider",
      "coordinator",
    ] as Caller[]) {
      const person = await createPerson(caller);
      const email = `agent-stats-${caller}-${suffix}@test.need4deed.org`;
      await fastify.db.userRepository.save(
        new User({
          email,
          password: pwHash,
          role:
            caller === "coordinator" ? UserRole.COORDINATOR : UserRole.AGENT,
          isActive: true,
          personId: person.id,
        }),
      );
      if (caller !== "coordinator") {
        for (const agentKey of MEMBERSHIPS[caller]) {
          await fastify.db.agentPersonRepository.save(
            new AgentPerson({
              agentId: agents[agentKey].id,
              personId: person.id,
              role: AgentRoleType.VOLUNTEER_COORDINATOR,
              status: AgentMembershipStatus.ACTIVE,
            }),
          );
        }
      }
      const res = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: PASSWORD },
      });
      cookies[caller] = res.cookies.find(
        ({ name }) => name === accessCookieName,
      )?.value as string;
    }

    const homeActive = await createOpportunity(
      "home",
      OpportunityStatusType.ACTIVE,
      "2025-01-10T12:00:00Z",
    );
    const homeSearching = await createOpportunity(
      "home",
      OpportunityStatusType.SEARCHING,
      "2025-02-05T12:00:00Z",
    );
    await createOpportunity(
      "home",
      OpportunityStatusType.PAST,
      "2024-12-31T23:30:00Z",
    );
    const siblingNew = await createOpportunity(
      "sibling",
      OpportunityStatusType.NEW,
      "2025-03-03T12:00:00Z",
    );
    const outsiderActive = await createOpportunity(
      "outsider",
      OpportunityStatusType.ACTIVE,
      "2025-01-15T12:00:00Z",
    );

    const homeOwned = await createVolunteer("home", "2025-02-10T12:00:00Z");
    const siblingOwned = await createVolunteer(
      "sibling",
      "2025-03-20T12:00:00Z",
    );
    const platform = await createVolunteer(null, "2025-01-05T12:00:00Z");
    await createVolunteer("outsider", "2025-01-05T12:00:00Z");

    await createMatch(homeActive, homeOwned, ACTIVE, "2025-01-20T12:00:00Z", [
      ["2025-01-25", 1.5],
      ["2025-02-10", 2.25],
    ]);
    await createMatch(
      homeSearching,
      platform,
      MATCHED,
      "2025-02-15T12:00:00Z",
      [["2025-02-20", 1]],
    );
    await createMatch(
      homeSearching,
      siblingOwned,
      PENDING,
      "2025-02-16T12:00:00Z",
    );
    await createMatch(
      siblingNew,
      siblingOwned,
      ACTIVE,
      "2025-03-05T12:00:00Z",
      [["2025-03-10", 0.5]],
    );
    await createMatch(
      outsiderActive,
      platform,
      ACTIVE,
      "2025-01-20T12:00:00Z",
      [["2025-01-25", 5]],
    );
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
    await fastify.db.agentRepository.delete({
      id: In(Object.values(agents).map(({ id }) => id)),
    });
    await fastify.db.organizationRepository.delete({ id: organization.id });
    await fastify.close();
  });

  it("counts per Berlin month across the Träger NGOs the caller belongs to", async () => {
    const data = await statistics("traeger");
    expect(data.agentIds.sort()).toEqual(
      [agents.home.id, agents.sibling.id].sort(),
    );
    expect(data).toMatchObject({ from: "2025-01-01", to: "2025-04-01" });
    expect(data.months).toEqual([
      {
        month: "2025-01",
        newOpportunities: 2,
        newMatches: 1,
        hoursLogged: 1.5,
        volunteersWithHours: 1,
        newOwnVolunteers: 0,
      },
      {
        month: "2025-02",
        newOpportunities: 1,
        newMatches: 1,
        hoursLogged: 3.25,
        volunteersWithHours: 2,
        newOwnVolunteers: 1,
      },
      {
        month: "2025-03",
        newOpportunities: 1,
        newMatches: 1,
        hoursLogged: 0.5,
        volunteersWithHours: 1,
        newOwnVolunteers: 1,
      },
    ]);
  });

  it("counts each volunteer with hours once in the totals", async () => {
    const { totals } = await statistics("traeger");
    expect(totals).toEqual({
      newOpportunities: 4,
      newMatches: 3,
      hoursLogged: 5.25,
      volunteersWithHours: 3,
      newOwnVolunteers: 2,
    });
  });

  it("gives the current snapshot with every opportunity status", async () => {
    const { current } = await statistics("traeger");
    expect(current).toEqual({
      opportunitiesByStatus: {
        [OpportunityStatusType.NEW]: 1,
        [OpportunityStatusType.SEARCHING]: 1,
        [OpportunityStatusType.ACTIVE]: 1,
        [OpportunityStatusType.INACTIVE]: 0,
        [OpportunityStatusType.PAST]: 1,
      },
      activeVolunteers: 2,
      ownVolunteers: 2,
    });
  });

  it("limits a single-NGO member to that NGO", async () => {
    const data = await statistics("home");
    expect(data.agentIds).toEqual([agents.home.id]);
    expect(data.totals).toEqual({
      newOpportunities: 3,
      newMatches: 2,
      hoursLogged: 4.75,
      volunteersWithHours: 2,
      newOwnVolunteers: 1,
    });
    expect(data.current).toMatchObject({
      activeVolunteers: 1,
      ownVolunteers: 1,
    });
  });

  it("narrows the scope with agentId and ignores ids outside it", async () => {
    const sibling = await statistics(
      "traeger",
      `${RANGE}&agentId=${agents.sibling.id}`,
    );
    expect(sibling.agentIds).toEqual([agents.sibling.id]);
    expect(sibling.totals.newOpportunities).toBe(1);

    const outside = await statistics(
      "traeger",
      `${RANGE}&agentId=${agents.outsider.id}`,
    );
    expect(outside.agentIds).toEqual([]);
    expect(outside.totals.newOpportunities).toBe(0);
  });

  it("lets staff see every NGO of the Träger", async () => {
    const data = await statistics("coordinator");
    expect(data.agentIds.sort()).toEqual(
      [agents.home.id, agents.sibling.id].sort(),
    );
  });

  it("404s another NGO's statistics and its export", async () => {
    const id = agents.home.id;
    expect((await get("outsider", `/agent/${id}/statistics`)).statusCode).toBe(
      404,
    );
    expect(
      (await get("outsider", `/agent/${id}/statistics/export`)).statusCode,
    ).toBe(404);
  });

  it("defaults to the last 12 months including the current one", async () => {
    const data = await statistics("home", "");
    expect(data.months).toHaveLength(12);
    const currentMonth = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Europe/Berlin",
      year: "numeric",
      month: "2-digit",
    }).format(new Date());
    expect(data.months.at(-1)?.month).toBe(currentMonth);
    expect(data.from).toBe(`${data.months[0].month}-01`);
  });

  it("extends the default end past a future from", async () => {
    const data = await statistics("home", "from=2099-03-15");
    expect(data).toMatchObject({ from: "2099-03-15", to: "2099-04-01" });
    expect(data.months.map(({ month }) => month)).toEqual(["2099-03"]);
  });

  it.each([
    "from=2025-04-01&to=2025-01-01",
    "from=2025-01-01&to=2025-01-01",
    "from=2000-01-01&to=2025-01-01",
    "from=2025-13-01",
    "from=0000-01-01&to=2025-01-01",
  ])("400s the range %s", async (query) => {
    const res = await get(
      "home",
      `/agent/${agents.home.id}/statistics?${query}`,
    );
    expect(res.statusCode).toBe(400);
  });

  it("exports a row per month and the total row, hours localized", async () => {
    const url = `/agent/${agents.home.id}/statistics/export?${RANGE}`;
    const de = await get("traeger", `${url}&language=de`);
    expect(de.statusCode).toBe(200);
    expect(de.headers["content-disposition"]).toContain(
      `statistics-agent-${agents.home.id}.csv`,
    );
    expect(de.body.startsWith(CSV_UTF8_BOM)).toBe(true);
    expect(de.body.slice(CSV_UTF8_BOM.length).split("\n")).toEqual([
      "Monat,Neue Einsätze,Neue Vermittlungen,Geleistete Stunden,Freiwillige mit Stunden,Neue eigene Freiwillige",
      '2025-01,2,1,"1,5",1,0',
      '2025-02,1,1,"3,25",2,1',
      '2025-03,1,1,"0,5",1,1',
      'Gesamt,4,3,"5,25",3,2',
    ]);

    const upper = await get("traeger", `${url}&language=DE`);
    expect(upper.statusCode).toBe(200);
    expect(upper.body).toBe(de.body);

    const en = await get("traeger", `${url}&language=en`);
    expect(en.body.slice(CSV_UTF8_BOM.length).split("\n")).toEqual([
      "Month,New opportunities,New matches,Hours logged,Volunteers with hours,New own volunteers",
      "2025-01,2,1,1.5,1,0",
      "2025-02,1,1,3.25,2,1",
      "2025-03,1,1,0.5,1,1",
      "Total,4,3,5.25,3,2",
    ]);
  });
});
