import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  ApiSearchSuggestion,
  OpportunityStatusType,
  OpportunityType,
  SearchScope,
  SearchSuggestionCategory,
  UserRole,
} from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import District from "../../../data/entity/location/district.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import DealSkill from "../../../data/entity/m2m/deal-skill";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import AgentType from "../../../data/entity/profile/agent-type.entity";
import Skill from "../../../data/entity/profile/skill.entity";
import User from "../../../data/entity/user.entity";
import VolunteerAgentLink from "../../../data/entity/volunteer/volunteer-agent-link.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { getRepository, hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

describe("GET /search/suggest", () => {
  let fastify: FastifyInstance;
  let coordinatorCookie: string;
  let maskedCookie: string;
  let volunteerCookie: string;
  let volunteer: Volunteer | undefined;
  let volunteerDeal: Deal | undefined;
  let opportunityDeal: Deal | undefined;
  let opportunity: Opportunity | undefined;
  let agent: Agent | undefined;
  let unclaimedAgent: Agent | undefined;
  let agentType: AgentType | undefined;
  let skill: Skill | undefined;
  let district: District;
  const persons: Person[] = [];
  const suffix = randomNumericSuffix();
  const lastName = `Suggest-${suffix}`;
  const email = `suggest-target-${suffix}@test.need4deed.org`;
  const skillTitle = `Falconry-${suffix}`;
  const agentTitle = `Suggest NGO ${suffix}`;
  const opportunityTitle = `Suggest opportunity ${suffix}`;
  const agentTypeTitle = `Suggest type ${suffix}`;

  const suggest = async (
    cookie: string | null,
    scope: string,
    q: string,
    extra = "",
  ) =>
    fastify.inject({
      method: "GET",
      url: `/search/suggest?scope=${scope}&q=${encodeURIComponent(q)}${extra}`,
      cookies: cookie ? { [accessCookieName]: cookie } : {},
    });

  const suggestions = async (
    cookie: string,
    scope: SearchScope,
    q: string,
    extra = "",
  ): Promise<ApiSearchSuggestion[]> => {
    const res = await suggest(cookie, scope, q, extra);
    expect(res.statusCode, res.body).toBe(200);
    return res.json().data;
  };

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const postcode = await getRepository(dataSource, Postcode).findOneByOrFail({
      value: "10115",
    });
    district = await firstSeeded(getRepository(dataSource, District));

    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Target", lastName, email }),
    );
    persons.push(person);
    volunteerDeal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: volunteerDeal.id, personId: person.id }),
    );
    skill = await getRepository(dataSource, Skill).save(
      new Skill({ title: skillTitle }),
    );
    agentType = await getRepository(dataSource, AgentType).save(
      new AgentType({ title: agentTypeTitle }),
    );
    agent = await fastify.db.agentRepository.save(
      new Agent({
        title: agentTitle,
        engagementStatus: AgentEngagementStatusType.ACTIVE,
        agentTypeId: agentType.id,
        districtId: district.id,
      }),
    );
    unclaimedAgent = await fastify.db.agentRepository.save(
      new Agent({ title: `${agentTitle} unclaimed`, unclaimed: true }),
    );
    opportunityDeal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.OPPORTUNITY, postcodeId: postcode.id }),
    );
    opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: opportunityTitle,
        type: OpportunityType.REGULAR,
        status: OpportunityStatusType.ACTIVE,
        agentId: agent.id,
        dealId: opportunityDeal.id,
      }),
    );
    await getRepository(dataSource, VolunteerAgentLink).save(
      new VolunteerAgentLink({ volunteerId: volunteer.id, agentId: agent.id }),
    );
    await getRepository(dataSource, DealSkill).save([
      new DealSkill({ dealId: volunteerDeal.id, skillId: skill.id }),
      new DealSkill({ dealId: opportunityDeal.id, skillId: skill.id }),
    ]);

    const pwHash = await hashPassword(PASSWORD);
    const login = async (role: UserRole, label: string) => {
      const loginPerson = await fastify.db.personRepository.save(
        new Person({ firstName: "Suggest", lastName: label }),
      );
      persons.push(loginPerson);
      const loginEmail = `${label}-suggest-${suffix}@test.need4deed.org`;
      await fastify.db.userRepository.save(
        new User({
          email: loginEmail,
          password: pwHash,
          role,
          isActive: true,
          personId: loginPerson.id,
        }),
      );
      const res = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email: loginEmail, password: PASSWORD },
      });
      const cookie = res.cookies.find((c) => c.name === accessCookieName);
      if (!cookie) {
        throw new Error("login failed");
      }
      return cookie.value;
    };
    coordinatorCookie = await login(UserRole.COORDINATOR, "coordinator");
    maskedCookie = await login(UserRole.AGENT, "masked-agent");
    volunteerCookie = await login(UserRole.VOLUNTEER, "volunteer");
  });

  afterAll(async () => {
    const dealIds = [volunteerDeal?.id, opportunityDeal?.id].filter(
      (id): id is number => id !== undefined,
    );
    for (const dealId of dealIds) {
      await getRepository(dataSource, DealSkill).delete({ dealId });
    }
    if (opportunity) {
      await fastify.db.opportunityRepository.delete({ id: opportunity.id });
    }
    if (volunteer) {
      await getRepository(dataSource, VolunteerAgentLink).delete({
        volunteerId: volunteer.id,
      });
      await fastify.db.volunteerRepository.delete({ id: volunteer.id });
    }
    for (const dealId of dealIds) {
      await fastify.db.dealRepository.delete({ id: dealId });
    }
    for (const row of [agent, unclaimedAgent]) {
      if (row) {
        await fastify.db.agentRepository.delete({ id: row.id });
      }
    }
    if (agentType) {
      await getRepository(dataSource, AgentType).delete({ id: agentType.id });
    }
    if (skill) {
      await getRepository(dataSource, Skill).delete({ id: skill.id });
    }
    for (const person of persons) {
      await fastify.db.userRepository.delete({ personId: person.id });
      await fastify.db.personRepository.delete({ id: person.id });
    }
    await fastify.close();
  });

  describe("volunteer scope", () => {
    it("suggests a volunteer's name and contact to staff, without a filter key", async () => {
      expect(
        await suggestions(coordinatorCookie, SearchScope.VOLUNTEER, lastName),
      ).toContainEqual({
        category: SearchSuggestionCategory.NAME,
        id: volunteer!.id,
        label: `Target ${lastName}`,
      });
      expect(
        await suggestions(coordinatorCookie, SearchScope.VOLUNTEER, email),
      ).toContainEqual({
        category: SearchSuggestionCategory.CONTACT,
        id: volunteer!.id,
        label: email,
      });
    });

    it("maps a skill to its list filter", async () => {
      expect(
        await suggestions(
          coordinatorCookie,
          SearchScope.VOLUNTEER,
          skillTitle.toLowerCase(),
        ),
      ).toEqual([
        {
          category: SearchSuggestionCategory.SKILL,
          id: skill!.id,
          label: skillTitle,
          filterKey: "skill",
          filterValue: String(skill!.id),
        },
      ]);
    });

    it("groups categories in a fixed order and caps each at the limit", async () => {
      const data = await suggestions(
        coordinatorCookie,
        SearchScope.VOLUNTEER,
        suffix,
        "&limit=1",
      );
      expect(data.map(({ category }) => category)).toEqual([
        SearchSuggestionCategory.NAME,
        SearchSuggestionCategory.CONTACT,
        SearchSuggestionCategory.SKILL,
        SearchSuggestionCategory.NGO,
      ]);
    });

    it("suggests an NGO a visible volunteer is linked to, not only its owner", async () => {
      expect(
        await suggestions(coordinatorCookie, SearchScope.VOLUNTEER, agentTitle),
      ).toContainEqual({
        category: SearchSuggestionCategory.NGO,
        id: agent!.id,
        label: agentTitle,
        filterKey: "ownerAgent",
        filterValue: String(agent!.id),
      });
    });

    it("hides names and contacts of persons a masked caller can't see, but keeps their skills", async () => {
      expect(
        await suggestions(maskedCookie, SearchScope.VOLUNTEER, lastName),
      ).toEqual([]);
      expect(
        await suggestions(maskedCookie, SearchScope.VOLUNTEER, email),
      ).toEqual([]);
      expect(
        await suggestions(maskedCookie, SearchScope.VOLUNTEER, skillTitle),
      ).toContainEqual(
        expect.objectContaining({
          category: SearchSuggestionCategory.SKILL,
          id: skill!.id,
        }),
      );
    });

    it("suggests nothing from other volunteers to a volunteer", async () => {
      expect(
        await suggestions(volunteerCookie, SearchScope.VOLUNTEER, skillTitle),
      ).toEqual([]);
    });
  });

  describe("opportunity scope", () => {
    it("suggests the title, skill and NGO of an opportunity to staff", async () => {
      const data = await suggestions(
        coordinatorCookie,
        SearchScope.OPPORTUNITY,
        suffix,
      );
      expect(data).toContainEqual({
        category: SearchSuggestionCategory.NAME,
        id: opportunity!.id,
        label: opportunityTitle,
      });
      expect(data).toContainEqual({
        category: SearchSuggestionCategory.SKILL,
        id: skill!.id,
        label: skillTitle,
        filterKey: "skill",
        filterValue: String(skill!.id),
      });
      expect(data).toContainEqual({
        category: SearchSuggestionCategory.NGO,
        id: agent!.id,
        label: agentTitle,
        filterKey: "agent",
        filterValue: String(agent!.id),
      });
    });

    it("suggests nothing to an NGO caller outside the opportunity's NGO", async () => {
      expect(
        await suggestions(maskedCookie, SearchScope.OPPORTUNITY, suffix),
      ).toEqual([]);
    });

    it("hides the name of an NGO a volunteer isn't linked to, as the list masks it", async () => {
      const data = await suggestions(
        volunteerCookie,
        SearchScope.OPPORTUNITY,
        suffix,
      );
      expect(data).toContainEqual(
        expect.objectContaining({
          category: SearchSuggestionCategory.NAME,
          id: opportunity!.id,
        }),
      );
      expect(
        data.filter(
          ({ category }) => category === SearchSuggestionCategory.NGO,
        ),
      ).toEqual([]);
    });
  });

  describe("agent scope", () => {
    it("suggests an NGO's name, type and district", async () => {
      expect(
        await suggestions(coordinatorCookie, SearchScope.AGENT, agentTitle),
      ).toContainEqual({
        category: SearchSuggestionCategory.NAME,
        id: agent!.id,
        label: agentTitle,
      });
      expect(
        await suggestions(coordinatorCookie, SearchScope.AGENT, agentTypeTitle),
      ).toEqual([
        {
          category: SearchSuggestionCategory.TYPE,
          id: agentType!.id,
          label: agentTypeTitle,
          filterKey: "type",
          filterValue: String(agentType!.id),
        },
      ]);
      expect(
        await suggestions(coordinatorCookie, SearchScope.AGENT, district.title),
      ).toContainEqual({
        category: SearchSuggestionCategory.DISTRICT,
        id: district.id,
        label: district.title,
        filterKey: "district",
        filterValue: String(district.id),
      });
    });

    it("suggests an unclaimed NGO to staff only", async () => {
      const unclaimed = {
        category: SearchSuggestionCategory.NAME,
        id: unclaimedAgent!.id,
        label: `${agentTitle} unclaimed`,
      };
      expect(
        await suggestions(coordinatorCookie, SearchScope.AGENT, agentTitle),
      ).toContainEqual(unclaimed);
      expect(
        await suggestions(maskedCookie, SearchScope.AGENT, agentTitle),
      ).not.toContainEqual(unclaimed);
    });
  });

  it("treats LIKE wildcards in the query literally", async () => {
    expect(
      await suggestions(coordinatorCookie, SearchScope.AGENT, `%${suffix}`),
    ).toEqual([]);
  });

  it.each([
    ["an unknown scope", "nope", "x", ""],
    ["a blank query", SearchScope.AGENT, "   ", ""],
    ["a limit above 20", SearchScope.AGENT, "x", "&limit=21"],
    ["a NUL character", SearchScope.AGENT, "a\u0000b", ""],
  ])("rejects %s", async (_label, scope, q, extra) => {
    expect((await suggest(coordinatorCookie, scope, q, extra)).statusCode).toBe(
      400,
    );
  });

  it("forbids the NGO scope to volunteers, like the NGO list", async () => {
    expect(
      (await suggest(volunteerCookie, SearchScope.AGENT, agentTitle))
        .statusCode,
    ).toBe(403);
  });

  it("requires a login", async () => {
    expect((await suggest(null, SearchScope.AGENT, "x")).statusCode).toBe(401);
  });
});
