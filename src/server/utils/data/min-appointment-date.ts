import {
  appointmentStartsTooEarly,
  berlinToday,
  MIN_APPOINTMENT_HOUR,
  MIN_APPOINTMENT_WORKING_DAYS,
  minAppointmentDay,
  UserRole,
} from "need4deed-sdk";
import { BadRequestError } from "../../../config";
import { formatOnetimerDate } from "../../../services/dto/utils";
import { berlinDayBoundaries } from "../../../services/jobs/berlin-dates";
import { isStaffRole } from "./is-staff-role";

export function minAppointmentDate(today: Date = berlinToday()): Date {
  return berlinDayBoundaries(minAppointmentDay(today)).startOfDay;
}

export function assertAppointmentNotTooSoon(
  appointment: Date,
  role: UserRole | undefined,
  current?: Date | null,
  today: Date = berlinToday(),
): void {
  if (isNaN(appointment.getTime())) {
    throw new BadRequestError("The appointment date is invalid.");
  }
  if (isStaffRole(role)) {
    return;
  }
  if (current && sameMinute(current, appointment)) {
    return;
  }
  const earliest = minAppointmentDate(today);
  const keepsCurrentDay =
    current && formatOnetimerDate(current) === formatOnetimerDate(appointment);
  if (!keepsCurrentDay && appointment < earliest) {
    throw new BadRequestError(
      `The appointment must be at least ${MIN_APPOINTMENT_WORKING_DAYS} working days from today, on ${formatOnetimerDate(earliest)} or later.`,
    );
  }
  if (appointmentStartsTooEarly(appointment)) {
    throw new BadRequestError(
      `The appointment can't start before ${MIN_APPOINTMENT_HOUR}:00.`,
    );
  }
}

function sameMinute(a: Date, b: Date): boolean {
  return Math.floor(a.getTime() / 60_000) === Math.floor(b.getTime() / 60_000);
}
