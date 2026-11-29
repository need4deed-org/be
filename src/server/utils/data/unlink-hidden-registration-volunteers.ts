import { FastifyRequest } from "fastify";
import EventN4DRegistration from "../../../data/entity/event/event-n4d-registration.entity";
import { findHiddenFromStaff } from "../pii/volunteer-visibility";

export async function unlinkVolunteersHiddenFromStaff(
  request: FastifyRequest,
  registrations: EventN4DRegistration[],
): Promise<void> {
  const hidden = await findHiddenFromStaff(
    request,
    registrations.flatMap(({ volunteerId }) =>
      volunteerId ? [volunteerId] : [],
    ),
  );
  registrations.forEach((registration) => {
    if (registration.volunteerId && hidden.has(registration.volunteerId)) {
      registration.volunteerId = null;
    }
  });
}
