import { FastifyInstance } from "fastify";
import {
  AgentMembershipStatus,
  AgentRoleType,
  AgentVolunteerSearchType,
  LangPurpose,
  OpportunityLegacyType,
  UserRole,
} from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import Address from "../../../data/entity/location/address.entity";
import District from "../../../data/entity/location/district.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Accompanying from "../../../data/entity/opportunity/accompanying.entity";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Onetimer from "../../../data/entity/opportunity/onetimer.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import Activity from "../../../data/entity/profile/activity.entity";
import Language from "../../../data/entity/profile/language.entity";
import Skill from "../../../data/entity/profile/skill.entity";
import User from "../../../data/entity/user.entity";
import {
  getOpportunityRepresentativePerson,
  getRepository,
  hashPassword,
} from "../../../data/utils";
import { createServer } from "../../../server";
import { firstSeeded } from "../../seeded";
import { captureSql, maxToManyJoins } from "../../sql-capture";

const PASSWORD = "test_password";

function getCookie(
  cookies: { name: string; value: string }[],
  name: string,
): string {
  const cookie = cookies.find((c) => c.name === name)?.value;
  if (!cookie) {
    throw new Error(`Cookie ${name} not found in response`);
  }
  return cookie;
}

describe("POST /opportunity validates the NGO postcode", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  let coordinatorPerson: Person;
  let coordinatorCookie: string;
  let agent: Agent;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    agent = await fastify.db.agentRepository.save(
      new Agent({ title: `Agent without postcode ${suffix}` }),
    );

    const pwHash = await hashPassword(PASSWORD);
    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Coordinator" }),
    );
    await fastify.db.userRepository.save(
      new User({
        email: `coordinator-postcode-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );

    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `coordinator-postcode-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    coordinatorCookie = getCookie(res.cookies, accessCookieName);
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.db.agentRepository.delete({ id: agent.id });
    await fastify.close();
  });

  it("returns actionable guidance without exposing the internal agent id", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/opportunity/",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        title: `Test Opportunity ${suffix}`,
        opportunity_type: OpportunityLegacyType.VOLUNTEERING,
        volunteers_number: 1,
        category: "",
        category_id: "",
        language: "en",
        agent_id: agent.id,
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({
      error: "BadRequestError",
      message:
        "The selected NGO's address must include a postcode before creating an opportunity.",
    });
    expect(res.body).not.toContain(String(agent.id));
  });

  it("does not expose the requested id when the NGO cannot be found", async () => {
    const missingAgentId = 2_147_483_647;
    const res = await fastify.inject({
      method: "POST",
      url: "/opportunity/",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { agent_id: missingAgentId },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({
      error: "NotFoundError",
      message: "The selected NGO could not be found.",
    });
    expect(res.body).not.toContain(String(missingAgentId));
  });
});

