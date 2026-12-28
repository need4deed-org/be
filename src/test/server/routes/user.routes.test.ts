import { FastifyInstance } from "fastify";
import {
  AgentMembershipStatus,
  AgentRoleType,
  CommunicationType,
  ContactMethodType,
  ContactType,
  EntityTableName,
  OpportunityVolunteerStatusType,
  UserRole,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { EntityManager, In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Comment from "../../../data/entity/comment.entity";
import Communication from "../../../data/entity/communication.entity";
import Deal from "../../../data/entity/deal.entity";
import ActivityLog from "../../../data/entity/m2m/activity-log.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import OpportunityVolunteer from "../../../data/entity/m2m/opportunity-volunteer";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import TrustedDomain from "../../../data/entity/trusted-domain.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import {
  resolveOpportunityMatchStatus,
  resolveVolunteerMatchStatus,
} from "../../../data/lib";
import { DealType } from "../../../data/types";
import { getPostcode, hashPassword } from "../../../data/utils";
import logger from "../../../logger";
import { createServer } from "../../../server";
import { erasedEmailFor } from "../../../server/utils/data/erase-person-pii";
import { isPersonReferenced } from "../../../server/utils/data/is-person-referenced";
import {
  createOpportunity,
  createVolunteer,
  deleteFixtures,
} from "../../data/match-fixtures";
import { randomNumericSuffix, uniqueRemoteAddress } from "../../random";

async function personIdOf(fastify: FastifyInstance, userId: number) {
  const user = await fastify.db.userRepository.findOneByOrFail({ id: userId });
  return user.personId;
}

// Regression coverage for two things landed together:
// 1. POST /user's AGENT email-domain gate rejects with InvalidOrganizationEmailError
//    (400), not the old bare NotFoundError (404, "Resource not found").
// 2. The `error` field (the thrown class's name) actually survives response
//    serialization — responseErrors previously only declared `message`, so
//    Fastify's schema-driven serializer silently stripped `error` from every
//    error response using it, regardless of what the error handler sent.
describe("POST /user — AGENT email-domain gate", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const trustedDomain = `trusted-${suffix}.example`;
  // be#1001: a free-email domain the existing-agent shortcut must not
  // auto-approve. Distinct from the seeded gmail.com volunteer addresses, to
  // isolate this test from unrelated dev-data collisions.
  const freeEmailDomain = "gmx.net";
  const createdUserIds: number[] = [];
  let freeDomainAgent: Agent;
  let freeDomainPerson: Person;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    await fastify.db.trustedDomainRepository.save(
      new TrustedDomain({ domain: trustedDomain }),
    );

    // An existing agent member on the free-email domain — this is exactly
    // the shortcut be#1001 says must not apply to free domains.
    freeDomainPerson = await fastify.db.personRepository.save(
      new Person({
        firstName: "Existing",
        lastName: `Agent-${suffix}`,
        email: `existing-agent-${suffix}@${freeEmailDomain}`,
      }),
    );
    freeDomainAgent = await fastify.db.agentRepository.save(
      new Agent({ title: `Free Domain RAC ${suffix}` }),
    );
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: freeDomainAgent.id,
        personId: freeDomainPerson.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );
  });

  afterAll(async () => {
    for (const id of createdUserIds) {
      await fastify.db.userRepository.delete({ id });
    }
    await fastify.db.trustedDomainRepository.delete({ domain: trustedDomain });
    await fastify.db.trustedDomainRepository.delete({
      domain: freeEmailDomain,
    });
    await fastify.db.agentPersonRepository.delete({
      personId: freeDomainPerson.id,
    });
    await fastify.db.agentRepository.delete({ id: freeDomainAgent.id });
    await fastify.db.personRepository.delete({ id: freeDomainPerson.id });
    await fastify.close();
  });

  it("rejects an unrecognized/untrusted organization email domain with a distinguishable 400", async () => {
    const res = await fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email: `agent-${suffix}@totally-unknown-domain-${suffix}.example`,
        password: "test_password",
        role: UserRole.AGENT,
        person: { firstName: "Test", lastName: "Agent" },
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: "InvalidOrganizationEmailError",
    });
    expect(typeof res.json().message).toBe("string");
  });

  it("allows AGENT registration when the email domain is on the trusted allowlist", async () => {
    const res = await fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email: `agent-${suffix}@${trustedDomain}`,
        password: "test_password",
        role: UserRole.AGENT,
        person: { firstName: "Test", lastName: "Agent" },
      },
    });

    expect(res.statusCode).toBe(201);
    createdUserIds.push(res.json().id);
  });

  it("be#1001: rejects a free-email-domain signup even though an existing agent already uses that domain", async () => {
    const res = await fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email: `agent-${suffix}@${freeEmailDomain}`,
        password: "test_password",
        role: UserRole.AGENT,
        person: { firstName: "Test", lastName: "Agent" },
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({
      error: "InvalidOrganizationEmailError",
    });
  });

  it("be#1001: allows a free-email-domain signup once that domain is explicitly trusted", async () => {
    await fastify.db.trustedDomainRepository.save(
      new TrustedDomain({ domain: freeEmailDomain }),
    );

    const res = await fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email: `agent-trusted-${suffix}@${freeEmailDomain}`,
        password: "test_password",
        role: UserRole.AGENT,
        person: { firstName: "Test", lastName: "Agent" },
      },
    });

    expect(res.statusCode).toBe(201);
    createdUserIds.push(res.json().id);
  });
});

// be#923: POST /user previously always created a brand-new, disconnected
// Person when the body omitted person.id — even when a Person with that
// exact email already existed (e.g. from a legacy Volunteer row) — splitting
// one human across two unrelated records instead of linking them.
describe("POST /user — links existing Person by email instead of duplicating (be#923)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const createdPersonIds: number[] = [];
  const createdUserIds: number[] = [];

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    for (const id of createdUserIds) {
      await fastify.db.userRepository.delete({ id });
    }
    for (const id of createdPersonIds) {
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.close();
  });

  it("links an existing Person by email (case-insensitive) at verification, not at registration", async () => {
    const email = `existing-person-${suffix}@example.com`;
    const existingPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Existing", lastName: "Volunteer" }),
    );
    existingPerson.email = email;
    await fastify.db.personRepository.save(existingPerson);
    createdPersonIds.push(existingPerson.id);

    const res = await fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email: email.toUpperCase(),
        password: "test_password",
        role: UserRole.VOLUNTEER,
        person: { firstName: "Existing", lastName: "Volunteer" },
      },
    });

    expect(res.statusCode).toBe(201);
    createdUserIds.push(res.json().id);
    expect(res.json()).toEqual({ id: res.json().id, isActive: false });
    expect(await personIdOf(fastify, res.json().id)).not.toBe(
      existingPerson.id,
    );

    const verified = await fastify.inject({
      method: "POST",
      url: "/user/verify-email",
      payload: {
        token: fastify.jwt.sign({
          id: res.json().id,
          email: email.toUpperCase(),
          type: "verify",
        }),
      },
    });
    expect(verified.statusCode).toBe(200);
    expect(await personIdOf(fastify, res.json().id)).toBe(existingPerson.id);

    const personCount = await fastify.db.personRepository.count({
      where: { email },
    });
    expect(personCount).toBe(1);
  });

  it("does not treat '_' in the email as a wildcard", async () => {
    const lookalikePerson = await fastify.db.personRepository.save(
      new Person({
        firstName: "Look",
        lastName: "Alike",
        email: `wildXcard-${suffix}@example.com`,
      }),
    );
    createdPersonIds.push(lookalikePerson.id);

    const res = await fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email: `wild_card-${suffix}@example.com`,
        password: "test_password",
        role: UserRole.VOLUNTEER,
        person: { firstName: "Wild", lastName: "Card" },
      },
    });

    expect(res.statusCode).toBe(201);
    createdUserIds.push(res.json().id);
    createdPersonIds.push(await personIdOf(fastify, res.json().id));
    expect(await personIdOf(fastify, res.json().id)).not.toBe(
      lookalikePerson.id,
    );
  });

  it("rejects (400, PersonAlreadyRegisteredError) when the matched Person already has a User of any role", async () => {
    const email = `already-registered-${suffix}@example.com`;
    const existingPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Already", lastName: "Registered", email }),
    );
    createdPersonIds.push(existingPerson.id);

    const existingUser = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        isActive: true,
        language: "en",
        timezone: "CET",
        personId: existingPerson.id,
      }),
    );
    createdUserIds.push(existingUser.id);

    const res = await fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email,
        password: "another_password",
        role: UserRole.VOLUNTEER,
        person: { firstName: "Already", lastName: "Registered" },
      },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "PersonAlreadyRegisteredError" });
  });

  it("still creates a new Person for a genuinely new email (agent flow unaffected)", async () => {
    const email = `brand-new-${suffix}@example.com`;
    const info = vi.spyOn(logger, "info");

    const res = await fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email,
        password: "test_password",
        role: UserRole.VOLUNTEER,
        person: { firstName: "Brand", lastName: "New" },
      },
    });
    const logged = info.mock.calls.flat();
    info.mockRestore();

    expect(res.statusCode).toBe(201);
    createdUserIds.push(res.json().id);
    createdPersonIds.push(await personIdOf(fastify, res.json().id));
    expect(logged).toContain(
      `Password set for user ${res.json().id} via register`,
    );
  });

  it("be#983: rejects linking to an existing Person by id and leaves that Person untouched", async () => {
    // An email-less Person (e.g. GDPR-erased) — the old by-id path would have
    // attached the new login to it and backfilled the attacker's email.
    const targetPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Erased", lastName: "Person" }),
    );
    createdPersonIds.push(targetPerson.id);
    const email = `person-id-claim-${suffix}@example.com`;

    const res = await fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email,
        password: "test_password",
        role: UserRole.VOLUNTEER,
        person: { id: targetPerson.id },
      },
    });

    expect(res.statusCode).toBe(400);
    expect(await fastify.db.userRepository.countBy({ email })).toBe(0);
    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: targetPerson.id,
    });
    expect(reloaded.email).toBeFalsy();
  });
});

