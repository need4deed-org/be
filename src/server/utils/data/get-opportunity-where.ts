import {
  EntityTableName,
  OpportunityType,
  TranslationStatus,
} from "need4deed-sdk";
import {
  Between,
  FindOptionsWhere,
  ILike,
  In,
  IsNull,
  LessThanOrEqual,
  MoreThanOrEqual,
  Not,
  Raw,
} from "typeorm";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import { berlinDayBoundaries } from "../../../services/jobs/berlin-dates";
import {
  QuerystringOpportunityFiltering,
  QuerystringOpportunityList,
} from "../../types";
import { commentMatch } from "./comment-search-sql";
import { normalizeStringArrayInput } from "./for-routes";
import { dealIdIn } from "./get-availability-deal-ids";
import { STAFF_ROLES } from "./is-staff-role";
import { dealOptionMatch } from "./option-search-sql";
import { parseDateOnly } from "./parse-date-only";
import { escapeLikePattern } from "./person-name-ilike";

export type OpportunityAppointmentFilter = Pick<
  QuerystringOpportunityList,
  | "appointmentDateFrom"
  | "appointmentDateTo"
  | "hasAppointmentDate"
  | "excludeAccompanying"
>;

type SearchField = "title" | "info";

const SEARCH_FIELDS: readonly SearchField[] = ["title", "info"];

// Mirrors translation/resolve.ts: a translation is only displayed when it is
// DONE, in the response language, and its sourceHash still matches the
// current (JS-trimmed) source text.
const TRIM_CHARS = " \t\n\r\f\v\u00a0\ufeff";
const TRANSLATION_SEARCH_SQL = (alias: string) => `${alias} IN (
  SELECT ft.opportunity_id
    FROM field_translation ft
    JOIN opportunity o ON o.id = ft.opportunity_id
   WHERE ft.language_id = :searchLanguageId
     AND ft.status = :searchTranslationStatus
     AND ft.field_name IN (:...searchFields)
     AND ft.translation ILIKE :searchPattern
     AND ft.source_hash = encode(sha256(convert_to(btrim(
           CASE ft.field_name WHEN 'title' THEN o.title ELSE o.info END,
           :searchTrimChars), 'UTF8')), 'hex'))`;

// Matches the original text or its displayed translation in the request
// language, on the given fields only.
export function getSearchBranches(
  pattern: string,
  languageId?: number,
  fields: readonly SearchField[] = SEARCH_FIELDS,
): FindOptionsWhere<Opportunity>[] {
  const branches: FindOptionsWhere<Opportunity>[] = fields.map((field) => ({
    [field]: ILike(pattern),
  }));
  if (languageId !== undefined) {
    branches.push({
      id: Raw(TRANSLATION_SEARCH_SQL, {
        searchLanguageId: languageId,
        searchFields: fields,
        searchTranslationStatus: TranslationStatus.DONE,
        searchPattern: pattern,
        searchTrimChars: TRIM_CHARS,
      }),
    });
  }
  return branches;
}

const getProfileSearchSql =
  (searchComments: boolean | number[]) => (alias: string) => {
    const commentClause =
      searchComments === true
        ? `
      OR ${commentMatch(EntityTableName.OPPORTUNITY, "op.id")}`
        : Array.isArray(searchComments) && searchComments.length > 0
          ? `
      OR (op.agent_id = ANY(:commentSearchAgentIds) AND ${commentMatch(EntityTableName.OPPORTUNITY, "op.id", { excludeStaffAuthors: true })})`
          : "";
    return `${alias} IN (
  SELECT op.id FROM opportunity op
   WHERE EXISTS (SELECT 1 FROM agent a WHERE a.id = op.agent_id AND a.title ILIKE :searchPattern)
      OR EXISTS (SELECT 1 FROM district d WHERE d.id = op.district_id AND d.title ILIKE :searchPattern)
      OR ${dealOptionMatch("op.deal_id", "deal_district", "district")}
      OR ${dealOptionMatch("op.deal_id", "deal_language", "language")}
      OR ${dealOptionMatch("op.deal_id", "deal_skill", "skill")}
      OR ${dealOptionMatch("op.deal_id", "deal_activity", "activity")}${commentClause})`;
  };

function getProfileSearchBranch(
  pattern: string,
  searchComments: boolean | number[],
): FindOptionsWhere<Opportunity> {
  const params: Record<string, unknown> = { searchPattern: pattern };
  if (Array.isArray(searchComments) && searchComments.length > 0) {
    params.commentSearchAgentIds = searchComments;
    params.commentSearchStaffRoles = [...STAFF_ROLES];
  }
  return {
    id: Raw(getProfileSearchSql(searchComments), params),
  };
}

function hasFilterValue(
  value: string | string[] | number | number[] | undefined,
): boolean {
  return Array.isArray(value) ? value.length > 0 : Boolean(value);
}

