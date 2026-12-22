import { FastifyInstance } from "fastify";
import { In, IsNull, LessThanOrEqual, Not } from "typeorm";
import { emailFromVolunteer } from "../../config/constants";
import Communication from "../../data/entity/communication.entity";
import { EmailCommunicationReminderInput } from "../notify";
import { berlinDateOf } from "./berlin-dates";
import { reportCronFailure } from "./report-cron-failure";

const JOB = "sendCommunicationReminders";

function recipientOf({
  user,
}: Communication): EmailCommunicationReminderInput["recipient"] {
  if (!user?.isActive || !user.email) {
    return { email: emailFromVolunteer };
  }
  return {
    email: user.email,
    name: user.person?.firstName || undefined,
    language: user.language,
  };
}

export async function sendCommunicationReminders(
  fastify: FastifyInstance,
  now: Date = new Date(),
  volunteerIds?: number[],
): Promise<number> {
  const repository = fastify.db.communicationRepository;
  const due = await repository.find({
    where: {
      remindOn: LessThanOrEqual(berlinDateOf(now)),
      reminderSentAt: IsNull(),
      volunteerId: volunteerIds ? In(volunteerIds) : Not(IsNull()),
    },
    relations: { volunteer: { person: true }, user: { person: true } },
    order: { id: "ASC" },
  });

  let sent = 0;
  for (const communication of due) {
    const item = `communication ${communication.id}`;
    try {
      await fastify.cronNotify.emailCommunicationReminder({
        recipient: recipientOf(communication),
        volunteerId: communication.volunteerId!,
        volunteerName: communication.volunteer?.person?.name ?? "",
        contactType: communication.contactType,
      });
    } catch (err) {
      await reportCronFailure(fastify, JOB, item, err, "not sent");
      continue;
    }
    sent++;
    try {
      await repository.update(
        { id: communication.id, reminderSentAt: IsNull() },
        { reminderSentAt: now },
      );
    } catch (err) {
      await reportCronFailure(
        fastify,
        JOB,
        item,
        err,
        "sent but not marked sent, so it goes out again tomorrow",
      );
    }
  }
  return sent;
}
