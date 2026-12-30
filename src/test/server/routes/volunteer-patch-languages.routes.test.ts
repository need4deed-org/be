import { FastifyInstance } from "fastify";
import { LangProficiency, LangPurpose, UserRole } from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import Deal from "../../../data/entity/deal.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import DealLanguage from "../../../data/entity/m2m/deal-language";
import Person from "../../../data/entity/person.entity";
import Language from "../../../data/entity/profile/language.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

describe("PATCH /volunteer/:id languages validation", () => {
  let fastify: FastifyInstance;
  let language: Language;
  let deal: Deal;
  let person: Person;
  let volunteer: Volunteer;
  let coordinatorPerson: Person;
  let cookies: Record<string, string>;

  const patch = (languages: unknown[]) =>
    fastify.inject({
      method: "PATCH",
      url: `/volunteer/${volunteer.id}`,
      cookies,
      payload: { languages },
    });

  const storedPurposes = async () =>
    (
      await dataSource.getRepository(DealLanguage).findBy({ dealId: deal.id })
    ).map(({ purpose }) => purpose);

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    const suffix = randomNumericSuffix();

    language = await fastify.db.languageRepository.findOneByOrFail({
      isoCode: "de",
    });
    deal = await fastify.db.dealRepository.save(
      new Deal({
        type: DealType.VOLUNTEER,
        postcodeId: (await firstSeeded(dataSource.getRepository(Postcode))).id,
      }),
    );
    person = await fastify.db.personRepository.save(
      new Person({ firstName: "Lang", lastName: `Volunteer-${suffix}` }),
    );
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: person.id }),
    );

    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Lang", lastName: `Coordinator-${suffix}` }),
    );
    const email = `coordinator-lang-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );
    const login = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    const cookie = login.cookies.find((c) => c.name === accessCookieName);
    cookies = { [accessCookieName]: cookie!.value };
  });

  afterAll(async () => {
    await dataSource.getRepository(DealLanguage).delete({ dealId: deal.id });
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.volunteerRepository.delete({ id: volunteer.id });
    await fastify.db.dealRepository.delete({ id: deal.id });
    await fastify.db.personRepository.delete({
      id: coordinatorPerson.id,
    });
    await fastify.db.personRepository.delete({ id: person.id });
    await fastify.close();
  });

  it("400s an unknown purpose before touching the database", async () => {
    const res = await patch([
      {
        id: language.id,
        title: language.title,
        proficiency: LangProficiency.FLUENT,
        purpose: "bogus",
      },
    ]);

    expect(res.statusCode).toBe(400);
    expect(res.json().message).not.toMatch(/not updated/);
  });

  it.each([LangPurpose.TRANSLATION, LangPurpose.RECIPIENT])(
    "400s the opportunity-only purpose %s",
    async (purpose) => {
      const before = await storedPurposes();
      const res = await patch([
        {
          id: language.id,
          title: language.title,
          proficiency: LangProficiency.FLUENT,
          purpose,
        },
      ]);

      expect(res.statusCode).toBe(400);
      expect(await storedPurposes()).toEqual(before);
    },
  );

  it("saves a general language and returns its purpose", async () => {
    const res = await patch([
      {
        id: language.id,
        title: language.title,
        proficiency: LangProficiency.FLUENT,
        purpose: LangPurpose.GENERAL,
        unexpected: "dropped",
      },
    ]);

    expect(res.statusCode).toBe(200);
    expect(await storedPurposes()).toEqual([LangPurpose.GENERAL]);

    const detail = await fastify.inject({
      url: `/volunteer/${volunteer.id}?language=en`,
      cookies,
    });
    expect(detail.statusCode).toBe(200);
    expect(detail.json().data.languages).toEqual([
      expect.objectContaining({
        id: language.id,
        proficiency: LangProficiency.FLUENT,
        purpose: LangPurpose.GENERAL,
      }),
    ]);
  });

  it("defaults an omitted purpose to general", async () => {
    const res = await patch([{ id: language.id, title: language.title }]);

    expect(res.statusCode).toBe(200);
    expect(await storedPurposes()).toEqual([LangPurpose.GENERAL]);
  });
});
