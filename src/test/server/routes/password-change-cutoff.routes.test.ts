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

const PASSWORD = "old_password_1";
const NEW_PASSWORD = "new_password_1";

describe("password change ends earlier sessions", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const personIds: number[] = [];

  async function makeUser(name: string) {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Cutoff", lastName: name }),
    );
    personIds.push(person.id);
    return fastify.db.userRepository.save(
      new User({
        email: `cutoff-${name}-${suffix}@test.need4deed.org`,
        password: await hashPassword(PASSWORD),
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: person.id,
      }),
    );
  }

  async function login(email: string, password = PASSWORD) {
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password },
    });
    expect(res.statusCode).toBe(200);
    return res.cookies.find((c) => c.name === accessCookieName)!.value;
  }

  const me = (cookie: string) =>
    fastify.inject({
      method: "GET",
      url: "/user/me",
      cookies: { [accessCookieName]: cookie },
    });

  const waitNextSecond = () =>
    new Promise((done) => setTimeout(done, 1100 - (Date.now() % 1000)));

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ personId: In(personIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.close();
  });

  it("change-password voids other sessions' access tokens and hands the caller fresh ones", async () => {
    const user = await makeUser("change");
    const other = await login(user.email);
    const current = await login(user.email);
    await waitNextSecond();
    await waitNextSecond();

    const changed = await fastify.inject({
      method: "POST",
      url: "/auth/password-change",
      payload: { password: PASSWORD, newPassword: NEW_PASSWORD },
      cookies: { [accessCookieName]: current },
    });

    expect(changed.statusCode).toBe(200);
    const fresh = changed.cookies.find((c) => c.name === accessCookieName);
    expect(fresh?.value).toBeTruthy();
    expect((await me(fresh!.value)).statusCode).toBe(200);
    expect((await me(other)).statusCode).toBe(401);
    expect((await me(current)).statusCode).toBe(401);
  });
});