describe("POST /user — reclaims a pending (never-verified) User (be#1012)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const emails: string[] = [];

  function register(email: string, password: string, firstName = "Pending") {
    return fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email,
        password,
        role: UserRole.VOLUNTEER,
        person: { firstName, lastName: "Signup" },
      },
    });
  }

  function verify(token: string) {
    return fastify.inject({
      method: "POST",
      url: "/user/verify-email",
      payload: { token },
    });
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    for (const email of emails) {
      const users = await fastify.db.userRepository.findBy({ email });
      await fastify.db.userRepository.delete({ email });
      for (const { personId } of users) {
        if (
          personId &&
          !(await isPersonReferenced(
            fastify.db.userRepository.manager,
            personId,
          ))
        ) {
          await fastify.db.personRepository.delete({ id: personId });
        }
      }
      await fastify.db.personRepository.delete({ email });
    }
    await fastify.close();
  });

  it("replaces a pending User with a new one for the same email", async () => {
    const email = `reclaim-pending-${suffix}@example.com`;
    emails.push(email);
    const first = await register(email, "squatter_password", "Squatter");
    expect(first.statusCode).toBe(201);
    const firstPersonId = await personIdOf(fastify, first.json().id);

    const second = await register(email, "owner_password", "Owner");

    expect(second.statusCode).toBe(201);
    expect(second.json().id).not.toBe(first.json().id);
    const users = await fastify.db.userRepository.findBy({ email });
    expect(users.map((u) => u.id)).toEqual([second.json().id]);
    expect(await users[0].checkPassword("owner_password")).toBe(true);
    expect(
      await fastify.db.personRepository.countBy({ id: firstPersonId }),
    ).toBe(0);
    const person = await fastify.db.personRepository.findOneByOrFail({
      id: users[0].personId,
    });
    expect(person.firstName).toBe("Owner");
  });

  it("reclaims when the new signup uses a different case", async () => {
    const email = `reclaim-case-${suffix}@example.com`;
    emails.push(email);
    const first = await register(email.toUpperCase(), "squatter_password");
    expect(first.statusCode).toBe(201);

    const second = await register(email, "owner_password");

    expect(second.statusCode).toBe(201);
    const users = await fastify.db.userRepository.findBy({ email });
    expect(users.map((u) => u.id)).toEqual([second.json().id]);
  });

  it("keeps a Person referenced elsewhere (e.g. a legacy Volunteer)", async () => {
    const email = `reclaim-legacy-${suffix}@example.com`;
    emails.push(email);
    const legacyPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Legacy", lastName: "Volunteer", email }),
    );
    const postcode = await getPostcode("10115");
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ personId: legacyPerson.id, dealId: deal.id }),
    );
    try {
      const first = await register(email, "squatter_password");
      expect(await personIdOf(fastify, first.json().id)).not.toBe(
        legacyPerson.id,
      );

      const second = await register(email, "owner_password");

      expect(second.statusCode).toBe(201);
      expect(await personIdOf(fastify, second.json().id)).not.toBe(
        legacyPerson.id,
      );
      const reloaded = await fastify.db.personRepository.findOneByOrFail({
        id: legacyPerson.id,
      });
      expect(reloaded.firstName).toBe("Legacy");
    } finally {
      await fastify.db.userRepository.delete({ email });
      await fastify.db.volunteerRepository.delete({ id: volunteer.id });
      await fastify.db.dealRepository.delete({ id: deal.id });
    }
  });

  it("keeps an older Person the pending User reused", async () => {
    const email = `reclaim-curated-${suffix}@example.com`;
    emails.push(email);
    const curated = await fastify.db.personRepository.save(
      new Person({ firstName: "Curated", lastName: "Person", email }),
    );
    const first = await register(email, "squatter_password");
    expect(await personIdOf(fastify, first.json().id)).not.toBe(curated.id);

    const second = await register(email, "owner_password");

    expect(second.statusCode).toBe(201);
    expect(await personIdOf(fastify, second.json().id)).not.toBe(curated.id);
    const reloaded = await fastify.db.personRepository.findOneByOrFail({
      id: curated.id,
    });
    expect(reloaded.firstName).toBe("Curated");
  });

  it("rejects an active User's email with PersonAlreadyRegisteredError", async () => {
    const email = `reclaim-active-${suffix}@example.com`;
    emails.push(email);
    const first = await register(email, "test_password");
    expect(first.statusCode).toBe(201);
    await fastify.db.userRepository.update(
      { id: first.json().id },
      { isActive: true },
    );

    const second = await register(email, "another_password");

    expect(second.statusCode).toBe(400);
    expect(second.json()).toMatchObject({
      error: "PersonAlreadyRegisteredError",
    });
    const users = await fastify.db.userRepository.findBy({ email });
    expect(users.map((u) => u.id)).toEqual([first.json().id]);
  });

  it("does not reclaim a deactivated User", async () => {
    const email = `reclaim-deactivated-${suffix}@example.com`;
    emails.push(email);
    const first = await register(email, "test_password");
    expect(first.statusCode).toBe(201);
    await fastify.db.userRepository.update(
      { id: first.json().id },
      { deactivatedAt: new Date() },
    );

    const second = await register(email, "another_password");

    expect(second.statusCode).toBe(400);
    expect(second.json()).toMatchObject({
      error: "PersonAlreadyRegisteredError",
    });
    const users = await fastify.db.userRepository.findBy({ email });
    expect(users.map((u) => u.id)).toEqual([first.json().id]);
  });

  it("does not let the replaced User's verification link activate the replacement", async () => {
    const email = `reclaim-takeover-${suffix}@example.com`;
    emails.push(email);
    const owner = await register(email, "owner_password");
    expect(owner.statusCode).toBe(201);
    const ownerLink = fastify.jwt.sign({
      id: owner.json().id,
      email,
      type: "verify",
    });
    const replacement = await register(email, "other_password");
    expect(replacement.statusCode).toBe(201);

    const res = await verify(ownerLink);

    expect(res.statusCode).toBe(400);
    const reloaded = await fastify.db.userRepository.findOneByOrFail({
      id: replacement.json().id,
    });
    expect(reloaded.isActive).toBe(false);

    const replacementLink = fastify.jwt.sign({
      id: replacement.json().id,
      email,
      type: "verify",
    });
    expect((await verify(replacementLink)).statusCode).toBe(200);
  });
});