// Regression test for be#774: POST /opportunity (dashboard create) resolves
// activities/skills/languages by numeric option id, unlike POST
// /opportunity/legacy which resolves free-text/ISO-code strings by title.
describe("POST /opportunity resolves activities/skills/languages by id", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  let coordinatorPerson: Person;
  let coordinatorCookie: string;
  let agent: Agent;
  let addressId: number;
  let activity: Activity;
  let skill: Skill;
  let language: Language;
  let createdOpportunityId: number;
  let createdWithMainId: number | undefined;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const addressRepository = getRepository(dataSource, Address);
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const address = await addressRepository.save(
      new Address({ postcodeId: postcode.id }),
    );
    addressId = address.id;

    agent = await fastify.db.agentRepository.save(
      new Agent({ title: `Test Agent ${suffix}`, addressId: address.id }),
    );

    const pwHash = await hashPassword(PASSWORD);
    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Coordinator" }),
    );
    await fastify.db.userRepository.save(
      new User({
        email: `coordinator-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );

    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `coordinator-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    coordinatorCookie = getCookie(res.cookies, accessCookieName);

    activity = await getRepository(dataSource, Activity).save(
      new Activity({ title: `Test Activity ${suffix}` }),
    );
    skill = await getRepository(dataSource, Skill).save(
      new Skill({ title: `Test Skill ${suffix}` }),
    );
    language = await getRepository(dataSource, Language).save(
      new Language({ isoCode: "xx", title: `Test Language ${suffix}` }),
    );
  });

  afterAll(async () => {
    if (createdWithMainId) {
      const created = await fastify.db.opportunityRepository.findOneBy({
        id: createdWithMainId,
      });
      await fastify.db.opportunityRepository.delete({ id: createdWithMainId });
      if (created?.dealId) {
        await fastify.db.dealRepository.delete({ id: created.dealId });
      }
    }
    if (createdOpportunityId) {
      await fastify.db.opportunityRepository.delete({
        id: createdOpportunityId,
      });
    }
    await getRepository(dataSource, Activity).delete({ id: activity.id });
    await getRepository(dataSource, Skill).delete({ id: skill.id });
    await getRepository(dataSource, Language).delete({ id: language.id });
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.db.agentRepository.delete({ id: agent.id });
    await getRepository(dataSource, Address).delete({ id: addressId });
    await fastify.close();
  });

  it("saves the deal's activities/skills/languages given numeric option ids", async () => {
    const arrival = vi
      .spyOn(fastify.notify, "arrival")
      .mockResolvedValue(undefined);
    const res = await fastify.inject({
      method: "POST",
      url: "/opportunity/",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        title: `Test Opportunity ${suffix}`,
        opportunity_type: OpportunityLegacyType.VOLUNTEERING,
        volunteers_number: 1,
        category: "",
        category_id: "",
        language: "en",
        agent_id: agent.id,
        activityIds: [activity.id],
        skillIds: [skill.id],
        languageIds: [language.id],
      },
    });

    expect(res.statusCode).toBe(201);
    createdOpportunityId = res.json().data.id;
    expect(arrival).toHaveBeenCalledWith(
      expect.stringContaining(
        `New opportunity arrived: "Test Opportunity ${suffix}"`,
      ),
    );
    arrival.mockRestore();

    const opportunityRepository = getRepository(dataSource, Opportunity);
    const saved = await opportunityRepository.findOneOrFail({
      where: { id: createdOpportunityId },
      relations: [
        "deal.dealActivity.activity",
        "deal.dealSkill.skill",
        "deal.dealLanguage.language",
      ],
    });

    expect(saved.deal.dealActivity.map((da) => da.activity.id)).toEqual([
      activity.id,
    ]);
    expect(saved.deal.dealSkill.map((ds) => ds.skill.id)).toEqual([skill.id]);
    expect(saved.deal.dealLanguage.map((dl) => dl.language.id)).toEqual([
      language.id,
    ]);
  });

  it("saves mainLanguageIds as general and languageIds as recipient, once per purpose", async () => {
    const german = await fastify.db.languageRepository.findOneByOrFail({
      isoCode: "de",
    });
    const arrival = vi
      .spyOn(fastify.notify, "arrival")
      .mockResolvedValue(undefined);
    const res = await fastify
      .inject({
        method: "POST",
        url: "/opportunity/",
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: {
          title: `Test Opportunity main ${suffix}`,
          opportunity_type: OpportunityLegacyType.VOLUNTEERING,
          volunteers_number: 1,
          category: "",
          category_id: "",
          language: "en",
          agent_id: agent.id,
          activityIds: [],
          skillIds: [],
          mainLanguageIds: [german.id],
          languageIds: [german.id, language.id],
        },
      })
      .finally(() => arrival.mockRestore());

    expect(res.statusCode, res.body).toBe(201);
    createdWithMainId = res.json().data.id;
    const saved = await getRepository(dataSource, Opportunity).findOneOrFail({
      where: { id: createdWithMainId },
      relations: ["deal.dealLanguage"],
    });
    expect(
      saved.deal.dealLanguage
        .map(({ languageId, purpose }) => `${languageId}:${purpose}`)
        .sort(),
    ).toEqual(
      [
        `${german.id}:${LangPurpose.GENERAL}`,
        `${german.id}:${LangPurpose.RECIPIENT}`,
        `${language.id}:${LangPurpose.RECIPIENT}`,
      ].sort(),
    );
  });
});

