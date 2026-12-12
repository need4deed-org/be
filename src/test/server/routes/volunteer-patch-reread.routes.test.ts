import { FastifyInstance } from "fastify";
import { OpportunityType, UserRole } from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accessCookieName } from "../../../config/constants";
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

describe("PATCH /volunteer/:id when the re-read comes back empty", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const personIds: number[] = [];
  let dealId: number;
  let volunteer: Volunteer;
  let cookie: string;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const volunteerPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Volunteer", lastName: `Reread${suffix}` }),
    );
    const coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Coordinator", lastName: `Reread${suffix}` }),
    );
    personIds.push(volunteerPerson.id, coordinatorPerson.id);

    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    dealId = deal.id;
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId, personId: volunteerPerson.id }),
    );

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
    await fastify.db.volunteerRepository.delete({ id: volunteer.id });
    await fastify.db.dealRepository.delete({ id: dealId });
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.close();
  });

  it("answers 200 without data, since the patch is already saved", async () => {
    emptyReread.on = true;
    try {
      const res = await fastify.inject({
        method: "PATCH",
        url: `/volunteer/${volunteer.id}`,
        cookies: { [accessCookieName]: cookie },
        payload: { statusTypes: [OpportunityType.EVENTS] },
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
});