// be#943: POST /user/verify-email now also reports whether a VOLUNTEER's
// linked Person already has a Volunteer profile, so fe#956 can skip the
// completion form and send an already-existing volunteer straight to login.
describe("POST /user/verify-email — hasVolunteerProfile (be#943)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const createdPersonIds: number[] = [];
  const createdUserIds: number[] = [];
  const createdDealIds: number[] = [];
  const createdVolunteerIds: number[] = [];

  async function makeInactiveUser(
    email: string,
    role: UserRole,
    personId?: number,
  ): Promise<User> {
    const user = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword("test_password"),
        role,
        isActive: false,
        language: "en",
        timezone: "CET",
        personId,
      }),
    );
    createdUserIds.push(user.id);
    return user;
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    for (const id of createdVolunteerIds) {
      await fastify.db.volunteerRepository.delete({ id });
    }
    for (const id of createdDealIds) {
      await fastify.db.dealRepository.delete({ id });
    }
    for (const id of createdUserIds) {
      await fastify.db.userRepository.delete({ id });
    }
    for (const id of createdPersonIds) {
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.close();
  });

  it("reports hasVolunteerProfile: false for a VOLUNTEER with no Volunteer row yet", async () => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "New", lastName: "Volunteer" }),
    );
    createdPersonIds.push(person.id);
    const user = await makeInactiveUser(
      `new-volunteer-${suffix}@example.com`,
      UserRole.VOLUNTEER,
      person.id,
    );
    const token = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      type: "verify",
    });

    const res = await fastify.inject({
      method: "POST",
      url: "/user/verify-email",
      payload: { token },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      verified: true,
      hasVolunteerProfile: false,
    });
  });

  it("reports hasVolunteerProfile: true for a VOLUNTEER whose Person already has one", async () => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Existing", lastName: "Volunteer" }),
    );
    createdPersonIds.push(person.id);
    const postcode = await getPostcode("10115");
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    createdDealIds.push(deal.id);
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ personId: person.id, dealId: deal.id }),
    );
    createdVolunteerIds.push(volunteer.id);
    const user = await makeInactiveUser(
      `existing-volunteer-${suffix}@example.com`,
      UserRole.VOLUNTEER,
      person.id,
    );
    const token = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      type: "verify",
    });

    const res = await fastify.inject({
      method: "POST",
      url: "/user/verify-email",
      payload: { token },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({
      verified: true,
      hasVolunteerProfile: true,
    });
  });

  it("omits hasVolunteerProfile for non-VOLUNTEER roles", async () => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Some", lastName: "Agent" }),
    );
    createdPersonIds.push(person.id);
    const user = await makeInactiveUser(
      `agent-${suffix}@example.com`,
      UserRole.AGENT,
      person.id,
    );
    const token = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      type: "verify",
    });

    const res = await fastify.inject({
      method: "POST",
      url: "/user/verify-email",
      payload: { token },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).not.toHaveProperty("hasVolunteerProfile");
  });

  it("throws AlreadyUsedTokenError for an already used token", async () => {
    const user = await makeInactiveUser(
      "user-already-used-token@example.com",
      UserRole.VOLUNTEER,
      undefined,
    );
    const token = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      type: "verify",
    });

    // make user active, so the token is now "used"
    user.isActive = true;
    await fastify.db.userRepository.save(user);

    const res = await fastify.inject({
      method: "POST",
      url: "/user/verify-email",
      payload: { token },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({
      error: "AlreadyUsedTokenError",
      message: "Already used token.",
    });
  });

  // be#1007 review: isActive: false also means "deactivated", so a
  // still-valid verification link must not reactivate a deleted account.
  it("refuses to reactivate a deactivated account via its verification token", async () => {
    const user = await makeInactiveUser(
      `deactivated-${suffix}@example.com`,
      UserRole.VOLUNTEER,
    );
    const token = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      type: "verify",
    });
    await fastify.db.userRepository.update(
      { id: user.id },
      { deactivatedAt: new Date() },
    );

    const res = await fastify.inject({
      method: "POST",
      url: "/user/verify-email",
      payload: { token },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "AccountDeactivatedError" });
    const reloaded = await fastify.db.userRepository.findOneOrFail({
      where: { id: user.id },
    });
    expect(reloaded.isActive).toBe(false);
  });

  it("rejects a non-verify token type", async () => {
    const user = await makeInactiveUser(
      `wrong-token-type-${suffix}@example.com`,
      UserRole.VOLUNTEER,
    );
    const token = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      type: "reset",
    });

    const res = await fastify.inject({
      method: "POST",
      url: "/user/verify-email",
      payload: { token },
    });

    expect(res.statusCode).toBe(400);
    const reloaded = await fastify.db.userRepository.findOneOrFail({
      where: { id: user.id },
    });
    expect(reloaded.isActive).toBe(false);
  });

  it("rejects a token issued to a since-replaced User with the same email", async () => {
    const email = `reclaimed-${suffix}@example.com`;
    const stale = await makeInactiveUser(email, UserRole.VOLUNTEER);
    const token = fastify.jwt.sign({
      id: stale.id,
      email: stale.email,
      type: "verify",
    });
    await fastify.db.userRepository.delete({ id: stale.id });
    const replacement = await makeInactiveUser(email, UserRole.VOLUNTEER);

    const res = await fastify.inject({
      method: "POST",
      url: "/user/verify-email",
      payload: { token },
    });

    expect(res.statusCode).toBe(400);
    const reloaded = await fastify.db.userRepository.findOneOrFail({
      where: { id: replacement.id },
    });
    expect(reloaded.isActive).toBe(false);
  });
});

// be#809: a person can hold more than one active AgentPerson membership (the
// unique index is on the (agentId, personId, role) triple, not personId
// alone) — /me previously only ever surfaced one via agentId.
describe("GET /user/me — agentMemberships (be#809)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  let person: Person;
  let agentOne: Agent;
  let agentTwo: Agent;
  let user: User;
  let accessToken: string;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    person = await fastify.db.personRepository.save(
      new Person({ firstName: "Multi", lastName: `Agent-${suffix}` }),
    );
    agentOne = await fastify.db.agentRepository.save(
      new Agent({ title: `RAC One ${suffix}` }),
    );
    agentTwo = await fastify.db.agentRepository.save(
      new Agent({ title: `RAC Two ${suffix}` }),
    );
    // agentTwo's SOCIAL_WORKER row is inserted first (lower id) and
    // agentOne's VOLUNTEER_COORDINATOR row second (higher id), so a
    // regression that picks by insertion/id order instead of role would
    // resolve agentId to agentTwo and fail the assertion below.
    await fastify.db.agentPersonRepository.save([
      new AgentPerson({
        agentId: agentTwo.id,
        personId: person.id,
        role: AgentRoleType.SOCIAL_WORKER,
        status: AgentMembershipStatus.ACTIVE,
      }),
      new AgentPerson({
        agentId: agentOne.id,
        personId: person.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
    ]);
    user = await fastify.db.userRepository.save(
      new User({
        email: `multi-agent-${suffix}@test.need4deed.org`,
        password: await hashPassword("test_password"),
        role: UserRole.AGENT,
        isActive: true,
        personId: person.id,
      }),
    );
    accessToken = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      role: user.role,
      type: "access",
    });
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ id: user.id });
    await fastify.db.agentPersonRepository.delete({ personId: person.id });
    await fastify.db.agentRepository.delete({ id: agentOne.id });
    await fastify.db.agentRepository.delete({ id: agentTwo.id });
    await fastify.db.personRepository.delete({ id: person.id });
    await fastify.close();
  });

  it("returns every active agent membership, not just one", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: "/user/me",
      cookies: { access: accessToken },
    });

    expect(res.statusCode).toBe(200);
    const { data } = res.json();

    // The single "primary" field prefers the VOLUNTEER_COORDINATOR
    // membership regardless of insertion/id order (see setup above).
    expect(data.agentId).toBe(agentOne.id);

    expect(data.agentMemberships).toEqual(
      expect.arrayContaining([
        { agentId: agentOne.id, agentTitle: agentOne.title },
        { agentId: agentTwo.id, agentTitle: agentTwo.title },
      ]),
    );
    expect(data.agentMemberships).toHaveLength(2);
  });
});

