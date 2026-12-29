import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
  AgentRoleType,
  OpportunityType,
  UserRole,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { EntityManager, In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import Address from "../../../data/entity/location/address.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Organization from "../../../data/entity/organization.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import VolunteerGroup from "../../../data/entity/volunteer-group.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

const { emptyReread } = vi.hoisted(() => ({ emptyReread: { on: false } }));
vi.mock("../../../server/utils/data/volunteer", async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import("../../../server/utils/data/volunteer")
    >();
  return {
    ...actual,
    fetchVolunteerById: (
      ...args: Parameters<typeof actual.fetchVolunteerById>
    ) =>
      emptyReread.on
        ? Promise.resolve(null)
        : actual.fetchVolunteerById(...args),
  };
});

describe("PATCH /volunteer/:id racing other writes", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const personIds: number[] = [];
  const dealIds: number[] = [];
  const volunteerIds: number[] = [];
  const agentIds: number[] = [];
  const addressIds: number[] = [];
  const organizationIds: number[] = [];
  const groupIds: number[] = [];
  let cookie: string;

  async function login(firstName: string, role: UserRole, personId?: number) {
    const id =
      personId ??
      (
        await fastify.db.personRepository.save(
          new Person({ firstName, lastName: `Reread${suffix}` }),
        )
      ).id;
    personIds.push(id);
    const email = `reread-${role}-${firstName.toLowerCase()}-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role,
        isActive: true,
        personId: id,
      }),
    );
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    return {
      personId: id,
      cookie: res.cookies.find((c) => c.name === accessCookieName)!.value,
    };
  }

  const lockVolunteer = (manager: EntityManager, volunteerId: number) =>
    manager.query(
      `SELECT id FROM "public"."volunteer" WHERE id = $1 FOR UPDATE`,
      [volunteerId],
    );

  async function makeVolunteer(firstName: string) {
    const person = await fastify.db.personRepository.save(
      new Person({
        firstName,
        lastName: `Reread${suffix}`,
        email: `reread-${firstName.toLowerCase()}-${suffix}@test.need4deed.org`,
      }),
    );
    personIds.push(person.id);
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    dealIds.push(deal.id);
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: person.id }),
    );
    volunteerIds.push(volunteer.id);
    return volunteer;
  }

  const patch = (volunteerId: number, payload: object, as = cookie) =>
    fastify.inject({
      method: "PATCH",
      url: `/volunteer/${volunteerId}`,
      cookies: { [accessCookieName]: as },
      payload,
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    cookie = (await login("Coordinator", UserRole.COORDINATOR)).cookie;
  });

  afterAll(async () => {
    await fastify.db.volunteerRepository.delete({ id: In(volunteerIds) });
    await fastify.db.agentPersonRepository.delete({ agentId: In(agentIds) });
    await fastify.db.volunteerGroupRepository.delete({ id: In(groupIds) });
    await fastify.db.agentRepository.delete({ id: In(agentIds) });
    await fastify.db.organizationRepository.delete({ id: In(organizationIds) });
    await fastify.db.dealRepository.delete({ id: In(dealIds) });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await dataSource.getRepository(Address).delete({ id: In(addressIds) });
    await fastify.close();
  });

  it("answers 200 without data, since the patch is already saved", async () => {
    const volunteer = await makeVolunteer("Saved");
    emptyReread.on = true;
    try {
      const res = await patch(volunteer.id, {
        statusTypes: [OpportunityType.EVENTS],
      });

      expect(res.statusCode, res.body).toBe(200);
      expect(res.json()).toEqual({
        message: `Volunteer (id=${volunteer.id}) patched.`,
      });
    } finally {
      emptyReread.on = false;
    }

    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer/${volunteer.id}`,
      cookies: { [accessCookieName]: cookie },
    });
    expect(res.json().data.statusTypes).toEqual([OpportunityType.EVENTS]);
  });

  async function raceWith(
    concurrent: (manager: EntityManager) => Promise<unknown>,
    send: () => ReturnType<typeof patch>,
  ) {
    const other = dataSource.createQueryRunner();
    await other.connect();
    await other.startTransaction();
    try {
      const [{ pid }] = await other.query("SELECT pg_backend_pid() AS pid");
      await concurrent(other.manager);
      const pending = Promise.resolve(send());
      await vi.waitFor(
        async () => {
          const [{ waiting }] = await dataSource.query(
            `SELECT count(*)::int AS waiting FROM pg_stat_activity
              WHERE $1 = ANY(pg_blocking_pids(pid))`,
            [pid],
          );
          expect(waiting).toBeGreaterThan(0);
        },
        { timeout: 5000, interval: 50 },
      );
      await other.commitTransaction();
      return await pending;
    } finally {
      if (other.isTransactionActive) {
        await other.rollbackTransaction();
      }
      await other.release();
    }
  }

  it("waits for a concurrent delete and answers 404 without writing the person back", async () => {
    const volunteer = await makeVolunteer("Erased");

    const res = await raceWith(
      (manager) => manager.delete(Volunteer, { id: volunteer.id }),
      () =>
        patch(volunteer.id, {
          person: {
            id: volunteer.personId,
            firstName: "Restored",
            email: `reread-erased-${suffix}@test.need4deed.org`,
          },
        }),
    );

    expect(res.statusCode, res.body).toBe(404);
    const person = await fastify.db.personRepository.findOneByOrFail({
      id: volunteer.personId,
    });
    expect(person.firstName).toBe("Erased");
  }, 20000);

  it("answers 409 without writing when the owner changes between the first read and the lock", async () => {
    const volunteer = await makeVolunteer("Moved");
    const agent = await firstSeeded(fastify.db.agentRepository);
    const before = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });

    const res = await raceWith(
      (manager) =>
        manager.update(
          Volunteer,
          { id: volunteer.id },
          { ownerAgentId: agent.id },
        ),
      () => patch(volunteer.id, { statusTypes: [OpportunityType.EVENTS] }),
    );

    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: "ConflictError" });
    const saved = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    expect(saved.statusTypes).toEqual(before.statusTypes);
    expect(saved.ownerAgentId).toBe(agent.id);
  }, 20000);

  it("answers 409 when the engagement status it sets changed between the first read and the lock", async () => {
    const volunteer = await makeVolunteer("Engaged");

    const res = await raceWith(
      (manager) =>
        manager.update(
          Volunteer,
          { id: volunteer.id },
          { statusEngagement: VolunteerStateEngagementType.ACTIVE },
        ),
      () =>
        patch(volunteer.id, {
          statusEngagement: VolunteerStateEngagementType.INACTIVE,
        }),
    );

    expect(res.statusCode, res.body).toBe(409);
    const saved = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    expect(saved.statusEngagement).toBe(VolunteerStateEngagementType.ACTIVE);
  }, 20000);

  it("saves a patch that doesn't touch an engagement status changed meanwhile", async () => {
    const volunteer = await makeVolunteer("Unrelated");

    const res = await raceWith(
      (manager) =>
        manager.update(
          Volunteer,
          { id: volunteer.id },
          { statusEngagement: VolunteerStateEngagementType.ACTIVE },
        ),
      () => patch(volunteer.id, { statusTypes: [OpportunityType.EVENTS] }),
    );

    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data.statusEngagement).toBe(
      VolunteerStateEngagementType.ACTIVE,
    );
  }, 20000);

  it("answers 409 without creating a second address when one was set between the first read and the lock", async () => {
    const volunteer = await makeVolunteer("Addressed");
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    let concurrentAddressId = 0;

    const res = await raceWith(
      async (manager) => {
        await lockVolunteer(manager, volunteer.id);
        const address = await manager.save(
          new Address({
            street: `Concurrent ${suffix}`,
            postcodeId: postcode.id,
          }),
        );
        concurrentAddressId = address.id;
        addressIds.push(address.id);
        await manager.update(
          Person,
          { id: volunteer.personId },
          { addressId: address.id },
        );
      },
      () =>
        patch(volunteer.id, {
          person: {
            id: volunteer.personId,
            firstName: "Addressed",
            email: `reread-addressed-${suffix}@test.need4deed.org`,
            address: {
              street: `Patched ${suffix}`,
              postcode: { id: postcode.id },
            },
          },
        }),
    );

    expect(res.statusCode, res.body).toBe(409);
    const person = await fastify.db.personRepository.findOneByOrFail({
      id: volunteer.personId,
    });
    expect(person.addressId).toBe(concurrentAddressId);
    expect(
      await dataSource
        .getRepository(Address)
        .existsBy({ street: `Patched ${suffix}`, postcodeId: postcode.id }),
    ).toBe(false);
  }, 20000);

  async function ngoMemberAndVolunteer(name: string) {
    const ngo = await fastify.db.agentRepository.save(
      new Agent({
        title: `Reread NGO ${name} ${suffix}`,
        engagementStatus: AgentEngagementStatusType.ACTIVE,
      }),
    );
    agentIds.push(ngo.id);
    const volunteer = await makeVolunteer(name);
    await fastify.db.volunteerRepository.update(
      { id: volunteer.id },
      { ownerAgentId: ngo.id },
    );
    const member = await login(`${name}Member`, UserRole.AGENT);
    const membership = await fastify.db.agentPersonRepository.save(
      new AgentPerson({
        agentId: ngo.id,
        personId: member.personId,
        role: AgentRoleType.VOLUNTEER_COORDINATOR,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );
    return { ngo, volunteer, member, membership };
  }

  it("refuses an NGO member's patch when the owner NGO was deactivated between the first read and the lock", async () => {
    const { ngo, volunteer, member } = await ngoMemberAndVolunteer("NgoOwned");

    const res = await raceWith(
      async (manager) => {
        await lockVolunteer(manager, volunteer.id);
        await manager.update(
          Agent,
          { id: ngo.id },
          { engagementStatus: AgentEngagementStatusType.INACTIVE },
        );
      },
      () =>
        patch(
          volunteer.id,
          { statusTypes: [OpportunityType.EVENTS] },
          member.cookie,
        ),
    );

    expect(res.statusCode, res.body).toBe(403);
    const saved = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    expect(saved.statusTypes).not.toEqual([OpportunityType.EVENTS]);
  }, 20000);

  it("sends no self-edit alert for a staff change that landed while the self-edit waited for the lock", async () => {
    const volunteer = await makeVolunteer("SelfEdit");
    await fastify.db.volunteerRepository.update(
      { id: volunteer.id },
      { infoAbout: "Unchanged" },
    );
    const self = await login(
      "SelfEdit",
      UserRole.VOLUNTEER,
      volunteer.personId,
    );
    const arrival = vi.spyOn(fastify.notify, "arrival");
    try {
      const res = await raceWith(
        async (manager) => {
          await lockVolunteer(manager, volunteer.id);
          await manager.update(
            Volunteer,
            { id: volunteer.id },
            { statusTypes: [OpportunityType.EVENTS] },
          );
        },
        () => patch(volunteer.id, { infoAbout: "Unchanged" }, self.cookie),
      );

      expect(res.statusCode, res.body).toBe(200);
      expect(arrival).not.toHaveBeenCalled();
    } finally {
      arrival.mockRestore();
    }
  }, 20000);

  it("still sends the self-edit alert for a real self-edit", async () => {
    const volunteer = await makeVolunteer("SelfChanged");
    const self = await login(
      "SelfChanged",
      UserRole.VOLUNTEER,
      volunteer.personId,
    );
    const arrival = vi.spyOn(fastify.notify, "arrival");
    try {
      const res = await patch(
        volunteer.id,
        { infoAbout: "Changed by me" },
        self.cookie,
      );

      expect(res.statusCode, res.body).toBe(200);
      expect(arrival).toHaveBeenCalledTimes(1);
    } finally {
      arrival.mockRestore();
    }
  });

  it("refuses an NGO member's patch when their membership ended between the first read and the lock", async () => {
    const { volunteer, member, membership } =
      await ngoMemberAndVolunteer("Unmembered");

    const res = await raceWith(
      async (manager) => {
        await lockVolunteer(manager, volunteer.id);
        await manager.delete(AgentPerson, { id: membership.id });
      },
      () =>
        patch(
          volunteer.id,
          { statusTypes: [OpportunityType.EVENTS] },
          member.cookie,
        ),
    );

    expect(res.statusCode, res.body).toBe(403);
    const saved = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    expect(saved.statusTypes).not.toEqual([OpportunityType.EVENTS]);
  }, 20000);

  it("refuses a group manager's patch when the group was removed between the first read and the lock", async () => {
    const organization = await fastify.db.organizationRepository.save(
      new Organization({ title: `Reread Org ${suffix}` }),
    );
    organizationIds.push(organization.id);
    const { ngo: managerNgo, member: manager } =
      await ngoMemberAndVolunteer("GroupManager");
    await fastify.db.agentPersonRepository.update(
      { agentId: managerNgo.id },
      { role: AgentRoleType.MANAGER },
    );
    const { ngo: siblingNgo, volunteer } =
      await ngoMemberAndVolunteer("GroupSibling");
    await fastify.db.agentRepository.update(
      { id: In([managerNgo.id, siblingNgo.id]) },
      { organizationId: organization.id },
    );
    const group = await fastify.db.volunteerGroupRepository.save(
      new VolunteerGroup({
        title: `Reread Group ${suffix}`,
        organizationId: organization.id,
      }),
    );
    groupIds.push(group.id);

    const res = await raceWith(
      async (txManager) => {
        await lockVolunteer(txManager, volunteer.id);
        await txManager.delete(VolunteerGroup, { id: group.id });
      },
      () =>
        patch(
          volunteer.id,
          { statusTypes: [OpportunityType.EVENTS] },
          manager.cookie,
        ),
    );

    expect(res.statusCode, res.body).toBe(403);
    const saved = await fastify.db.volunteerRepository.findOneByOrFail({
      id: volunteer.id,
    });
    expect(saved.statusTypes).not.toEqual([OpportunityType.EVENTS]);
  }, 20000);
});
