import { FastifyRequest } from "fastify";
import {
  EntityTableName,
  joinCsvList,
  joinCsvPair,
  Lang,
  OpportunityVolunteerStatusType,
  QueryParamsKeys,
  SortOrder,
  VOLUNTEER_EXPORT_CSV_COLUMNS,
  VOLUNTEER_EXPORT_CSV_HEADERS,
  VolunteerExportCsvColumn,
  volunteerTypesFromStatusType,
} from "need4deed-sdk";
import { In, Raw } from "typeorm";
import Appreciation from "../../../data/entity/volunteer/appreciation.entity";
import Volunteer from "../../../data/entity/volunteer/volunteer.entity";
import { getAvailability } from "../../../services/dto/utils";
import { QuerystringVolunteerFiltering } from "../../types";
import {
  applyStaffVolunteerScope,
  resolveVolunteerVisibility,
} from "../pii/volunteer-visibility";
import {
  assertCommuteFilterAccess,
  resolveCommuteFilter,
  volunteerCommuteIdWhere,
} from "./commute-where";
import { joinCsvAvailability } from "./csv";
import { findAvailabilityDealIds } from "./get-availability-deal-ids";
import {
  getVolunteerWhere,
  normalizeVolunteerStatusFilter,
} from "./get-volunteer-where";
import { andIntoWhere } from "./merge-into-where";
import { loadOptionTitles, OptionTitles } from "./option-titles";
import { translateOpportunities } from "./translate-opportunities";

const EXPORT_MATCH_STATUSES = [
  OpportunityVolunteerStatusType.MATCHED,
  OpportunityVolunteerStatusType.ACTIVE,
  OpportunityVolunteerStatusType.PAST,
];

const VOLUNTEER_EXPORT_RELATIONS = [
  "person",
  "deal.postcode",
  "deal.dealLanguage.language",
  "deal.dealActivity.activity",
  "deal.dealSkill.skill",
  "deal.dealTimeslot.timeslot",
  "deal.dealDistrict.district",
];

export type VolunteerExportQuery = QuerystringVolunteerFiltering & {
  language?: Lang;
  sortOrder?: SortOrder;
};

type VolunteerExportExtras = {
  opportunities: string[];
  totalHours: number;
  appreciations: string[];
};

async function findExportVolunteers(
  request: FastifyRequest,
  agentIds: number[],
  query: VolunteerExportQuery,
): Promise<{
  volunteers: Volunteer[];
  canSeePerson: (volunteer: Volunteer) => boolean;
}> {
  const filter = query.filter
    ? {
        ...query.filter,
        engagement: normalizeVolunteerStatusFilter(query.filter.engagement),
        match: normalizeVolunteerStatusFilter(query.filter.match),
      }
    : undefined;
  assertCommuteFilterAccess(filter, request.authUser?.role);
  const [visibility, availabilityDealIds, commute] = await Promise.all([
    resolveVolunteerVisibility(request),
    findAvailabilityDealIds(filter?.availability),
    resolveCommuteFilter(filter, QueryParamsKeys.COMMUTE_OPPORTUNITY_ID),
  ]);
  const where = getVolunteerWhere(filter, visibility, availabilityDealIds);
  await applyStaffVolunteerScope(request, where);
  if (commute) {
    andIntoWhere(where, "id", volunteerCommuteIdWhere(commute));
  }
  andIntoWhere(
    where,
    "id",
    Raw(
      (column) =>
        `${column} IN (SELECT id FROM volunteer WHERE owner_agent_id = ANY(:exportAgentIds) UNION SELECT ov.volunteer_id FROM opportunity_volunteer ov JOIN opportunity o ON o.id = ov.opportunity_id WHERE o.agent_id = ANY(:exportAgentIds) AND ov.status = ANY(:exportMatchStatuses))`,
      { exportAgentIds: agentIds, exportMatchStatuses: EXPORT_MATCH_STATUSES },
    ),
  );
  const volunteers = await request.server.db.volunteerRepository.find({
    where,
    relations: VOLUNTEER_EXPORT_RELATIONS,
    relationLoadStrategy: "query",
    order: { id: query.sortOrder === SortOrder.OldToNew ? "ASC" : "DESC" },
  });
  return {
    volunteers,
    canSeePerson: ({ personId }) =>
      !visibility || visibility.personIds.has(personId),
  };
}