// be#809: a person can hold multiple roles at the *same* agent (that's what
// AgentPerson's (agentId, personId, role) unique index allows) — those must
// collapse to one agentMemberships entry, since ApiAgentMembershipSummary
// has no role field to distinguish them by.
describe("GET /user/me — agentMemberships dedupes same-agent roles (be#809)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  let person: Person;
  let agent: Agent;
  let user: User;
  let accessToken: string;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    person = await fastify.db.personRepository.save(
      new Person({ firstName: "DualRole", lastName: `Agent-${suffix}` }),
    );
    agent = await fastify.db.agentRepository.save(
      new Agent({ title: `RAC Dual ${suffix}` }),
    );
    await fastify.db.agentPersonRepository.save([
      new AgentPerson({
        agentId: agent.id,
        personId: person.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
      new AgentPerson({
        agentId: agent.id,
        personId: person.id,
        role: AgentRoleType.SOCIAL_WORKER,
        status: AgentMembershipStatus.ACTIVE,
      }),
    ]);
    user = await fastify.db.userRepository.save(
      new User({
        email: `dual-role-${suffix}@test.need4deed.org`,
        password: await hashPassword("test_password"),
        role: UserRole.AGENT,
        isActive: true,
        personId: person.id,
      }),
    );
    accessToken = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      role: user.role,
      type: "access",
    });
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ id: user.id });
    await fastify.db.agentPersonRepository.delete({ personId: person.id });
    await fastify.db.agentRepository.delete({ id: agent.id });
    await fastify.db.personRepository.delete({ id: person.id });
    await fastify.close();
  });

  it("returns one entry, not one per role", async () => {
    const res = await fastify.inject({
      method: "GET",
      url: "/user/me",
      cookies: { access: accessToken },
    });

    expect(res.statusCode).toBe(200);
    const { data } = res.json();

    expect(data.agentMemberships).toEqual([
      { agentId: agent.id, agentTitle: agent.title },
    ]);
  });
});

// be#948: /me previously resolved agentId for role: AGENT but had no
// equivalent for role: VOLUNTEER, leaving the frontend with no way to learn
// "which Volunteer row is mine".
describe("GET /user/me — volunteerId (be#948)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify.close();
  });

  async function makeVolunteerUser(email: string, personId: number) {
    const user = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        isActive: true,
        personId,
      }),
    );
    return {
      user,
      accessToken: fastify.jwt.sign({
        id: user.id,
        email: user.email,
        role: user.role,
        type: "access",
      }),
    };
  }

  it("resolves volunteerId for a VOLUNTEER with an existing Volunteer profile", async () => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Existing", lastName: `Volunteer-${suffix}` }),
    );
    const postcode = await getPostcode("10115");
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ personId: person.id, dealId: deal.id }),
    );
    const { user, accessToken } = await makeVolunteerUser(
      `existing-volunteer-me-${suffix}@example.com`,
      person.id,
    );

    try {
      const res = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { access: accessToken },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().data.volunteerId).toBe(volunteer.id);
    } finally {
      await fastify.db.userRepository.delete({ id: user.id });
      await fastify.db.volunteerRepository.delete({ id: volunteer.id });
      await fastify.db.dealRepository.delete({ id: deal.id });
      await fastify.db.personRepository.delete({ id: person.id });
    }
  });

  it("omits volunteerId for a VOLUNTEER who hasn't completed profile registration yet", async () => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "New", lastName: `Volunteer-${suffix}` }),
    );
    const { user, accessToken } = await makeVolunteerUser(
      `new-volunteer-me-${suffix}@example.com`,
      person.id,
    );

    try {
      const res = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { access: accessToken },
      });

      expect(res.statusCode).toBe(200);
      expect(res.json().data).not.toHaveProperty("volunteerId");
    } finally {
      await fastify.db.userRepository.delete({ id: user.id });
      await fastify.db.personRepository.delete({ id: person.id });
    }
  });
});

// be#1008: admin-generated invite-link flow for coordinator account
// creation, so the admin never sets/sees the coordinator's password
// themselves (be#1002 epic).
describe("POST /user/admin/coordinator-invite", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const createdUserIds: number[] = [];
  const createdPersonIds: number[] = [];
  let adminAccessToken: string;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const adminPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Admin", lastName: `User-${suffix}` }),
    );
    createdPersonIds.push(adminPerson.id);
    const admin = await fastify.db.userRepository.save(
      new User({
        email: `admin-${suffix}@test.need4deed.org`,
        password: await hashPassword("test_password"),
        role: UserRole.ADMIN,
        isActive: true,
        personId: adminPerson.id,
      }),
    );
    createdUserIds.push(admin.id);
    adminAccessToken = fastify.jwt.sign({
      id: admin.id,
      email: admin.email,
      role: admin.role,
      type: "access",
    });
  });

  afterAll(async () => {
    for (const id of createdUserIds) {
      await fastify.db.userRepository.delete({ id });
    }
    for (const id of createdPersonIds) {
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.close();
  });

  it("401s an unauthenticated request", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/user/admin/coordinator-invite",
      payload: {
        email: `invitee-${suffix}@example.com`,
        person: { firstName: "New", lastName: "Coordinator" },
      },
    });
    expect(res.statusCode).toBe(401);
  });

  it("403s a non-admin session", async () => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Regular", lastName: `Volunteer-${suffix}` }),
    );
    createdPersonIds.push(person.id);
    const volunteer = await fastify.db.userRepository.save(
      new User({
        email: `volunteer-${suffix}@example.com`,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        isActive: true,
        personId: person.id,
      }),
    );
    createdUserIds.push(volunteer.id);
    const accessToken = fastify.jwt.sign({
      id: volunteer.id,
      email: volunteer.email,
      role: volunteer.role,
      type: "access",
    });

    const res = await fastify.inject({
      method: "POST",
      url: "/user/admin/coordinator-invite",
      cookies: { access: accessToken },
      payload: {
        email: `invitee-${suffix}@example.com`,
        person: { firstName: "New", lastName: "Coordinator" },
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it("returns a signed invite link for an admin caller", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/user/admin/coordinator-invite",
      cookies: { access: adminAccessToken },
      payload: {
        email: `invitee-${suffix}@example.com`,
        person: { firstName: "New", lastName: "Coordinator" },
      },
    });

    expect(res.statusCode).toBe(201);
    const { token, link, expiresAt } = res.json();
    expect(typeof token).toBe("string");
    expect(link).toContain(token);
    expect(new Date(expiresAt).getTime()).toBeGreaterThan(Date.now());

    const payload = fastify.jwt.decode(token) as {
      email: string;
      type: string;
      person: { firstName: string; lastName: string };
    };
    expect(payload.type).toBe("coordinator-invite");
    expect(payload.email).toBe(`invitee-${suffix}@example.com`);
    expect(payload.person).toMatchObject({
      firstName: "New",
      lastName: "Coordinator",
    });
  });

  it("409s when a User with that email already exists", async () => {
    const email = `existing-${suffix}@example.com`;
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Existing", lastName: "User" }),
    );
    createdPersonIds.push(person.id);
    const existingUser = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        isActive: true,
        personId: person.id,
      }),
    );
    createdUserIds.push(existingUser.id);

    const res = await fastify.inject({
      method: "POST",
      url: "/user/admin/coordinator-invite",
      cookies: { access: adminAccessToken },
      payload: {
        email,
        person: { firstName: "New", lastName: "Coordinator" },
      },
    });
    expect(res.statusCode).toBe(409);
  });

  it("issues an invite for an email held only by a pending User, leaving it in place", async () => {
    const email = `pending-invitee-${suffix}@example.com`;
    const pendingUser = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        isActive: false,
      }),
    );
    createdUserIds.push(pendingUser.id);

    const res = await fastify.inject({
      method: "POST",
      url: "/user/admin/coordinator-invite",
      cookies: { access: adminAccessToken },
      payload: {
        email,
        person: { firstName: "New", lastName: "Coordinator" },
      },
    });

    expect(res.statusCode).toBe(201);
    const users = await fastify.db.userRepository.findBy({ email });
    expect(users.map((u) => u.id)).toEqual([pendingUser.id]);
  });

  it("409s for an email held by a deactivated User", async () => {
    const email = `deactivated-invitee-${suffix}@example.com`;
    const deactivatedUser = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        isActive: false,
        deactivatedAt: new Date(),
      }),
    );
    createdUserIds.push(deactivatedUser.id);

    const res = await fastify.inject({
      method: "POST",
      url: "/user/admin/coordinator-invite",
      cookies: { access: adminAccessToken },
      payload: {
        email,
        person: { firstName: "New", lastName: "Coordinator" },
      },
    });

    expect(res.statusCode).toBe(409);
  });
});

