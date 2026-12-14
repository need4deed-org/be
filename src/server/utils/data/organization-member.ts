import {
  AgentMembershipStatus,
  AgentRoleType,
  ApiOrganizationMemberPost,
  UserRole,
} from "need4deed-sdk";
import { EntityManager } from "typeorm";
import { ConflictError, NotFoundError } from "../../../config";
import OrganizationPerson from "../../../data/entity/m2m/organization-person";
import Organization from "../../../data/entity/organization.entity";
import { getRepository } from "../../../data/utils";
import {
  findExistingAgentUserPerson,
  lockActiveAgentUserPerson,
} from "./create-agent-contact";

export async function listOrganizationMembers(
  manager: EntityManager,
  organizationId: number,
): Promise<OrganizationPerson[]> {
  const organizationExists = await getRepository(
    manager,
    Organization,
  ).existsBy({ id: organizationId });
  if (!organizationExists) {
    throw new NotFoundError(`Organization (id:${organizationId}) not found.`);
  }

  return getRepository(manager, OrganizationPerson)
    .createQueryBuilder("membership")
    .innerJoinAndSelect("membership.person", "person")
    .leftJoinAndSelect("person.users", "users", "users.role = :role", {
      role: UserRole.AGENT,
    })
    .where("membership.organizationId = :organizationId", { organizationId })
    .andWhere("membership.status = :status", {
      status: AgentMembershipStatus.ACTIVE,
    })
    .orderBy("person.firstName", "ASC")
    .addOrderBy("person.lastName", "ASC")
    .addOrderBy("membership.id", "ASC")
    .addOrderBy("users.id", "ASC")
    .getMany();
}

export async function addOrganizationMember(
  manager: EntityManager,
  organizationId: number,
  input: ApiOrganizationMemberPost,
): Promise<OrganizationPerson> {
  return manager.transaction(async (tx) => {
    const organizationExists = await getRepository(tx, Organization).existsBy({
      id: organizationId,
    });
    if (!organizationExists) {
      throw new NotFoundError(`Organization (id:${organizationId}) not found.`);
    }

    const person = await findExistingAgentUserPerson(tx, input.email);
    if (!person) {
      throw new NotFoundError("Active NGO user not found for this email.");
    }

    await lockActiveAgentUserPerson(tx, person.id);
    const repo = getRepository(tx, OrganizationPerson);
    const existing = await repo.findOne({
      where: { organizationId, personId: person.id, role: input.role },
    });
    if (existing) {
      if (existing.status === AgentMembershipStatus.ACTIVE) {
        throw new ConflictError(
          `Person (id:${person.id}) is already a member of organization (id:${organizationId}) with role ${input.role}.`,
        );
      }
      existing.status = AgentMembershipStatus.ACTIVE;
      return repo.save(existing);
    }

    return repo.save(
      new OrganizationPerson({
        organizationId,
        personId: person.id,
        role: input.role,
        status: AgentMembershipStatus.ACTIVE,
      }),
    );
  });
}

export async function removeOrganizationMember(
  manager: EntityManager,
  organizationId: number,
  personId: number,
  role?: AgentRoleType,
): Promise<void> {
  const result = await getRepository(manager, OrganizationPerson).delete({
    organizationId,
    personId,
    ...(role !== undefined ? { role } : {}),
  });
  if (!result.affected) {
    throw new NotFoundError(
      `Member (personId:${personId}) not found in organization (id:${organizationId}).`,
    );
  }
}
