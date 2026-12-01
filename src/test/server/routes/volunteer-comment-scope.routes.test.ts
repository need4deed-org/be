import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  EntityTableName,
  OpportunityStatusType,
  OpportunityType,
  OpportunityVolunteerStatusType,
  UserRole,
} from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Comment from "../../../data/entity/comment.entity";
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

type Caller = "reader" | "teammate" | "otherNgo" | "coordinator";

describe("volunteer comments by caller", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  let ngo: Agent;
  let otherNgo: Agent;
  let own: Volunteer;
  let matched: Volunteer;
  let opportunity: Opportunity;
  const persons: Person[] = [];
  const deals: Deal[] = [];
  const users = {} as Record<Caller, User>;
  const cookies = {} as Record<Caller, string>;

  const commentTexts = async (volunteer: Volunteer, as: Caller) => {
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer/${volunteer.id}`,
      cookies: { [accessCookieName]: cookies[as] },
    });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json().data.comments ?? []).map(
      ({ content }: { content: string }) => content,
    );
  };

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    [ngo, otherNgo] = await fastify.db.agentRepository.save(
      ["ngo", "other"].map(
        (key) =>
          new Agent({
            title: `Comment Scope ${key} ${suffix}`,
            engagementStatus: AgentEngagementStatusType.ACTIVE,
          }),
      ),
    );

    const pwHash = await hashPassword(PASSWORD);
    const memberships: Record<Caller, number | null> = {
      reader: ngo.id,
      teammate: ngo.id,
      otherNgo: otherNgo.id,
      coordinator: null,
    };
    for (const [caller, agentId] of Object.entries(memberships) as [
      Caller,
      number | null,
    ][]) {
      const person = await fastify.db.personRepository.save(
        new Person({ firstName: "Scope", lastName: `${caller}${suffix}` }),
      );
      persons.push(person);
      const email = `comment-scope-${caller}-${suffix}@test.need4deed.org`;
      users[caller] = await fastify.db.userRepository.save(
        new User({
          email,
          password: pwHash,
          role: agentId ? UserRole.AGENT : UserRole.COORDINATOR,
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
      const res = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: PASSWORD },
      });
      cookies[caller] = res.cookies.find((c) => c.name === accessCookieName)
        ?.value as string;
    }

    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const makeVolunteer = async (key: string, ownerAgentId: number | null) => {
      const person = await fastify.db.personRepository.save(
        new Person({ firstName: `Vol${key}`, lastName: `Scope${suffix}` }),
      );
      persons.push(person);
      const deal = await fastify.db.dealRepository.save(
        new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
      );
      deals.push(deal);
      return fastify.db.volunteerRepository.save(
        new Volunteer({ dealId: deal.id, personId: person.id, ownerAgentId }),
      );
    };
    own = await makeVolunteer("own", ngo.id);
    matched = await makeVolunteer("matched", null);

    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.OPPORTUNITY, postcodeId: postcode.id }),
    );
    deals.push(deal);
    opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Comment Scope Opportunity ${suffix}`,
        type: OpportunityType.REGULAR,
        status: OpportunityStatusType.ACTIVE,
        agentId: ngo.id,
        dealId: deal.id,
      }),
    );
    await fastify.db.opportunityVolunteerRepository.save(
      new OpportunityVolunteer({
        opportunityId: opportunity.id,
        volunteerId: matched.id,
        status: OpportunityVolunteerStatusType.MATCHED,
      }),
    );

    const de = await fastify.db.languageRepository.findOneByOrFail({
      isoCode: "de",
    });
    const comment = (volunteer: Volunteer, author: Caller, text: string) =>
      new Comment({
        text,
        entityType: EntityTableName.VOLUNTEER,
        entityId: volunteer.id,
        userId: users[author].id,
        languageId: de.id,
      });
    await fastify.db.commentRepository.save([
      comment(matched, "coordinator", `n4d on matched ${suffix}`),
      comment(own, "coordinator", `n4d on own ${suffix}`),
      comment(own, "teammate", `team on own ${suffix}`),
      comment(own, "reader", `mine on own ${suffix}`),
      comment(own, "otherNgo", `other ngo on own ${suffix}`),
    ]);
  });

  afterAll(async () => {
    const volunteerIds = [own.id, matched.id];
    await fastify.db.commentRepository.delete({
      entityType: EntityTableName.VOLUNTEER,
      entityId: In(volunteerIds),
    });
    await fastify.db.opportunityVolunteerRepository.delete({
      volunteerId: In(volunteerIds),
    });
    await fastify.db.volunteerRepository.delete({ id: In(volunteerIds) });
    await fastify.db.opportunityRepository.delete({ id: opportunity.id });
    await fastify.db.dealRepository.delete({
      id: In(deals.map(({ id }) => id)),
    });
    const personIds = persons.map(({ id }) => id);
    await fastify.db.agentPersonRepository.delete({ personId: In(personIds) });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.agentRepository.delete({ id: In([ngo.id, otherNgo.id]) });
    await fastify.close();
  });

  it("gives an NGO user none of Need4Deed's comments on a matched volunteer", async () => {
    expect(await commentTexts(matched, "reader")).toEqual([]);
  });

  it("gives an NGO user their team's comments on their own volunteer, nobody else's", async () => {
    const texts = await commentTexts(own, "reader");
    expect(texts).toEqual(
      expect.arrayContaining([
        `team on own ${suffix}`,
        `mine on own ${suffix}`,
      ]),
    );
    expect(texts).not.toContain(`n4d on own ${suffix}`);
    expect(texts).not.toContain(`other ngo on own ${suffix}`);
  });

  it("keeps all comments on a matched volunteer for coordinators", async () => {
    expect(await commentTexts(matched, "coordinator")).toContain(
      `n4d on matched ${suffix}`,
    );
  });
});