// be#1008: the public side of the invite flow — the invitee sets their own
// password to activate a COORDINATOR account.
describe("POST /user/admin — reclaims a pending User (be#1012)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const emails: string[] = [];
  let adminAccessToken: string;

  function createAsAdmin(email: string) {
    return fastify.inject({
      method: "POST",
      url: "/user/admin",
      cookies: { access: adminAccessToken },
      payload: {
        email,
        password: "admin_chosen_password",
        role: UserRole.COORDINATOR,
        person: { firstName: "Admin", lastName: "Created" },
      },
    });
  }

  async function makeUser(email: string, fields: Partial<User>) {
    emails.push(email);
    return fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        ...fields,
      }),
    );
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    const admin = await makeUser(`admin-${suffix}@test.need4deed.org`, {
      role: UserRole.ADMIN,
      isActive: true,
    });
    adminAccessToken = fastify.jwt.sign({
      id: admin.id,
      email: admin.email,
      role: admin.role,
      type: "access",
    });
  });

  afterAll(async () => {
    for (const email of emails) {
      await fastify.db.userRepository.delete({ email });
      await fastify.db.personRepository.delete({ email });
    }
    await fastify.close();
  });

  it("replaces a pending User with the admin-created one", async () => {
    const email = `admin-reclaim-${suffix}@example.com`;
    const pendingUser = await makeUser(email, {
      isActive: false,
      person: new Person({ firstName: "Squat", lastName: "Ter", email }),
    });

    const info = vi.spyOn(logger, "info");
    const res = await createAsAdmin(email);
    const logged = info.mock.calls.flat();
    info.mockRestore();

    expect(res.statusCode).toBe(201);
    expect(logged).toContain(
      `Password set for user ${res.json().id} via admin-create`,
    );
    expect(res.json().id).not.toBe(pendingUser.id);
    const users = await fastify.db.userRepository.findBy({ email });
    expect(users.map((u) => u.id)).toEqual([res.json().id]);
    const persons = await fastify.db.personRepository.findBy({ email });
    expect(persons.map((p) => p.id)).toEqual([res.json().person.id]);
    expect(persons[0].firstName).toBe("Admin");
  });

  it("reuses an existing unregistered Person with the email", async () => {
    const email = `admin-reuse-person-${suffix}@example.com`;
    emails.push(email);
    const existingPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Existing", lastName: "Person", email }),
    );

    const res = await createAsAdmin(email);

    expect(res.statusCode).toBe(201);
    expect(res.json().person.id).toBe(existingPerson.id);
  });

  it("keeps the pending User's Person when the admin links to it by id", async () => {
    const email = `admin-link-pending-person-${suffix}@example.com`;
    const pendingPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Pending", lastName: "Person", email }),
    );
    await makeUser(email, { isActive: false, personId: pendingPerson.id });

    const res = await fastify.inject({
      method: "POST",
      url: "/user/admin",
      cookies: { access: adminAccessToken },
      payload: {
        email,
        password: "admin_chosen_password",
        role: UserRole.COORDINATOR,
        person: { id: pendingPerson.id },
      },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().person.id).toBe(pendingPerson.id);
  });

  it("keeps the pending User when the request fails", async () => {
    const email = `admin-reclaim-failed-${suffix}@example.com`;
    const pendingUser = await makeUser(email, {
      isActive: false,
      person: new Person({ firstName: "Still", lastName: "Pending", email }),
    });

    const res = await fastify.inject({
      method: "POST",
      url: "/user/admin",
      cookies: { access: adminAccessToken },
      payload: {
        email,
        password: "admin_chosen_password",
        role: UserRole.COORDINATOR,
        person: { id: 2147483647 },
      },
    });

    expect(res.statusCode).toBe(400);
    const users = await fastify.db.userRepository.findBy({ email });
    expect(users.map((u) => u.id)).toEqual([pendingUser.id]);
    expect(
      await fastify.db.personRepository.countBy({ id: pendingUser.personId }),
    ).toBe(1);
  });

  it.each([
    ["an active", { isActive: true }],
    ["a deactivated", { isActive: false, deactivatedAt: new Date() }],
  ])("409s and keeps %s User", async (label, fields) => {
    const email = `admin-keep-${label.split(" ")[1]}-${suffix}@example.com`;
    const existingUser = await makeUser(email, fields);

    const res = await createAsAdmin(email);

    expect(res.statusCode).toBe(409);
    const users = await fastify.db.userRepository.findBy({ email });
    expect(users.map((u) => u.id)).toEqual([existingUser.id]);
  });
});