// Regression test for be#926 review: POST /opportunity (dashboard create)
// never assigned opportunity.agent (only opportunity.agentId), so
// addDistrictToOpportunity's agent-based district resolution for
// REGULAR/EVENTS opportunities silently found nothing and every opportunity
// was created with district_id NULL until a later GET request happened to
// load the agent relation and backfill it.
describe("POST /opportunity resolves district from the agent at creation", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  let coordinatorPerson: Person;
  let coordinatorCookie: string;
  let agent: Agent;
  let addressId: number;
  let district: District;
  let createdOpportunityId: number;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    district = await getRepository(dataSource, District).save(
      new District({ title: `Test District ${suffix}` }),
    );

    const addressRepository = getRepository(dataSource, Address);
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const address = await addressRepository.save(
      new Address({ postcodeId: postcode.id }),
    );
    addressId = address.id;

    agent = await fastify.db.agentRepository.save(
      new Agent({
        title: `Test Agent ${suffix}`,
        addressId: address.id,
        districtId: district.id,
      }),
    );

    const pwHash = await hashPassword(PASSWORD);
    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Coordinator" }),
    );
    await fastify.db.userRepository.save(
      new User({
        email: `coordinator-district-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );

    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `coordinator-district-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    coordinatorCookie = getCookie(res.cookies, accessCookieName);
  });

  afterAll(async () => {
    if (createdOpportunityId) {
      await fastify.db.opportunityRepository.delete({
        id: createdOpportunityId,
      });
    }
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.db.agentRepository.delete({ id: agent.id });
    await getRepository(dataSource, Address).delete({ id: addressId });
    await getRepository(dataSource, District).delete({ id: district.id });
    await fastify.close();
  });

  it("sets districtId immediately from the agent, without needing a follow-up GET", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/opportunity/",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        title: `Test Opportunity District ${suffix}`,
        opportunity_type: OpportunityLegacyType.VOLUNTEERING,
        volunteers_number: 1,
        category: "",
        category_id: "",
        language: "en",
        agent_id: agent.id,
      },
    });

    expect(res.statusCode).toBe(201);
    createdOpportunityId = res.json().data.id;

    const opportunityRepository = getRepository(dataSource, Opportunity);
    const saved = await opportunityRepository.findOneOrFail({
      where: { id: createdOpportunityId },
    });

    expect(saved.districtId).toBe(district.id);
  });
});

