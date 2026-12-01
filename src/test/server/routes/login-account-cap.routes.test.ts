import { FastifyInstance } from "fastify";
import { UserRole } from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "right_password";

describe("Login per-account cap", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const personIds: number[] = [];

  async function makeUser(name: string) {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Cap", lastName: name }),
    );
    personIds.push(person.id);
    const user = await fastify.db.userRepository.save(
      new User({
        email: `cap-${name}-${suffix}@test.need4deed.org`,
        password: await hashPassword(PASSWORD),
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: person.id,
      }),
    );
    return user.email;
  }

  const login = (email: string, password: string, i: number) =>
    fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password },
      remoteAddress: `198.51.100.${i}`,
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
  });

  afterAll(async () => {
    for (const id of personIds) {
      await fastify.db.userRepository.delete({ personId: id });
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.close();
  });

  it("blocks an account after 20 wrong passwords across IPs", async () => {
    const email = await makeUser("guessed");
    for (let i = 0; i < 20; i++) {
      expect((await login(email, "wrong", i)).statusCode).toBe(401);
    }
    const response = await login(email, "wrong", 20);
    expect(response.statusCode).toBe(429);
    expect(response.json().message).toBe("Rate limit exceeded");
  });

  it("doesn't count successful logins or unknown emails", async () => {
    const email = await makeUser("regular");
    for (let i = 0; i < 25; i++) {
      expect((await login(email, PASSWORD, i)).statusCode).toBe(200);
    }
    for (let i = 0; i < 25; i++) {
      expect(
        (await login(`nobody-${suffix}@example.com`, "x", i)).statusCode,
      ).toBe(401);
    }
  });

  it("holds a slot for every in-flight attempt, so parallel guesses can't pass the cap", async () => {
    const email = await makeUser("parallel");
    const statuses = (
      await Promise.all(
        Array.from({ length: 30 }, (_, i) => login(email, "wrong", i)),
      )
    ).map((res) => res.statusCode);

    expect(statuses.filter((status) => status === 401)).toHaveLength(20);
    expect(statuses.filter((status) => status === 429)).toHaveLength(10);
  });
});