function getAppointmentDateWhere(
  appointment?: OpportunityAppointmentFilter,
): FindOptionsWhere<Opportunity> {
  const { appointmentDateFrom, appointmentDateTo, hasAppointmentDate } =
    appointment ?? {};

  if (appointmentDateFrom !== undefined || appointmentDateTo !== undefined) {
    const from =
      appointmentDateFrom !== undefined
        ? berlinDayBoundaries(parseDateOnly(appointmentDateFrom)).startOfDay
        : undefined;
    const to =
      appointmentDateTo !== undefined
        ? berlinDayBoundaries(parseDateOnly(appointmentDateTo)).endOfDay
        : undefined;

    return {
      onetimer: {
        date:
          from && to
            ? Between(from, to)
            : from
              ? MoreThanOrEqual(from)
              : LessThanOrEqual(to!),
      },
    } as FindOptionsWhere<Opportunity>;
  }

  if (hasAppointmentDate) {
    return { onetimerId: Not(IsNull()) } as FindOptionsWhere<Opportunity>;
  }

  return {};
}

function getTypeWhere(
  filter: QuerystringOpportunityFiltering["filter"],
  excludeAccompanying?: boolean,
): FindOptionsWhere<Opportunity> {
  if (hasFilterValue(filter?.type)) {
    const types = Array.isArray(filter.type) ? filter.type : [filter.type];
    const filtered = excludeAccompanying
      ? types.filter((type) => type !== OpportunityType.ACCOMPANYING)
      : types;
    return {
      type: normalizeStringArrayInput(filtered),
    } as FindOptionsWhere<Opportunity>;
  }

  return excludeAccompanying
    ? ({
        type: Not(OpportunityType.ACCOMPANYING),
      } as FindOptionsWhere<Opportunity>)
    : {};
}

function getDealWhere(
  filter: QuerystringOpportunityFiltering["filter"],
): Record<string, unknown> {
  const dealFilter: Record<string, unknown> = {};
  if (hasFilterValue(filter?.language)) {
    dealFilter.dealLanguage = {
      language: { id: normalizeStringArrayInput(filter.language) },
    };
  }
  if (hasFilterValue(filter?.activity)) {
    dealFilter.dealActivity = {
      activity: { id: normalizeStringArrayInput(filter.activity) },
    };
  }
  if (hasFilterValue(filter?.skill)) {
    dealFilter.dealSkill = {
      skill: { id: normalizeStringArrayInput(filter.skill) },
    };
  }
  return dealFilter;
}

export function getOpportunityWhere(
  filter: QuerystringOpportunityFiltering["filter"],
  appointment?: OpportunityAppointmentFilter,
  searchLanguageId?: number,
  availabilityDealIds: number[] | null = null,
  searchComments: boolean | number[] = false,
): FindOptionsWhere<Opportunity> | FindOptionsWhere<Opportunity>[] {
  const dealFilter = getDealWhere(filter);

  const base = {
    ...(availabilityDealIds ? { dealId: dealIdIn(availabilityDealIds) } : {}),
    ...(hasFilterValue(filter?.agentId)
      ? {
          agentId: Array.isArray(filter.agentId)
            ? In(filter.agentId)
            : filter.agentId,
        }
      : {}),
    ...getTypeWhere(filter, appointment?.excludeAccompanying),
    ...getAppointmentDateWhere(appointment),
    ...(hasFilterValue(filter?.status)
      ? {
          status: normalizeStringArrayInput(filter.status),
        }
      : {}),
    ...(hasFilterValue(filter?.match)
      ? {
          statusMatch: normalizeStringArrayInput(filter.match),
        }
      : {}),
    ...(Object.keys(dealFilter).length ? { deal: dealFilter } : {}),
  } as FindOptionsWhere<Opportunity>;

  const searchPattern = filter?.search
    ? `%${escapeLikePattern(filter.search)}%`
    : undefined;
  let branches: FindOptionsWhere<Opportunity>[] = searchPattern
    ? [
        ...getSearchBranches(searchPattern, searchLanguageId),
        getProfileSearchBranch(searchPattern, searchComments),
      ].map((branch) => ({
        ...base,
        ...branch,
      }))
    : [base];

  if (hasFilterValue(filter?.district)) {
    const districtIds = normalizeStringArrayInput(filter!.district!);
    branches = branches.flatMap((branch) => [
      { ...branch, districtId: districtIds },
      {
        ...branch,
        deal: {
          ...((branch.deal as Record<string, unknown>) ?? {}),
          dealDistrict: { district: { id: districtIds } },
        },
      },
    ]) as FindOptionsWhere<Opportunity>[];
  }

  return branches.length === 1 ? branches[0] : branches;
}
