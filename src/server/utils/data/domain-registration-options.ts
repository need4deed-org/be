import {
  AgentEngagementStatusType,
  AgentMembershipStatus,
} from "need4deed-sdk";
import { Brackets } from "typeorm";
import { dataSource } from "../../../data/data-source";
import AgentPerson from "../../../data/entity/m2m/agent-person";
import Agent from "../../../data/entity/opportunity/agent.entity";
import Organization from "../../../data/entity/organization.entity";
import { AgentPersonSource } from "../../../data/types/enums";
import { domainOrganizationTitles } from "../../../data/utils/organization-titles";
import { serializeAddress } from "../../../services/dto/dto-address";
import { websiteDomainSql } from "./ensure-domain-organization";
import { isFreeEmailDomain } from "./free-email-domains";

export interface DomainRegistrationOptions {
  domain: string;
  organizations: { id: number; title: string }[];
  agents: {
    id: number;
    title: string;
    address?: string;
    organizationId?: number;
  }[];
}

async function findDomainOrganizations(domain: string) {
  const titles = domainOrganizationTitles(domain);
  if (!titles) {
    return [];
  }
  return dataSource
    .getRepository(Organization)
    .createQueryBuilder("organization")
    .where(
      `(${websiteDomainSql("organization.website")} = :host OR lower(organization.title) IN (:...titles))`,
      {
        host: domain.replace(/^www\./, ""),
        titles: [domain, ...titles].map((t) => t.toLowerCase()),
      },
    )
    .orderBy("organization.title", "ASC")
    .getMany();
}

async function findAgentIdsWithMembersOnDomain(domain: string) {
  const suffix = `%@${domain}`;
  const rows = await dataSource
    .getRepository(AgentPerson)
    .createQueryBuilder("membership")
    .select("DISTINCT membership.agent_id", "agentId")
    .innerJoin("membership.person", "person")
    .leftJoin("person.users", "user")
    .where("membership.status = :active", {
      active: AgentMembershipStatus.ACTIVE,
    })
    .andWhere(
      "(membership.source IS NULL OR membership.source <> :publicForm)",
      { publicForm: AgentPersonSource.PUBLIC_FORM },
    )
    .andWhere(
      new Brackets((qb) =>
        qb
          .where("lower(person.email) LIKE :suffix", { suffix })
          .orWhere("lower(user.email) LIKE :suffix", { suffix }),
      ),
    )
    .getRawMany<{ agentId: number }>();
  return rows.map((row) => Number(row.agentId));
}

export async function findDomainRegistrationOptions(
  email: string,
): Promise<DomainRegistrationOptions> {
  const domain = (email || "").split("@").pop()?.toLowerCase() ?? "";
  if (!domain || isFreeEmailDomain(domain)) {
    return { domain, organizations: [], agents: [] };
  }

  const organizations = await findDomainOrganizations(domain);
  const memberAgentIds = await findAgentIdsWithMembersOnDomain(domain);
  const organizationIds = organizations.map((o) => o.id);
  if (memberAgentIds.length === 0 && organizationIds.length === 0) {
    return {
      domain,
      organizations: [],
      agents: [],
    };
  }

  const agents = await dataSource
    .getRepository(Agent)
    .createQueryBuilder("agent")
    .leftJoinAndSelect("agent.address", "address")
    .leftJoinAndSelect("address.postcode", "postcode")
    .where("agent.unclaimed = false")
    .andWhere("agent.engagementStatus != :inactive", {
      inactive: AgentEngagementStatusType.INACTIVE,
    })
    .andWhere(
      new Brackets((qb) => {
        qb.where("agent.id IN (:...memberAgentIds)", {
          memberAgentIds: memberAgentIds.length ? memberAgentIds : [0],
        });
        qb.orWhere("agent.organizationId IN (:...organizationIds)", {
          organizationIds: organizationIds.length ? organizationIds : [0],
        });
      }),
    )
    .orderBy("agent.title", "ASC")
    .getMany();

  return {
    domain,
    organizations: organizations.map(({ id, title }) => ({ id, title })),
    agents: agents.map((agent) => {
      const address = serializeAddress(agent.address);
      return {
        id: agent.id,
        title: agent.title,
        ...(address ? { address } : {}),
        ...(agent.organizationId
          ? { organizationId: agent.organizationId }
          : {}),
      };
    }),
  };
}
