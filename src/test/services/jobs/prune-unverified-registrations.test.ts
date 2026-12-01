import { FastifyInstance } from "fastify";
import { UserRole } from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Deal from "../../../data/entity/deal.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { getPostcode, hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import {
  pruneUnverifiedRegistrations,
  UNVERIFIED_REGISTRATION_RETENTION_MS,
} from "../../../services/jobs/prune-unverified-registrations";
import { randomNumericSuffix } from "../../random";
import { DAY } from "../../time";

describe("pruneUnverifiedRegistrations", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const userIds: number[] = [];
  const personIds: number[] = [];
  const volunteerIds: number[] = [];
  const dealIds: number[] = [];
  const stale = () =>
    new Date(Date.now() - UNVERIFIED_REGISTRATION_RETENTION_MS - DAY);

  async function makeRegistration(
    name: string,
    {
      createdAt,
      isActive = false,
      deactivatedAt = null,
      olderPerson = false,
      personEmail = null,
    }: {
      createdAt: Date;
      isActive?: boolean;
      deactivatedAt?: Date | null;
      olderPerson?: boolean;
      personEmail?: string | null;
    },
  ) {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Prune", lastName: name, email: personEmail }),
    );
    personIds.push(person.id);
    await fastify.db.personRepository.update(
      { id: person.id },
      {
        createdAt: olderPerson
          ? new Date(createdAt.getTime() - DAY)
          : createdAt,
      },
    );
    const user = await fastify.db.userRepository.save(
      new User({
        email: `prune-${name}-${suffix}@example.com`,
        password: await hashPassword("test_password"),
        role: UserRole.VOLUNTEER,
        isActive,
        deactivatedAt,
        language: "en",
        timezone: "CET",
        personId: person.id,
      }),
    );
    await fastify.db.userRepository.update({ id: user.id }, { createdAt });
    userIds.push(user.id);
    return { user, person };
  }

  const userExists = (id: number) => fastify.db.userRepository.existsBy({ id });
  const personExists = (id: number) =>
    fastify.db.personRepository.existsBy({ id });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ id: In(userIds) });
    await fastify.db.volunteerRepository.delete({ id: In(volunteerIds) });
    await fastify.db.dealRepository.delete({ id: In(dealIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.close();
  });

  it("removes a stale unverified registration and the Person created with it", async () => {
    const { user, person } = await makeRegistration("stale", {
      createdAt: stale(),
    });

    expect(
      await pruneUnverifiedRegistrations(fastify, { userIds: [user.id] }),
    ).toBe(1);

    expect(await userExists(user.id)).toBe(false);
    expect(await personExists(person.id)).toBe(false);
  });

  it("keeps an older Person the stale registration had reused", async () => {
    const { user, person } = await makeRegistration("older-person", {
      createdAt: stale(),
      olderPerson: true,
    });

    await pruneUnverifiedRegistrations(fastify, { userIds: [user.id] });

    expect(await userExists(user.id)).toBe(false);
    expect(await personExists(person.id)).toBe(true);
  });

  it("keeps fresh, active and deactivated users", async () => {
    const fresh = await makeRegistration("fresh", { createdAt: new Date() });
    const active = await makeRegistration("active", {
      createdAt: stale(),
      isActive: true,
    });
    const deactivated = await makeRegistration("deactivated", {
      createdAt: stale(),
      deactivatedAt: new Date(),
    });
    const ids = [fresh.user.id, active.user.id, deactivated.user.id];

    expect(await pruneUnverifiedRegistrations(fastify, { userIds: ids })).toBe(
      0,
    );

    for (const id of ids) {
      expect(await userExists(id)).toBe(true);
    }
  });

  it("keeps a registration whose Person has an email (not from the email-less sign-up)", async () => {
    const { user, person } = await makeRegistration("with-email", {
      createdAt: stale(),
      personEmail: `prune-with-email-${suffix}@example.com`,
    });

    expect(
      await pruneUnverifiedRegistrations(fastify, { userIds: [user.id] }),
    ).toBe(0);

    expect(await userExists(user.id)).toBe(true);
    expect(await personExists(person.id)).toBe(true);
  });

  it("keeps the Person when something else references it", async () => {
    const { user, person } = await makeRegistration("referenced", {
      createdAt: stale(),
    });
    const postcode = await getPostcode("10115");
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    dealIds.push(deal.id);
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ personId: person.id, dealId: deal.id }),
    );
    volunteerIds.push(volunteer.id);

    await pruneUnverifiedRegistrations(fastify, { userIds: [user.id] });

    expect(await userExists(user.id)).toBe(false);
    expect(await personExists(person.id)).toBe(true);
  });

  it("prunes across several batches", async () => {
    const ids: number[] = [];
    for (const name of ["batch-1", "batch-2", "batch-3"]) {
      ids.push((await makeRegistration(name, { createdAt: stale() })).user.id);
    }

    expect(
      await pruneUnverifiedRegistrations(fastify, {
        userIds: ids,
        batchSize: 1,
      }),
    ).toBe(3);
  });

  it("keeps a stale unverified user without a Person", async () => {
    const user = await fastify.db.userRepository.save(
      new User({
        email: `prune-no-person-${suffix}@example.com`,
        password: await hashPassword("test_password"),
        role: UserRole.AGENT,
        isActive: false,
        language: "en",
        timezone: "CET",
      }),
    );
    userIds.push(user.id);
    await fastify.db.userRepository.update(
      { id: user.id },
      { createdAt: stale() },
    );

    expect(
      await pruneUnverifiedRegistrations(fastify, { userIds: [user.id] }),
    ).toBe(0);
    expect(await userExists(user.id)).toBe(true);
  });
});
