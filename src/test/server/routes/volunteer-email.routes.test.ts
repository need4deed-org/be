import { FastifyInstance } from "fastify";
import { ContactMethodType, ContactType, UserRole } from "need4deed-sdk";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { accessCookieName } from "../../../config/constants";
import Deal from "../../../data/entity/deal.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

describe("free-text emails from the volunteer tracker", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();
  const persons: Person[] = [];
  const volunteers: Volunteer[] = [];
  const cookies: Partial<Record<UserRole, string>> = {};
  let coordinator: User;
  let volunteer: Volunteer;
  let volunteerEmail: string;
  let volunteerWithoutEmail: Volunteer;

  const login = async (role: UserRole) => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Email", lastName: `${role}${suffix}` }),
    );
    persons.push(person);
    const email = `volunteer-email-${role}-${suffix}@test.need4deed.org`;
    const user = await fastify.db.userRepository.save(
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
    cookies[role] = res.cookies.find((c) => c.name === accessCookieName)
      ?.value as string;
    return user;
  };

  const createVolunteer = async (email: string | null) => {
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    const person = await fastify.db.personRepository.save(
      new Person({
        firstName: "Tracked",
        lastName: `Volunteer ${suffix}`,
        email,
      }),
    );
    persons.push(person);
    const created = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: person.id }),
    );
    volunteers.push(created);
    return created;
  };

  const send = (
    volunteerId: number,
    payload: object,
    role: UserRole = UserRole.COORDINATOR,
  ) =>
    fastify.inject({
      method: "POST",
      url: `/volunteer/${volunteerId}/email`,
      payload,
      cookies: { [accessCookieName]: cookies[role] as string },
    });

  const readEmail = (communicationId: number, role = UserRole.COORDINATOR) =>
    fastify.inject({
      method: "GET",
      url: `/communication/${communicationId}/email`,
      cookies: { [accessCookieName]: cookies[role] as string },
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    coordinator = await login(UserRole.COORDINATOR);
    await login(UserRole.AGENT);
    volunteerEmail = `tracked-${suffix}@test.need4deed.org`;
    volunteer = await createVolunteer(volunteerEmail);
    volunteerWithoutEmail = await createVolunteer(null);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    for (const { id, dealId } of volunteers) {
      await fastify.db.communicationRepository.delete({ volunteerId: id });
      await fastify.db.volunteerRepository.delete({ id });
      await fastify.db.dealRepository.delete({ id: dealId });
    }
    for (const { id } of persons) {
      await fastify.db.userRepository.delete({ personId: id });
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.close();
  });

  it("sends the email, logs a normal email row and keeps its text", async () => {
    const emailFreeText = vi
      .spyOn(fastify.notify, "emailFreeText")
      .mockResolvedValue();

    const res = await send(volunteer.id, {
      subject: "Kurze Frage",
      text: "Hallo,\nhast Du nächste Woche Zeit?",
    });

    expect(res.statusCode).toBe(201);
    const row = res.json().data;
    expect(row).toMatchObject({
      contactType: ContactType.TEXT_EMAIL,
      contactMethod: ContactMethodType.EMAIL,
      volunteerId: volunteer.id,
      userId: coordinator.id,
      email: { subject: "Kurze Frage", direction: "sent" },
    });
    expect(row.communicationType).toBeUndefined();

    const sent = emailFreeText.mock.calls[0][0];
    expect(sent).toMatchObject({
      to: volunteerEmail,
      subject: "Kurze Frage",
      text: "Hallo,\nhast Du nächste Woche Zeit?",
    });
    expect(sent.messageId).toMatch(/^<[0-9a-f-]+@[^>]+>$/);

    const stored = await fastify.db.emailMessageRepository.findOneByOrFail({
      communicationId: row.id,
    });
    expect(stored.messageId).toBe(sent.messageId);

    const list = await fastify.inject({
      method: "GET",
      url: `/volunteer/${volunteer.id}/communication`,
      cookies: { [accessCookieName]: cookies[UserRole.COORDINATOR] as string },
    });
    const listed = list
      .json()
      .data.find((c: { id: number }) => c.id === row.id);
    expect(listed.email).toEqual({ subject: "Kurze Frage", direction: "sent" });

    const opened = await readEmail(row.id);
    expect(opened.statusCode).toBe(200);
    expect(opened.json().data).toMatchObject({
      communicationId: row.id,
      direction: "sent",
      subject: "Kurze Frage",
      text: "Hallo,\nhast Du nächste Woche Zeit?",
      to: [volunteerEmail],
      cc: [],
    });
  });

  it("logs nothing when sending fails", async () => {
    vi.spyOn(fastify.notify, "emailFreeText").mockRejectedValue(
      new Error("smtp down"),
    );

    const res = await send(volunteer.id, {
      subject: "Nicht gesendet",
      text: "Text",
    });

    expect(res.statusCode).toBe(500);
    const left = await fastify.db.emailMessageRepository.findOneBy({
      subject: "Nicht gesendet",
    });
    expect(left).toBeNull();
  });

  it.each([
    [{ subject: " ", text: "Text" }, "blank_subject"],
    [{ subject: "Betreff", text: "  " }, "blank_text"],
  ])("refuses %j with %s", async (payload, code) => {
    const emailFreeText = vi.spyOn(fastify.notify, "emailFreeText");
    const res = await send(volunteer.id, payload);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe(code);
    expect(emailFreeText).not.toHaveBeenCalled();
  });

  it("refuses a volunteer without an email address", async () => {
    const res = await send(volunteerWithoutEmail.id, {
      subject: "Betreff",
      text: "Text",
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe("no_email_address");
  });

  it("refuses when this environment can't send", async () => {
    vi.spyOn(fastify.notify, "isFreeTextEmailConfigured").mockReturnValue(
      false,
    );
    const res = await send(volunteer.id, { subject: "Betreff", text: "Text" });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe("not_configured");
  });

  it("is for coordinators only, for sending and for reading", async () => {
    vi.spyOn(fastify.notify, "emailFreeText").mockResolvedValue();
    const sent = await send(volunteer.id, { subject: "Intern", text: "Text" });
    const id = sent.json().data.id;

    expect(
      (await send(volunteer.id, { subject: "x", text: "y" }, UserRole.AGENT))
        .statusCode,
    ).toBe(403);
    expect((await readEmail(id, UserRole.AGENT)).statusCode).toBe(403);
  });

  it("doesn't show email subjects to the volunteer in their own tracker", async () => {
    vi.spyOn(fastify.notify, "emailFreeText").mockResolvedValue();
    await send(volunteer.id, { subject: "Nur intern", text: "Text" });
    const email = `volunteer-self-${suffix}@test.need4deed.org`;
    await fastify.db.userRepository.save(
      new User({
        email,
        password: await hashPassword(PASSWORD),
        role: UserRole.VOLUNTEER,
        isActive: true,
        personId: volunteer.personId,
      }),
    );
    const login = await fastify.inject({
      method: "POST",
      url: "/auth/login",
      payload: { email, password: PASSWORD },
    });
    const res = await fastify.inject({
      method: "GET",
      url: `/volunteer/${volunteer.id}/communication`,
      cookies: {
        [accessCookieName]: login.cookies.find(
          (c) => c.name === accessCookieName,
        )?.value as string,
      },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.length).toBeGreaterThan(0);
    expect(
      res.json().data.every((c: { email?: unknown }) => c.email === undefined),
    ).toBe(true);
  });

  it("answers 404 for a row without an email", async () => {
    const row = await fastify.db.communicationRepository.save({
      contactType: ContactType.CALL,
      contactMethod: ContactMethodType.PHONE,
      volunteerId: volunteer.id,
      userId: coordinator.id,
    });
    expect((await readEmail(row.id)).statusCode).toBe(404);
  });
});
