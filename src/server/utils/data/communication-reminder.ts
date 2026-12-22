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
  { remindOn }: ApiCommunicationPatch,
): Partial<Communication> {
  if (remindOn === undefined) {
    return {};
  }
  if (!communication.volunteerId) {
    rejectAgentReminder(remindOn);
  }
  assertRemindOnNotPast(remindOn);
  return remindOn === communication.remindOn
    ? {}
    : { remindOn, ...(remindOn ? { reminderSentAt: null } : {}) };
}