// Regression test for be#844: Opportunity.onetimer had no explicit save in
// writeOpportunityLegacy (unlike Opportunity.accompanying), so a freshly
// built (no-id) Onetimer was silently dropped and onetimerId stayed null on
// creation, for both ACCOMPANYING and EVENTS-type opportunities.
describe("POST /opportunity persists onetimer on creation (be#844)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  let coordinatorPerson: Person;
  let coordinatorCookie: string;
  let agent: Agent;
  let addressId: number;
  let postcodeValue: string;
  const createdOpportunityIds: number[] = [];

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const addressRepository = getRepository(dataSource, Address);
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    postcodeValue = postcode.value;
    const address = await addressRepository.save(
      new Address({ postcodeId: postcode.id }),
    );
    addressId = address.id;

    agent = await fastify.db.agentRepository.save(
      new Agent({
        title: `Test Agent (onetimer-create) ${suffix}`,
        addressId: address.id,
      }),
    );

    const pwHash = await hashPassword(PASSWORD);
    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Coordinator" }),
    );
    await fastify.db.userRepository.save(
      new User({
        email: `coordinator-onetimer-create-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );

    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `coordinator-onetimer-create-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    coordinatorCookie = getCookie(res.cookies, accessCookieName);
  });

  afterAll(async () => {
    for (const id of createdOpportunityIds) {
      const opportunity = await fastify.db.opportunityRepository.findOne({
        where: { id },
      });
      // Deletion order matters: opportunity first (it holds the FKs), then
      // its deal/accompanying/onetimer — deal_timeslot cascades with the
      // deal, so no separate cleanup is needed for it.
      await fastify.db.opportunityRepository.delete({ id });
      if (opportunity?.dealId) {
        await getRepository(dataSource, Deal).delete({
          id: opportunity.dealId,
        });
      }
      if (opportunity?.accompanyingId) {
        await getRepository(dataSource, Accompanying).delete({
          id: opportunity.accompanyingId,
        });
      }
      if (opportunity?.onetimerId) {
        await fastify.db.onetimerRepository.delete({
          id: opportunity.onetimerId,
        });
      }
    }
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.db.agentRepository.delete({ id: agent.id });
    await getRepository(dataSource, Address).delete({ id: addressId });
    await fastify.close();
  });

  it("creates and links a onetimer for an ACCOMPANYING-type opportunity", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/opportunity/",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        title: `Test Onetimer Accompanying ${suffix}`,
        opportunity_type: OpportunityLegacyType.ACCOMPANYING,
        volunteers_number: 1,
        category: "",
        category_id: "",
        language: "en",
        agent_id: agent.id,
        accomp_address: "Teststraße 1",
        accomp_postcode: postcodeValue,
        accomp_datetime: "2026-08-28T13:55:00",
        accomp_name: "John Doe",
        accomp_phone: "420-024",
        accomp_translation: "deutsche",
      },
    });

    expect(res.statusCode).toBe(201);
    const createdId = res.json().data.id;
    createdOpportunityIds.push(createdId);

    const saved = await fastify.db.opportunityRepository.findOneOrFail({
      where: { id: createdId },
    });
    expect(saved.onetimerId).toBeTruthy();

    const onetimer = await getRepository(dataSource, Onetimer).findOneByOrFail({
      id: saved.onetimerId,
    });
    expect(new Date(onetimer.date).toISOString().slice(0, 10)).toBe(
      "2026-08-28",
    );
  });

  it("creates and links a onetimer for an EVENTS-type opportunity", async () => {
    // Unique per test run (not a fixed literal): buildDealTimeslots() also
    // finds-or-creates a Timeslot row for this date, which we don't clean up
    // below (matching existing convention elsewhere in this suite) — a fixed
    // literal would keep matching the same row and mask the leftover Deal/
    // DealTimeslot rows this regression guards against (be#844 review).
    const eventDateTime = new Date(Date.now() + 200 * 24 * 60 * 60 * 1000);

    const res = await fastify.inject({
      method: "POST",
      url: "/opportunity/",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        title: `Test Onetimer Events ${suffix}`,
        opportunity_type: OpportunityLegacyType.VOLUNTEERING,
        volunteers_number: 1,
        category: "",
        category_id: "",
        language: "en",
        agent_id: agent.id,
        onetime_date_time: eventDateTime.toISOString(),
      },
    });

    expect(res.statusCode).toBe(201);
    const createdId = res.json().data.id;
    createdOpportunityIds.push(createdId);

    const saved = await fastify.db.opportunityRepository.findOneOrFail({
      where: { id: createdId },
    });
    expect(saved.onetimerId).toBeTruthy();

    const onetimer = await getRepository(dataSource, Onetimer).findOneByOrFail({
      id: saved.onetimerId,
    });
    expect(new Date(onetimer.date).toISOString().slice(0, 10)).toBe(
      eventDateTime.toISOString().slice(0, 10),
    );
  });
});