describe("POST /user/register-with-invite", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const createdUserIds: number[] = [];
  const createdPersonIds: number[] = [];

  function makeInviteToken(
    email: string,
    person = { firstName: "New", lastName: "Coordinator" },
  ): string {
    return fastify.jwt.sign(
      { email, person, type: "coordinator-invite" },
      { expiresIn: "7d" },
    );
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    for (const id of createdUserIds) {
      await fastify.db.userRepository.delete({ id });
    }
    for (const id of createdPersonIds) {
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.close();
  });

  it("400s with no token", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/user/register-with-invite",
      payload: { password: "chosen_password" },
    });
    expect(res.statusCode).toBe(400);
  });

  it("401s an invalid token", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/user/register-with-invite?token=not-a-real-token",
      payload: { password: "chosen_password" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("401s a wrong-type token (e.g. an email-verification token)", async () => {
    const token = fastify.jwt.sign({
      id: 1,
      email: `wrong-type-${suffix}@example.com`,
      type: "verify",
    });

    const res = await fastify.inject({
      method: "POST",
      url: `/user/register-with-invite?token=${token}`,
      payload: { password: "chosen_password" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("creates an active COORDINATOR account from a valid invite token", async () => {
    const email = `invitee-${suffix}@example.com`;
    const token = makeInviteToken(email);

    const info = vi.spyOn(logger, "info");
    const res = await fastify.inject({
      method: "POST",
      url: `/user/register-with-invite?token=${token}`,
      payload: { password: "chosen_password" },
    });
    const logged = info.mock.calls.flat();
    info.mockRestore();

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(logged).toContain(
      `Password set for user ${body.id} via register-with-invite`,
    );
    createdUserIds.push(body.id);
    createdPersonIds.push(body.person.id);
    expect(body.email).toBe(email);
    expect(body.role).toBe(UserRole.COORDINATOR);
    expect(body.isActive).toBe(true);
    expect(body.person).toMatchObject({
      firstName: "New",
      lastName: "Coordinator",
    });
  });

  it("links to an existing Person by email instead of creating a duplicate (be#1008 review)", async () => {
    const email = `existing-person-invite-${suffix}@example.com`;
    const existingPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Legacy", lastName: "Volunteer" }),
    );
    existingPerson.email = email;
    await fastify.db.personRepository.save(existingPerson);
    createdPersonIds.push(existingPerson.id);

    const token = makeInviteToken(email);
    const res = await fastify.inject({
      method: "POST",
      url: `/user/register-with-invite?token=${token}`,
      payload: { password: "chosen_password" },
    });

    expect(res.statusCode).toBe(201);
    createdUserIds.push(res.json().id);
    expect(res.json().person.id).toBe(existingPerson.id);

    const personCount = await fastify.db.personRepository.count({
      where: { email },
    });
    expect(personCount).toBe(1);
  });

  it("409s (PersonAlreadyRegisteredError-style rejection) when the matched Person already has a User", async () => {
    const email = `already-registered-invite-${suffix}@example.com`;
    const existingPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Already", lastName: "Registered", email }),
    );
    createdPersonIds.push(existingPerson.id);
    const existingUser = await fastify.db.userRepository.save(
      new User({
        email: `distinct-login-${suffix}@example.com`,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        isActive: true,
        personId: existingPerson.id,
      }),
    );
    createdUserIds.push(existingUser.id);

    const token = makeInviteToken(email);
    const res = await fastify.inject({
      method: "POST",
      url: `/user/register-with-invite?token=${token}`,
      payload: { password: "chosen_password" },
    });

    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ error: "PersonAlreadyRegisteredError" });
  });

  it("rejects a replay of an already-consumed invite token (single-use)", async () => {
    const email = `replay-${suffix}@example.com`;
    const token = makeInviteToken(email);

    const first = await fastify.inject({
      method: "POST",
      url: `/user/register-with-invite?token=${token}`,
      payload: { password: "chosen_password" },
    });
    expect(first.statusCode).toBe(201);
    createdUserIds.push(first.json().id);
    createdPersonIds.push(first.json().person.id);

    const second = await fastify.inject({
      method: "POST",
      url: `/user/register-with-invite?token=${token}`,
      payload: { password: "another_password" },
    });
    // The Person-already-registered check runs before the User-email
    // guard (be#1011 review, matching POST /'s ordering), so a replay
    // surfaces as the same 400/PersonAlreadyRegisteredError as any other
    // "this identity is already registered" case, not a 409.
    expect(second.statusCode).toBe(400);
    expect(second.json()).toMatchObject({
      error: "PersonAlreadyRegisteredError",
    });
  });
  it("replaces a pending User squatting the invited email", async () => {
    const email = `squatted-invite-${suffix}@example.com`;
    const squat = await fastify.inject({
      method: "POST",
      remoteAddress: uniqueRemoteAddress(),
      url: "/user",
      payload: {
        email,
        password: "squatter_password",
        role: UserRole.VOLUNTEER,
        person: { firstName: "Squat", lastName: "Ter" },
      },
    });
    expect(squat.statusCode).toBe(201);
    createdUserIds.push(squat.json().id);
    createdPersonIds.push(await personIdOf(fastify, squat.json().id));

    const token = makeInviteToken(email);
    const res = await fastify.inject({
      method: "POST",
      url: `/user/register-with-invite?token=${token}`,
      payload: { password: "chosen_password" },
    });

    expect(res.statusCode).toBe(201);
    createdUserIds.push(res.json().id);
    createdPersonIds.push(res.json().person.id);
    expect(res.json()).toMatchObject({
      role: UserRole.COORDINATOR,
      isActive: true,
      person: { firstName: "New", lastName: "Coordinator" },
    });
    const users = await fastify.db.userRepository.findBy({ email });
    expect(users.map((u) => u.id)).toEqual([res.json().id]);
  });

  it("does not replace a deactivated User with the invited email", async () => {
    const email = `deactivated-invite-${suffix}@example.com`;
    const existingUser = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        isActive: false,
        deactivatedAt: new Date(),
      }),
    );
    createdUserIds.push(existingUser.id);

    const token = makeInviteToken(email);
    const res = await fastify.inject({
      method: "POST",
      url: `/user/register-with-invite?token=${token}`,
      payload: { password: "chosen_password" },
    });

    expect(res.statusCode).toBe(409);
    const users = await fastify.db.userRepository.findBy({ email });
    expect(users.map((u) => u.id)).toEqual([existingUser.id]);
  });
});

