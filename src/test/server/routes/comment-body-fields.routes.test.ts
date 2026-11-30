import { FastifyInstance } from "fastify";
import { EntityTableName, UserRole } from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { getPostcode, hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";

const PASSWORD = "test_password";

describe("comment POST/PATCH accept only their own fields", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const personIds: number[] = [];
  const commentIds: number[] = [];
  const cookies: Record<string, string> = {};
  const userIds: Record<string, number> = {};

  async function makeCoordinator(key: string) {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: key, lastName: `Body${suffix}` }),
    );
    personIds.push(person.id);
    const email = `${key.toLowerCase()}-body-${suffix}@test.need4deed.org`;
    const user = await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: person.id,
      }),
    );
    userIds[key] = user.id;
    const res = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    cookies[key] = res.cookies.find((c) => c.name === accessCookieName)!.value;
  }

  async function postComment(as: string, payload: Record<string, unknown>) {
    const res = await fastify.inject({
      method: "POST",
      url: "/comment",
      cookies: { [accessCookieName]: cookies[as] },
      payload,
    });
    if (res.statusCode === 201) {
      commentIds.push(res.json().data.id);
    }
    return res;
  }

  const commentOf = (id: number) =>
    fastify.db.commentRepository.findOneOrFail({
      where: { id },
      relations: ["user"],
    });

  let base: { entityType: EntityTableName; entityId: number };
  let volunteerId: number;
  let dealId: number;

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    vi.spyOn(fastify.notify, "emailTagged").mockResolvedValue(undefined);
    vi.spyOn(fastify.notify, "tagged").mockResolvedValue(undefined);
    await makeCoordinator("Cora");
    await makeCoordinator("Mal");
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Commented", lastName: `Body${suffix}` }),
    );
    personIds.push(person.id);
    const postcode = await getPostcode("10115");
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    dealId = deal.id;
    const volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ personId: person.id, dealId: deal.id }),
    );
    volunteerId = volunteer.id;
    base = { entityType: EntityTableName.VOLUNTEER, entityId: volunteer.id };
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (commentIds.length) {
      await fastify.db.commentRepository.delete(commentIds);
    }
    await fastify.db.volunteerRepository.delete({ id: volunteerId });
    await fastify.db.dealRepository.delete({ id: dealId });
    for (const id of personIds) {
      await fastify.db.userRepository.delete({ personId: id });
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.close();
  });

  it("creates a new comment and never overwrites or re-authors another one via POST", async () => {
    const victim = await postComment("Cora", { ...base, text: "original" });
    expect(victim.statusCode).toBe(201);
    const victimId = victim.json().data.id;

    const res = await postComment("Mal", {
      ...base,
      id: victimId,
      text: "overwritten",
      user: { id: userIds.Mal },
      createdAt: "2020-01-01T00:00:00.000Z",
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().data.id).not.toBe(victimId);
    const kept = await commentOf(victimId);
    expect(kept.text).toBe("original");
    expect(kept.user.id).toBe(userIds.Cora);
  });

  it("changes only the own comment's text via PATCH", async () => {
    const own = await postComment("Mal", { ...base, text: "mine" });
    const other = await postComment("Cora", { ...base, text: "theirs" });
    const ownId = own.json().data.id;
    const otherId = other.json().data.id;

    const res = await fastify.inject({
      method: "PATCH",
      url: `/comment/${ownId}`,
      cookies: { [accessCookieName]: cookies.Mal },
      payload: {
        id: otherId,
        text: "edited",
        user: { id: userIds.Cora },
        entityId: 9999,
      },
    });

    expect(res.statusCode).toBe(200);
    const edited = await commentOf(ownId);
    expect(edited).toMatchObject({ text: "edited", entityId: volunteerId });
    expect(edited.user.id).toBe(userIds.Mal);
    const untouched = await commentOf(otherId);
    expect(untouched.text).toBe("theirs");
    expect(untouched.user.id).toBe(userIds.Cora);
  });

  it.each([
    ["no text", () => ({ ...base })],
    ["no entityType", () => ({ text: "x", entityId: base.entityId })],
    ["no entityId", () => ({ text: "x", entityType: base.entityType })],
    [
      "an unknown entityType",
      () => ({ ...base, text: "x", entityType: "post" }),
    ],
    ["a fractional entityId", () => ({ ...base, text: "x", entityId: 1.5 })],
    [
      "an out-of-range tagged id",
      () => ({ ...base, text: "x", taggedPersonIds: [9999999999] }),
    ],
  ])("rejects a POST with %s", async (_case, payload) => {
    expect((await postComment("Cora", payload())).statusCode).toBe(400);
  });
});
