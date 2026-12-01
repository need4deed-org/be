import { FastifyInstance } from "fastify";
import { UserRole } from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "test_password";

describe("POST /person is for coordinators", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const personIds: number[] = [];
  const cookies: Partial<Record<UserRole, string>> = {};

  const create = (cookie?: string) =>
    fastify.inject({
      method: "POST",
      url: "/person",
      payload: { firstName: "Created", lastName: `Person${suffix}` },
      ...(cookie ? { cookies: { [accessCookieName]: cookie } } : {}),
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    for (const role of [UserRole.COORDINATOR, UserRole.AGENT]) {
      const person = await fastify.db.personRepository.save(
        new Person({ firstName: "Caller", lastName: `${role}${suffix}` }),
      );
      personIds.push(person.id);
      const email = `person-create-${role}-${suffix}@test.need4deed.org`;
      await fastify.db.userRepository.save(
        new User({
          email,
          password: await hashPassword(PASSWORD),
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
      cookies[role] = res.cookies.find(
        (c) => c.name === accessCookieName,
      )!.value;
    }
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.db.personRepository.delete({ lastName: `Person${suffix}` });
    await fastify.close();
  });

  it("refuses an anonymous caller", async () => {
    expect((await create()).statusCode).toBe(401);
  });

  it("refuses a non-staff caller", async () => {
    expect((await create(cookies[UserRole.AGENT])).statusCode).toBe(403);
  });

  it("lets a coordinator create a person", async () => {
    expect((await create(cookies[UserRole.COORDINATOR])).statusCode).toBe(201);
  });
});
