import { FastifyInstance } from "fastify";
import { UserRole } from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { signPasswordResetToken } from "../../../services/notify";
import { randomNumericSuffix } from "../../random";

describe("POST /auth/password-reset — single use", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const userIds: number[] = [];
  const personIds: number[] = [];

  async function makeUser(name: string): Promise<User> {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Reset", lastName: name }),
    );
    personIds.push(person.id);
    const user = await fastify.db.userRepository.save(
      new User({
        email: `reset-${name}-${suffix}@example.com`,
        password: await hashPassword("old_password"),
        role: UserRole.VOLUNTEER,
        isActive: true,
        language: "en",
        timezone: "CET",
        personId: person.id,
      }),
    );
    userIds.push(user.id);
    return user;
  }

  function reset(token: string, newPassword = "new_password_1") {
    return fastify.inject({
      method: "POST",
      url: "/auth/password-reset",
      payload: { token, newPassword },
    });
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    for (const id of userIds) {
      await fastify.db.userRepository.delete({ id });
    }
    for (const id of personIds) {
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.close();
  });

  it("accepts a token once", async () => {
    const token = signPasswordResetToken(fastify.jwt, await makeUser("once"));

    expect((await reset(token)).statusCode).toBe(200);
    expect((await reset(token, "new_password_2")).statusCode).toBe(400);
  });

  it("accepts a token once even when it is sent twice at the same time", async () => {
    const token = signPasswordResetToken(
      fastify.jwt,
      await makeUser("concurrent"),
    );

    const statuses = (
      await Promise.all([reset(token), reset(token, "new_password_2")])
    )
      .map((res) => res.statusCode)
      .sort();

    expect(statuses).toEqual([200, 400]);
  });

  it("voids the other token of a pair once one is used", async () => {
    const user = await makeUser("pair");
    const first = signPasswordResetToken(fastify.jwt, user);
    const second = signPasswordResetToken(fastify.jwt, user);

    expect((await reset(first)).statusCode).toBe(200);
    expect((await reset(second, "new_password_2")).statusCode).toBe(400);
  });

  it("voids a token issued before the password changed some other way", async () => {
    const user = await makeUser("changed");
    const token = signPasswordResetToken(fastify.jwt, user);
    await fastify.db.userRepository.update(
      { id: user.id },
      { password: await hashPassword("changed_elsewhere") },
    );

    expect((await reset(token)).statusCode).toBe(400);
  });

  it("rejects a reset token without the password fingerprint", async () => {
    const user = await makeUser("legacy-token");
    const token = fastify.jwt.sign({
      id: user.id,
      email: user.email,
      type: "reset",
    });

    expect((await reset(token)).statusCode).toBe(400);
  });
});
