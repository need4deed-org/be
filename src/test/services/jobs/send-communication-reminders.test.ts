import { FastifyInstance } from "fastify";
import { ContactMethodType, ContactType, UserRole } from "need4deed-sdk";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { emailFromVolunteer } from "../../../config/constants";
import Communication from "../../../data/entity/communication.entity";
import Deal from "../../../data/entity/deal.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { DealType } from "../../../data/types";
import { createServer } from "../../../server";
import { berlinDateOf } from "../../../services/jobs/berlin-dates";
import { sendCommunicationReminders } from "../../../services/jobs/send-communication-reminders";
import { randomNumericSuffix } from "../../random";
import { firstSeeded } from "../../seeded";

describe("sendCommunicationReminders", () => {
  const suffix = randomNumericSuffix();
  const now = new Date("2026-12-22T05:00:00Z");
  const today = berlinDateOf(now);
  const yesterday = berlinDateOf(new Date(now.getTime() - 24 * 3600 * 1000));
  const tomorrow = berlinDateOf(new Date(now.getTime() + 24 * 3600 * 1000));

  let fastify: FastifyInstance;
  let volunteer: Volunteer;
  let planner: User;
  let deactivated: User;
  const persons: Person[] = [];
  const emailReminder = vi.fn();

  const createUser = async (lastName: string, isActive: boolean) => {
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Pia", lastName: `${lastName} ${suffix}` }),
    );
    persons.push(person);
    return fastify.db.userRepository.save(
      new User({
        email: `reminder-${lastName.toLowerCase()}-${suffix}@test.need4deed.org`,
        password: "unused",
        role: UserRole.COORDINATOR,
        isActive,
        language: "de",
        personId: person.id,
      }),
    );
  };

  const planFor = (
    remindOn: string | null,
    userId: number | undefined,
    reminderSentAt: Date | null = null,
  ) =>
    fastify.db.communicationRepository.save(
      new Communication({
        volunteerId: volunteer.id,
        userId,
        contactType: ContactType.CALL,
        contactMethod: ContactMethodType.PHONE,
        remindOn,
        reminderSentAt,
      }),
    );

  const run = () => sendCommunicationReminders(fastify, now, [volunteer.id]);

  beforeAll(async () => {
    fastify = await createServer();
    await fastify.ready();
    fastify.cronNotify.emailCommunicationReminder = emailReminder;

    const postcode = await firstSeeded(fastify.db.postcodeRepository);
    const deal = await fastify.db.dealRepository.save(
      new Deal({ type: DealType.VOLUNTEER, postcodeId: postcode.id }),
    );
    const person = await fastify.db.personRepository.save(
      new Person({ firstName: "Vera", lastName: `Reminder ${suffix}` }),
    );
    persons.push(person);
    volunteer = await fastify.db.volunteerRepository.save(
      new Volunteer({ dealId: deal.id, personId: person.id }),
    );
    planner = await createUser("Planner", true);
    deactivated = await createUser("Gone", false);
  });

  beforeEach(async () => {
    emailReminder.mockReset();
    await fastify.db.communicationRepository.delete({
      volunteerId: volunteer.id,
    });
  });

  afterAll(async () => {
    await fastify.db.communicationRepository.delete({
      volunteerId: volunteer.id,
    });
    await fastify.db.volunteerRepository.delete({ id: volunteer.id });
    await fastify.db.dealRepository.delete({ id: volunteer.dealId });
    for (const { id } of persons) {
      await fastify.db.userRepository.delete({ personId: id });
      await fastify.db.personRepository.delete({ id });
    }
    await fastify.close();
  });

  it("reminds the planner of plans due today or missed, once", async () => {
    const due = await planFor(today, planner.id);
    const missed = await planFor(yesterday, planner.id);
    await planFor(tomorrow, planner.id);
    await planFor(today, planner.id, new Date());
    await planFor(null, planner.id);

    expect(await run()).toBe(2);
    expect(emailReminder).toHaveBeenCalledTimes(2);
    expect(emailReminder).toHaveBeenCalledWith({
      recipient: {
        email: planner.email,
        name: "Pia",
        language: "de",
      },
      volunteerId: volunteer.id,
      volunteerName: `Vera Reminder ${suffix}`,
      contactType: ContactType.CALL,
    });
    for (const { id } of [due, missed]) {
      expect(
        (await fastify.db.communicationRepository.findOneByOrFail({ id }))
          .reminderSentAt,
      ).toEqual(now);
    }

    emailReminder.mockClear();
    expect(await run()).toBe(0);
    expect(emailReminder).not.toHaveBeenCalled();
  });

  it("falls back to the volunteer mailbox without an active planner", async () => {
    await planFor(today, deactivated.id);
    await planFor(today, undefined);

    expect(await run()).toBe(2);
    for (const [{ recipient }] of emailReminder.mock.calls) {
      expect(recipient).toEqual({ email: emailFromVolunteer });
    }
  });

  it("keeps a reminder that failed to send for the next run", async () => {
    const plan = await planFor(today, planner.id);
    const opsAlert = vi
      .spyOn(fastify.notify, "opsAlert")
      .mockResolvedValue(undefined);
    emailReminder.mockRejectedValueOnce(new Error("smtp down"));

    expect(await run()).toBe(0);
    expect(opsAlert).toHaveBeenCalledOnce();
    expect(
      (
        await fastify.db.communicationRepository.findOneByOrFail({
          id: plan.id,
        })
      ).reminderSentAt,
    ).toBeNull();
    opsAlert.mockRestore();
  });

  it("doesn't count a sent reminder as unsent when marking it fails", async () => {
    await planFor(today, planner.id);
    const opsAlert = vi
      .spyOn(fastify.notify, "opsAlert")
      .mockResolvedValue(undefined);
    const update = vi
      .spyOn(fastify.db.communicationRepository, "update")
      .mockRejectedValueOnce(new Error("db gone"));

    expect(await run()).toBe(1);
    expect(opsAlert).toHaveBeenCalledWith(
      expect.stringContaining("sent but not marked sent"),
    );
    update.mockRestore();
    opsAlert.mockRestore();
  });
});
