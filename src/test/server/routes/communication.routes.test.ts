import { FastifyInstance } from "fastify";
import {
  AgentEngagementStatusType,
  CommunicationType,
  ContactMethodType,
  ContactType,
  OpportunityStatusType,
  OpportunityType,
  UserRole,
  VolunteerStateCommunicationType,
} from "need4deed-sdk";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { accessCookieName } from "../../../config/constants";
import Communication from "../../../data/entity/communication.entity";
import Deal from "../../../data/entity/deal.entity";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import { createServer } from "../../../server";
import { berlinDateOf } from "../../../services/jobs/berlin-dates";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

const PASSWORD = "test_password";

describe("communication routes", () => {
  let fastify: FastifyInstance;
  const suffix = randomNumericSuffix();

  let agent: Agent;
  let opportunity: Opportunity;
  const persons: Person[] = [];
  let user: User;
  let otherUser: User;
  let cookie: string;
  let adminCookie: string;
  let volunteer: Volunteer;

  const createUser = async (lastName: string, role: UserRole) => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Communication", lastName }),
    );
    persons.push(person);
    const email = `communication-${lastName.toLowerCase()}-${suffix}@test.need4deed.org`;
    const created = await fastify.db.userRepository.save(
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
    const userCookie = res.cookies.find((c) => c.name === accessCookieName)
      ?.value as string;
    return { user: created, cookie: userCookie };
  };

  const createOther = (userId?: number) =>
    fastify.db.communicationRepository.save(
      new Communication({
        agentId: agent.id,
        userId,
        contactType: ContactType.OTHER,
        contactMethod: ContactMethodType.EMAIL,
        communicationType: CommunicationType.STATUS_UPDATE,
      }),
    );

  const patch = (id: number, payload: object, as = cookie) =>
    fastify.inject({
      method: "PATCH",
      url: `/communication/${id}`,
      payload,
      cookies: { [accessCookieName]: as },
    });

  const remove = (id: number, as = cookie) =>
    fastify.inject({
      method: "DELETE",
      url: `/communication/${id}`,
      cookies: { [accessCookieName]: as },
    });

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();

    agent = await fastify.db.agentRepository.save(
      new Agent({
        title: `Communication Agent ${suffix}`,
        engagementStatus: AgentEngagementStatusType.ACTIVE,
      }),
    );
    opportunity = await fastify.db.opportunityRepository.save(
      new Opportunity({
        title: `Communication Opportunity ${suffix}`,
        type: OpportunityType.REGULAR,
        status: OpportunityStatusType.NEW,
        agentId: agent.id,
      }),
    );
    ({ user, cookie } = await createUser("Coordinator", UserRole.COORDINATOR));
    ({ user: otherUser } = await createUser("Other", UserRole.COORDINATOR));
    ({ cookie: adminCookie } = await createUser("Admin", UserRole.ADMIN));
    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    const volunteerPerson = await fastify.db.personRepository.save(
      new Person({ firstName: "Briefed", lastName: `Volunteer ${suffix}` }),
    );
    persons.push(volunteerPerson);
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: volunteerPerson.id }),
    );
  });

  afterAll(async () => {
    await fastify.db.communicationRepository.delete({
      volunteerId: volunteer.id,
    });
    await fastify.db.volunteerRepository.delete({ id: volunteer.id });
    await fastify.db.dealRepository.delete({ id: volunteer.dealId });
    await fastify.db.communicationRepository.delete({ agentId: agent.id });
    await fastify.db.communicationRepository.delete({
      opportunityId: opportunity.id,
    });
    await fastify.db.opportunityRepository.delete({ id: opportunity.id });
    for (const { id } of persons) {
      await fastify.db.userRepository.delete({ personId: id });
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.db.agentRepository.delete({ id: agent.id });
    await fastify.close();
  });

  it("clears communicationType when it's sent as null", async () => {
    const communication = await createOther();

    const res = await patch(communication.id, {
      contactType: ContactType.TEXT_EMAIL,
      communicationType: null,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.communicationType).toBeUndefined();
    const stored = await fastify.db.communicationRepository.findOneByOrFail({
      id: communication.id,
    });
    expect(stored.contactType).toBe(ContactType.TEXT_EMAIL);
    expect(stored.communicationType).toBeNull();
  });

  it.each(["", false, 0])(
    "rejects communicationType %j instead of clearing it",
    async (value) => {
      const communication = await createOther();

      const res = await patch(communication.id, { communicationType: value });

      expect(res.statusCode).toBe(400);
      const stored = await fastify.db.communicationRepository.findOneByOrFail({
        id: communication.id,
      });
      expect(stored.communicationType).toBe(CommunicationType.STATUS_UPDATE);
    },
  );

  it("sets any CommunicationType the sdk defines", async () => {
    const communication = await createOther();

    const res = await patch(communication.id, {
      communicationType: CommunicationType.CGC_APPLICATION_EMAIL,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.communicationType).toBe(
      CommunicationType.CGC_APPLICATION_EMAIL,
    );
  });

  it("keeps communicationType when it's left out", async () => {
    const communication = await createOther();

    const res = await patch(communication.id, {
      contactMethod: ContactMethodType.PHONE,
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.communicationType).toBe(
      CommunicationType.STATUS_UPDATE,
    );
    const stored = await fastify.db.communicationRepository.findOneByOrFail({
      id: communication.id,
    });
    expect(stored.contactMethod).toBe(ContactMethodType.PHONE);
    expect(stored.communicationType).toBe(CommunicationType.STATUS_UPDATE);
  });

  it("ignores fields outside ApiCommunicationPatch", async () => {
    const communication = await createOther();

    const res = await patch(communication.id, {
      contactMethod: ContactMethodType.PHONE,
      id: communication.id + 1,
      agentId: null,
      volunteerId: 1,
      userId: 1,
    });

    expect(res.statusCode).toBe(200);
    const stored = await fastify.db.communicationRepository.findOneByOrFail({
      id: communication.id,
    });
    expect(stored.contactMethod).toBe(ContactMethodType.PHONE);
    expect(stored.agentId).toBe(agent.id);
    expect(stored.volunteerId).toBeNull();
    expect(stored.userId).toBeNull();
  });

  it("lets the author edit their own entry", async () => {
    const communication = await createOther(user.id);

    const res = await patch(communication.id, { communicationType: null });

    expect(res.statusCode).toBe(200);
  });

  it("forbids editing another coordinator's entry", async () => {
    const communication = await createOther(otherUser.id);

    const res = await patch(communication.id, { communicationType: null });

    expect(res.statusCode).toBe(403);
    const stored = await fastify.db.communicationRepository.findOneByOrFail({
      id: communication.id,
    });
    expect(stored.communicationType).toBe(CommunicationType.STATUS_UPDATE);
  });

  it("forbids deleting another coordinator's entry", async () => {
    const communication = await createOther(otherUser.id);

    expect((await remove(communication.id)).statusCode).toBe(403);
  });

  it("lets an admin edit and delete another coordinator's entry", async () => {
    const communication = await createOther(otherUser.id);

    const patched = await patch(
      communication.id,
      { communicationType: null },
      adminCookie,
    );
    const removed = await remove(communication.id, adminCookie);

    expect(patched.statusCode).toBe(200);
    expect(removed.statusCode).toBe(200);
  });

  it("edits an entry linked only to an opportunity", async () => {
    const communication = await fastify.db.communicationRepository.save(
      new Communication({
        opportunityId: opportunity.id,
        contactType: ContactType.TEXT_EMAIL,
        contactMethod: ContactMethodType.EMAIL,
        communicationType: CommunicationType.OPPORTUNITY_UPDATED,
      }),
    );

    const res = await patch(communication.id, { communicationType: null });

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject({ opportunityId: opportunity.id });
    expect(res.json().data).not.toHaveProperty("agentId");
  });

  it("updates the contact date", async () => {
    const communication = await createOther();
    const date = "2026-01-15T09:30:00.000Z";

    const res = await patch(communication.id, { date });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.date).toBe(date);
    const stored = await fastify.db.communicationRepository.findOneByOrFail({
      id: communication.id,
    });
    expect(stored.date.toISOString()).toBe(date);
  });

  it("defaults the contact date to now", async () => {
    const before = Date.now();

    const communication = await createOther();

    const stored = await fastify.db.communicationRepository.findOneByOrFail({
      id: communication.id,
    });
    expect(stored.date.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it("POST /agent/:id/communication stores the given contact date", async () => {
    const date = "2026-02-01T12:00:00.000Z";

    const res = await fastify.inject({
      method: "POST",
      url: `/agent/${agent.id}/communication`,
      payload: {
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.PHONE,
        date,
      },
      cookies: { [accessCookieName]: cookie },
    });

    expect(res.statusCode).toBe(200);
    const stored = await fastify.db.communicationRepository.findOneByOrFail({
      id: res.json().data.id,
    });
    expect(stored.date.toISOString()).toBe(date);
  });

  it("POST /agent/:id/communication responds with the created entry", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: `/agent/${agent.id}/communication`,
      payload: {
        contactType: ContactType.TEXT_EMAIL,
        contactMethod: ContactMethodType.EMAIL,
        date: new Date().toISOString(),
      },
      cookies: { [accessCookieName]: cookie },
    });

    expect(res.statusCode).toBe(200);
    const { data } = res.json();
    expect(data).toMatchObject({
      contactType: ContactType.TEXT_EMAIL,
      agentId: agent.id,
      userId: user.id,
    });
    expect(data).not.toHaveProperty("communicationType");
    expect(data).not.toHaveProperty("volunteerId");
  });

  it("POST /agent/:id/communication saves only the contact fields, not a note or another owner", async () => {
    const res = await fastify.inject({
      method: "POST",
      url: `/agent/${agent.id}/communication`,
      payload: {
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.PHONE,
        date: new Date().toISOString(),
        note: "Smuggled note",
        volunteerId: volunteer.id,
      },
      cookies: { [accessCookieName]: cookie },
    });

    expect(res.statusCode).toBe(200);
    expect(
      await fastify.db.communicationRepository.findOneByOrFail({
        id: res.json().data.id,
      }),
    ).toMatchObject({ note: null, volunteerId: null, agentId: agent.id });
  });

  describe("briefing", () => {
    const statusOf = async () =>
      (
        await fastify.db.volunteerRepository.findOneByOrFail({
          id: volunteer.id,
        })
      ).statusCommunication;

    const resetStatus = () =>
      fastify.db.volunteerRepository.update(
        { id: volunteer.id },
        { statusCommunication: VolunteerStateCommunicationType.CALLED },
      );

    const post = (communicationType: CommunicationType) =>
      fastify.inject({
        method: "POST",
        url: `/volunteer/${volunteer.id}/communication`,
        payload: {
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.VIDEO_CALL,
          communicationType,
          date: new Date().toISOString(),
        },
        cookies: { [accessCookieName]: cookie },
      });

    it("marks the volunteer briefed when a briefing is logged", async () => {
      await resetStatus();
      const res = await post(CommunicationType.BRIEF);
      expect(res.statusCode, res.body).toBe(201);
      expect(await statusOf()).toBe(VolunteerStateCommunicationType.BRIEFED);
    });

    it("leaves the status alone for other entries", async () => {
      await resetStatus();
      const res = await post(CommunicationType.STATUS_UPDATE);
      expect(res.statusCode, res.body).toBe(201);
      expect(await statusOf()).toBe(VolunteerStateCommunicationType.CALLED);
    });

    it("marks the volunteer briefed when an entry is changed to a briefing", async () => {
      await resetStatus();
      const created = await post(CommunicationType.STATUS_UPDATE);
      const res = await patch(created.json().data.id, {
        communicationType: CommunicationType.BRIEF,
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(await statusOf()).toBe(VolunteerStateCommunicationType.BRIEFED);
    });
  });

  describe("planned communication", () => {
    const day = (offset: number) =>
      berlinDateOf(new Date(Date.now() + offset * 24 * 60 * 60 * 1000));

    const plan = (remindOn: string, communicationType?: CommunicationType) =>
      fastify.inject({
        method: "POST",
        url: `/volunteer/${volunteer.id}/communication`,
        payload: {
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
          ...(communicationType ? { communicationType } : {}),
          date: new Date().toISOString(),
          remindOn,
        },
        cookies: { [accessCookieName]: cookie },
      });

    const stored = (id: number) =>
      fastify.db.communicationRepository.findOneByOrFail({ id });

    it("stores a plan for today or later and returns its day", async () => {
      for (const remindOn of [day(0), day(3)]) {
        const res = await plan(remindOn);
        expect(res.statusCode, res.body).toBe(201);
        expect(res.json().data.remindOn).toBe(remindOn);
      }
    });

    it("returns null for a logged contact", async () => {
      const res = await fastify.inject({
        method: "POST",
        url: `/volunteer/${volunteer.id}/communication`,
        payload: {
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
          date: new Date().toISOString(),
        },
        cookies: { [accessCookieName]: cookie },
      });
      expect(res.statusCode, res.body).toBe(201);
      expect(res.json().data.remindOn).toBeNull();
    });

    it("rejects a plan for a past day", async () => {
      const res = await plan(day(-1));
      expect(res.statusCode).toBe(400);
    });

    it("re-arms the reminder when the plan moves to another day", async () => {
      const { id } = (await plan(day(1))).json().data;
      await fastify.db.communicationRepository.update(
        { id },
        { reminderSentAt: new Date() },
      );

      expect((await patch(id, { remindOn: day(1) })).statusCode).toBe(200);
      expect((await stored(id)).reminderSentAt).not.toBeNull();

      const moved = await patch(id, { remindOn: day(2) });
      expect(moved.statusCode, moved.body).toBe(200);
      expect(moved.json().data.remindOn).toBe(day(2));
      expect((await stored(id)).reminderSentAt).toBeNull();

      expect((await patch(id, { remindOn: day(-1) })).statusCode).toBe(400);
    });

    it("lets an overdue plan be edited without moving it", async () => {
      const { id } = (await plan(day(1))).json().data;
      await fastify.db.communicationRepository.update(
        { id },
        { remindOn: day(-2) },
      );
      const res = await patch(id, {
        remindOn: day(-2),
        contactMethod: ContactMethodType.WHATSAPP,
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data.contactMethod).toBe(ContactMethodType.WHATSAPP);
    });

    it("doesn't turn a logged contact back into a plan", async () => {
      const logged = await fastify.inject({
        method: "POST",
        url: `/volunteer/${volunteer.id}/communication`,
        payload: {
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
          date: new Date().toISOString(),
        },
        cookies: { [accessCookieName]: cookie },
      });
      const res = await patch(logged.json().data.id, { remindOn: day(1) });
      expect(res.statusCode).toBe(400);
    });

    it("closes the plan when remindOn is cleared, dated now unless a date is sent", async () => {
      const { id } = (await plan(day(1))).json().data;
      await fastify.db.communicationRepository.update(
        { id },
        { date: new Date("2026-01-01T10:00:00Z") },
      );
      const before = Date.now();
      const res = await patch(id, { remindOn: null });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data.remindOn).toBeNull();
      expect((await stored(id)).remindOn).toBeNull();
      expect((await stored(id)).date.getTime()).toBeGreaterThanOrEqual(
        before - 1000,
      );

      const other = (await plan(day(1))).json().data.id;
      const date = "2026-12-01T09:30:00.000Z";
      await patch(other, { remindOn: null, date });
      expect((await stored(other)).date.toISOString()).toBe(date);
    });

    it("doesn't mark the volunteer briefed until a planned briefing is done", async () => {
      await fastify.db.volunteerRepository.update(
        { id: volunteer.id },
        { statusCommunication: VolunteerStateCommunicationType.CALLED },
      );
      const statusOf = async () =>
        (
          await fastify.db.volunteerRepository.findOneByOrFail({
            id: volunteer.id,
          })
        ).statusCommunication;

      const { id } = (await plan(day(1), CommunicationType.BRIEF)).json().data;
      expect(await statusOf()).toBe(VolunteerStateCommunicationType.CALLED);

      await patch(id, { remindOn: null });
      expect(await statusOf()).toBe(VolunteerStateCommunicationType.BRIEFED);
    });

    it("rejects a plan on an agent communication", async () => {
      const res = await fastify.inject({
        method: "POST",
        url: `/agent/${agent.id}/communication`,
        payload: {
          contactType: ContactType.CALL,
          contactMethod: ContactMethodType.PHONE,
          date: new Date().toISOString(),
          remindOn: day(1),
        },
        cookies: { [accessCookieName]: cookie },
      });
      expect(res.statusCode).toBe(400);

      const other = await createOther(user.id);
      expect((await patch(other.id, { remindOn: day(1) })).statusCode).toBe(
        400,
      );
    });

    it("hides open plans from the volunteer, not from staff", async () => {
      const { id } = (await plan(day(1))).json().data;
      const email = `communication-self-${suffix}@test.need4deed.org`;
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
      const selfCookie = login.cookies.find((c) => c.name === accessCookieName)
        ?.value as string;

      const read = (as: string) =>
        fastify.inject({
          method: "GET",
          url: `/volunteer/${volunteer.id}/communication`,
          cookies: { [accessCookieName]: as },
        });
      const ids = async (as: string) =>
        (await read(as)).json().data.map((c: { id: number }) => c.id);

      expect(await ids(cookie)).toContain(id);
      const own = await read(selfCookie);
      expect(own.statusCode, own.body).toBe(200);
      expect(await ids(selfCookie)).not.toContain(id);
      expect(
        own
          .json()
          .data.every((c: { remindOn: unknown }) => c.remindOn === null),
      ).toBe(true);
    });
  });
});
