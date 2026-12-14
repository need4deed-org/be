import { FastifyInstance } from "fastify";
import { EventN4DType, UserRole } from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import { dataSource } from "../../../data/data-source";
import EventTranslation from "../../../data/entity/event/event_translation.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { getRepository, hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";

const PASSWORD = "test_password";

function getCookie(
  cookies: { name: string; value: string }[],
  name: string,
): string {
  const cookie = cookies.find((c) => c.name === name)?.value;
  if (!cookie) {
    throw new Error(`Cookie ${name} not found in response`);
  }
  return cookie;
}

describe("PATCH /event/:id", () => {
  let fastify: FastifyInstance;

  let coordinatorPerson: Person;
  let coordinatorCookie: string;
  let volunteerPerson: Person;
  let volunteerCookie: string;

  const createdEventIds: number[] = [];

  const baseBody = {
    date: "2026-09-01T13:00:00+02:00",
    type: EventN4DType.PARTY,
    linkRSVP: "https://forms.example/rsvp",
    address: "Elsenstraße 87, Berlin",
  };

  async function createTestEvent(): Promise<number> {
    const res = await fastify.inject({
      method: "POST",
      url: "/event",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        ...baseBody,
        translations: [
          {
            language: "de",
            title: "Sommerfest",
            menuTitle: "Sommerfest",
            description: "Wir feiern zusammen.",
            shortDescription: "Wir feiern.",
          },
        ],
      },
    });
    const id = res.json().data.id;
    createdEventIds.push(id);
    return id;
  }

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    const suffix = `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
    const pwHash = await hashPassword(PASSWORD);

    coordinatorPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Coordinator" }),
    );
    await fastify.db.userRepository.save(
      new User({
        email: `coordinator-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.COORDINATOR,
        isActive: true,
        personId: coordinatorPerson.id,
      }),
    );
    const coordinatorLoginRes = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `coordinator-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    coordinatorCookie = getCookie(
      coordinatorLoginRes.cookies,
      accessCookieName,
    );

    volunteerPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Test", lastName: "Volunteer" }),
    );
    await fastify.db.userRepository.save(
      new User({
        email: `volunteer-${suffix}@test.need4deed.org`,
        password: pwHash,
        role: UserRole.VOLUNTEER,
        isActive: true,
        personId: volunteerPerson.id,
      }),
    );
    const volunteerLoginRes = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: {
        email: `volunteer-${suffix}@test.need4deed.org`,
        password: PASSWORD,
      },
    });
    volunteerCookie = getCookie(volunteerLoginRes.cookies, accessCookieName);
  });

  afterAll(async () => {
    const eventTranslationRepository = getRepository(
      dataSource,
      EventTranslation,
    );
    for (const id of createdEventIds) {
      await eventTranslationRepository.delete({ eventn4dId: id });
    }
    await fastify.db.eventRepository.delete(createdEventIds);
    await fastify.db.userRepository.delete({ personId: coordinatorPerson.id });
    await fastify.db.personRepository.delete({ id: coordinatorPerson.id });
    await fastify.db.userRepository.delete({ personId: volunteerPerson.id });
    await fastify.db.personRepository.delete({ id: volunteerPerson.id });
    await fastify.close();
  });

  it("updates structural fields only, leaving existing translations untouched", async () => {
    const id = await createTestEvent();

    const res = await fastify.inject({
      method: "PATCH",
      url: `/event/${id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { active: true },
    });

    expect(res.statusCode).toBe(204);

    const event = await fastify.db.eventRepository.findOneByOrFail({ id });
    expect(event.isActive).toBe(true);

    const translations = await getRepository(dataSource, EventTranslation).find(
      { where: { eventn4dId: id } },
    );
    expect(translations).toHaveLength(1);
    expect(translations[0].title).toBe("Sommerfest");
  });

  it("updates an existing language's translation in place", async () => {
    const id = await createTestEvent();

    const res = await fastify.inject({
      method: "PATCH",
      url: `/event/${id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        translations: [
          {
            language: "de",
            title: "Sommerfest (aktualisiert)",
            menuTitle: "Sommerfest",
            description: "Wir feiern zusammen.",
            shortDescription: "Wir feiern.",
          },
        ],
      },
    });

    expect(res.statusCode).toBe(204);

    const translations = await getRepository(dataSource, EventTranslation).find(
      { where: { eventn4dId: id } },
    );
    expect(translations).toHaveLength(1);
    expect(translations[0].title).toBe("Sommerfest (aktualisiert)");
  });

  it("accepts null optional translation fields as read back from GET", async () => {
    const id = await createTestEvent();

    const res = await fastify.inject({
      method: "PATCH",
      url: `/event/${id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        translations: [
          {
            language: "de",
            title: "Sommerfest",
            menuTitle: "Sommerfest",
            description: "Wir feiern zusammen.",
            shortDescription: "Wir feiern.",
            subTitle: null,
            time: null,
            locationComment: null,
            additionalTitle: null,
            outro: null,
            followUpText: null,
          },
        ],
      },
    });

    expect(res.statusCode).toBe(204);
    const [translation] = await getRepository(
      dataSource,
      EventTranslation,
    ).find({ where: { eventn4dId: id } });
    expect(translation.subtitle).toBeNull();
    expect(translation.locationComment).toBeNull();
  });

  const patchGermanTranslation = (id: number, extra: Record<string, unknown>) =>
    fastify.inject({
      method: "PATCH",
      url: `/event/${id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        translations: [
          {
            language: "de",
            title: "Sommerfest",
            menuTitle: "Sommerfest",
            description: "Wir feiern zusammen.",
            shortDescription: "Wir feiern.",
            ...extra,
          },
        ],
      },
    });

  const optionalTranslationInput = {
    subTitle: "Im Hof",
    time: "18:00",
    locationComment: "Eingang links",
    additionalTitle: "Mitbringen",
    additionalInfo: ["Becher"],
    outro: "Bis bald!",
    followUpText: "Danke fürs Kommen!",
  };
  const optionalTranslationStored = {
    subtitle: "Im Hof",
    timeStr: "18:00",
    locationComment: "Eingang links",
    additionalTitle: "Mitbringen",
    additionalInfo: ["Becher"],
    outro: "Bis bald!",
    followupText: "Danke fürs Kommen!",
  };

  it("keeps optional translation fields the request omits", async () => {
    const id = await createTestEvent();
    await patchGermanTranslation(id, optionalTranslationInput);

    const res = await patchGermanTranslation(id, {
      description: "Wir feiern zusammen im Hof.",
    });

    expect(res.statusCode).toBe(204);
    const translations = await getRepository(dataSource, EventTranslation).find(
      { where: { eventn4dId: id } },
    );
    expect(translations).toHaveLength(1);
    expect(translations[0]).toMatchObject({
      description: "Wir feiern zusammen im Hof.",
      ...optionalTranslationStored,
    });
  });

  it("clears optional translation fields sent as null", async () => {
    const id = await createTestEvent();
    await patchGermanTranslation(id, optionalTranslationInput);

    const res = await patchGermanTranslation(
      id,
      Object.fromEntries(
        Object.keys(optionalTranslationInput).map((key) => [key, null]),
      ),
    );

    expect(res.statusCode).toBe(204);
    const [translation] = await getRepository(
      dataSource,
      EventTranslation,
    ).find({ where: { eventn4dId: id } });
    expect(translation).toMatchObject(
      Object.fromEntries(
        Object.keys(optionalTranslationStored).map((key) => [key, null]),
      ),
    );
  });

  it("adds a new language's translation without touching the existing one", async () => {
    const id = await createTestEvent();

    const res = await fastify.inject({
      method: "PATCH",
      url: `/event/${id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        translations: [
          {
            language: "en",
            title: "Summer Party",
            menuTitle: "Summer Party",
            description: "We celebrate together.",
            shortDescription: "We celebrate.",
          },
        ],
      },
    });

    expect(res.statusCode).toBe(204);

    const translations = await getRepository(dataSource, EventTranslation).find(
      { where: { eventn4dId: id } },
    );
    expect(translations).toHaveLength(2);
    const de = translations.find((t) => t.title === "Sommerfest");
    const en = translations.find((t) => t.title === "Summer Party");
    expect(de).toBeDefined();
    expect(en).toBeDefined();
  });

  it("sets the sign-up question, and clears it with an empty one", async () => {
    const id = await createTestEvent();
    const patch = (signUpQuestion: string | null) =>
      fastify.inject({
        method: "PATCH",
        url: `/event/${id}`,
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: { signUpQuestion },
      });

    expect((await patch(" Bringst du etwas mit? ")).statusCode).toBe(204);
    expect(
      (await fastify.db.eventRepository.findOneByOrFail({ id })).signUpQuestion,
    ).toBe("Bringst du etwas mit?");

    expect((await patch("  ")).statusCode).toBe(204);
    expect(
      (await fastify.db.eventRepository.findOneByOrFail({ id })).signUpQuestion,
    ).toBeNull();
  });

  it("unlists and relists an event", async () => {
    const id = await createTestEvent();
    const patch = (listed: boolean) =>
      fastify.inject({
        method: "PATCH",
        url: `/event/${id}`,
        cookies: { [accessCookieName]: coordinatorCookie },
        payload: { listed },
      });

    expect((await patch(false)).statusCode).toBe(204);
    expect(
      (await fastify.db.eventRepository.findOneByOrFail({ id })).isListed,
    ).toBe(false);

    expect((await patch(true)).statusCode).toBe(204);
    expect(
      (await fastify.db.eventRepository.findOneByOrFail({ id })).isListed,
    ).toBe(true);
  });

  it("clears a nullable field via explicit null", async () => {
    const id = await createTestEvent();
    await fastify.inject({
      method: "PATCH",
      url: `/event/${id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { pic: "event.webp" },
    });

    const res = await fastify.inject({
      method: "PATCH",
      url: `/event/${id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { pic: null },
    });

    expect(res.statusCode).toBe(204);
    const event = await fastify.db.eventRepository.findOneByOrFail({ id });
    expect(event.pic).toBeNull();
  });

  it("rejects a non-coordinator", async () => {
    const id = await createTestEvent();

    const res = await fastify.inject({
      method: "PATCH",
      url: `/event/${id}`,
      cookies: { [accessCookieName]: volunteerCookie },
      payload: { active: true },
    });

    expect(res.statusCode).toBe(403);
  });

  it("404s a nonexistent id", async () => {
    const res = await fastify.inject({
      method: "PATCH",
      url: "/event/999999999",
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { active: true },
    });

    expect(res.statusCode).toBe(404);
  });

  it("rejects two translations for the same language", async () => {
    const id = await createTestEvent();

    const res = await fastify.inject({
      method: "PATCH",
      url: `/event/${id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: {
        translations: [
          {
            language: "en",
            title: "One",
            menuTitle: "One",
            description: "One.",
            shortDescription: "One.",
          },
          {
            language: "en",
            title: "Two",
            menuTitle: "Two",
            description: "Two.",
            shortDescription: "Two.",
          },
        ],
      },
    });

    expect(res.statusCode).toBe(400);
  });

  it("rejects a dateEnd that isn't after the (possibly unchanged) date", async () => {
    const id = await createTestEvent();

    const res = await fastify.inject({
      method: "PATCH",
      url: `/event/${id}`,
      cookies: { [accessCookieName]: coordinatorCookie },
      payload: { dateEnd: baseBody.date },
    });

    expect(res.statusCode).toBe(400);
  });

  // be#905 review: the upsert is a find-then-insert with no locking, so a
  // concurrent race could otherwise create two rows for one (event,
  // language) pair. This proves the DB-level backstop (not the app-level
  // duplicate-language check above, which only catches it within one
  // request) actually rejects that at the database.
  it("has a DB-level unique constraint on (event, language) backing the upsert", async () => {
    const id = await createTestEvent();
    const translationRepository = getRepository(dataSource, EventTranslation);
    const de = await translationRepository.findOneByOrFail({
      eventn4dId: id,
    });

    await expect(
      translationRepository.save(
        new EventTranslation({
          eventn4dId: id,
          languageId: de.languageId,
          title: "Duplicate",
          menuTitle: "Duplicate",
          description: "Duplicate.",
          shortDescription: "Duplicate.",
        }),
      ),
    ).rejects.toThrow();
  });
});