async function findExportExtras(
  request: FastifyRequest,
  agentIds: number[],
  volunteers: Volunteer[],
  lang: Lang,
): Promise<Map<number, VolunteerExportExtras>> {
  const { db } = request.server;
  const volunteerIds = volunteers.map(({ id }) => id);
  const ownedIds = volunteers
    .filter(
      ({ ownerAgentId }) => ownerAgentId && agentIds.includes(ownerAgentId),
    )
    .map(({ id }) => id);
  const [matches, appreciations] = await Promise.all([
    db.opportunityVolunteerRepository.find({
      where: {
        volunteerId: In(volunteerIds),
        opportunity: { agentId: In(agentIds) },
      },
      relations: ["opportunity", "activityLogs"],
      relationLoadStrategy: "query",
      order: { id: "ASC" },
    }),
    db.appreciationRepository.find({
      where: [
        {
          volunteerId: In(volunteerIds),
          opportunity: { agentId: In(agentIds) },
        },
        { volunteerId: In(ownedIds) },
      ],
      order: { id: "ASC" },
    }),
  ]);
  await translateOpportunities(
    request.server,
    matches.map(({ opportunity }) => opportunity),
    lang,
  );

  const extras = new Map<number, VolunteerExportExtras>(
    volunteerIds.map((id) => [
      id,
      { opportunities: [], totalHours: 0, appreciations: [] },
    ]),
  );
  for (const match of matches) {
    const extra = extras.get(match.volunteerId)!;
    extra.opportunities.push(
      joinCsvPair(match.opportunity.title, match.status),
    );
    extra.totalHours += (match.activityLogs ?? []).reduce(
      (sum, { hours }) => sum + hours,
      0,
    );
  }
  for (const appreciation of appreciations as Appreciation[]) {
    extras
      .get(appreciation.volunteerId)
      ?.appreciations.push(
        joinCsvPair(appreciation.title, appreciation.status),
      );
  }
  return extras;
}

function volunteerExportCells(
  volunteer: Volunteer,
  extra: VolunteerExportExtras,
  showPerson: boolean,
  titleOf: OptionTitles,
): Record<VolunteerExportCsvColumn, string> {
  const { deal } = volunteer;
  const person = showPerson ? volunteer.person : undefined;
  const titles = <K extends string>(
    list: EntityTableName,
    items: Record<K, { id: number; title: string }>[] | undefined,
    key: K,
  ) =>
    joinCsvList(
      (items ?? []).filter(Boolean).map((item) => titleOf(list, item[key])),
    );
  return {
    firstName: person?.firstName ?? "",
    lastName: person?.lastName ?? "",
    email: person?.email ?? "",
    phone: person?.phone ?? "",
    postcode: (showPerson && deal.postcode?.value) || "",
    languages: joinCsvList(
      (deal.dealLanguage ?? [])
        .filter(Boolean)
        .map(({ language, proficiency }) =>
          joinCsvPair(titleOf(EntityTableName.LANGUAGE, language), proficiency),
        ),
    ),
    activities: titles(EntityTableName.ACTIVITY, deal.dealActivity, "activity"),
    skills: titles(EntityTableName.SKILL, deal.dealSkill, "skill"),
    districts: titles(EntityTableName.DISTRICT, deal.dealDistrict, "district"),
    availability: joinCsvAvailability(getAvailability(deal.dealTimeslot) ?? []),
    statusTypes: joinCsvList(
      volunteerTypesFromStatusType(volunteer.statusType),
    ),
    statusEngagement: volunteer.statusEngagement ?? "",
    goodConductCertificate: volunteer.statusCGC ?? "",
    measlesVaccination: volunteer.statusVaccination ?? "",
    infoAbout: volunteer.infoAbout ?? "",
    infoExperience: volunteer.infoExperience ?? "",
    opportunities: joinCsvList(extra.opportunities),
    totalHours: extra.totalHours ? String(extra.totalHours) : "",
    appreciations: joinCsvList(extra.appreciations),
  };
}

export async function buildVolunteerExportRows(
  request: FastifyRequest,
  agentIds: number[],
  query: VolunteerExportQuery,
  lang: Lang,
): Promise<string[][]> {
  const headers = VOLUNTEER_EXPORT_CSV_COLUMNS.map(
    (column) => VOLUNTEER_EXPORT_CSV_HEADERS[lang][column],
  );
  if (agentIds.length === 0) {
    return [headers];
  }
  const { volunteers, canSeePerson } = await findExportVolunteers(
    request,
    agentIds,
    query,
  );
  if (volunteers.length === 0) {
    return [headers];
  }
  const [extras, titleOf] = await Promise.all([
    findExportExtras(request, agentIds, volunteers, lang),
    loadOptionTitles(lang),
  ]);
  return [
    headers,
    ...volunteers.map((volunteer) => {
      const cells = volunteerExportCells(
        volunteer,
        extras.get(volunteer.id)!,
        canSeePerson(volunteer),
        titleOf,
      );
      return VOLUNTEER_EXPORT_CSV_COLUMNS.map((column) => cells[column]);
    }),
  ];
}
