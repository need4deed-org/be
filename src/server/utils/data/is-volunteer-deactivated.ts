import { UserRole } from "need4deed-sdk";
import { EntityManager } from "typeorm";
import User from "../../../data/entity/user.entity";
import { erasedEmail } from "./erase-person-pii";

export const isVolunteerErased = (
  manager: EntityManager,
  volunteerId: number,
): Promise<boolean> =>
  manager.exists(User, {
    where: {
      email: erasedEmail(),
      person: { volunteer: { id: volunteerId } },
    },
  });

export async function isVolunteerDeactivated(
  manager: EntityManager,
  volunteerId: number,
): Promise<boolean> {
  if (await isVolunteerErased(manager, volunteerId)) {
    return true;
  }
  const logins = await manager.find(User, {
    select: { id: true, isActive: true, deactivatedAt: true },
    where: {
      role: UserRole.VOLUNTEER,
      person: { volunteer: { id: volunteerId } },
    },
  });
  return (
    logins.some(({ deactivatedAt }) => deactivatedAt) &&
    !logins.some(({ isActive, deactivatedAt }) => isActive && !deactivatedAt)
  );
}
