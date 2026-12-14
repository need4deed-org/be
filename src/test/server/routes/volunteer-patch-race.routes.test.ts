import { FastifyInstance } from "fastify";
import {
  OpportunityType,
  UserRole,
  VolunteerStateEngagementType,
} from "need4deed-sdk";
import { EntityManager, In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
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
  let cookie: string;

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

  const patch = (volunteerId: number, payload: object) =>
    fastify.inject({
      method: "PATCH",
      url: `/volunteer/${volunteerId}`,
      cookies: { [accessCookieName]: cookie },
      payload,
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Coordinator", lastName: `Reread${suffix}` }),
    );
    personIds.push(coordinatorPerson.id);

    const email = `volunteer-reread-${suffix}@test.need4deed.org`;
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
    cookie = res.cookies.find((c) => c.name === accessCookieName)!.value;
  });

  afterAll(async () => {
    await fastify.db.volunteerRepository.delete({ id: In(volunteerIds) });
    await fastify.db.dealRepository.delete({ id: In(dealIds) });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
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
});
