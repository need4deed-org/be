import {
  AgentMembershipStatus,
  AgentRoleType,
  OpportunityLegacyFormData,
} from "need4deed-sdk";
import { DataSource, EntityManager, IsNull } from "typeorm";
import { dataSource } from "../../../data/data-source";
import Address from "../../../data/entity/location/address.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Person from "../../../data/entity/person.entity";
import { AgentPersonSource } from "../../../data/types";
import { getRepository, normalizePostcode } from "../../../data/utils";
import { getNameFields } from "../../../services/dto/utils";
import { createAddress, isAddressShared } from "./address";
import { findPersonsByEmail } from "./resolve-person-by-email";

type SubmitterFields = Pick<
  OpportunityLegacyFormData,
  "rac_email" | "rac_full_name" | "rac_phone"
> &
  Partial<Pick<OpportunityLegacyFormData, "rac_address" | "rac_plz">>;

export const FALLBACK_PLZ = "12345";

export const DUMMY_ADDRESS_TITLE = "Dummy";

export function streetFromAddress(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) {
    return "";
  }
  return trimmed.replace(/[\s,]*\b\d{5}\b.*$/, "").trim();
}

async function hasOwnAddress(
  personId: number,
  addressId: number,
  manager: EntityManager,
): Promise<boolean> {
  const exists = await getRepository(manager, Address).existsBy({
    id: addressId,
  });
  return (
    exists &&
    !(await isAddressShared(addressId, manager, {
      entity: Person,
      id: personId,
    }))
  );
}

async function addSubmitterAddressIfMissing(
  person: Person,
  body: SubmitterFields,
  manager: DataSource | EntityManager,
): Promise<void> {
  const street = streetFromAddress(body.rac_address);
  const plz = normalizePostcode(body.rac_plz ?? "");
  if (!street && !plz) {
    return;
  }

  // a concurrent PATCH /person may give the Person its own address: decide on the locked row
  const run = async (em: EntityManager) => {
    const locked = await getRepository(em, Person).findOne({
      select: { id: true, addressId: true },
      where: { id: person.id },
      lock: { mode: "pessimistic_write" },
    });
    if (!locked) {
      return;
    }
    const { addressId } = locked;
    if (addressId && (await hasOwnAddress(person.id, addressId, em))) {
      person.addressId = addressId;
      return;
    }
    const resolved = plz
      ? await getRepository(em, Postcode).findOneBy({ value: plz })
      : null;
    const address = await createAddress(
      { street: street || undefined },
      resolved ? { id: resolved.id } : { value: FALLBACK_PLZ },
      em,
    );
    if (address) {
      person.addressId = address.id;
      await getRepository(em, Person).update(
        { id: person.id },
        { addressId: address.id },
      );
    }
  };

  if (
    manager instanceof EntityManager &&
    manager.queryRunner?.isTransactionActive
  ) {
    await run(manager);
  } else {
    const source = manager instanceof DataSource ? manager : manager.connection;
    await source.transaction(run);
  }
}

function resolveName(
  rawName: string | undefined,
  email: string,
): { firstName: string; middleName?: string; lastName?: string } {
  const { firstName, middleName, lastName } = getNameFields(
    (rawName ?? "").trim(),
  );
  return {
    firstName: firstName || email.split("@")[0] || "unknown",
    middleName,
    lastName,
  };
}

export type SubmitterOutcome =
  | { outcome: "none" }
  | { outcome: "contact"; person: Person }
  | { outcome: "account"; personId: number };

async function fillEmptyFields(
  person: Person,
  body: SubmitterFields,
  email: string,
  manager: DataSource | EntityManager,
): Promise<void> {
  const fullName = (body.rac_full_name ?? "").trim();
  const { firstName, middleName, lastName } = fullName
    ? resolveName(fullName, email)
    : { firstName: undefined, middleName: undefined, lastName: undefined };
  const phone = (body.rac_phone ?? "").trim();
  const filled: Partial<Person> = {};
  const samePerson =
    firstName?.toLowerCase() === person.firstName?.toLowerCase();
  if (
    samePerson &&
    !person.middleName &&
    !person.lastName &&
    (middleName || lastName)
  ) {
    filled.middleName = middleName;
    filled.lastName = lastName;
  }
  if (!person.phone && phone) {
    filled.phone = phone;
  }
  if (Object.keys(filled).length) {
    Object.assign(person, filled);
    await getRepository(manager, Person).update({ id: person.id }, filled);
  }
}

async function linkToAgent(
  personId: number,
  agentId: number,
  manager: DataSource | EntityManager,
): Promise<void> {
  const agentPersonRepository = getRepository(manager, AgentPerson);
  if (await agentPersonRepository.existsBy({ agentId, personId })) {
    return;
  }
  // A public form must never claim (and so reveal) a hidden NGO.
  const agent = await getRepository(manager, Agent).findOne({
    select: { id: true, unclaimed: true },
    where: { id: agentId },
  });
  await agentPersonRepository.save(
    new AgentPerson({
      agentId,
      personId,
      role: AgentRoleType.VOLUNTEER_COORDINATOR,
      source: AgentPersonSource.PUBLIC_FORM,
      ...(agent?.unclaimed ? { status: AgentMembershipStatus.PENDING } : {}),
    }),
  );
}

// the form is anonymous: a Person with a login is never changed or linked from it
export async function getOrCreateSubmitterPerson(
  body: SubmitterFields,
  agentId: number,
  manager: DataSource | EntityManager = dataSource,
): Promise<SubmitterOutcome> {
  const email = (body.rac_email ?? "").trim();
  if (!email) {
    return { outcome: "none" };
  }

  const personRepository = getRepository(manager, Person);
  const persons = await findPersonsByEmail(personRepository, email);
  const account = persons.find((person) => person.users?.length);
  if (account) {
    const member = await getRepository(manager, AgentPerson).existsBy({
      agentId,
      personId: account.id,
      status: AgentMembershipStatus.ACTIVE,
      source: IsNull(),
    });
    return member
      ? { outcome: "contact", person: account }
      : { outcome: "account", personId: account.id };
  }

  let person = persons[0];
  if (person) {
    await fillEmptyFields(person, body, email, manager);
  } else {
    const { firstName, middleName, lastName } = resolveName(
      body.rac_full_name,
      email,
    );
    person = await personRepository.save(
      new Person({
        firstName,
        middleName,
        lastName,
        email,
        phone: body.rac_phone || undefined,
      }),
    );
  }

  await addSubmitterAddressIfMissing(person, body, manager);
  await linkToAgent(person.id, agentId, manager);
  return { outcome: "contact", person };
}
