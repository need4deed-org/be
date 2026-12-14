import { UserRole } from "need4deed-sdk";
import { EntityManager } from "typeorm";
import { DeactivatedVolunteerError } from "../../../config";
import User from "../../../data/entity/user.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { isErasedLogin } from "./erase-person-pii";

const findPersonLogins = (manager: EntityManager, volunteerId: number) =>
  manager.find(User, {
    select: {
      id: true,
      email: true,
      role: true,
      isActive: true,
      deactivatedAt: true,
    },
    where: { person: { volunteer: { id: volunteerId } } },
  });

export const isVolunteerErased = async (
  manager: EntityManager,
  volunteerId: number,
): Promise<boolean> =>
  (await findPersonLogins(manager, volunteerId)).some(isErasedLogin);

export async function assertVolunteerNotErased(
  manager: EntityManager,
  volunteerId: number,
): Promise<void> {
  if (await isVolunteerErased(manager, volunteerId)) {
    throw new DeactivatedVolunteerError(
      "This volunteer deleted their account.",
    );
  }
}

export async function lockLiveVolunteer(
  manager: EntityManager,
  volunteerId: number,
): Promise<void> {
  await manager.findOne(Volunteer, {
    select: { id: true },
    where: { id: volunteerId },
    lock: { mode: "pessimistic_write" },
  });
  await assertVolunteerNotErased(manager, volunteerId);
}

export async function isVolunteerDeactivated(
  manager: EntityManager,
  volunteerId: number,
): Promise<boolean> {
  const logins = await findPersonLogins(manager, volunteerId);
  if (logins.some(isErasedLogin)) {
    return true;
  }
  const volunteerLogins = logins.filter(
    ({ role }) => role === UserRole.VOLUNTEER,
  );
  return (
    volunteerLogins.some(({ deactivatedAt }) => deactivatedAt) &&
    !volunteerLogins.some(
      ({ isActive, deactivatedAt }) => isActive && !deactivatedAt,
    )
  );
}
