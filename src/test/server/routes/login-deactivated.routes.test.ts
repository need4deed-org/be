import { FastifyInstance } from "fastify";
import { UserRole } from "need4deed-sdk";
import { In } from "typeorm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "test_password";

describe("POST /auth/login — inactive accounts", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const userIds: number[] = [];
  const personIds: number[] = [];

  async function makeUser(name: string, deactivated: boolean) {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Login", lastName: name }),
    );
    personIds.push(person.id);
    const user = await fastify.db.userRepository.save(
      new User({
        email: `login-${name}-${suffix}@example.com`,
        password: await hashPassword(PASSWORD),
        role: UserRole.VOLUNTEER,
        isActive: false,
        deactivatedAt: deactivated ? new Date() : null,
        language: "en",
        timezone: "CET",
        personId: person.id,
      }),
    );
    userIds.push(user.id);
    return user;
  }

  const login = (email: string, password: string) =>
    fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password },
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete({ id: In(userIds) });
    await fastify.db.personRepository.delete({ id: In(personIds) });
    await fastify.close();
  });

  it("tells a deactivated user with the right password that the account is deactivated", async () => {
    const user = await makeUser("deactivated", true);

    const res = await login(user.email, PASSWORD);

    expect(res.statusCode).toBe(409);
    expect(res.json()).toMatchObject({ error: "AccountDeactivatedError" });
  });

  it("says nothing about deactivation without the right password", async () => {
    const user = await makeUser("deactivated-wrong", true);

    const res = await login(user.email, "wrong_password");

    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({
      error: "UnauthenticatedError",
      message: "Bad credentials.",
    });
  });

  it("says nothing about an unverified account without the right password", async () => {
    const user = await makeUser("unverified-wrong", false);

    expect((await login(user.email, "wrong_password")).statusCode).toBe(401);
  });

  it("keeps the not-active answer for an unverified user", async () => {
    const user = await makeUser("unverified", false);

    expect((await login(user.email, PASSWORD)).statusCode).toBe(403);
  });
});
