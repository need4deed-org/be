import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  AppreciationStatusType,
  CSV_UTF8_BOM,
  Lang,
  OPPORTUNITY_EXPORT_CSV_HEADERS,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
  VOLUNTEER_EXPORT_CSV_HEADERS,
  VolunteerStateAppreciationType,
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
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Appreciation from "../../../data/entity/volunteer/appreciation.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";
import { captureSql, maxToManyJoins } from "../../sql-capture";

const PASSWORD = "test_password";
const { PENDING, MATCHED, ACTIVE, PAST } = OpportunityVolunteerStatusType;

type AgentKey = "home" | "sibling" | "outsider";
type Caller = "home" | "traeger" | "outsider" | "coordinator";
type VolunteerKey =
  | "owned"
  | "matched"
  | "past"
  | "pending"
  | "unmatched"
  | "siblingOwned"
  | "outsiderOwned"
  | "noDeal";

const MEMBERSHIPS: Record<Exclude<Caller, "coordinator">, AgentKey[]> = {
  home: ["home"],
  traeger: ["home", "sibling"],
  outsider: ["outsider"],
};

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (quoted) {
      if (char === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(cell);
      cell = "";
    } else if (char === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += char;
    }
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

describe("NGO CSV export (be#1458)", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();

  let organization: Organization;
  const agents = {} as Record<AgentKey, Agent>;
  const opportunities = {} as Record<AgentKey, Opportunity>;
  const volunteers = {} as Record<VolunteerKey, Volunteer>;
  const cookies = {} as Record<Caller, string>;
  const persons: Person[] = [];
  const deals: Deal[] = [];

  const lastNameOf = (key: VolunteerKey) => `${key}${suffix}`;

  const exportCsv = async (
    as: Caller,
    kind: "volunteer" | "opportunity",
    query = "",
    agent: AgentKey = "home",
  ) => {
    const res = await fastify.inject({
      method: "GET",
      url: `/agent/${agents[agent].id}/${kind}/export${query}`,
      cookies: { [accessCookieName]: cookies[as] },
    });
    return res;
  };

  const exportTable = async (
    as: Caller,
    kind: "volunteer" | "opportunity",
    query = "",
    agent: AgentKey = "home",
  ) => {
    const res = await exportCsv(as, kind, query, agent);
    expect(res.statusCode).toBe(200);
    const [headers, ...rows] = parseCsv(res.body.replace(CSV_UTF8_BOM, ""));
    return rows.map((cells) =>
      Object.fromEntries(headers.map((header, i) => [header, cells[i]])),
    );
  };

  const exportedVolunteers = async (as: Caller, query = "") => {
    const header = VOLUNTEER_EXPORT_CSV_HEADERS[Lang.EN];
    const rows = await exportTable(as, "volunteer", `?language=en${query}`);
    return rows.filter(
      (row) =>
        row[header.lastName]?.endsWith(String(suffix)) ||
        row[header.opportunities]?.includes(String(suffix)),
    );
  };

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    const postcode = await firstSeeded(fastify.db.postcodeRepository);

    organization = await fastify.db.organizationRepository.save(
      new Organization({ title: `Export Träger ${suffix}` }),
    );
    for (const key of ["home", "sibling", "outsider"] as AgentKey[]) {
      agents[key] = await fastify.db.agentRepository.save(
        new Agent({
          title: `Export Agent ${key} ${suffix}`,
          engagementStatus: AgentEngagementStatusType.ACTIVE,
          organizationId: key === "outsider" ? undefined : organization.id,
        }),
      );
      const deal = await fastify.db.dealRepository.save(
        new Deal({ type: DealType.OPPORTUNITY, postcodeId: postcode.id }),
      );
      deals.push(deal);
      opportunities[key] = await fastify.db.opportunityRepository.save(
        new Opportunity({
          title: `Export Opportunity ${key} ${suffix}`,
          type: OpportunityType.REGULAR,
          status: OpportunityStatusType.ACTIVE,
          agentId: agents[key].id,
          dealId: deal.id,
          numberVolunteers: 3,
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
      const person = await fastify.db.personRepository.save(
        new Person({ firstName: "Exporter", lastName: `${caller}${suffix}` }),
      );
      persons.push(person);
      const email = `export-${caller}-${suffix}@test.need4deed.org`;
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
      cookies[caller] = res.cookies.find((c) => c.name === accessCookieName)
        ?.value as string;
    }

    const owners: Record<VolunteerKey, AgentKey | null> = {
      owned: "home",
      matched: null,
      past: null,
      pending: null,
      unmatched: null,
      siblingOwned: "sibling",
      outsiderOwned: "outsider",
      noDeal: "home",
    };
    for (const [key, owner] of Object.entries(owners) as [
      VolunteerKey,
      AgentKey | null,
    ][]) {
      const person = await fastify.db.personRepository.save(
        new Person({
          firstName: `Exported ${key}`,
          lastName: lastNameOf(key),
          email: `exported-${key}-${suffix}@test.need4deed.org`,
          phone: "+49 30 1234567",
        }),
      );
      persons.push(person);
      const deal =
        key === "noDeal"
          ? null
          : await fastify.db.dealRepository.save(
              new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
            );
      if (deal) {
        deals.push(deal);
      }
      volunteers[key] = await fastify.db.volunteerRepository.save(
        new Volunteer({
          dealId: deal?.id ?? (null as unknown as number),
          personId: person.id,
          ownerAgentId: owner ? agents[owner].id : null,
          infoAbout: key === "owned" ? "=HYPERLINK(1)" : "Happy to help",
        }),
      );
    }

    const links: [VolunteerKey, AgentKey, OpportunityVolunteerStatusType][] = [
      ["owned", "home", ACTIVE],
      ["matched", "home", MATCHED],
      ["past", "home", PAST],
      ["pending", "home", PENDING],
      ["owned", "sibling", PENDING],
      ["siblingOwned", "sibling", MATCHED],
      ["outsiderOwned", "outsider", MATCHED],
    ];
    for (const [volunteer, opportunity, status] of links) {
      const match = await fastify.db.opportunityVolunteerRepository.save(
        new OpportunityVolunteer({
          volunteerId: volunteers[volunteer].id,
          opportunityId: opportunities[opportunity].id,
          status,
        }),
      );
      if (volunteer === "owned") {
        await fastify.db.activityLogRepository.save([
          new ActivityLog({
            opportunityVolunteerId: match.id,
            date: new Date("2026-11-01"),
            hours: 0.1,
          }),
          new ActivityLog({
            opportunityVolunteerId: match.id,
            date: new Date("2026-11-08"),
            hours: 0.2,
          }),
          new ActivityLog({
            opportunityVolunteerId: match.id,
            date: new Date("2026-11-15"),
            hours: 2.2,
          }),
        ]);
      }
    }
    await fastify.db.appreciationRepository.save(
      new Appreciation({
        title: VolunteerStateAppreciationType.T_SHIRT,
        status: AppreciationStatusType.PENDING,
        dateDue: new Date("2026-12-24"),
        volunteerId: volunteers.owned.id,
        opportunityId: opportunities.home.id,
        userId: undefined,
      }),
    );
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
    await fastify.db.organizationRepository.delete({ id: organization.id });
    await fastify.close();
  });

  describe("GET /agent/:id/volunteer/export", () => {
    const header = VOLUNTEER_EXPORT_CSV_HEADERS[Lang.EN];
    const lastNames = (rows: Record<string, string>[]) =>
      rows.map((row) => row[header.lastName]).sort();

    it("sends a UTF-8 CSV with a BOM and German headers by default", async () => {
      const res = await exportCsv("home", "volunteer");
      expect(res.statusCode).toBe(200);
      expect(res.headers["content-type"]).toContain("text/csv");
      expect(res.headers["content-disposition"]).toContain("attachment");
      expect(res.body.startsWith(CSV_UTF8_BOM)).toBe(true);
      const [headers] = parseCsv(res.body.replace(CSV_UTF8_BOM, ""));
      expect(headers[0]).toBe(VOLUNTEER_EXPORT_CSV_HEADERS[Lang.DE].firstName);
    });

    it("exports the NGO's own and matched volunteers, nobody else", async () => {
      const rows = await exportedVolunteers("home");
      expect(lastNames(rows)).toEqual(
        [
          lastNameOf("matched"),
          lastNameOf("noDeal"),
          lastNameOf("owned"),
          lastNameOf("past"),
        ].sort(),
      );
    });

    it("exports a past match with its status", async () => {
      const rows = await exportedVolunteers("home");
      const past = rows.find(
        (row) => row[header.lastName] === lastNameOf("past"),
      );
      expect(past?.[header.opportunities]).toBe(
        `${opportunities.home.title}:${PAST}`,
      );
    });

    it("fills in matches, hours, appreciation and guards formulas", async () => {
      const rows = await exportedVolunteers("home");
      const owned = rows.find(
        (row) => row[header.lastName] === lastNameOf("owned"),
      );
      expect(owned).toMatchObject({
        [header.email]: `exported-owned-${suffix}@test.need4deed.org`,
        [header.opportunities]: `${opportunities.home.title}:${ACTIVE}`,
        [header.totalHours]: "2.5",
        [header.appreciations]: `${VolunteerStateAppreciationType.T_SHIRT}:${AppreciationStatusType.PENDING}`,
        [header.infoAbout]: "'=HYPERLINK(1)",
      });
    });

    it("covers every project of the Träger the user belongs to", async () => {
      const rows = await exportedVolunteers("traeger");
      expect(
        rows.find((row) => row[header.lastName] === lastNameOf("owned"))?.[
          header.opportunities
        ],
      ).toBe(`${opportunities.home.title}:${ACTIVE}`);
      expect(lastNames(rows)).toEqual(
        [
          lastNameOf("matched"),
          lastNameOf("noDeal"),
          lastNameOf("owned"),
          lastNameOf("past"),
          lastNameOf("siblingOwned"),
        ].sort(),
      );
    });

    it("applies the list filters", async () => {
      const rows = await exportedVolunteers(
        "home",
        `&filter[ownerAgent]=${agents.home.id}`,
      );
      expect(lastNames(rows)).toEqual(
        [lastNameOf("noDeal"), lastNameOf("owned")].sort(),
      );
    });

    it("exports a volunteer without a deal instead of failing the file", async () => {
      const rows = await exportedVolunteers("home");
      expect(
        rows.find((row) => row[header.lastName] === lastNameOf("noDeal")),
      ).toMatchObject({ [header.languages]: "", [header.availability]: "" });
    });

    it("loads without Cartesian joins", async () => {
      const queries = await captureSql(() => exportedVolunteers("home"));
      expect(maxToManyJoins(queries)).toBeLessThanOrEqual(1);
    });

    it("hides NGO-owned volunteers from a coordinator", async () => {
      const rows = await exportedVolunteers("coordinator");
      expect(lastNames(rows)).toEqual(
        [lastNameOf("matched"), lastNameOf("past")].sort(),
      );
    });

    it("404s an NGO the user isn't a member of", async () => {
      expect((await exportCsv("outsider", "volunteer")).statusCode).toBe(404);
    });
  });

  describe("GET /agent/:id/opportunity/export", () => {
    const header = OPPORTUNITY_EXPORT_CSV_HEADERS[Lang.EN];
    const exported = async (as: Caller, query = "") =>
      (await exportTable(as, "opportunity", `?language=en${query}`)).filter(
        (row) => row[header.title]?.endsWith(String(suffix)),
      );
    const titles = (rows: Record<string, string>[]) =>
      rows.map((row) => row[header.title]).sort();

    it("exports the NGO's opportunities with matched names and count", async () => {
      const rows = await exported("home");
      expect(titles(rows)).toEqual([opportunities.home.title]);
      expect(rows[0]).toMatchObject({
        [header.agentTitle]: agents.home.title,
        [header.statusOpportunity]: OpportunityStatusType.ACTIVE,
        [header.numberOfVolunteers]: "3",
        [header.matchedVolunteerCount]: "2",
      });
      expect(rows[0][header.volunteerNames].split("|").sort()).toEqual(
        [
          `Exported matched ${lastNameOf("matched")}`,
          `Exported owned ${lastNameOf("owned")}`,
        ].sort(),
      );
    });

    it("covers every project of the Träger, narrowed by the project picker", async () => {
      expect(titles(await exported("traeger"))).toEqual(
        [opportunities.home.title, opportunities.sibling.title].sort(),
      );
      expect(
        titles(
          await exported("traeger", `&filter[agentId]=${agents.sibling.id}`),
        ),
      ).toEqual([opportunities.sibling.title]);
    });

    it("honours the list's project picker key", async () => {
      expect(
        titles(
          await exported("traeger", `&filter[agent]=${agents.sibling.id}`),
        ),
      ).toEqual([opportunities.sibling.title]);
    });

    it("loads without Cartesian joins", async () => {
      const queries = await captureSql(() => exported("traeger"));
      expect(maxToManyJoins(queries)).toBeLessThanOrEqual(1);
    });

    it("exports nothing for another NGO picked in the project picker", async () => {
      expect(
        await exported("home", `&filter[agentId]=${agents.outsider.id}`),
      ).toEqual([]);
    });

    it("leaves out NGO-owned volunteers' names for a coordinator", async () => {
      const rows = await exported("coordinator");
      expect(titles(rows)).toEqual(
        [opportunities.home.title, opportunities.sibling.title].sort(),
      );
      const row = rows.find(
        (candidate) => candidate[header.title] === opportunities.home.title,
      )!;
      expect(row[header.volunteerNames]).toBe(
        `Exported matched ${lastNameOf("matched")}`,
      );
      expect(row[header.matchedVolunteerCount]).toBe("2");
    });

    it("404s an NGO the user isn't a member of", async () => {
      expect((await exportCsv("outsider", "opportunity")).statusCode).toBe(404);
    });
  });
});
