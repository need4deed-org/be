import { AgentMembershipStatus } from "need4deed-sdk";
import { EntityManager } from "typeorm";
import { dataSource } from "../../../data/data-source";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import { getRepository } from "../../../data/utils";

export async function getActiveAgentMemberships(
  personId: number,
  agentId?: number,
  manager?: EntityManager,
): Promise<AgentPerson[]> {
  const agentPersonRepository = manager
    ? manager.getRepository(AgentPerson)
    : getRepository(dataSource, AgentPerson);
  return agentPersonRepository.find({
    where: {
      personId,
      status: AgentMembershipStatus.ACTIVE,
      ...(agentId ? { agentId } : {}),
    },
    relations: ["agent"],
    order: { id: "ASC" },
  });
}
