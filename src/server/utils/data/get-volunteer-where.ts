import { LanguageMatch, QueryParamsKeys } from "need4deed-sdk";
import { ArrayOverlap, FindOptionsWhere, In, Raw } from "typeorm";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { QuerystringVolunteerFiltering } from "../../types";
import { CallerVisibility } from "../pii/visible-persons";
import { isSelfOnlyRole } from "../pii/volunteer-visibility";
import { normalizeStringArrayInput } from "./for-routes";
import { dealIdIn } from "./get-availability-deal-ids";
import { andIntoWhere } from "./merge-into-where";
import { platformPoolSql } from "./platform-pool";
import { getVolunteerSearchFragment } from "./volunteer-search";
import { toVolunteerTypes } from "./volunteer-types";

const NO_OWNER = "none";

export function normalizeVolunteerStatusFilter(
  value: string | string[] | undefined,
): string | string[] | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalize = (status: string) =>
    status.startsWith("vol-") ? status : `vol-${status}`;
  return Array.isArray(value) ? value.map(normalize) : normalize(value);
}

export function getVolunteerWhere(
  filter: QuerystringVolunteerFiltering["filter"],
  visibility: CallerVisibility | null = null,
  availabilityDealIds: number[] | null = null,
  need4deedAgentId: number | null = visibility?.need4deedAgentId ?? null,
  groupScopeAgentIds: number[] | null = null,
): FindOptionsWhere<Volunteer> {
  const requested = filter?.ownerAgent ? [filter.ownerAgent].flat() : null;
  const requestedIds = (requested ?? []).map(Number).filter(Number.isInteger);
  const requestsPool =
    requested?.some(
      (owner) =>
        owner === NO_OWNER ||
        (!!need4deedAgentId && Number(owner) === need4deedAgentId),
    ) ?? false;

  const where: FindOptionsWhere<Volunteer> = {
    ...getVolunteerFilterWhere(filter),
  };
  if (availabilityDealIds) {
    andIntoWhere(where, "dealId", dealIdIn(availabilityDealIds));
  }
  if (requested) {
    andIntoWhere(
      where,
      "id",
      Raw(
        (column) =>
          `${column} IN (SELECT id FROM volunteer WHERE ${requestsPool ? `${platformPoolSql("owner_agent_id", need4deedAgentId)} OR ` : ""}owner_agent_id = ANY(:requestedOwners) UNION SELECT volunteer_id FROM volunteer_agent_link WHERE agent_id = ANY(:requestedLinkAgents))`,
        {
          requestedOwners: requestedIds,
          requestedLinkAgents: visibility
            ? requestedIds.filter((id) => visibility.agentIds.has(id))
            : requestedIds,
        },
      ),
    );
  }
  if (filter?.search) {
    const { sql, params } = getVolunteerSearchFragment(
      filter.search,
      visibility,
    );
    andIntoWhere(
      where,
      "id",
      Raw((column) => `${column} IN (${sql})`, params),
    );
  }
  if (groupScopeAgentIds !== null) {
    andIntoWhere(
      where,
      "id",
      Raw(
        (column) =>
          `${column} IN (SELECT id FROM volunteer WHERE owner_agent_id = ANY(:groupScopeAgentIds))`,
        { groupScopeAgentIds },
      ),
    );
  } else if (visibility && isSelfOnlyRole(visibility.role)) {
    andIntoWhere(
      where,
      "id",
      Raw(
        (column) =>
          `${column} IN (SELECT v.id FROM "public"."volunteer" v JOIN "public"."user" u ON u.person_id = v.person_id WHERE u.id = :selfUserId)`,
        { selfUserId: visibility.userId },
      ),
    );
  } else if (visibility) {
    const clauses = [
      ...(visibility.excludePlatformPool
        ? []
        : [platformPoolSql("owner_agent_id", need4deedAgentId)]),
      "owner_agent_id = ANY(:visibleOwners)",
      "person_id = ANY(:visiblePersons)",
    ];
    andIntoWhere(
      where,
      "id",
      Raw(
        (column) =>
          `${column} IN (SELECT id FROM volunteer WHERE ${clauses.join(" OR ")})`,
        {
          visibleOwners: [...visibility.ownerAgentIds],
          visiblePersons: [...visibility.personIds],
        },
      ),
    );
  }
  return where;
}

export function getVolunteerFilterWhere(
  filter: QuerystringVolunteerFiltering["filter"],
): FindOptionsWhere<Volunteer> {
  const dealFilter: Record<string, unknown> = {};
  const matchesAllLanguages =
    filter?.[QueryParamsKeys.LANGUAGE_MATCH] === LanguageMatch.ALL;
  const languages = [filter?.language ?? []].flat().filter(Boolean);
  const languageIds = matchesAllLanguages
    ? [...new Set(languages.map(Number))]
    : [];
  if (languages.length && !matchesAllLanguages) {
    dealFilter.dealLanguage = { language: { id: In(languages) } };
  }
  if (filter?.activity) {
    dealFilter.dealActivity = {
      activity: { id: normalizeStringArrayInput(filter.activity) },
    };
  }
  if (filter?.skill) {
    dealFilter.dealSkill = {
      skill: { id: normalizeStringArrayInput(filter.skill) },
    };
  }
  if (filter?.district) {
    dealFilter.dealDistrict = {
      district: { id: normalizeStringArrayInput(filter.district) },
    };
  }

  return {
    ...(languageIds.length
      ? {
          dealId: Raw(
            (column) =>
              // TypeORM expands ${column} only when a space, "=", ")" or "," follows
              `(SELECT COUNT(DISTINCT dl.language_id) FROM deal_language dl WHERE dl.language_id = ANY(:selectedLanguageIds) AND dl.deal_id = ${column} ) = :selectedLanguageCount`,
            {
              selectedLanguageIds: languageIds,
              selectedLanguageCount: languageIds.length,
            },
          ),
        }
      : {}),
    ...(filter?.type
      ? {
          statusTypes: ArrayOverlap(toVolunteerTypes([filter.type].flat())),
        }
      : {}),
    ...(filter?.engagement
      ? { statusEngagement: normalizeStringArrayInput(filter.engagement) }
      : {}),
    ...(filter?.match
      ? { statusMatch: normalizeStringArrayInput(filter.match) }
      : {}),
    ...(Object.keys(dealFilter).length ? { deal: dealFilter } : {}),
  } as FindOptionsWhere<Volunteer>;
}
