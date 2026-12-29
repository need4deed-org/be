import { FastifyInstance } from "fastify";
import { AgentMembershipStatus, AgentRoleType, UserRole } from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Address from "../../../data/entity/location/address.entity";
import District from "../../../data/entity/location/district.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import DistrictPostcode from "../../../data/entity/m2m/district-postcode";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNonReferencePostcode, randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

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

describe("PATCH /agent/:id organization details", () => {
  let fastify: FastifyInstance;

  let agent: Agent;
  let otherAgent: Agent;
  let memberPerson: Person;
  let pendingPerson: Person;

  let memberCookie: string;
  let pendingCookie: string;
  let nonMemberCookie: string;
  let plainUserCookie: string;
  let coordinatorCookie: string;
  let adminCookie: string;
  let otherAgentMemberCookie: string;
  let noPersonCookie: string;

  const personIds: number[] = [];
  const orphanUserIds: number[] = [];

  async function login(email: string): Promise<string> {
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    return getCookie(res.cookies, accessCookieName);
  }

  async function createUser(
    label: string,
    role: UserRole,
    suffix: string,
  ): Promise<{ person: Person; email: string }> {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: label }),
    );
    personIds.push(person.id);
    const email = `${label.toLowerCase()}-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role,
        isActive: true,
        personId: person.id,
      }),
    );
    return { person, email };
  }

  // AGENT-role user with no linked Person at all (data-integrity edge case,
  // not something the registration flow produces, but the handler must not
  // crash and must deny rather than throw).
  async function createUserWithoutPerson(
    label: string,
    role: UserRole,
    suffix: string,
  ): Promise<{ email: string }> {
    const email = `${label.toLowerCase()}-${suffix}@test.need4deed.org`;
    const user = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role,
        isActive: true,
      }),
    );
    orphanUserIds.push(user.id);
    return { email };
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;

    agent = await fastify.db.agentRepository.save(
      new Agent({ title: `Test Agent ${suffix}` }),
    );

    const member = await createUser("Member", UserRole.AGENT, suffix);
    memberPerson = member.person;
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: memberPerson.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );

    const pending = await createUser("Pending", UserRole.AGENT, suffix);
    pendingPerson = pending.person;
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: agent.id,
        personId: pendingPerson.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.PENDING,
      }),
    );

    const nonMember = await createUser("NonMember", UserRole.AGENT, suffix);
    const plainUser = await createUser("Plain", UserRole.USER, suffix);
    const coordinator = await createUser(
      "Coordinator",
      UserRole.COORDINATOR,
      suffix,
    );
    const admin = await createUser("Admin", UserRole.ADMIN, suffix);

    otherAgent = await fastify.db.agentRepository.save(
      new Agent({ title: `Test Other Agent ${suffix}` }),
    );
    const otherAgentMember = await createUser(
      "OtherAgentMember",
      UserRole.AGENT,
      suffix,
    );
    await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: otherAgent.id,
        personId: otherAgentMember.person.id,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );

    const noPerson = await createUserWithoutPerson(
      "NoPerson",
      UserRole.AGENT,
      suffix,
    );

    memberCookie = await login(member.email);
    pendingCookie = await login(pending.email);
    nonMemberCookie = await login(nonMember.email);
    plainUserCookie = await login(plainUser.email);
    coordinatorCookie = await login(coordinator.email);
    adminCookie = await login(admin.email);
    otherAgentMemberCookie = await login(otherAgentMember.email);
    noPersonCookie = await login(noPerson.email);
  });

  afterAll(async () => {
    await fastify.db.agentPersonRepository.delete({ agentId: agent.id });
    await fastify.db.agentRepository.delete({ id: agent.id });
    await fastify.db.agentPersonRepository.delete({ agentId: otherAgent.id });
    await fastify.db.agentRepository.delete({ id: otherAgent.id });
    for (const personId of personIds) {
      await fastify.db.userRepository.delete({ personId });
      await fastify.db.personRepository.delete({ id: personId });
    }
    for (const userId of orphanUserIds) {
      await fastify.db.userRepository.delete({ id: userId });
    }
    await fastify.close();
  });

  it("rejects an unauthenticated request", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}`,
      payload: { title: "Nope" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("rejects a plain USER-role caller", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}`,
      cookies: { [accessCookieName]: plainUserCookie },
      payload: { title: "Nope" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("rejects an AGENT-role caller with no membership at this agent", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}`,
      cookies: { [accessCookieName]: nonMemberCookie },
      payload: { title: "Nope" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("rejects an AGENT-role caller with only a PENDING membership", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}`,
      cookies: { [accessCookieName]: pendingCookie },
      payload: { title: "Nope" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("rejects an AGENT-role caller who is only an ACTIVE member of a different agent", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}`,
      cookies: { [accessCookieName]: otherAgentMemberCookie },
      payload: { title: "Nope" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("rejects an AGENT-role caller with no linked person", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}`,
      cookies: { [accessCookieName]: noPersonCookie },
      payload: { title: "Nope" },
    });
    expect(res.statusCode).toBe(403);
  });

  it("404s for a nonexistent agent id even with a valid AGENT-role caller", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/999999999`,
      cookies: { [accessCookieName]: memberCookie },
      payload: { title: "Nope" },
    });
    expect(res.statusCode).toBe(404);
  });

  it("allows an AGENT-role caller with an ACTIVE membership to edit org details", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}`,
      cookies: { [accessCookieName]: memberCookie },
      payload: { title: `Updated by member ${agent.id}` },
    });
    expect(res.statusCode).toBe(204);

    const updated = await fastify.db.agentRepository.findOneByOrFail({
      id: agent.id,
    });
    expect(updated.title).toBe(`Updated by member ${agent.id}`);
  });

  it("allows a COORDINATOR to edit org details regardless of membership", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { title: `Updated by coordinator ${agent.id}` },
    });
    expect(res.statusCode).toBe(204);
  });

  it("allows an ADMIN to edit org details regardless of membership", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}`,
      cookies: { [accessCookieName]: adminCookie },
      payload: { title: `Updated by admin ${agent.id}` },
    });
    expect(res.statusCode).toBe(204);
  });

  // Regression test for be#843: the operator (Träger, e.g. IB/DRK/Albatros)
  // field on an agent's profile is Agent.organizationId, which was missing
  // end-to-end from the PATCH contract and so silently failed to save.
  it("saves organizationId — the operator (Träger) field (be#843)", async () => {
    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const addressRepository = dataSource.getRepository(Address);
    const organizationRepository = dataSource.getRepository(Organization);

    const address = await addressRepository.save(
      new Address({ postcodeId: postcode.id }),
    );
    const organization = await organizationRepository.save(
      new Organization({
        title: `Test Operator ${suffix}`,
        addressId: address.id,
        personId: memberPerson.id,
      }),
    );

    const res = await fastify.inject({
      method: "PATCH",
      url: `/agent/${agent.id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { organizationId: organization.id },
    });
    expect(res.statusCode).toBe(204);

    const updated = await fastify.db.agentRepository.findOneByOrFail({
      id: agent.id,
    });
    expect(updated.organizationId).toBe(organization.id);

    // organizationId is a no-cascade FK on Agent — clear it before deleting
    // the Organization row, or the delete violates the constraint.
    await fastify.db.agentRepository.update(
      { id: agent.id },
      { organizationId: null },
    );
    await organizationRepository.delete({ id: organization.id });
    await addressRepository.delete({ id: address.id });
  });

  // District must always be derived from postcode, never independently
  // settable — a client-supplied districtId that disagrees with the actual
  // postcode is silently overridden rather than persisted (be#827).
  describe("district derivation from postcode", () => {
    let postcodeA: Postcode;
    let postcodeB: Postcode;
    let districtA: District;
    let districtB: District;
    let mappingA: DistrictPostcode;
    let mappingB: DistrictPostcode;

    beforeAll(async () => {
      const districtRepository = dataSource.getRepository(District);
      const postcodeRepository = dataSource.getRepository(Postcode);
      const districtPostcodeRepository =
        dataSource.getRepository(DistrictPostcode);

      const districtSuffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
      // Wide random suffix (be#864): `1${Date.now() % 10000}` landed on a
      // real seeded Berlin postcode ~2% of runs (be#999).
      const numericSuffix = randomNumericSuffix();

      postcodeA = await postcodeRepository.save(
        new Postcode({ value: `1${numericSuffix}` }),
      );
      postcodeB = await postcodeRepository.save(
        new Postcode({ value: `9${numericSuffix}` }),
      );
      districtA = await districtRepository.save(
        new District({ title: `Test District A ${districtSuffix}` }),
      );
      districtB = await districtRepository.save(
        new District({ title: `Test District B ${districtSuffix}` }),
      );
      mappingA = await districtPostcodeRepository.save(
        new DistrictPostcode({
          postcodeId: postcodeA.id,
          districtId: districtA.id,
        }),
      );
      mappingB = await districtPostcodeRepository.save(
        new DistrictPostcode({
          postcodeId: postcodeB.id,
          districtId: districtB.id,
        }),
      );
    });

    afterAll(async () => {
      const districtRepository = dataSource.getRepository(District);
      const postcodeRepository = dataSource.getRepository(Postcode);
      const districtPostcodeRepository =
        dataSource.getRepository(DistrictPostcode);

      // The tests below leave agent.districtId/addressId pointing at the
      // fixtures created here — clear both first. Otherwise deleting the
      // districts violates the agent -> district FK directly, and deleting
      // the postcodes cascades into the address row still referenced by
      // agent.addressId (also a no-cascade FK).
      await fastify.db.agentRepository.update(
        { id: agent.id },
        { districtId: null, addressId: null },
      );
      await districtPostcodeRepository.delete({ id: mappingA.id });
      await districtPostcodeRepository.delete({ id: mappingB.id });
      await districtRepository.delete({ id: districtA.id });
      await districtRepository.delete({ id: districtB.id });
      await postcodeRepository.delete({ id: postcodeA.id });
      await postcodeRepository.delete({ id: postcodeB.id });
    });

    it("derives district from postcode when creating an address via PATCH", async () => {
      const res = await fastify.inject({
        method: "PATCH",
        url: `/agent/${agent.id}`,
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: {
          addressStreet: "Teststraße 1",
          addressPostcode: postcodeA.value,
        },
      });
      expect(res.statusCode).toBe(204);

      const updated = await fastify.db.agentRepository.findOneByOrFail({
        id: agent.id,
      });
      expect(updated.districtId).toBe(districtA.id);
    });

    it("is found by filter[district] without ever having been fetched", async () => {
      const res = await fastify.inject({
        method: "GET",
        url: `/agent?filter[district]=${districtA.id}`,
        cookies: { [accessCookieName]: coordinatorCookie },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.map((a: { id: number }) => a.id)).toEqual([
        agent.id,
      ]);
    });

    it("recomputes district when the postcode changes on a subsequent PATCH", async () => {
      const res = await fastify.inject({
        method: "PATCH",
        url: `/agent/${agent.id}`,
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: { addressPostcode: postcodeB.value },
      });
      expect(res.statusCode).toBe(204);

      const updated = await fastify.db.agentRepository.findOneByOrFail({
        id: agent.id,
      });
      expect(updated.districtId).toBe(districtB.id);
    });

    it("ignores a client-supplied districtId that disagrees with the resolved postcode", async () => {
      const res = await fastify.inject({
        method: "PATCH",
        url: `/agent/${agent.id}`,
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: {
          addressPostcode: postcodeA.value,
          districtId: districtB.id,
        },
      });
      expect(res.statusCode).toBe(204);

      const updated = await fastify.db.agentRepository.findOneByOrFail({
        id: agent.id,
      });
      // Derived from postcodeA (districtA), not the client-supplied districtB.
      expect(updated.districtId).toBe(districtA.id);
    });

    it("ignores a client-supplied districtId even when the request doesn't touch the address at all", async () => {
      const before = await fastify.db.agentRepository.findOneByOrFail({
        id: agent.id,
      });

      const res = await fastify.inject({
        method: "PATCH",
        url: `/agent/${agent.id}`,
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: {
          districtId: districtB.id,
          title: `District-noop ${agent.id}`,
        },
      });
      expect(res.statusCode).toBe(204);

      const updated = await fastify.db.agentRepository.findOneByOrFail({
        id: agent.id,
      });
      // Still derived from the agent's existing address (postcodeA / districtA
      // from the previous test), unchanged by the districtId in this payload.
      expect(updated.districtId).toBe(before.districtId);
      expect(updated.districtId).not.toBe(districtB.id);
    });

    describe("moving to a postcode with no district", () => {
      let unmappedPlz: string;
      let preexistingPostcode = false;

      const patchAgent = (payload: Record<string, unknown>) =>
        fastify.inject({
          method: "PATCH",
          url: `/agent/${agent.id}`,
          cookies: { [accessCookieName]: coordinatorCookie },
          payload,
        });
      const districtId = async () =>
        (await fastify.db.agentRepository.findOneByOrFail({ id: agent.id }))
          .districtId;

      beforeAll(async () => {
        do {
          unmappedPlz = randomNonReferencePostcode("7");
        } while (
          await dataSource
            .getRepository(DistrictPostcode)
            .existsBy({ postcode: { value: unmappedPlz } })
        );
        preexistingPostcode = await dataSource
          .getRepository(Postcode)
          .existsBy({ value: unmappedPlz });
      });

      afterAll(async () => {
        const { addressId } = await fastify.db.agentRepository.findOneByOrFail({
          id: agent.id,
        });
        await fastify.db.agentRepository.update(
          { id: agent.id },
          { districtId: null, addressId: null },
        );
        if (addressId) {
          await dataSource.getRepository(Address).delete({ id: addressId });
        }
        if (!preexistingPostcode) {
          await dataSource
            .getRepository(Postcode)
            .delete({ value: unmappedPlz });
        }
      });

      it("keeps the district on a street-only PATCH", async () => {
        const res = await patchAgent({ addressStreet: "Teststraße 9" });
        expect(res.statusCode).toBe(204);
        expect(await districtId()).toBe(districtA.id);
      });

      it("clears the district when the postcode changes to one with no district", async () => {
        const res = await patchAgent({ addressPostcode: unmappedPlz });
        expect(res.statusCode).toBe(204);
        expect(await districtId()).toBeNull();
      });
    });
  });

  describe("address postcode resolution", () => {
    const plz = randomNonReferencePostcode("5");
    let preexistingPostcode = false;

    async function agentAddress(): Promise<Address | null> {
      const { addressId } = await fastify.db.agentRepository.findOneByOrFail({
        id: agent.id,
      });
      return addressId
        ? dataSource
            .getRepository(Address)
            .findOne({ where: { id: addressId }, relations: ["postcode"] })
        : null;
    }

    beforeAll(async () => {
      await fastify.db.agentRepository.update(
        { id: agent.id },
        { districtId: null, addressId: null },
      );
      preexistingPostcode = await dataSource
        .getRepository(Postcode)
        .existsBy({ value: plz });
    });

    afterAll(async () => {
      const address = await agentAddress();
      await fastify.db.agentRepository.update(
        { id: agent.id },
        { districtId: null, addressId: null },
      );
      if (address) {
        await dataSource.getRepository(Address).delete({ id: address.id });
      }
      if (!preexistingPostcode) {
        await dataSource.getRepository(Postcode).delete({ value: plz });
      }
    });

    it("saves a valid German postcode that isn't stored yet", async () => {
      const res = await fastify.inject({
        method: "PATCH",
        url: `/agent/${agent.id}`,
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: { addressStreet: "Teststraße 2", addressPostcode: plz },
      });
      expect(res.statusCode).toBe(204);

      const address = await agentAddress();
      expect(address?.street).toBe("Teststraße 2");
      expect(address?.postcode.value).toBe(plz);
    });

    it("rejects an invalid postcode and leaves the existing address unchanged", async () => {
      const res = await fastify.inject({
        method: "PATCH",
        url: `/agent/${agent.id}`,
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: { addressStreet: "Other Street 3", addressPostcode: "00999" },
      });
      expect(res.statusCode).toBe(400);

      const address = await agentAddress();
      expect(address?.street).toBe("Teststraße 2");
      expect(address?.postcode.value).toBe(plz);
    });

    it("rejects an invalid postcode when the agent has no address yet", async () => {
      const address = await agentAddress();
      await fastify.db.agentRepository.update(
        { id: agent.id },
        { addressId: null },
      );
      await dataSource.getRepository(Address).delete({ id: address!.id });

      const res = await fastify.inject({
        method: "PATCH",
        url: `/agent/${agent.id}`,
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: { addressStreet: "Other Street 3", addressPostcode: "1234x" },
      });
      expect(res.statusCode).toBe(400);
      expect(await agentAddress()).toBeNull();
    });
  });
});

// fe#911: a coordinator can create a bare Agent with no linked Person/User,
// and it must stay invisible to non-coordinator/admin callers until a real
// registration claims it.
describe("POST /agent — coordinator-created agent (fe#911)", () => {
  let fastify: FastifyInstance;
  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const createdAgentIds: number[] = [];
  const createdPersonIds: number[] = [];
  let coordinatorCookie: string;
  let agentCookie: string;

  async function login(email: string): Promise<string> {
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: "test_password" },
    });
    return res.cookies.find((c) => c.name === "access")!.value;
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const coordinatorEmail = `coordinator-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email: coordinatorEmail,
        password: await hashPassword("test_password"),
        role: UserRole.COORDINATOR,
        isActive: true,
      }),
    );
    coordinatorCookie = await login(coordinatorEmail);

    const agentPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: `Agent-${suffix}` }),
    );
    createdPersonIds.push(agentPerson.id);
    const agentEmail = `agentrole-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email: agentEmail,
        password: await hashPassword("test_password"),
        role: UserRole.AGENT,
        isActive: true,
        personId: agentPerson.id,
      }),
    );
    agentCookie = await login(agentEmail);
  });

  afterAll(async () => {
    for (const id of createdAgentIds) {
      await fastify.db.agentRepository.delete({ id });
    }
    for (const personId of createdPersonIds) {
      await fastify.db.userRepository.delete({ personId });
      await fastify.db.personRepository.delete({ id: personId });
    }
    await fastify.db.userRepository.delete({
      email: `coordinator-${suffix}@test.need4deed.org`,
    });
    await fastify.close();
  });

  it("rejects a non-coordinator/admin caller", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/agent",
      cookies: { access: agentCookie },
      payload: { title: `Should Not Create ${suffix}` },
    });
    expect(res.statusCode).toBe(403);
  });

  it("creates a bare agent with no AgentPerson, hidden from non-privileged GET /agent", async () => {
    const createRes = await fastify.inject({
      method: "POST",
      url: "/agent",
      cookies: { access: coordinatorCookie },
      payload: { title: `Bare Agent ${suffix}` },
    });
    expect(createRes.statusCode).toBe(201);
    const agentId = createRes.json().data.agentId;
    createdAgentIds.push(agentId);

    const memberships = await fastify.db.agentPersonRepository.find({
      where: { agentId },
    });
    expect(memberships).toHaveLength(0);

    // Scoped to this test's own agent by title: other test files create
    // agents in parallel, and findAndCount runs its count and page queries
    // separately, so an unscoped list can differ by a concurrent insert
    // (be#999).
    const ownAgentOnly = `/agent?filter[search]=${encodeURIComponent(
      `Bare Agent ${suffix}`,
    )}`;

    const asAgent = await fastify.inject({
      method: "GET",
      url: ownAgentOnly,
      cookies: { access: agentCookie },
    });
    expect(asAgent.json().data).toEqual([]);
    // Regression check: `count` must reflect the same filtered set as
    // `data`, not the unfiltered total — the unclaimed agent is excluded
    // from the where clause itself, not filtered in-memory after skip/take.
    expect(asAgent.json().count).toBe(0);

    const asCoordinator = await fastify.inject({
      method: "GET",
      url: ownAgentOnly,
      cookies: { access: coordinatorCookie },
    });
    expect(asCoordinator.json().count).toBe(1);
    const coordinatorEntry = asCoordinator
      .json()
      .data.find((a: { id: number }) => a.id === agentId);
    expect(coordinatorEntry).toBeDefined();
    // Regression check: sdk-types.json's ApiAgentGetList schema must declare
    // `unclaimed`, or fast-json-stringify silently strips it from the wire
    // response even though dtoAgentGetList sets it (same bug class as be#575).
    expect(coordinatorEntry.unclaimed).toBe(true);
    expect(coordinatorEntry.statusEngagement).toBeDefined();
  });

  it("hides an unclaimed agent from GET /agent/:id for a non-privileged caller, but not a coordinator", async () => {
    const createRes = await fastify.inject({
      method: "POST",
      url: "/agent",
      cookies: { access: coordinatorCookie },
      payload: { title: `Bare Agent For Get ${suffix}` },
    });
    expect(createRes.statusCode).toBe(201);
    const agentId = createRes.json().data.agentId;
    createdAgentIds.push(agentId);

    const asAgent = await fastify.inject({
      method: "GET",
      url: `/agent/${agentId}`,
      cookies: { access: agentCookie },
    });
    expect(asAgent.statusCode).toBe(404);

    const asCoordinator = await fastify.inject({
      method: "GET",
      url: `/agent/${agentId}`,
      cookies: { access: coordinatorCookie },
    });
    expect(asCoordinator.statusCode).toBe(200);
    expect(asCoordinator.json().data.id).toBe(agentId);
    expect(asCoordinator.json().data.unclaimed).toBe(true);
  });

  // createAgentBodySchema no longer declares `phone` (a bare agent has no
  // linked Person to attach it to) — AJV's project-wide `removeAdditional`
  // setting means it's now stripped before the handler ever sees it,
  // rather than being accepted and then silently dropped deep in
  // createBareAgent as it was before.
  it("strips an unsupported phone field rather than silently accepting it", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: "/agent",
      cookies: { access: coordinatorCookie },
      payload: { title: `Bare Agent With Phone ${suffix}`, phone: "+491234" },
    });
    expect(res.statusCode).toBe(201);
    createdAgentIds.push(res.json().data.agentId);
  });

  it("creates a second agent with the same title", async () => {
    const title = `Duplicate Agent ${suffix}`;
    const first = await fastify.inject({
      method: "POST",
      url: "/agent",
      cookies: { access: coordinatorCookie },
      payload: { title },
    });
    expect(first.statusCode).toBe(201);
    createdAgentIds.push(first.json().data.agentId);

    const second = await fastify.inject({
      method: "POST",
      url: "/agent",
      cookies: { access: coordinatorCookie },
      payload: { title },
    });
    expect(second.statusCode).toBe(201);
    createdAgentIds.push(second.json().data.agentId);
    expect(second.json().data.agentId).not.toBe(first.json().data.agentId);
  });
});

describe("GET /agent map-pin lat/lon (be#1083)", () => {
  let fastify: FastifyInstance;
  let district: District;
  let districtPostcode: Postcode;
  let mapping: DistrictPostcode;
  let agentPostcode: Postcode;
  let agentAddress: Address;
  let geocodedAgent: Agent;
  let ungeocodedAgent: Agent;
  const personIds: number[] = [];
  const cookies: Record<string, string> = {};

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
  const numericSuffix = randomNumericSuffix();
  const TITLE_PREFIX = `Test Agent map-pin ${suffix}`;
  let AGENT_LAT: number;
  let AGENT_LON: number;
  const DISTRICT_LAT = 52.4;
  const DISTRICT_LON = 13.3;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    district = await dataSource
      .getRepository(District)
      .save(new District({ title: `Test Agent Map-pin District ${suffix}` }));
    districtPostcode = await dataSource.getRepository(Postcode).save(
      new Postcode({
        value: `1${numericSuffix}`,
        latitude: DISTRICT_LAT,
        longitude: DISTRICT_LON,
      }),
    );
    mapping = await dataSource.getRepository(DistrictPostcode).save(
      new DistrictPostcode({
        postcodeId: districtPostcode.id,
        districtId: district.id,
      }),
    );
    agentPostcode = await dataSource
      .getRepository(Postcode)
      .findOneByOrFail({ value: "10115" });
    AGENT_LAT = agentPostcode.latitude as number;
    AGENT_LON = agentPostcode.longitude as number;
    agentAddress = await dataSource
      .getRepository(Address)
      .save(new Address({ postcodeId: agentPostcode.id }));

    geocodedAgent = await fastify.db.agentRepository.save(
      new Agent({
        title: `${TITLE_PREFIX} geocoded`,
        addressId: agentAddress.id,
        districtId: district.id,
      }),
    );
    ungeocodedAgent = await fastify.db.agentRepository.save(
      new Agent({
        title: `${TITLE_PREFIX} ungeocoded`,
        districtId: district.id,
      }),
    );

    const pwHash = await hashPassword(PASSWORD);
    // USER has no visibility into any agent, so mask.ts nulls the agent's
    // postcode coordinates for this caller.
    for (const [label, role] of [
      ["MapPinCoordinator", UserRole.COORDINATOR],
      ["MapPinUser", UserRole.USER],
    ] as const) {
      const person = await fastify.db.personRepository.save(
        new Person({ firstName: "Test", lastName: label }),
      );
      personIds.push(person.id);
      const email = `${label.toLowerCase()}-${suffix}@test.need4deed.org`;
      await fastify.db.userRepository.save(
        new User({
          email,
          password: pwHash,
          role,
          isActive: true,
          personId: person.id,
        }),
      );
      const res = await fastify.inject({
        method: "POST",
        url: "/auth/login",
        payload: { email, password: PASSWORD },
      });
      cookies[role] = getCookie(res.cookies, accessCookieName);
    }
  });

  afterAll(async () => {
    for (const personId of personIds) {
      await fastify.db.userRepository.delete({ personId });
      await fastify.db.personRepository.delete({ id: personId });
    }
    await fastify.db.agentRepository.delete({ id: geocodedAgent.id });
    await fastify.db.agentRepository.delete({ id: ungeocodedAgent.id });
    await dataSource.getRepository(Address).delete({ id: agentAddress.id });
    await dataSource.getRepository(DistrictPostcode).delete({ id: mapping.id });
    await dataSource.getRepository(District).delete({ id: district.id });
    await dataSource
      .getRepository(Postcode)
      .delete({ id: districtPostcode.id });
    await fastify.close();
  });

  async function getList(role: UserRole) {
    const res = await fastify.inject({
      method: "GET",
      url: `/agent?filter[search]=${encodeURIComponent(TITLE_PREFIX)}`,
      cookies: { [accessCookieName]: cookies[role] },
    });
    expect(res.statusCode).toBe(200);
    const data: { id: number; lat: number | null; lon: number | null }[] =
      res.json().data;
    return (id: number) => data.find((a) => a.id === id);
  }

  it("serializes a geocoded agent's own coordinates for a caller who can see it", async () => {
    const find = await getList(UserRole.COORDINATOR);
    expect(find(geocodedAgent.id)).toMatchObject({
      lat: AGENT_LAT,
      lon: AGENT_LON,
    });
  });

  it("falls back to the district centroid for an agent that isn't geocoded", async () => {
    const find = await getList(UserRole.COORDINATOR);
    expect(find(ungeocodedAgent.id)).toMatchObject({
      lat: DISTRICT_LAT,
      lon: DISTRICT_LON,
    });
  });

  it("falls back to the district centroid once the agent's address is masked", async () => {
    const find = await getList(UserRole.USER);
    expect(find(geocodedAgent.id)).toMatchObject({
      lat: DISTRICT_LAT,
      lon: DISTRICT_LON,
      postcode: null,
    });
  });

  it("lists the agent's postcode for a caller who can see it", async () => {
    const find = await getList(UserRole.COORDINATOR);
    expect(find(geocodedAgent.id)).toMatchObject({
      postcode: agentPostcode.value,
    });
  });

  it("serializes lat/lon on GET /agent/:id, masked the same way", async () => {
    const get = (role: UserRole) =>
      fastify.inject({
        method: "GET",
        url: `/agent/${geocodedAgent.id}`,
        cookies: { [accessCookieName]: cookies[role] },
      });

    const coordinator = await get(UserRole.COORDINATOR);
    expect(coordinator.statusCode).toBe(200);
    expect(coordinator.json().data).toMatchObject({
      lat: AGENT_LAT,
      lon: AGENT_LON,
      postcode: agentPostcode.value,
      agentDetails: { addressPostcode: agentPostcode.value },
    });

    const user = await get(UserRole.USER);
    expect(user.statusCode).toBe(200);
    expect(user.json().data).toMatchObject({
      lat: DISTRICT_LAT,
      lon: DISTRICT_LON,
      postcode: null,
      agentDetails: { addressPostcode: null },
    });
  });
});
