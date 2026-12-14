import {
  AgentMembershipStatus,
  AgentRoleType,
  OpportunityLegacyFormData,
} from "need4deed-sdk";
import { DataSource, EntityManager, ILike, IsNull } from "typeorm";
import { dataSource } from "../../../data/data-source";
import Address from "../../../data/entity/location/address.entity";
import Postcode from "../../../data/entity/location/postcode.entity";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Person from "../../../data/entity/person.entity";
import User from "../../../data/entity/user.entity";
import { AgentPersonSource } from "../../../data/types";
import { getRepository, normalizePostcode } from "../../../data/utils";
import { getNameFields } from "../../../services/dto/utils";
import { createAddress, isAddressShared } from "./address";
import { escapeLikePattern } from "./person-name-ilike";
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
  em: EntityManager,
): Promise<void> {
  const street = streetFromAddress(body.rac_address);
  const plz = normalizePostcode(body.rac_plz ?? "");
  if (!street && !plz) {
    return;
  }

  // a concurrent PATCH /person may give the Person its own address: decide on the locked row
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

// person is the locked row, so a concurrent PATCH /person's name or phone is kept
async function fillEmptyFields(
  person: Person,
  body: SubmitterFields,
  email: string,
  em: EntityManager,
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
    await getRepository(em, Person).update({ id: person.id }, filled);
  }
}

async function linkToAgent(
  personId: number,
  agentId: number,
  em: EntityManager,
): Promise<void> {
  const agentPersonRepository = getRepository(em, AgentPerson);
  if (await agentPersonRepository.existsBy({ agentId, personId })) {
    return;
  }
  // A public form must never claim (and so reveal) a hidden NGO.
  const agent = await getRepository(em, Agent).findOne({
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

function inTransaction<T>(
  manager: DataSource | EntityManager,
  run: (em: EntityManager) => Promise<T>,
): Promise<T> {
  if (
    manager instanceof EntityManager &&
    manager.queryRunner?.isTransactionActive
  ) {
    return run(manager);
  }
  const source = manager instanceof DataSource ? manager : manager.connection;
  return source.transaction(run);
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

  return inTransaction(manager, async (em) => {
    // two quick submits for a new email must find, not duplicate, the Person
    await em.query(
      "SELECT pg_advisory_xact_lock(hashtext('submitter-person:' || lower($1)))",
      [email],
    );
    const personRepository = getRepository(em, Person);
    const accountOutcome = async (
      account: Person,
    ): Promise<SubmitterOutcome> => {
      const member = await getRepository(em, AgentPerson).existsBy({
        agentId,
        personId: account.id,
        status: AgentMembershipStatus.ACTIVE,
        source: IsNull(),
      });
      return member
        ? { outcome: "contact", person: account }
        : { outcome: "account", personId: account.id };
    };

    const persons = await findPersonsByEmail(personRepository, email);
    const account = persons.find((person) => person.users?.length);
    if (account) {
      return accountOutcome(account);
    }

    // decide on the locked row: it may have been deleted, re-emailed or got a login meanwhile
    let person: Person | null = null;
    for (const candidate of persons) {
      const locked = await personRepository.findOne({
        where: { id: candidate.id, email: ILike(escapeLikePattern(email)) },
        lock: { mode: "pessimistic_write" },
      });
      if (!locked) {
        continue;
      }
      if (await getRepository(em, User).existsBy({ personId: locked.id })) {
        return accountOutcome(
          await personRepository.findOneOrFail({
            where: { id: locked.id },
            relations: ["users"],
          }),
        );
      }
      person = locked;
      break;
    }
    if (person) {
      await fillEmptyFields(person, body, email, em);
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

    await addSubmitterAddressIfMissing(person, body, em);
    await linkToAgent(person.id, agentId, em);
    return { outcome: "contact", person };
  });
}
