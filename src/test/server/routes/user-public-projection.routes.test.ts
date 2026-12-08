import { FastifyInstance } from "fastify";
import { UserRole } from "need4deed-sdk";
import { ILike } from "typeorm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accessCookieName, emailFromContact } from "../../../config/constants";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "test_password";
const PUBLIC_KEYS = [
  "avatarUrl",
  "firstName",
  "fullName",
  "id",
  "isActive",
  "personId",
  "role",
];

describe("GET /user for non-staff callers", () => {
  let fastify: FastifyInstance;
  const cookies: Partial<Record<UserRole, string>> = {};
  let coordinator: User;
  const suffix = randomNumericSuffix();
  const lastName = `Projection${suffix}`;
  const createdUserIds: number[] = [];
  const createdPersonIds: number[] = [];

  async function createAccount(role: UserRole, email: string, isActive = true) {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: role, lastName }),
    );
    createdPersonIds.push(person.id);
    const user = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role,
        isActive,
        personId: person.id,
      }),
    );
    createdUserIds.push(user.id);
    return user;
  }

  async function login(email: string): Promise<string> {
    const response = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    const cookie = response.cookies.find(
      ({ name }) => name === accessCookieName,
    );
    if (!cookie) {
      throw new Error("login failed");
    }
    return cookie.value;
  }

  function get(
    url: string,
    role: UserRole,
    query: Record<string, string> = {},
  ) {
    return fastify.inject({
      method: "GET",
      url,
      query,
      cookies: { [accessCookieName]: cookies[role]! },
    });
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    for (const role of [UserRole.ADMIN, UserRole.AGENT, UserRole.VOLUNTEER]) {
      const user = await createAccount(
        role,
        `user-projection-${role}-${suffix}@test.need4deed.org`,
      );
      cookies[role] = await login(user.email);
    }
    coordinator = await createAccount(
      UserRole.COORDINATOR,
      `user-projection-coordinator-${suffix}@test.need4deed.org`,
    );
  });

  afterAll(async () => {
    await fastify.db.userRepository.delete(createdUserIds);
    await fastify.db.personRepository.delete(createdPersonIds);
    await fastify.close();
  });

  it.each([UserRole.AGENT, UserRole.VOLUNTEER])(
    "lists staff to %s callers without contact or account details",
    async (role) => {
      const response = await get("/user", role, {
        role: UserRole.COORDINATOR,
        search: lastName,
      });
      expect(response.statusCode, response.body).toBe(200);
      const [user] = response.json().data;
      expect(user.id).toBe(coordinator.id);
      expect(Object.keys(user).sort()).toEqual(PUBLIC_KEYS);
      expect(response.body).not.toContain("@test.need4deed.org");
    },
  );

  it("does not match a non-staff caller's search on email", async () => {
    const byEmail = await get("/user", UserRole.AGENT, {
      search: coordinator.email,
    });
    expect(byEmail.json().data).toEqual([]);
  });

  it("still gives staff the full account", async () => {
    const response = await get("/user", UserRole.ADMIN, {
      search: coordinator.email,
    });
    expect(response.statusCode, response.body).toBe(200);
    const [user] = response.json().data;
    expect(user).toMatchObject({
      id: coordinator.id,
      email: coordinator.email,
      isoCode: expect.any(String),
    });
  });

  describe("GET /user/contact", () => {
    let hasRealContact = false;

    beforeAll(async () => {
      const existing = await fastify.db.userRepository.findOne({
        where: { email: ILike(emailFromContact) },
        relations: ["person"],
      });
      if (existing?.person?.lastName?.startsWith("Projection")) {
        await fastify.db.userRepository.delete(existing.id);
        await fastify.db.personRepository.delete(existing.person.id);
      } else if (existing) {
        hasRealContact = true;
      }
    });

    beforeEach(({ skip }) => {
      if (hasRealContact) {
        skip(`${emailFromContact} is a real account in this DB`);
      }
    });

    let contact: User | undefined;

    async function setContact(isActive?: boolean) {
      if (isActive === undefined) {
        if (contact) {
          await fastify.db.userRepository.delete(contact.id);
          contact = undefined;
        }
        return;
      }
      contact ??= await createAccount(UserRole.ADMIN, emailFromContact);
      await fastify.db.userRepository.update(contact.id, { isActive });
    }

    it("answers 404 while there is no contact account", async () => {
      await setContact();
      const response = await get("/user/contact", UserRole.AGENT);
      expect(response.statusCode, response.body).toBe(404);
    });

    it("answers 404 when the contact account is inactive", async () => {
      await setContact(false);
      const response = await get("/user/contact", UserRole.AGENT);
      expect(response.statusCode, response.body).toBe(404);
    });

    it("gives the contact account to any signed-in user, without its email", async () => {
      await setContact(true);
      const response = await get("/user/contact", UserRole.VOLUNTEER);
      expect(response.statusCode, response.body).toBe(200);
      const body = response.json().data;
      expect(Object.keys(body).sort()).toEqual(PUBLIC_KEYS);
      expect(body.personId).toEqual(expect.any(Number));
      expect(response.body).not.toContain(emailFromContact);
    });
  });

  it("requires a signed-in user for GET /user/contact", async () => {
    const response = await fastify.inject({
      method: "GET",
      url: "/user/contact",
    });
    expect(response.statusCode).toBe(401);
  });
});
