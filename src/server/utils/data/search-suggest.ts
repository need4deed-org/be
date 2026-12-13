import { FastifyRequest } from "fastify";
import {
  ApiSearchSuggestion,
  QueryParamsKeys,
  SearchScope,
  SearchSuggestionCategory,
  UserRole,
} from "need4deed-sdk";
import { FindOptionsWhere, ObjectLiteral, Repository } from "typeorm";
import {
  dtoSearchSuggestion,
  SearchSuggestionRow,
} from "../../../services/dto/dto-search-suggestion";
import { getOpportunityListWhereForCaller } from "../../../services/opportunity/list-opportunities";
import { resolveCallerMask } from "../pii/pre-serialization";
import { CallerVisibility } from "../pii/visible-persons";
import {
  applyStaffVolunteerScope,
  resolveVolunteerVisibility,
} from "../pii/volunteer-visibility";
import { getAgentListWhereForCaller } from "./get-agent-where";
import { getVolunteerWhere } from "./get-volunteer-where";
import { getNeed4deedAgentId } from "./need4deed-agent";
import { optionTitleMatch } from "./option-search-sql";
import { escapeLikePattern } from "./person-name-ilike";
import { personFullNameSql, searchesPhoneDigits } from "./volunteer-search";

type CategoryQuery = {
  category: SearchSuggestionCategory;
  filterKey?: string;
  sql: string;
};

type ScopedQueries = {
  scopedSql: string;
  categories: CategoryQuery[];
  params: Record<string, unknown>;
};

const SCOPED_IDS = "SELECT scoped_id FROM scoped_ids";

function scopedIdsSql<Entity extends ObjectLiteral>(
  repository: Repository<Entity>,
  where: FindOptionsWhere<Entity> | FindOptionsWhere<Entity>[],
): { sql: string; params: Record<string, unknown> } {
  const query = repository
    .createQueryBuilder("scoped")
    .setFindOptions({ select: { id: true } as never, where });
  return { sql: query.getQuery(), params: query.getParameters() };
}

function ngoTitleVisibility(visibility: CallerVisibility | null): string {
  return visibility?.role === UserRole.VOLUNTEER
    ? "AND a.id = ANY(:suggestVisibleAgentIds)"
    : "";
}

function ngoTitleParams(
  visibility: CallerVisibility | null,
): Record<string, unknown> {
  return visibility?.role === UserRole.VOLUNTEER
    ? {
        suggestVisibleAgentIds: [
          ...visibility.agentIds,
          ...visibility.matchedAgentIds,
        ],
      }
    : {};
}

const optionInDeals = (
  optionTable: string,
  joinTable: string,
  dealIdsSql: string,
) =>
  `SELECT o.id, o.title AS label FROM ${optionTable} o WHERE ${optionTitleMatch("o", optionTable)} AND EXISTS (SELECT 1 FROM ${joinTable} j WHERE j.${optionTable}_id = o.id AND j.deal_id IN (${dealIdsSql}))`;

const dealOptionCategories = (dealIdsSql: string): CategoryQuery[] => [
  {
    category: SearchSuggestionCategory.LANGUAGE,
    filterKey: QueryParamsKeys.LANGUAGE,
    sql: optionInDeals("language", "deal_language", dealIdsSql),
  },
  {
    category: SearchSuggestionCategory.SKILL,
    filterKey: "skill",
    sql: optionInDeals("skill", "deal_skill", dealIdsSql),
  },
  {
    category: SearchSuggestionCategory.ACTIVITY,
    filterKey: "activity",
    sql: optionInDeals("activity", "deal_activity", dealIdsSql),
  },
];

async function volunteerQueries(
  request: FastifyRequest,
  search: string,
): Promise<ScopedQueries> {
  const [visibility, need4deedAgentId] = await Promise.all([
    resolveVolunteerVisibility(request),
    getNeed4deedAgentId(request),
  ]);
  const where = getVolunteerWhere(
    undefined,
    visibility,
    null,
    need4deedAgentId,
  );
  await applyStaffVolunteerScope(request, where);
  const scoped = scopedIdsSql(request.server.db.volunteerRepository, where);
  const visiblePerson = visibility ? "AND p.id = ANY(:suggestPersonIds)" : "";
  const fullName = personFullNameSql("p");
  const phoneMatch = searchesPhoneDigits(search)
    ? " OR regexp_replace(p.phone, '\\D', '', 'g') LIKE :suggestDigits"
    : "";
  const personRows = `FROM volunteer v JOIN person p ON p.id = v.person_id WHERE v.id IN (${SCOPED_IDS}) ${visiblePerson}`;
  const dealIds = `SELECT v.deal_id FROM volunteer v WHERE v.id IN (${SCOPED_IDS})`;

  return {
    scopedSql: scoped.sql,
    categories: [
      {
        category: SearchSuggestionCategory.NAME,
        sql: `SELECT v.id, ${fullName} AS label ${personRows} AND ${fullName} ILIKE :searchPattern`,
      },
      {
        category: SearchSuggestionCategory.CONTACT,
        sql: `SELECT v.id, CASE WHEN p.email ILIKE :searchPattern THEN p.email ELSE p.phone END AS label ${personRows} AND (p.email ILIKE :searchPattern OR p.phone ILIKE :searchPattern${phoneMatch})`,
      },
      ...dealOptionCategories(dealIds),
      {
        category: SearchSuggestionCategory.DISTRICT,
        filterKey: QueryParamsKeys.DISTRICT,
        sql: optionInDeals("district", "deal_district", dealIds),
      },
      {
        category: SearchSuggestionCategory.NGO,
        filterKey: QueryParamsKeys.OWNER_AGENT,
        sql: `SELECT a.id, a.title AS label FROM agent a WHERE a.title ILIKE :searchPattern ${ngoTitleVisibility(visibility)} AND (EXISTS (SELECT 1 FROM volunteer v WHERE v.owner_agent_id = a.id AND v.id IN (${SCOPED_IDS})) OR EXISTS (SELECT 1 FROM volunteer_agent_link l WHERE l.agent_id = a.id AND l.volunteer_id IN (${SCOPED_IDS})${visibility ? " AND l.agent_id = ANY(:suggestLinkAgentIds)" : ""}))`,
      },
    ],
    params: {
      ...scoped.params,
      ...ngoTitleParams(visibility),
      suggestLinkAgentIds: visibility ? [...visibility.agentIds] : [],
      suggestPersonIds: visibility ? [...visibility.personIds] : [],
      suggestDigits: `%${search.replace(/\D/g, "")}%`,
    },
  };
}

