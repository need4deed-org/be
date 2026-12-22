import { BadRequestError } from "../../../config";
import { berlinDateOf } from "../../../services/jobs/berlin-dates";

export const MAX_HOURS_PER_ENTRY = 24;

const dayOf = (date: Date | string) =>
  typeof date === "string" && date.length === 10
    ? date
    : berlinDateOf(new Date(date));

export function validateActivityLogEntry(
  { date, hours }: { date?: Date | string; hours?: number },
  now = new Date(),
): void {
  if (date !== undefined && dayOf(date) > berlinDateOf(now)) {
    throw new BadRequestError("Hours can't be logged for a future date.");
  }
  if (hours !== undefined && Number(hours) > MAX_HOURS_PER_ENTRY) {
    throw new BadRequestError(
      `At most ${MAX_HOURS_PER_ENTRY} hours per entry.`,
    );
  }
}
