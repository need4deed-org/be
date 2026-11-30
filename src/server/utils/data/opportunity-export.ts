import { FastifyRequest } from "fastify";
import {
  ApiOpportunityGetList,
  EntityTableName,
  joinCsvList,
  joinCsvPair,
  Lang,
  OPPORTUNITY_EXPORT_CSV_COLUMNS,
  OPPORTUNITY_EXPORT_CSV_HEADERS,
  OpportunityExportCsvColumn,
  OpportunitySortField,
  OpportunityVolunteerStatusType,
  SortOrder,
} from "need4deed-sdk";
import { In } from "typeorm";
import { dataSource } from "../../../data/data-source";
import Opportunity from "../../../data/entity/opportunity/opportunity.entity";
import Category from "../../../data/entity/profile/category.entity";
import { getRepository } from "../../../data/utils";
import { QuerystringOpportunityList } from "../../types";
import { findHiddenFromStaff } from "../pii/volunteer-visibility";
import { assertCommuteFilterAccess } from "./commute-where";
import { joinCsvAvailability } from "./csv";
import { getOpportunityListWhere } from "./get-opportunity-list-where";
import { isStaffRole } from "./is-staff-role";
import { andIntoWhere } from "./merge-into-where";
import {
  dtoOpportunityListForCaller,
  loadOpportunityList,
} from "./opportunity-list";
import { loadOptionTitles, OptionTitles } from "./option-titles";

const MATCHED_STATUSES: OpportunityVolunteerStatusType[] = [
  OpportunityVolunteerStatusType.MATCHED,
  OpportunityVolunteerStatusType.ACTIVE,
];

export type OpportunityExportQuery = Omit<
  QuerystringOpportunityList,
  "page" | "limit" | "language"
> & { language?: Lang };

async function findExportOpportunityIds(
  request: FastifyRequest,
  agentIds: number[],
  query: OpportunityExportQuery,
  lang: Lang,
): Promise<number[]> {
  const role = request.authUser?.role;
  assertCommuteFilterAccess(query.filter, role);
  const where = await getOpportunityListWhere(
    query.filter,
    lang,
    query,
    isStaffRole(role),
  );
  andIntoWhere(where, "agentId", In(agentIds));
  const rows = await request.server.db.opportunityRepository.find({
    where,
    select: { id: true, createdAt: true },
    order: {
      createdAt: query.sortOrder === SortOrder.OldToNew ? "ASC" : "DESC",
      id: "ASC",
    },
  });
  return rows.map(({ id }) => id);
}

function sortByStartDate(
  pairs: [Opportunity, ApiOpportunityGetList][],
  sortOrder: SortOrder | undefined,
): [Opportunity, ApiOpportunityGetList][] {
  const direction = sortOrder === SortOrder.OldToNew ? 1 : -1;
  const startOf = ([opportunity]: [Opportunity, ApiOpportunityGetList]) =>
    opportunity.onetimer?.date
      ? new Date(opportunity.onetimer.date).getTime()
      : null;
  return [...pairs].sort((a, b) => {
    const [startA, startB] = [startOf(a), startOf(b)];
    if (startA === startB) {
      return 0;
    }
    if (startA === null) {
      return 1;
    }
    if (startB === null) {
      return -1;
    }
    return (startA - startB) * direction;
  });
}

