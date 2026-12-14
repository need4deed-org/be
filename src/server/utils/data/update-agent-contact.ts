import {
  AgentMembershipStatus,
  AgentRoleType,
  ApiAgentContactPatch,
  UserRole,
} from "need4deed-sdk";
import { EntityManager } from "typeorm";
import { BadRequestError } from "../../../config";
import { dataSource } from "../../../data/data-source";
import Address from "../../../data/entity/location/address.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Person from "../../../data/entity/person.entity";
import { getRepository } from "../../../data/utils";
import {
  createAddress,
  deleteAddressIfUnshared,
  patchOrReplaceAddress,
  resolveAddressPostcode,
} from "./address";
import {
  AgentContactResult,
  findExistingAgentUserPerson,
  linkExistingAgentUser,
  lockPerson,
} from "./create-agent-contact";
import { isStaffRole } from "./is-staff-role";
import { lockPersonEmail } from "./resolve-person-by-email";

const PERSON_FIELDS = [
  "firstName",
  "middleName",
  "lastName",
  "email",
  "phone",
  "landline",
] as const;

async function upsertContactAddress(
  person: Person,
  street: string | null | undefined,
  postcode: string | undefined,
  manager: EntityManager,
): Promise<void> {
  const addressData: Partial<Address> = street === undefined ? {} : { street };
  const postcodeData = await resolveAddressPostcode(postcode, manager);

  if (person.addressId) {
    const patched = await patchOrReplaceAddress(
      { entity: Person, id: person.id },
      { id: person.addressId, ...addressData },
      postcodeData,
      manager,
    );
    if (!patched) {
      throw new BadRequestError("Address not saved.");
    }
    return;
  }

  const address = await createAddress(addressData, postcodeData, manager);
  if (!address) {
    throw new BadRequestError("Address not saved: a postcode is required.");
  }
  await getRepository(manager, Person).update(
    { id: person.id },
    { addressId: address.id },
  );
}

const PERSON_REFERENCES = [
  ["agent_person", "person_id"],
  ["comment_person", "person_id"],
  ["organization", "person_id"],
  ["post", "author_id"],
  ["post_bookmark", "person_id"],
  ["post_person", "person_id"],
  ["post_reaction", "person_id"],
  ["testimonial", "person_id"],
  ["user", "person_id"],
  ["volunteer", "person_id"],
  ["opportunity", "contact_person_id"],
  ["opportunity", "submitted_by_person_id"],
] as const;

async function retirePlaceholder(
  manager: EntityManager,
  placeholder: Person,
  existingPerson: Person,
): Promise<void> {
  await manager.query(
    `UPDATE opportunity SET contact_person_id = $2 WHERE contact_person_id = $1`,
    [placeholder.id, existingPerson.id],
  );
  await manager.query(
    `UPDATE opportunity SET submitted_by_person_id = $2 WHERE submitted_by_person_id = $1`,
    [placeholder.id, existingPerson.id],
  );
  const [{ referenced }]: { referenced: boolean }[] = await manager.query(
    `SELECT ${PERSON_REFERENCES.map(
      ([table, column]) =>
        `EXISTS (SELECT 1 FROM "public"."${table}" WHERE ${column} = $1)`,
    ).join(" OR ")} AS referenced`,
    [placeholder.id],
  );
  if (referenced) {
    return;
  }
  await getRepository(manager, Person).delete({ id: placeholder.id });
  if (placeholder.addressId) {
    await deleteAddressIfUnshared(placeholder.addressId, manager);
  }
}

async function linkToExistingUser(
  manager: EntityManager,
  membership: AgentPerson,
  placeholder: Person,
  existingPerson: Person,
  role: AgentRoleType,
): Promise<AgentContactResult> {
  await lockPerson(manager, existingPerson.id);
  const agentPersonRepository = getRepository(manager, AgentPerson);
  const alreadyMember = await agentPersonRepository.exists({
    where: { agentId: membership.agentId, personId: existingPerson.id, role },
  });
  if (alreadyMember) {
    await agentPersonRepository.delete({ id: membership.id });
  } else {
    await agentPersonRepository.update(
      { id: membership.id },
      {
        personId: existingPerson.id,
        role,
        status: AgentMembershipStatus.PENDING,
        source: null,
      },
    );
  }
  const linked = await linkExistingAgentUser(
    manager,
    membership.agentId,
    existingPerson,
    role,
  );
  await retirePlaceholder(manager, placeholder, existingPerson);
  return { ...linked, linkedExistingUser: true };
}

export async function updateAgentContact(
  membership: AgentPerson,
  input: ApiAgentContactPatch,
  callerRole?: UserRole,
): Promise<AgentContactResult> {
  const personId = membership.person.id;
  let linked: AgentContactResult | undefined;

  await dataSource.manager.transaction(async (manager) => {
    if (isStaffRole(callerRole) && input.email) {
      await lockPersonEmail(manager, input.email);
    }
    const personRepository = getRepository(manager, Person);
    const agentPersonRepository = getRepository(manager, AgentPerson);
    const person = await personRepository.findOneOrFail({
      where: { id: personId },
      lock: { mode: "pessimistic_write" },
    });

    const existingPerson =
      isStaffRole(callerRole) && input.email
        ? await findExistingAgentUserPerson(manager, input.email)
        : null;
    if (existingPerson && existingPerson.id !== personId) {
      linked = await linkToExistingUser(
        manager,
        membership,
        person,
        existingPerson,
        input.role ?? membership.role,
      );
      return;
    }

    const street = input.addressStreet === "" ? undefined : input.addressStreet;
    const postcode =
      input.addressPostcode === "" ? undefined : input.addressPostcode;

    if (postcode === null && street !== null && person.addressId) {
      throw new BadRequestError(
        "An address needs a postcode; clear addressStreet and addressPostcode together to remove it.",
      );
    }

    const clearsAddress = postcode === null && Boolean(person.addressId);
    if (postcode !== null) {
      if (postcode || (street !== undefined && person.addressId)) {
        await upsertContactAddress(person, street, postcode, manager);
      } else if (street) {
        throw new BadRequestError("Address not saved: a postcode is required.");
      }
    }

    const personUpdates = Object.fromEntries(
      PERSON_FIELDS.filter((field) => input[field] !== undefined).map(
        (field) => [field, input[field]],
      ),
    ) as Partial<Person>;
    if (clearsAddress) {
      personUpdates.addressId = null;
    }

    if (Object.keys(personUpdates).length > 0) {
      await personRepository.update({ id: personId }, personUpdates);
    }
    if (clearsAddress) {
      await deleteAddressIfUnshared(person.addressId!, manager);
    }

    if (input.role !== undefined) {
      membership.role = input.role;
      await agentPersonRepository.save(membership);
    }
  });

  const personRepository = getRepository(dataSource, Person);
  if (linked) {
    linked.agentPerson.person =
      (await personRepository.findOne({
        where: { id: linked.agentPerson.personId },
        relations: ["address.postcode", "users"],
      })) ?? linked.agentPerson.person;
    return linked;
  }
  const refreshedPerson = await personRepository.findOne({
    where: { id: personId },
    relations: ["address.postcode"],
  });
  if (refreshedPerson) {
    membership.person = refreshedPerson;
  }

  return {
    agentPerson: membership,
    linkedExistingUser: false,
    accessGranted: false,
  };
}
