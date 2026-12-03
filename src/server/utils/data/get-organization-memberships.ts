import { AgentMembershipStatus } from "need4deed-sdk";
import { dataSource } from "../../../data/data-source";
import OrganizationPerson from "../../../data/entity/m2m/organization-person";
import { getRepository } from "../../../data/utils";

export async function getActiveOrganizationMemberships(
  personId: number,
): Promise<OrganizationPerson[]> {
  const organizationPersonRepository = getRepository(
    dataSource,
    OrganizationPerson,
  );
  return organizationPersonRepository.find({
    where: {
      personId,
      status: AgentMembershipStatus.ACTIVE,
    },
    relations: ["organization"],
    order: { id: "ASC" },
  });
}
