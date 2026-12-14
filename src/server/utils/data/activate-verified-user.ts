import { randomBytes } from "crypto";
import { AgentMembershipStatus, UserRole } from "need4deed-sdk";
import { EntityManager, IsNull } from "typeorm";
import {
  AccountDeactivatedError,
  AlreadyUsedTokenError,
  BadRequestError,
} from "../../../config";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { AgentPersonSource } from "../../../data/types";
import { hashPassword } from "../../../data/utils";
import logger from "../../../logger";
import { deletePersonIfCreatedWith } from "./assert-email-available";
import {
  findPersonsByEmail,
  isUnclaimedPerson,
  lockPersonEmail,
} from "./resolve-person-by-email";
import { resolveJoinStatus } from "./write-agent-registration";

export interface ActivateVerifiedUserResult {
  user: User;
  linkedExistingPerson: boolean;
  demotedAgentIds: number[];
}

async function claimUnclaimedPerson(
  tx: EntityManager,
  email: string,
): Promise<Person | null> {
  const candidates = await findPersonsByEmail(tx.getRepository(Person), email);
  for (const candidate of candidates.filter(isUnclaimedPerson)) {
    const locked = await tx.findOne(Person, {
      where: { id: candidate.id },
      lock: { mode: "pessimistic_write" },
    });
    if (locked && !(await tx.countBy(User, { personId: locked.id }))) {
      return locked;
    }
  }
  return null;
}

async function swapInUnclaimedPerson(
  tx: EntityManager,
  user: User,
  registrationPerson: Person | null,
): Promise<boolean> {
  const unclaimed = await claimUnclaimedPerson(tx, user.email);
  if (!unclaimed) {
    if (registrationPerson) {
      await tx.update(
        Person,
        { id: registrationPerson.id, email: IsNull() },
        { email: user.email },
      );
    }
    return false;
  }
  user.personId = unclaimed.id;
  await tx.update(User, { id: user.id }, { personId: unclaimed.id });
  if (registrationPerson) {
    await deletePersonIfCreatedWith(tx, registrationPerson, user);
  }
  return true;
}

async function reviewMemberships(
  tx: EntityManager,
  user: User,
): Promise<number[]> {
  const memberships = await tx.findBy(AgentPerson, {
    personId: user.personId,
    status: AgentMembershipStatus.ACTIVE,
    source: AgentPersonSource.PUBLIC_FORM,
  });
  const demoted: number[] = [];
  for (const membership of memberships) {
    const status = await resolveJoinStatus(
      membership.agentId,
      user.email,
      tx,
      user.personId,
    );
    await tx.update(
      AgentPerson,
      { id: membership.id },
      status === AgentMembershipStatus.PENDING
        ? { status: AgentMembershipStatus.PENDING }
        : { source: null },
    );
    if (status === AgentMembershipStatus.PENDING) {
      demoted.push(membership.agentId);
    }
  }
  return demoted;
}

// keep credentialsValidAfter: the registration "complete" step authenticates with the verify token
export async function activateVerifiedUser(
  manager: EntityManager,
  userId: number,
): Promise<ActivateVerifiedUserResult> {
  return manager.transaction(async (tx) => {
    // the email lock goes before the User row lock, in the order createUserReclaimingEmail takes them
    const unlocked = await tx.findOne(User, {
      select: { id: true, email: true },
      where: { id: userId },
    });
    if (unlocked) {
      await lockPersonEmail(tx, unlocked.email);
    }
    const user = await tx.findOne(User, {
      where: { id: userId },
      lock: { mode: "pessimistic_write" },
    });
    if (!user || user.email !== unlocked?.email) {
      throw new BadRequestError("Invalid token.");
    }
    if (user.isActive) {
      throw new AlreadyUsedTokenError();
    }
    if (user.deactivatedAt) {
      throw new AccountDeactivatedError();
    }

    const person = user.personId
      ? await tx.findOneBy(Person, { id: user.personId })
      : null;
    // a Person older than the user and holding its email was reused, not created with it
    const holdsOlderPerson =
      !!person &&
      person.createdAt < user.createdAt &&
      person.email?.toLowerCase() === user.email.toLowerCase();
    const linkedExistingPerson =
      holdsOlderPerson || (await swapInUnclaimedPerson(tx, user, person));

    if (linkedExistingPerson) {
      user.password = await hashPassword(randomBytes(32).toString("hex"));
      logger.info(
        `Existing person ${user.personId} linked to user ${user.id}; registration password discarded`,
      );
    }
    user.isActive = true;
    await tx.update(
      User,
      { id: user.id },
      {
        isActive: true,
        ...(linkedExistingPerson ? { password: user.password } : {}),
      },
    );
    const demotedAgentIds =
      linkedExistingPerson && user.role === UserRole.AGENT
        ? await reviewMemberships(tx, user)
        : [];
    return { user, linkedExistingPerson, demotedAgentIds };
  });
}
