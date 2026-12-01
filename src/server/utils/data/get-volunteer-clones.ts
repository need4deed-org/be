import { FindOptionsWhere, Not } from "typeorm";
import { dataSource } from "../../../data/data-source";
import Person from "../../../data/entity/person.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { getRepository } from "../../../data/utils";
import { isHiddenFromStaff } from "../pii/volunteer-visibility";
import { resolveNeed4deedAgentId } from "./need4deed-agent";

export interface VolunteerCloneLookup {
  id: number;
  email?: string | null;
  phone?: string | null;
}

export async function getVolunteerClones({
  id,
  email,
  phone,
}: VolunteerCloneLookup): Promise<number[]> {
  const volunteerRepository = getRepository(dataSource, Volunteer);
  const personConditions: FindOptionsWhere<Person>[] = [];

  if (email) {
    personConditions.push({ email });
  }

  if (phone) {
    personConditions.push({ phone });
  }

  if (personConditions.length === 0) {
    return [];
  }

  const where: FindOptionsWhere<Volunteer> = {
    person: personConditions,
    id: Not(id),
  };

  const [clones, need4deedAgentId] = await Promise.all([
    volunteerRepository.find({
      where,
      select: { id: true, ownerAgentId: true },
    }),
    resolveNeed4deedAgentId(dataSource.manager).catch(() => null),
  ]);

  return clones
    .filter((clone) => !isHiddenFromStaff(clone, { need4deedAgentId }))
    .map((clone) => clone.id);
}
