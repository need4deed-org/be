import { validate } from "class-validator";
import { EntityManager, ILike, Repository } from "typeorm";
import { BadRequestError, PersonAlreadyRegisteredError } from "../../../config";
import Person from "../../../data/entity/person.entity";
import logger from "../../../logger";
import { escapeLikePattern } from "./person-name-ilike";

// every path that finds or attaches a Person by email takes this first, so they can't create two
export async function lockPersonEmail(
  manager: EntityManager,
  email: string,
): Promise<void> {
  await manager.query(
    "SELECT pg_advisory_xact_lock(hashtext('person-email:' || lower($1)))",
    [email],
  );
}

export function findPersonsByEmail(
  personRepository: Repository<Person>,
  email: string,
): Promise<Person[]> {
  return personRepository.find({
    where: { email: ILike(escapeLikePattern(email)) },
    relations: ["users"],
    order: { id: "ASC" },
  });
}

export async function findPersonByEmail(
  personRepository: Repository<Person>,
  email: string,
): Promise<Person | null> {
  const persons = await findPersonsByEmail(personRepository, email);
  return persons.find((person) => !person.users?.length) ?? persons[0] ?? null;
}

export function isUnclaimedPerson(person: Person | null): person is Person {
  return !!person && !person.users?.length;
}

async function buildNewPerson(
  newPersonData: Partial<Person>,
  email: string | null,
): Promise<Person> {
  const newPerson = new Person({ ...newPersonData, email });
  const errors = await validate(newPerson, {
    validationError: { target: false, value: false },
  });
  if (errors.length > 0) {
    logger.error(
      `New Person entity validation errors: ${JSON.stringify(errors)}`,
    );
    const messages = errors.flatMap((err) =>
      Object.values(err.constraints || {}),
    );
    throw new BadRequestError(
      `Validation failed for new person data: ${messages.join("; ")}`,
    );
  }
  return newPerson;
}

export async function resolvePersonByEmail(
  personRepository: Repository<Person>,
  email: string,
  newPersonData: Partial<Person>,
  registered: "reject" | "create" = "reject",
): Promise<Person> {
  const existingPerson = await findPersonByEmail(personRepository, email);
  if (isUnclaimedPerson(existingPerson)) {
    return existingPerson;
  }
  if (existingPerson && registered === "reject") {
    throw new PersonAlreadyRegisteredError();
  }
  return buildNewPerson(newPersonData, email);
}

// no email on the Person until verify-email proves it, so email lookups can't pick this copy
export async function resolveSelfRegistrationPerson(
  personRepository: Repository<Person>,
  email: string,
  newPersonData: Partial<Person>,
): Promise<Person> {
  const existingPerson = await findPersonByEmail(personRepository, email);
  if (existingPerson && !isUnclaimedPerson(existingPerson)) {
    throw new PersonAlreadyRegisteredError();
  }
  return buildNewPerson(newPersonData, null);
}
