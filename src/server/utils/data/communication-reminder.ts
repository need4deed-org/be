import { ApiCommunicationPatch, BerlinDate } from "need4deed-sdk";
import { BadRequestError } from "../../../config";
import Communication from "../../../data/entity/communication.entity";
import { berlinDateOf } from "../../../services/jobs/berlin-dates";

export function assertRemindOnNotPast(
  remindOn: BerlinDate | null | undefined,
  now: Date = new Date(),
): void {
  if (remindOn && remindOn < berlinDateOf(now)) {
    throw new BadRequestError("A reminder can't be planned for a past day.");
  }
}

export function rejectAgentReminder(remindOn: BerlinDate | null | undefined) {
  if (remindOn) {
    throw new BadRequestError(
      "Reminders can only be planned for volunteer communications.",
    );
  }
}

export function applyRemindOnPatch(
  communication: Communication,
  { remindOn, date }: ApiCommunicationPatch,
): Partial<Communication> {
  if (remindOn === undefined || remindOn === communication.remindOn) {
    return {};
  }
  if (!communication.volunteerId) {
    rejectAgentReminder(remindOn);
  }
  if (remindOn === null) {
    return { remindOn, ...(date === undefined ? { date: new Date() } : {}) };
  }
  if (!communication.remindOn) {
    throw new BadRequestError(
      "A logged contact can't be planned again; plan a new one.",
    );
  }
  assertRemindOnNotPast(remindOn);
  return { remindOn, reminderSentAt: null };
}