async function opportunityQueries(
  request: FastifyRequest,
): Promise<ScopedQueries | null> {
  const [where, visibility] = await Promise.all([
    getOpportunityListWhereForCaller(request, {}),
    resolveCallerMask(request),
  ]);
  if (!where) {
    return null;
  }
  const scoped = scopedIdsSql(request.server.db.opportunityRepository, where);
  const dealIds = `SELECT op.deal_id FROM opportunity op WHERE op.id IN (${SCOPED_IDS})`;

  return {
    scopedSql: scoped.sql,
    categories: [
      {
        category: SearchSuggestionCategory.NAME,
        sql: `SELECT op.id, op.title AS label FROM opportunity op WHERE op.id IN (${SCOPED_IDS}) AND op.title ILIKE :searchPattern`,
      },
      ...dealOptionCategories(dealIds),
      {
        category: SearchSuggestionCategory.DISTRICT,
        filterKey: QueryParamsKeys.DISTRICT,
        sql: `SELECT d.id, d.title AS label FROM district d WHERE d.title ILIKE :searchPattern AND (EXISTS (SELECT 1 FROM opportunity op WHERE op.district_id = d.id AND op.id IN (${SCOPED_IDS})) OR EXISTS (SELECT 1 FROM deal_district j WHERE j.district_id = d.id AND j.deal_id IN (${dealIds})))`,
      },
      {
        category: SearchSuggestionCategory.NGO,
        filterKey: QueryParamsKeys.AGENT,
        sql: `SELECT a.id, a.title AS label FROM agent a WHERE a.title ILIKE :searchPattern ${ngoTitleVisibility(visibility)} AND EXISTS (SELECT 1 FROM opportunity op WHERE op.agent_id = a.id AND op.id IN (${SCOPED_IDS}))`,
      },
    ],
    params: { ...scoped.params, ...ngoTitleParams(visibility) },
  };
}

async function agentQueries(request: FastifyRequest): Promise<ScopedQueries> {
  const { where } = await getAgentListWhereForCaller(request, undefined);
  const scoped = scopedIdsSql(request.server.db.agentRepository, where);
  const scopedAgents = `SELECT 1 FROM agent a WHERE a.id IN (${SCOPED_IDS})`;

  return {
    scopedSql: scoped.sql,
    categories: [
      {
        category: SearchSuggestionCategory.NAME,
        sql: `SELECT a.id, a.title AS label FROM agent a WHERE a.id IN (${SCOPED_IDS}) AND a.title ILIKE :searchPattern`,
      },
      {
        category: SearchSuggestionCategory.DISTRICT,
        filterKey: QueryParamsKeys.DISTRICT,
        sql: `SELECT d.id, d.title AS label FROM district d WHERE d.title ILIKE :searchPattern AND EXISTS (${scopedAgents} AND a.district_id = d.id)`,
      },
      {
        category: SearchSuggestionCategory.TYPE,
        filterKey: "type",
        sql: `SELECT t.id, t.title AS label FROM agent_type t WHERE ${optionTitleMatch("t", "agent_type")} AND EXISTS (${scopedAgents} AND a.agent_type_id = t.id)`,
      },
    ],
    params: scoped.params,
  };
}

const rankedCategory = (
  { category, filterKey, sql }: CategoryQuery,
  index: number,
) =>
  `(SELECT ${index} AS category_order, ROW_NUMBER() OVER (ORDER BY c.label ILIKE :searchPrefix DESC, c.label, c.id) AS position, '${category}' AS category, ${filterKey ? `'${filterKey}'` : "CAST(NULL AS text)"} AS filter_key, c.id, c.label FROM (SELECT DISTINCT id, label FROM (${sql}) m) c ORDER BY position LIMIT :suggestLimit)`;

export async function suggestSearch(
  request: FastifyRequest,
  scope: SearchScope,
  search: string,
  limit: number,
): Promise<ApiSearchSuggestion[]> {
  const queries =
    scope === SearchScope.VOLUNTEER
      ? await volunteerQueries(request, search)
      : scope === SearchScope.OPPORTUNITY
        ? await opportunityQueries(request)
        : await agentQueries(request);
  if (!queries) {
    return [];
  }

  const escaped = escapeLikePattern(search);
  const params = {
    ...queries.params,
    searchPattern: `%${escaped}%`,
    searchPrefix: `${escaped}%`,
    suggestLimit: limit,
  };
  const sql = `WITH scoped_ids AS (${queries.scopedSql}) SELECT category, filter_key, id, label FROM (${queries.categories.map(rankedCategory).join(" UNION ALL ")}) s ORDER BY category_order, position`;
  const manager = request.server.db.volunteerRepository.manager;
  const [query, values] = manager.connection.driver.escapeQueryWithParameters(
    sql,
    params,
    {},
  );
  const rows: SearchSuggestionRow[] = await manager.query(query, values);

  return rows.map(dtoSearchSuggestion);
}