describe("DELETE /user/:id (be#583)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify.close();
  });

  async function makeUser(email: string) {
    const user = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        isActive: true,
      }),
    );
    return {
      user,
      accessToken: fastify.jwt.sign({
        id: user.id,
        email: user.email,
        role: user.role,
        type: "access",
      }),
    };
  }

  it("deletes the caller's own account", async () => {
    const { user, accessToken } = await makeUser(
      `self-delete-${suffix}@example.com`,
    );

    try {
      const res = await fastify.inject({
        method: "DELETE",
        url: `/user/${user.id}`,
        cookies: { access: accessToken },
      });

      expect(res.statusCode).toBe(200);

      const updated = await fastify.db.userRepository.findOneOrFail({
        where: { id: user.id },
      });
      expect(updated.isActive).toBe(false);
      expect(updated.deactivatedAt).toBeInstanceOf(Date);
      expect(updated.credentialsValidAfter).toEqual(updated.deactivatedAt);
      expect(updated.email).toBe(erasedEmailFor(user.id));
    } finally {
      await fastify.db.userRepository.delete({ id: user.id });
    }
  });

  it("erases an NGO user's personal data and NGO membership, keeping the NGO", async () => {
    const suffix = randomNumericSuffix();
    const person = await fastify.db.personRepository.save(
      new Person({
        firstName: "Self",
        lastName: `Delete-${suffix}`,
        email: `ngo-self-delete-${suffix}@example.com`,
        phone: "+4930123456",
      }),
    );
    const agent = await fastify.db.agentRepository.save(
      new Agent({ title: `Self-delete NGO ${suffix}` }),
    );
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: person.id,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );
    const user = await fastify.db.userRepository.save(
      new User({
        email: `ngo-self-delete-${suffix}@example.com`,
        password: await hashPassword("test_password"),
        role: UserRole.AGENT,
        isActive: true,
        personId: person.id,
      }),
    );
    const accessToken = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      role: user.role,
      type: "access",
    });

    try {
      const res = await fastify.inject({
        method: "DELETE",
        url: `/user/${user.id}`,
        cookies: { access: accessToken },
      });

      expect(res.statusCode, res.body).toBe(200);
      const erasedPerson = await fastify.db.personRepository.findOneByOrFail({
        id: person.id,
      });
      expect(erasedPerson).toMatchObject({
        firstName: "[deleted]",
        lastName: null,
        email: null,
        phone: null,
      });
      const account = await fastify.db.userRepository.findOneByOrFail({
        id: user.id,
      });
      expect(account.isActive).toBe(false);
      expect(account.email).toBe(erasedEmailFor(user.id));
      expect(
        await fastify.db.agentPersonRepository.countBy({ personId: person.id }),
      ).toBe(0);
      expect(await fastify.db.agentRepository.existsBy({ id: agent.id })).toBe(
        true,
      );

      const me = await fastify.inject({
        method: "GET",
        url: "/user/me",
        cookies: { access: accessToken },
      });
      expect(me.statusCode).toBe(401);
    } finally {
      await fastify.db.userRepository.delete({ id: user.id });
      await fastify.db.agentPersonRepository.delete({ agentId: agent.id });
      await fastify.db.agentRepository.delete({ id: agent.id });
      await fastify.db.personRepository.delete({ id: person.id });
    }
  });

  it("rejects deactivating another account (self-only)", async () => {
    const { user: caller, accessToken } = await makeUser(
      `caller-${suffix}@example.com`,
    );
    const { user: other } = await makeUser(`other-${suffix}@example.com`);

    try {
      const res = await fastify.inject({
        method: "DELETE",
        url: `/user/${other.id}`,
        cookies: { access: accessToken },
      });

      expect(res.statusCode).toBe(403);

      const untouched = await fastify.db.userRepository.findOneOrFail({
        where: { id: other.id },
      });
      expect(untouched.isActive).toBe(true);
    } finally {
      await fastify.db.userRepository.delete({ id: caller.id });
      await fastify.db.userRepository.delete({ id: other.id });
    }
  });

  it("rejects an ADMIN deleting a volunteer account", async () => {
    const admin = await fastify.db.userRepository.save(
      new User({
        email: `admin-${suffix}@example.com`,
        password: await hashPassword("test_password"),
        role: UserRole.ADMIN,
        isActive: true,
      }),
    );
    const adminToken = fastify.jwt.sign({
      id: admin.id,
      email: admin.email,
      role: admin.role,
      type: "access",
    });
    const { user: other } = await makeUser(
      `admin-target-${suffix}@example.com`,
    );

    try {
      const res = await fastify.inject({
        method: "DELETE",
        url: `/user/${other.id}`,
        cookies: { access: adminToken },
      });

      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe("not_manageable");

      const untouched = await fastify.db.userRepository.findOneOrFail({
        where: { id: other.id },
      });
      expect(untouched.isActive).toBe(true);
    } finally {
      await fastify.db.userRepository.delete({ id: admin.id });
      await fastify.db.userRepository.delete({ id: other.id });
    }
  });

  it("refuses a non-access token (e.g. a password-reset link's) as the session (be#908)", async () => {
    const { user } = await makeUser(`reset-token-delete-${suffix}@example.com`);
    const resetToken = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      type: "reset",
    });

    try {
      const res = await fastify.inject({
        method: "DELETE",
        url: `/user/${user.id}`,
        cookies: { access: resetToken },
      });

      expect(res.statusCode).toBe(401);
      const untouched = await fastify.db.userRepository.findOneOrFail({
        where: { id: user.id },
      });
      expect(untouched.isActive).toBe(true);
    } finally {
      await fastify.db.userRepository.delete({ id: user.id });
    }
  });

  async function makeAdmin(email: string) {
    const admin = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword("test_password"),
        role: UserRole.ADMIN,
        isActive: true,
      }),
    );
    return {
      admin,
      accessToken: fastify.jwt.sign({
        id: admin.id,
        email: admin.email,
        role: admin.role,
        type: "access",
      }),
    };
  }

  it("lets an ADMIN deactivate their own account while another admin remains active", async () => {
    const { admin, accessToken } = await makeAdmin(
      `admin-self-${suffix}@example.com`,
    );
    const { admin: other } = await makeAdmin(
      `admin-remaining-${suffix}@example.com`,
    );

    try {
      const res = await fastify.inject({
        method: "DELETE",
        url: `/user/${admin.id}`,
        cookies: { access: accessToken },
      });

      expect(res.statusCode).toBe(200);
    } finally {
      await fastify.db.userRepository.delete({ id: admin.id });
      await fastify.db.userRepository.delete({ id: other.id });
    }
  });

  // The test DB is shared across parallel files (and seeded with admins),
  // so "no other active admin" is simulated rather than arranged.
  it("refuses to deactivate the last active admin", async () => {
    const { admin, accessToken } = await makeAdmin(
      `admin-last-${suffix}@example.com`,
    );
    const realFind = EntityManager.prototype.find;
    const onlyAdminSpy = vi
      .spyOn(EntityManager.prototype, "find")
      .mockImplementation(function (this: EntityManager, ...args) {
        return args[0] === User
          ? Promise.resolve([admin])
          : realFind.apply(this, args);
      } as EntityManager["find"]);

    try {
      const res = await fastify.inject({
        method: "DELETE",
        url: `/user/${admin.id}`,
        cookies: { access: accessToken },
      });

      expect(res.statusCode).toBe(400);
      onlyAdminSpy.mockRestore();
      const untouched = await fastify.db.userRepository.findOneOrFail({
        where: { id: admin.id },
      });
      expect(untouched.isActive).toBe(true);
    } finally {
      onlyAdminSpy.mockRestore();
      await fastify.db.userRepository.delete({ id: admin.id });
    }
  });
});