function opportunityExportCells(
  opportunity: Opportunity,
  dto: ApiOpportunityGetList,
  matchedNames: string[],
  matchedCount: number,
  categoryTitles: Map<number, string>,
  titleOf: OptionTitles,
): Record<OpportunityExportCsvColumn, string> {
  const address = opportunity.address;
  return {
    title: dto.title ?? "",
    agentTitle: dto.agentTitle ?? "",
    category: categoryTitles.get(Number(dto.category?.id)) ?? "",
    volunteerType: dto.volunteerType ?? "",
    statusOpportunity: dto.statusOpportunity ?? "",
    statusMatch: dto.statusMatch ?? "",
    availability: joinCsvAvailability(dto.availability ?? []),
    appointmentDate: dto.appointmentDate ?? "",
    appointmentTime: dto.appointmentTime ?? "",
    address: [address?.street, address?.city].filter(Boolean).join(", "),
    postcode: dto.postcode ?? "",
    district: dto.district?.id
      ? titleOf(EntityTableName.DISTRICT, { id: Number(dto.district.id) })
      : "",
    languages: joinCsvList(
      (dto.languages ?? []).map(({ id, title, proficiency }) =>
        joinCsvPair(
          titleOf(EntityTableName.LANGUAGE, { id: Number(id), title }),
          proficiency,
        ),
      ),
    ),
    activities: joinCsvList(
      (dto.activities ?? []).map(({ id }) =>
        titleOf(EntityTableName.ACTIVITY, { id: Number(id) }),
      ),
    ),
    skills: joinCsvList(
      (opportunity.deal?.dealSkill ?? [])
        .filter(Boolean)
        .map(({ skill }) => titleOf(EntityTableName.SKILL, skill)),
    ),
    description: opportunity.info ?? "",
    numberOfVolunteers:
      dto.numberOfVolunteers === undefined || dto.numberOfVolunteers === null
        ? ""
        : String(dto.numberOfVolunteers),
    volunteerNames: joinCsvList(matchedNames),
    matchedVolunteerCount: String(matchedCount),
    createdAt: new Date(opportunity.createdAt).toISOString(),
  };
}

export async function buildOpportunityExportRows(
  request: FastifyRequest,
  agentIds: number[],
  query: OpportunityExportQuery,
  lang: Lang,
): Promise<string[][]> {
  const headers = OPPORTUNITY_EXPORT_CSV_COLUMNS.map(
    (column) => OPPORTUNITY_EXPORT_CSV_HEADERS[lang][column],
  );
  if (agentIds.length === 0) {
    return [headers];
  }
  const ids = await findExportOpportunityIds(request, agentIds, query, lang);
  if (ids.length === 0) {
    return [headers];
  }
  const fastify = request.server;
  const opportunities = await loadOpportunityList(fastify, ids, [
    "deal.dealSkill.skill",
  ]);
  const matches = opportunities.flatMap(({ opportunityVolunteer }) =>
    (opportunityVolunteer ?? []).filter(({ status }) =>
      MATCHED_STATUSES.includes(status),
    ),
  );
  const [hidden, titleOf, categories] = await Promise.all([
    findHiddenFromStaff(
      request,
      matches.map(({ volunteerId }) => volunteerId),
    ),
    loadOptionTitles(lang),
    getRepository(dataSource, Category).find({
      select: { id: true, title: true },
    }),
  ]);
  const categoryTitles = new Map(
    categories.map(({ id, title }) => [id, title]),
  );
  const dtos = await dtoOpportunityListForCaller(
    fastify,
    request,
    opportunities,
    lang,
  );
  const pairs = opportunities.map(
    (opportunity, index) =>
      [opportunity, dtos[index]] as [Opportunity, ApiOpportunityGetList],
  );
  const ordered =
    query.sortBy === OpportunitySortField.START_DATE
      ? sortByStartDate(pairs, query.sortOrder)
      : pairs;

  return [
    headers,
    ...ordered.map(([opportunity, dto]) => {
      const matched = (opportunity.opportunityVolunteer ?? []).filter(
        ({ status }) => MATCHED_STATUSES.includes(status),
      );
      const names = matched
        .filter(({ volunteerId }) => !hidden.has(volunteerId))
        .map(({ volunteer }) => volunteer?.person?.name)
        .filter((name): name is string => Boolean(name));
      const cells = opportunityExportCells(
        opportunity,
        dto,
        names,
        matched.length,
        categoryTitles,
        titleOf,
      );
      return OPPORTUNITY_EXPORT_CSV_COLUMNS.map((column) => cells[column]);
    }),
  ];
}