// Regression test for be#833: adding a new contact to an agent must not
// retroactively change which contact an already-existing opportunity shows.
// POST /opportunity now snapshots contact_person_id at creation time instead
// of leaving it null (which used to make getOpportunityContact re-derive it,
// live, from the agent's *current* representative on every read).
describe("POST /opportunity freezes contact_person_id at creation (be#833)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  let coordinatorPerson: Person;
  let coordinatorCookie: string;
  let memberPerson: Person;
  let memberCookie: string;
  let agent: Agent;
  let addressId: number;
  let existingContact: Person;
  const createdOpportunityIds: number[] = [];

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const addressRepository = getRepository(dataSource, Address);
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const address = await addressRepository.save(
      new Address({ postcodeId: postcode.id }),
    );
    addressId = address.id;

    agent = await fastify.db.agentRepository.save(
      new Agent({ title: `Test Agent (contact-freeze) ${suffix}`, addressId }),
    );

    existingContact = await fastify.db.personRepository.save(
      new Person({
        firstName: "Alice",
        lastName: "Existing",
        email: `alice-contact-freeze-${suffix}@test.need4deed.org`,
      }),
    );
    await getRepository(dataSource, AgentPerson).save(
      new AgentPerson({
        agentId: agent.id,
        personId: existingContact.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
      }),
    );

    const pwHash = await hashPassword(PASSWORD);
    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Coordinator" }),
    );
    await fastify.db.userRepository.save(
      new User({
        email: `coordinator-contact-freeze-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );

    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `coordinator-contact-freeze-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    coordinatorCookie = getCookie(res.cookies, accessCookieName);

    // A genuine member of the agent, distinct from its volunteer-coordinator
    // representative — used to prove the "submitter is an agent member"
    // branch stores the submitter, not the representative.
    memberPerson = await fastify.db.personRepository.save(
      new Person({
        firstName: "Carol",
        lastName: "Member",
        email: `carol-contact-freeze-${suffix}@test.need4deed.org`,
      }),
    );
    await getRepository(dataSource, AgentPerson).save(
      new AgentPerson({
        agentId: agent.id,
        personId: memberPerson.id,
        role: AgentRoleType.SOCIAL_WORKER,
      }),
    );
    await fastify.db.userRepository.save(
      new User({
        email: `member-contact-freeze-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.AGENT,
        isActive: true,
        personId: memberPerson.id,
      }),
    );
    const memberRes = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `member-contact-freeze-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    memberCookie = getCookie(memberRes.cookies, accessCookieName);
  });

  afterAll(async () => {
    for (const id of createdOpportunityIds) {
      const opportunity = await fastify.db.opportunityRepository.findOne({
        where: { id },
      });
      await fastify.db.opportunityRepository.delete({ id });
      if (opportunity?.dealId) {
        await getRepository(dataSource, Deal).delete({
          id: opportunity.dealId,
        });
      }
    }
    await getRepository(dataSource, AgentPerson).delete({ agentId: agent.id });
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.db.userRepository.delete({ personId: memberPerson.id });
    await fastify.db.personRepository.delete({ id: memberPerson.id });
    await fastify.db.personRepository.delete({ id: existingContact.id });
    await fastify.db.agentRepository.delete({ id: agent.id });
    await getRepository(dataSource, Address).delete({ id: addressId });
    await fastify.close();
  });

  it("sets contact_person_id to the agent's representative at creation, and it stays put after a new contact is added", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/opportunity/",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        title: `Test Opportunity (contact-freeze) ${suffix}`,
        opportunity_type: OpportunityLegacyType.VOLUNTEERING,
        volunteers_number: 1,
        category: "",
        category_id: "",
        language: "en",
        agent_id: agent.id,
      },
    });

    expect(res.statusCode).toBe(201);
    const createdId = res.json().data.id;
    createdOpportunityIds.push(createdId);

    const opportunityRepository = getRepository(dataSource, Opportunity);
    const savedBefore = await opportunityRepository.findOneOrFail({
      where: { id: createdId },
    });
    // The coordinator who created this isn't an agent member, so contact
    // resolves to the agent's sole (volunteer-coordinator) contact.
    expect(savedBefore.contactPersonId).toBe(existingContact.id);

    // Now add a brand new contact to the agent, with the same role — this is
    // exactly the action the bug report describes as retroactively hijacking
    // the contact shown on already-existing requests.
    const newContact = await fastify.db.personRepository.save(
      new Person({ firstName: "Bob", lastName: "NewContact" }),
    );
    await getRepository(dataSource, AgentPerson).save(
      new AgentPerson({
        agentId: agent.id,
        personId: newContact.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
      }),
    );

    const savedAfter = await opportunityRepository.findOneOrFail({
      where: { id: createdId },
    });
    expect(savedAfter.contactPersonId).toBe(existingContact.id);

    await getRepository(dataSource, AgentPerson).delete({
      agentId: agent.id,
      personId: newContact.id,
    });
    await fastify.db.personRepository.delete({ id: newContact.id });
  });

  it("sets contact_person_id to the submitter when they are a genuine agent member, not the representative", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/opportunity/",
      cookies: { [accessCookieName]: memberCookie },
      payload: {
        title: `Test Opportunity (contact-freeze member) ${suffix}`,
        opportunity_type: OpportunityLegacyType.VOLUNTEERING,
        volunteers_number: 1,
        category: "",
        category_id: "",
        language: "en",
        agent_id: agent.id,
      },
    });

    expect(res.statusCode).toBe(201);
    const createdId = res.json().data.id;
    createdOpportunityIds.push(createdId);

    const opportunityRepository = getRepository(dataSource, Opportunity);
    const saved = await opportunityRepository.findOneOrFail({
      where: { id: createdId },
    });
    // The creator (memberPerson) is an agent member in their own right, so
    // contact resolves to them directly, not to the volunteer-coordinator
    // representative (existingContact).
    expect(saved.contactPersonId).toBe(memberPerson.id);
    expect(saved.contactPersonId).not.toBe(existingContact.id);
  });

  it("sets contact_person_id to the representative when submitted_by_id is only a pending member", async () => {
    const agentPersonRepository = getRepository(dataSource, AgentPerson);
    await agentPersonRepository.update(
      { agentId: agent.id, personId: memberPerson.id },
      { status: AgentMembershipStatus.PENDING },
    );
    try {
      const res = await fastify.inject({
        method: "POST",
        url: "/opportunity/",
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: {
          title: `Test Opportunity (contact-freeze pending) ${suffix}`,
          opportunity_type: OpportunityLegacyType.VOLUNTEERING,
          volunteers_number: 1,
          category: "",
          category_id: "",
          language: "en",
          agent_id: agent.id,
          submitted_by_id: memberPerson.id,
        },
      });

      expect(res.statusCode).toBe(201);
      const createdId = res.json().data.id;
      createdOpportunityIds.push(createdId);

      const saved = await getRepository(dataSource, Opportunity).findOneOrFail({
        where: { id: createdId },
      });
      expect(saved.submittedByPersonId).toBe(memberPerson.id);
      expect(saved.contactPersonId).toBe(existingContact.id);
    } finally {
      await agentPersonRepository.update(
        { agentId: agent.id, personId: memberPerson.id },
        { status: AgentMembershipStatus.ACTIVE },
      );
    }
  });

  it("emails an active agent member, not the staff submitter, when the representative has no email", async () => {
    const personRepository = fastify.db.personRepository;
    const coordinatorEmail = `coordinator-person-${suffix}@test.need4deed.org`;
    await personRepository.update(
      { id: existingContact.id },
      { email: null as unknown as string },
    );
    await personRepository.update(
      { id: coordinatorPerson.id },
      { email: coordinatorEmail },
    );
    const emailNewRegular = vi
      .spyOn(fastify.notify, "emailNewRegular")
      .mockResolvedValue(undefined);
    try {
      const res = await fastify.inject({
        method: "POST",
        url: "/opportunity/",
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: {
          title: `Test Opportunity (contact-freeze staff email) ${suffix}`,
          opportunity_type: OpportunityLegacyType.VOLUNTEERING,
          volunteers_number: 1,
          category: "",
          category_id: "",
          language: "en",
          agent_id: agent.id,
        },
      });

      expect(res.statusCode).toBe(201);
      const createdId = res.json().data.id;
      createdOpportunityIds.push(createdId);

      const emailedOpportunity = () =>
        emailNewRegular.mock.calls
          .map(([opportunity]) => opportunity)
          .find((opportunity) => opportunity.id === createdId);
      await vi.waitFor(() => expect(emailedOpportunity()).toBeDefined(), {
        timeout: 5000,
      });
      const opportunity = emailedOpportunity()!;
      expect(opportunity.submittedByPersonId).toBe(coordinatorPerson.id);
      expect(getOpportunityRepresentativePerson(opportunity)?.id).toBe(
        memberPerson.id,
      );
    } finally {
      emailNewRegular.mockRestore();
      await personRepository.update(
        { id: existingContact.id },
        { email: `alice-contact-freeze-${suffix}@test.need4deed.org` },
      );
      await personRepository.update(
        { id: coordinatorPerson.id },
        { email: null as unknown as string },
      );
    }
  });

  it("loads the new-opportunity email's people without joining two of their lists in one query", async () => {
    const newRegular = vi
      .spyOn(fastify.notify, "emailNewRegular")
      .mockResolvedValue(undefined);
    try {
      let res!: Awaited<ReturnType<typeof fastify.inject>>;
      const queries = await captureSql(async () => {
        res = await fastify.inject({
          method: "POST",
          url: "/opportunity/",
          cookies: { [accessCookieName]: memberCookie },
          payload: {
            title: `Test Opportunity (email relations) ${suffix}`,
            opportunity_type: OpportunityLegacyType.VOLUNTEERING,
            volunteers_number: 1,
            category: "",
            category_id: "",
            language: "en",
            agent_id: agent.id,
          },
        });
        await vi.waitFor(() => expect(newRegular).toHaveBeenCalledOnce());
      });

      expect(res.statusCode).toBe(201);
      createdOpportunityIds.push(res.json().data.id);
      const [opportunity] = newRegular.mock.calls[0];
      expect(opportunity.submittedByPerson?.users).toHaveLength(1);
      expect(opportunity.agent?.agentPerson).toHaveLength(2);
      expect(maxToManyJoins(queries)).toBeLessThanOrEqual(1);
    } finally {
      newRegular.mockRestore();
    }
  });
});

