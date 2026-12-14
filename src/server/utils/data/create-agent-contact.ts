import {
  AgentMembershipStatus,
  AgentRoleType,
  ApiAgentContactPost,
  UserRole,
} from "need4deed-sdk";
import { EntityManager, IsNull } from "typeorm";
import { NotFoundError } from "../../../config";
import { dataSource } from "../../../data/data-source";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { getRepository } from "../../../data/utils";
import { createAddress, resolveAddressPostcode } from "./address";
import { claimAgent } from "./claim-agent";
import { isStaffRole } from "./is-staff-role";
import { lockPersonEmail } from "./resolve-person-by-email";

export type AgentContactResult = {
  agentPerson: AgentPerson;
  linkedExistingUser: boolean;
  accessGranted: boolean;
};

export async function findExistingAgentUserPerson(
  manager: EntityManager,
  email: string,
): Promise<Person | null> {
  const normalizedEmail = email.trim().toLowerCase();
  if (!normalizedEmail) {
    return null;
  }

  return getRepository(manager, Person)
    .createQueryBuilder("person")
    .innerJoinAndSelect(
      "person.users",
      "users",
      "users.role = :role AND users.is_active = true",
      { role: UserRole.AGENT },
    )
    .where("LOWER(person.email) = :email", { email: normalizedEmail })
    .orWhere("LOWER(users.email) = :email", { email: normalizedEmail })
    .getOne();
}

export async function lockPerson(
  manager: EntityManager,
  personId: number,
): Promise<void> {
  await getRepository(manager, Person).findOne({
    select: { id: true },
    where: { id: personId },
    lock: { mode: "pessimistic_write" },
  });
}

export async function lockActiveAgentUserPerson(
  manager: EntityManager,
  personId: number,
): Promise<void> {
  await lockPerson(manager, personId);
  const stillActive = await getRepository(manager, User).existsBy({
    personId,
    role: UserRole.AGENT,
    isActive: true,
  });
  if (!stillActive) {
    throw new NotFoundError("Active NGO user not found for this email.");
  }
}

export async function linkExistingAgentUser(
  manager: EntityManager,
  agentId: number,
  person: Person,
  role: AgentRoleType,
): Promise<{ agentPerson: AgentPerson; accessGranted: boolean }> {
  await lockActiveAgentUserPerson(manager, person.id);
  const agentPersonRepository = getRepository(manager, AgentPerson);
  const hadAccess = await agentPersonRepository.exists({
    where: {
      agentId,
      personId: person.id,
      status: AgentMembershipStatus.ACTIVE,
      source: IsNull(),
    },
  });
  let agentPerson = await agentPersonRepository.findOne({
    where: { agentId, personId: person.id, role },
  });
  if (!agentPerson) {
    agentPerson = await agentPersonRepository.save(
      new AgentPerson({
        agentId,
        personId: person.id,
        role,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );
  } else if (
    agentPerson.status === AgentMembershipStatus.PENDING ||
    agentPerson.source
  ) {
    agentPerson.status = AgentMembershipStatus.ACTIVE;
    agentPerson.source = null;
    agentPerson = await agentPersonRepository.save(agentPerson);
  }
  if (agentPerson.status === AgentMembershipStatus.ACTIVE) {
    await claimAgent(agentId, manager);
  }
  agentPerson.person = person;
  return {
    agentPerson,
    accessGranted:
      !hadAccess && agentPerson.status === AgentMembershipStatus.ACTIVE,
  };
}

export async function createAgentContact(
  agentId: number,
  input: ApiAgentContactPost,
  callerRole: UserRole,
): Promise<AgentContactResult> {
  let result!: AgentContactResult;
  const canLinkExisting = isStaffRole(callerRole);

  await dataSource.manager.transaction(async (manager) => {
    if (canLinkExisting && input.email) {
      await lockPersonEmail(manager, input.email);
    }
    const personRepository = getRepository(manager, Person);
    const agentPersonRepository = getRepository(manager, AgentPerson);

    const existingPerson =
      canLinkExisting && input.email
        ? await findExistingAgentUserPerson(manager, input.email)
        : null;

    if (existingPerson) {
      result = {
        ...(await linkExistingAgentUser(
          manager,
          agentId,
          existingPerson,
          input.role,
        )),
        linkedExistingUser: true,
      };
      return;
    }

    let addressId: number | undefined;
    if (input.addressStreet && input.addressPostcode) {
      const address = await createAddress(
        { street: input.addressStreet },
        await resolveAddressPostcode(input.addressPostcode, manager),
        manager,
      );
      addressId = address?.id;
    }

    const person = await personRepository.save(
      new Person({
        firstName: input.firstName,
        middleName: input.middleName || undefined,
        lastName: input.lastName,
        email: input.email || undefined,
        phone: input.phone || undefined,
        landline: input.landline || undefined,
        addressId,
      }),
    );

    const agentPerson = await agentPersonRepository.save(
      new AgentPerson({
        agentId,
        personId: person.id,
        role: input.role,
      }),
    );
    agentPerson.person = person;

    result = { agentPerson, linkedExistingUser: false, accessGranted: false };
  });

  return result;
}
