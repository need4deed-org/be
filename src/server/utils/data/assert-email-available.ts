import { EntityManager, IsNull, Repository } from "typeorm";
import { ConflictError } from "../../../config";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { isPersonReferenced } from "./is-person-referenced";
import { lockPersonEmail } from "./resolve-person-by-email";
import {
  validateAndSaveUser,
  ValidateAndSaveUserResult,
} from "./validate-and-save-user";

export type PendingUserPolicy = "reject" | "allow";

export function isPendingUser(user: User): boolean {
  return !user.isActive && !user.deactivatedAt;
}

export async function assertEmailAvailable(
  userRepository: Repository<User>,
  email: string,
  pending: PendingUserPolicy = "reject",
): Promise<void> {
  const existing = await userRepository.findOneBy({ email });
  if (existing && (pending === "reject" || !isPendingUser(existing))) {
    throw new ConflictError("User with this email already exists.");
  }
}

export async function reclaimPendingUser(
  manager: EntityManager,
  email: string,
  keepPersonId?: number,
): Promise<void> {
  const existing = await manager.findOne(User, {
    where: { email },
    relations: ["person"],
  });
  if (!existing || !isPendingUser(existing)) {
    return;
  }

  await deletePendingUser(manager, existing, keepPersonId);
}

export async function deletePendingUser(
  manager: EntityManager,
  user: User,
  keepPersonId?: number,
): Promise<boolean> {
  const { affected } = await manager.delete(User, {
    id: user.id,
    isActive: false,
    deactivatedAt: IsNull(),
  });
  const person = user.person;
  if (affected && person && person.id !== keepPersonId) {
    await deletePersonIfCreatedWith(manager, person, user);
  }
  return !!affected;
}

export async function deletePersonIfCreatedWith(
  manager: EntityManager,
  person: Person,
  user: Pick<User, "createdAt">,
): Promise<void> {
  // an older Person was reused by the User, not created with it
  if (person.createdAt < user.createdAt) {
    return;
  }
  // blocks concurrent inserts that would start referencing it (they take a key-share lock)
  const locked = await manager.findOne(Person, {
    where: { id: person.id },
    lock: { mode: "pessimistic_write" },
  });
  if (locked && !(await isPersonReferenced(manager, person.id))) {
    await manager.delete(Person, { id: person.id });
  }
}

class RollbackWithErrors {
  constructor(readonly errors: string[]) {}
}

export async function createUserReclaimingEmail(
  manager: EntityManager,
  email: string,
  buildUser: (manager: EntityManager) => Promise<User>,
  keepPersonId?: number,
): Promise<ValidateAndSaveUserResult> {
  try {
    return await manager.transaction(async (tx) => {
      await lockPersonEmail(tx, email);
      await reclaimPendingUser(tx, email, keepPersonId);
      const newUser = await buildUser(tx);
      const userRepository = tx.getRepository(User);
      await assertEmailAvailable(userRepository, email);
      const result = await validateAndSaveUser(userRepository, newUser);
      if (result.status === "error") {
        throw new RollbackWithErrors(result.errors);
      }
      return result;
    });
  } catch (err) {
    if (err instanceof RollbackWithErrors) {
      return { status: "error", errors: err.errors };
    }
    throw err;
  }
}