describe("DELETE /user/:id deactivates the caller's volunteer profile (be#1044)", () => {
  let fastify: FastifyInstance;
  let manager: EntityManager;
  const volunteers: Volunteer[] = [];
  const opportunities: Opportunity[] = [];
  const userIds: number[] = [];

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    manager = fastify.db.userRepository.manager;
  });

  afterAll(async () => {
    try {
      if (userIds.length) {
        await fastify.db.userRepository.delete({ id: In(userIds) });
      }
      await deleteFixtures(manager, volunteers, opportunities);
    } finally {
      await fastify.close();
    }
  });

  async function volunteerAccount(role = UserRole.VOLUNTEER) {
    const volunteer = await createVolunteer(manager, {
      statusEngagement: VolunteerStateEngagementType.ACTIVE,
      dateReturn: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    });
    volunteers.push(volunteer);
    const user = await fastify.db.userRepository.save(
      new User({
        email: `self-delete-vol-${randomNumericSuffix()}@example.com`,
        password: await hashPassword("test_password"),
        role,
        isActive: true,
        personId: volunteer.personId,
      }),
    );
    userIds.push(user.id);
    const accessToken = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      role: user.role,
      type: "access",
    });
    return { volunteer, user, accessToken };
  }

  async function match(
    volunteer: Volunteer,
    status: OpportunityVolunteerStatusType,
  ) {
    const opportunity = await createOpportunity(
      manager,
      `Self-delete ${status} ${randomNumericSuffix()}`,
    );
    opportunities.push(opportunity);
    return fastify.db.opportunityVolunteerRepository.save(
      new OpportunityVolunteer({
        opportunityId: opportunity.id,
        volunteerId: volunteer.id,
        status,
      }),
    );
  }

  const selfDelete = (userId: number, accessToken: string) =>
    fastify.inject({
      method: "DELETE",
      url: `/user/${userId}`,
      cookies: { access: accessToken },
    });

  const matchStatus = async (id: number) =>
    (await fastify.db.opportunityVolunteerRepository.findOneBy({ id }))?.status;

  it("removes not-started matches, ends running ones and marks the volunteer inactive", async () => {
    const { volunteer, user, accessToken } = await volunteerAccount();
    const pending = await match(
      volunteer,
      OpportunityVolunteerStatusType.PENDING,
    );
    const matched = await match(
      volunteer,
      OpportunityVolunteerStatusType.MATCHED,
    );
    const active = await match(
      volunteer,
      OpportunityVolunteerStatusType.ACTIVE,
    );
    const past = await match(volunteer, OpportunityVolunteerStatusType.PAST);

    const statusMatchBefore = async (opportunityId: number) =>
      (
        await fastify.db.opportunityRepository.findOneByOrFail({
          id: opportunityId,
        })
      ).statusMatch;
    const opportunityBefore = new Map([
      [pending.opportunityId, await statusMatchBefore(pending.opportunityId)],
      [matched.opportunityId, await statusMatchBefore(matched.opportunityId)],
    ]);
    const volunteerBefore = (
      await fastify.db.volunteerRepository.findOneByOrFail({ id: volunteer.id })
    ).statusMatch;

    const res = await selfDelete(user.id, accessToken);
    expect(res.statusCode).toBe(200);

    expect(await matchStatus(pending.id)).toBeUndefined();
    expect(await matchStatus(matched.id)).toBeUndefined();
    expect(await matchStatus(active.id)).toBe(
      OpportunityVolunteerStatusType.PAST,
    );
    expect(await matchStatus(past.id)).toBe(
      OpportunityVolunteerStatusType.PAST,
    );

    const refreshed = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    expect(refreshed.statusEngagement).toBe(
      VolunteerStateEngagementType.INACTIVE,
    );
    expect(refreshed.dateReturn).toBeNull();
    const logs = await fastify.db.volunteerAuditLogRepository.findBy({
      volunteerId: volunteer.id,
      type: "availability_changed",
    });
    expect(logs).toHaveLength(1);
    expect(logs[0].actorUserId).toBe(user.id);
    expect(logs[0].detail).toBe(
      `Status changed from ${VolunteerStateEngagementType.ACTIVE} to ${VolunteerStateEngagementType.INACTIVE}.`,
    );

    for (const [opportunityId, before] of opportunityBefore) {
      const opportunity =
        await fastify.db.opportunityRepository.findOneByOrFail({
          id: opportunityId,
        });
      expect(opportunity.statusMatch).toBe(
        resolveOpportunityMatchStatus(before, []),
      );
    }
    expect(refreshed.statusMatch).toBe(
      resolveVolunteerMatchStatus(volunteerBefore, [
        OpportunityVolunteerStatusType.PAST,
        OpportunityVolunteerStatusType.PAST,
      ]),
    );
  });

  it("keeps a not-started match with logged hours, ending it as PAST", async () => {
    const { volunteer, user, accessToken } = await volunteerAccount();
    const matched = await match(
      volunteer,
      OpportunityVolunteerStatusType.MATCHED,
    );
    await manager.save(
      new ActivityLog({
        opportunityVolunteerId: matched.id,
        date: new Date(),
        hours: 2,
      }),
    );

    const res = await selfDelete(user.id, accessToken);
    expect(res.statusCode).toBe(200);

    expect(await matchStatus(matched.id)).toBe(
      OpportunityVolunteerStatusType.PAST,
    );
    expect(
      await manager.countBy(ActivityLog, {
        opportunityVolunteerId: matched.id,
      }),
    ).toBe(1);
  });

  it("clears dateReturn of an already inactive volunteer without a new audit row", async () => {
    const { volunteer, user, accessToken } = await volunteerAccount();
    await manager.update(
      Volunteer,
      { id: volunteer.id },
      { statusEngagement: VolunteerStateEngagementType.INACTIVE },
    );

    const res = await selfDelete(user.id, accessToken);
    expect(res.statusCode).toBe(200);

    const refreshed = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    expect(refreshed.statusEngagement).toBe(
      VolunteerStateEngagementType.INACTIVE,
    );
    expect(refreshed.dateReturn).toBeNull();
    expect(
      await fastify.db.volunteerAuditLogRepository.countBy({
        volunteerId: volunteer.id,
        type: "availability_changed",
      }),
    ).toBe(0);
  });

  it("erases the volunteer's personal data and free-text profile", async () => {
    const { volunteer, user, accessToken } = await volunteerAccount();
    await manager.update(
      Volunteer,
      { id: volunteer.id },
      { infoAbout: "About me", infoExperience: "My experience" },
    );
    await manager.update(
      Deal,
      { id: volunteer.dealId },
      { info: "Lives near the shelter" },
    );
    const de = await fastify.db.languageRepository.findOneByOrFail({
      isoCode: "de",
    });
    const comment = await fastify.db.commentRepository.save(
      new Comment({
        text: "Coordinator note",
        entityType: EntityTableName.VOLUNTEER,
        entityId: volunteer.id,
        userId: user.id,
        languageId: de.id,
      }),
    );
    const emailLog = await fastify.db.communicationRepository.save(
      new Communication({
        volunteerId: volunteer.id,
        contactType: ContactType.TEXT_EMAIL,
        contactMethod: ContactMethodType.EMAIL,
        communicationType: CommunicationType.FIRST_INQUIRY,
        note: "Hi, as we discussed on the phone",
      }),
    );
    await manager.update(
      Person,
      { id: volunteer.personId },
      { email: `vol-pii-${randomNumericSuffix()}@example.com` },
    );

    const res = await selfDelete(user.id, accessToken);
    expect(res.statusCode).toBe(200);

    const person = await fastify.db.personRepository.findOneByOrFail({
      id: volunteer.personId,
    });
    expect(person).toMatchObject({
      firstName: "[deleted]",
      lastName: null,
      email: null,
    });
    const refreshed = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    expect(refreshed.infoAbout).toBeNull();
    expect(refreshed.infoExperience).toBeNull();
    const deal = await fastify.db.dealRepository.findOneByOrFail({
      id: volunteer.dealId,
    });
    expect(deal.info).toBeNull();
    expect(
      await fastify.db.commentRepository.existsBy({ id: comment.id }),
    ).toBe(false);
    expect(
      (
        await fastify.db.communicationRepository.findOneByOrFail({
          id: emailLog.id,
        })
      ).note,
    ).toBeNull();
    const account = await fastify.db.userRepository.findOneByOrFail({
      id: user.id,
    });
    expect(account.email).toBe(erasedEmailFor(user.id));
  });

  it("refuses staff edits, comments and contact logs on a volunteer who deleted their account", async () => {
    const { volunteer, user, accessToken } = await volunteerAccount();
    const coordinator = await fastify.db.userRepository.save(
      new User({
        email: `self-delete-coord-${randomNumericSuffix()}@example.com`,
        password: await hashPassword("test_password"),
        role: UserRole.COORDINATOR,
        isActive: true,
      }),
    );
    userIds.push(coordinator.id);
    const coordinatorToken = fastify.jwt.sign({
      id: coordinator.id,
      email: coordinator.email,
      role: coordinator.role,
      type: "access",
    });

    expect((await selfDelete(user.id, accessToken)).statusCode).toBe(200);

    const res = await fastify.inject({
      method: "PATCH",
      url: `/volunteer/${volunteer.id}`,
      cookies: { access: coordinatorToken },
      payload: { statusEngagement: VolunteerStateEngagementType.ACTIVE },
    });
    expect(res.statusCode, res.body).toBe(409);
    const refreshed = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    expect(refreshed.statusEngagement).toBe(
      VolunteerStateEngagementType.INACTIVE,
    );

    const comment = await fastify.inject({
      method: "POST",
      url: "/comment",
      cookies: { access: coordinatorToken },
      payload: {
        text: "Called them today",
        entityType: EntityTableName.VOLUNTEER,
        entityId: volunteer.id,
      },
    });
    expect(comment.statusCode, comment.body).toBe(409);
    const communication = await fastify.inject({
      method: "POST",
      url: `/volunteer/${volunteer.id}/communication`,
      cookies: { access: coordinatorToken },
      payload: {
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.PHONE,
        date: new Date().toISOString(),
      },
    });
    expect(communication.statusCode, communication.body).toBe(409);
  });

  it("also ends the volunteer profile when a staff login of the same person is deleted", async () => {
    const { volunteer, user, accessToken } = await volunteerAccount(
      UserRole.COORDINATOR,
    );
    const matched = await match(
      volunteer,
      OpportunityVolunteerStatusType.MATCHED,
    );

    const res = await selfDelete(user.id, accessToken);
    expect(res.statusCode).toBe(200);

    expect(await matchStatus(matched.id)).toBeUndefined();
    const refreshed = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    expect(refreshed.statusEngagement).toBe(
      VolunteerStateEngagementType.INACTIVE,
    );
  });

  it("rolls back the account deactivation when the profile cascade fails", async () => {
    const { volunteer, user, accessToken } = await volunteerAccount();
    const matched = await match(
      volunteer,
      OpportunityVolunteerStatusType.MATCHED,
    );
    const realUpdate = EntityManager.prototype.update;
    const spy = vi
      .spyOn(EntityManager.prototype, "update")
      .mockImplementation(function (this: EntityManager, ...args) {
        if (args[0] === Volunteer) {
          return Promise.reject(new Error("db unavailable"));
        }
        return realUpdate.apply(this, args);
      });
    const loggerError = vi
      .spyOn(logger, "error")
      .mockImplementation(() => undefined);

    try {
      const res = await selfDelete(user.id, accessToken);
      expect(res.statusCode).toBe(500);
    } finally {
      spy.mockRestore();
      loggerError.mockRestore();
    }

    const account = await fastify.db.userRepository.findOneByOrFail({
      id: user.id,
    });
    expect(account.isActive).toBe(true);
    expect(account.deactivatedAt).toBeNull();
    expect(await matchStatus(matched.id)).toBe(
      OpportunityVolunteerStatusType.MATCHED,
    );
  });
});