// Regression test for be#862: a newly-created opportunity always starts in a
// status that implies searching, so the owning agent's volunteerSearch must
// flip to SEARCHING atomically alongside the opportunity write, rather than
// via a second, independent PATCH /agent/:id from the frontend.
describe("POST /opportunity cascades a new agent to SEARCHING (be#862)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  let coordinatorPerson: Person;
  let coordinatorCookie: string;
  let agent: Agent;
  let addressId: number;
  let createdOpportunityId: number;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const addressRepository = getRepository(dataSource, Address);
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const address = await addressRepository.save(
      new Address({ postcodeId: postcode.id }),
    );
    addressId = address.id;

    agent = await fastify.db.agentRepository.save(
      new Agent({
        title: `Test Agent (search-cascade-create) ${suffix}`,
        addressId: address.id,
      }),
    );

    const pwHash = await hashPassword(PASSWORD);
    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Coordinator" }),
    );
    await fastify.db.userRepository.save(
      new User({
        email: `coordinator-search-cascade-create-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );

    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `coordinator-search-cascade-create-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    coordinatorCookie = getCookie(res.cookies, accessCookieName);
  });

  afterAll(async () => {
    if (createdOpportunityId) {
      await fastify.db.opportunityRepository.delete({
        id: createdOpportunityId,
      });
    }
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.db.agentRepository.delete({ id: agent.id });
    await getRepository(dataSource, Address).delete({ id: addressId });
    await fastify.close();
  });

  it("flips the owning agent's volunteerSearch to SEARCHING", async () => {
    expect(agent.searchStatus).toBe(AgentVolunteerSearchType.NOT_NEEDED);

    const res = await fastify.inject({
      method: "POST",
      url: "/opportunity/",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        title: `Test Opportunity (search-cascade-create) ${suffix}`,
        opportunity_type: OpportunityLegacyType.VOLUNTEERING,
        volunteers_number: 1,
        category: "",
        category_id: "",
        language: "en",
        agent_id: agent.id,
      },
    });

    expect(res.statusCode).toBe(201);
    createdOpportunityId = res.json().data.id;

    const updatedAgent = await fastify.db.agentRepository.findOneByOrFail({
      id: agent.id,
    });
    expect(updatedAgent.searchStatus).toBe(AgentVolunteerSearchType.SEARCHING);
  });
});

