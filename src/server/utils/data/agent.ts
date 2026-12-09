import {
  AgentVolunteerSearchType,
  OpportunityStatusType,
  OptionById,
} from "need4deed-sdk";
import { DataSource, EntityManager } from "typeorm";
import { dataSource } from "../../../data/data-source";
import AgentLanguage from "../../../data/entity/m2m/agent-language";
import AgentService from "../../../data/entity/m2m/agent-service";
import Agent from "../../../data/entity/opportunity/agent.entity";
import { getRepository } from "../../../data/utils";
import { patchEntity } from "./common";

const AGENT_SEARCH_CASCADE_STATUSES = new Set<OpportunityStatusType>([
  OpportunityStatusType.NEW,
  OpportunityStatusType.ACTIVE,
  OpportunityStatusType.SEARCHING,
]);

export function impliesAgentSearching(status: OpportunityStatusType): boolean {
  return AGENT_SEARCH_CASCADE_STATUSES.has(status);
}

export async function setAgentSearching(
  agentId: number,
  manager: DataSource | EntityManager = dataSource,
): Promise<void> {
  await patchEntity(
    Agent,
    { searchStatus: AgentVolunteerSearchType.SEARCHING } as Partial<Agent>,
    agentId,
    manager,
  );
}

export async function updateAgentLanguages(
  agentId: number,
  languages: OptionById[],
  manager: DataSource | EntityManager = dataSource,
): Promise<void> {
  const agentLanguageRepository = getRepository(manager, AgentLanguage);

  const desiredLanguageIds = [
    ...new Set(languages.map(({ id }) => Number(id))),
  ];
  const current = await agentLanguageRepository.find({ where: { agentId } });
  const currentLanguageIds = current.map(({ languageId }) => languageId);

  const toRemove = current.filter(
    ({ languageId }) => !desiredLanguageIds.includes(languageId),
  );
  const toAdd = desiredLanguageIds
    .filter((languageId) => !currentLanguageIds.includes(languageId))
    .map((languageId) => new AgentLanguage({ agentId, languageId }));

  if (toRemove.length > 0) {
    await agentLanguageRepository.delete(toRemove.map(({ id }) => id));
  }
  if (toAdd.length > 0) {
    await agentLanguageRepository.save(toAdd);
  }
}

export async function updateAgentServices(
  agentId: number,
  serviceIds: number[],
  manager: DataSource | EntityManager = dataSource,
): Promise<void> {
  const agentServiceRepository = getRepository(manager, AgentService);

  const desiredServiceIds = [...new Set(serviceIds.map(Number))];
  const current = await agentServiceRepository.find({ where: { agentId } });
  const currentServiceIds = current.map(({ serviceId }) => serviceId);

  const toRemove = current.filter(
    ({ serviceId }) => !desiredServiceIds.includes(serviceId),
  );
  const toAdd = desiredServiceIds
    .filter((serviceId) => !currentServiceIds.includes(serviceId))
    .map((serviceId) => new AgentService({ agentId, serviceId }));

  if (toRemove.length > 0) {
    await agentServiceRepository.delete(toRemove.map(({ id }) => id));
  }
  if (toAdd.length > 0) {
    await agentServiceRepository.save(toAdd);
  }
}
