import { FastifyInstance } from "fastify";
import { UserRole } from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "right_password";

const { failSession } = vi.hoisted(() => ({ failSession: { on: false } }));
vi.mock(
  "../../../server/utils/data/refresh-session",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../../server/utils/data/refresh-session")
      >();
    return {
      ...actual,
      createRefreshSession: (
        ...args: Parameters<typeof actual.createRefreshSession>
      ) =>
        failSession.on
          ? Promise.reject(new Error("db down"))
          : actual.createRefreshSession(...args),
    };
  },
);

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

  it("doesn't count successful logins", async () => {
    const email = await makeUser("regular");
    for (let i = 0; i < 25; i++) {
      expect((await login(email, PASSWORD, i)).statusCode).toBe(200);
    }
  });

  it("answers an unknown email exactly like an existing one, so the cap can't reveal accounts", async () => {
    const existing = await makeUser("enumerated");
    const unknown = `nobody-${suffix}@example.com`;
    const answers = [];
    for (const email of [existing, unknown]) {
      const failures = [];
      for (let i = 0; i < 20; i++) {
        failures.push(await login(email, "wrong", i));
      }
      const capped = await login(email, "wrong", 20);
      answers.push({
        failures: failures.map((res) => [res.statusCode, res.json()]),
        capped: [capped.statusCode, capped.json()],
        retryAfter: Number(capped.headers["retry-after"]) > 0,
      });
    }

    expect(answers[0].capped[0]).toBe(429);
    expect(answers[1]).toEqual(answers[0]);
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

  it("doesn't count logins that fail with a server error", async () => {
    const email = await makeUser("outage");
    failSession.on = true;
    try {
      for (let i = 0; i < 25; i++) {
        expect((await login(email, PASSWORD, i)).statusCode).toBe(500);
      }
    } finally {
      failSession.on = false;
    }

    expect((await login(email, PASSWORD, 25)).statusCode).toBe(200);
  });

  it("doesn't count logins rejected for an empty password", async () => {
    const email = await makeUser("empty");
    for (let i = 0; i < 25; i++) {
      expect((await login(email, "", i)).statusCode).toBe(400);
    }

    expect((await login(email, PASSWORD, 25)).statusCode).toBe(200);
  });
});