describe("POST /opportunity saves an own address (be#1291)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  let coordinatorPerson: Person;
  let coordinatorCookie: string;
  let agent: Agent;
  let agentAddressId: number;
  let agentDistrict: District;
  let berlinPostcode: { value: string; districtId: number };
  let unlinkedPostcodeValue: string;
  const createdOpportunityIds: number[] = [];

  const create = (payload: Record<string, unknown>) =>
    fastify.inject({
      method: "POST",
      url: "/opportunity/",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        title: `Own Address ${suffix}`,
        opportunity_type: OpportunityLegacyType.VOLUNTEERING,
        volunteers_number: 1,
        category: "",
        category_id: "",
        language: "en",
        agent_id: agent.id,
        ...payload,
      },
    });
  const created = async (res: { json: () => { data: { id: number } } }) => {
    const id = res.json().data.id;
    createdOpportunityIds.push(id);
    return getRepository(dataSource, Opportunity).findOneOrFail({
      where: { id },
      relations: ["address"],
    });
  };
  const countOwnAddressOpportunities = () =>
    getRepository(dataSource, Opportunity).count({
      where: { title: `Own Address ${suffix}` },
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const [linked] = await dataSource.query<
      { value: string; district_id: number }[]
    >(
      `SELECT p.value, dp.district_id
         FROM postcode p
         JOIN district_postcode dp ON dp.postcode_id = p.id
        WHERE dp.id = (SELECT MIN(id) FROM district_postcode
                        WHERE postcode_id = p.id)
        LIMIT 1`,
    );
    berlinPostcode = { value: linked.value, districtId: linked.district_id };

    do {
      unlinkedPostcodeValue = `8${String(Math.floor(Math.random() * 1e4)).padStart(4, "0")}`;
    } while (
      await fastify.db.postcodeRepository.findOneBy({
        value: unlinkedPostcodeValue,
      })
    );

    agentDistrict = await getRepository(dataSource, District).save(
      new District({ title: `Own Address Agent District ${suffix}` }),
    );
    const agentPostcode = await firstSeeded(fastify.db.postcodeRepository);
    const agentAddress = await getRepository(dataSource, Address).save(
      new Address({ postcodeId: agentPostcode.id }),
    );
    agentAddressId = agentAddress.id;
    agent = await fastify.db.agentRepository.save(
      new Agent({
        title: `Own Address Agent ${suffix}`,
        addressId: agentAddress.id,
        districtId: agentDistrict.id,
      }),
    );

    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Coordinator" }),
    );
    const email = `coordinator-own-address-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    coordinatorCookie = getCookie(res.cookies, accessCookieName);
  });

  afterAll(async () => {
    const opportunities = await getRepository(dataSource, Opportunity).find({
      where: { title: `Own Address ${suffix}` },
    });
    await fastify.db.opportunityRepository.delete({
      title: `Own Address ${suffix}`,
    });
    const ownAddressIds = opportunities
      .map(({ addressId }) => addressId)
      .filter((id): id is number => !!id);
    if (ownAddressIds.length) {
      await getRepository(dataSource, Address).delete(ownAddressIds);
    }
    const dealIds = opportunities
      .map(({ dealId }) => dealId)
      .filter((id): id is number => !!id);
    if (dealIds.length) {
      await fastify.db.dealRepository.delete(dealIds);
    }
    await fastify.db.postcodeRepository.delete({
      value: unlinkedPostcodeValue,
    });
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.db.agentRepository.delete({ id: agent.id });
    await getRepository(dataSource, Address).delete({ id: agentAddressId });
    await getRepository(dataSource, District).delete({ id: agentDistrict.id });
    await fastify.close();
  });

  it("saves the address and takes the district from its postcode, not the NGO's", async () => {
    const res = await create({
      address: {
        street: "  Musterstraße 1 ",
        postcode: berlinPostcode.value,
        city: "Berlin",
      },
    });

    expect(res.statusCode).toBe(201);
    const saved = await created(res);
    expect(saved.address).toMatchObject({
      street: "Musterstraße 1",
      city: "Berlin",
    });
    const postcode = await fastify.db.postcodeRepository.findOneByOrFail({
      id: saved.address!.postcodeId,
    });
    expect(postcode.value).toBe(berlinPostcode.value);
    expect(saved.districtId).toBe(berlinPostcode.districtId);
  });

  it("creates an unknown German postcode and leaves the district unset, not the NGO's", async () => {
    const res = await create({
      address: {
        street: "Marienplatz 1",
        postcode: unlinkedPostcodeValue,
        city: "München",
      },
    });

    expect(res.statusCode).toBe(201);
    const saved = await created(res);
    expect(saved.addressId).not.toBeNull();
    expect(saved.districtId).toBeNull();
    expect(
      await fastify.db.postcodeRepository.findOneBy({
        value: unlinkedPostcodeValue,
      }),
    ).not.toBeNull();
  });

  it("keeps the NGO's location when no address is sent", async () => {
    const res = await create({});

    expect(res.statusCode).toBe(201);
    const saved = await created(res);
    expect(saved.addressId).toBeNull();
    expect(saved.districtId).toBe(agentDistrict.id);
  });

  it.each([
    [
      "a non-German postcode",
      { street: "Rue 1", postcode: "75001x", city: "Paris" },
    ],
    [
      "postcode 00000",
      { street: "Weg 1", postcode: "00000", city: "Nirgendwo" },
    ],
    ["a blank street", { street: "  ", postcode: "10115", city: "Berlin" }],
    ["a missing city", { street: "Weg 1", postcode: "10115" }],
  ])("rejects %s with 400 and creates nothing", async (_, address) => {
    const before = await countOwnAddressOpportunities();

    const res = await create({ address });

    expect(res.statusCode).toBe(400);
    expect(await countOwnAddressOpportunities()).toBe(before);
  });

  it("rejects an address on an accompanying opportunity with 400", async () => {
    const before = await countOwnAddressOpportunities();

    const res = await create({
      opportunity_type: OpportunityLegacyType.ACCOMPANYING,
      accomp_postcode: berlinPostcode.value,
      address: {
        street: "Weg 1",
        postcode: berlinPostcode.value,
        city: "Berlin",
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json().message).toMatch(/accompanying/i);
    expect(await countOwnAddressOpportunities()).toBe(before);
  });
});
