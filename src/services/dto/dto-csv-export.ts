import {
  ApiAvailability,
  ApiOpportunityGetList,
  EntityTableName,
  joinCsvList,
  joinCsvPair,
  Lang,
  OPPORTUNITY_EXPORT_CSV_COLUMNS,
  OpportunityExportCsvColumn,
  VOLUNTEER_EXPORT_CSV_COLUMNS,
  VolunteerExportCsvColumn,
  volunteerTypesFromStatusType,
} from "need4deed-sdk";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";
import logger from "../../logger";
import { formatCsvHours } from "../../server/utils/data/csv";
import {
  getAvailabilityTryCatch,
  getOpportunityDescription,
} from "./dto-opportunity";

export type OptionTitles = (
  list: EntityTableName,
  item: { id: number; title?: string },
) => string;

export type VolunteerExportExtras = {
  opportunities: string[];
  totalHours: number;
  appreciations: string[];
};

export type OpportunityExportExtras = {
  matchedNames: string[];
  matchedCount: number;
  categoryTitle: string;
};

const joinCsvTitles = (titles: string[]) => joinCsvList(titles.filter(Boolean));

const joinCsvAvailability = (availability: ApiAvailability[]) =>
  joinCsvList(
    availability.map(({ day, daytime }) =>
      day ? joinCsvPair(day, String(daytime)) : String(daytime),
    ),
  );

function optionTitles<K extends string>(
  titleOf: OptionTitles,
  list: EntityTableName,
  items: Record<K, { id: number; title?: string }>[] | undefined,
  key: K,
): string {
  return joinCsvTitles(
    (items ?? [])
      .filter((item) => item?.[key])
      .map((item) => titleOf(list, item[key])),
  );
}

function volunteerExportCells(
  volunteer: Volunteer,
  extra: VolunteerExportExtras,
  showPerson: boolean,
  titleOf: OptionTitles,
  lang: Lang,
): Record<VolunteerExportCsvColumn, string> {
  const deal = volunteer.deal;
  const person = showPerson ? volunteer.person : undefined;
  return {
    firstName: person?.firstName ?? "",
    lastName: person?.lastName ?? "",
    email: person?.email ?? "",
    phone: person?.phone ?? "",
    postcode: (showPerson && deal?.postcode?.value) || "",
    languages: joinCsvList(
      (deal?.dealLanguage ?? [])
        .filter((item) => item?.language)
        .map(({ language, proficiency }) =>
          joinCsvPair(titleOf(EntityTableName.LANGUAGE, language), proficiency),
        ),
    ),
    activities: optionTitles(
      titleOf,
      EntityTableName.ACTIVITY,
      deal?.dealActivity,
      "activity",
    ),
    skills: optionTitles(
      titleOf,
      EntityTableName.SKILL,
      deal?.dealSkill,
      "skill",
    ),
    districts: optionTitles(
      titleOf,
      EntityTableName.DISTRICT,
      deal?.dealDistrict,
      "district",
    ),
    availability: joinCsvAvailability(
      getAvailabilityTryCatch(deal?.dealTimeslot ?? []) ?? [],
    ),
    statusTypes: joinCsvList(
      volunteerTypesFromStatusType(volunteer.statusType),
    ),
    statusEngagement: volunteer.statusEngagement ?? "",
    goodConductCertificate: (showPerson && volunteer.statusCGC) || "",
    measlesVaccination: (showPerson && volunteer.statusVaccination) || "",
    infoAbout: (showPerson && volunteer.infoAbout) || "",
    infoExperience: (showPerson && volunteer.infoExperience) || "",
    opportunities: joinCsvList(extra.opportunities),
    totalHours: extra.totalHours ? formatCsvHours(extra.totalHours, lang) : "",
    appreciations: joinCsvList(extra.appreciations),
  };
}

function opportunityExportCells(
  opportunity: Opportunity,
  dto: ApiOpportunityGetList,
  extra: OpportunityExportExtras,
  titleOf: OptionTitles,
): Record<OpportunityExportCsvColumn, string> {
  const address = opportunity.address;
  return {
    title: dto.title ?? "",
    agentTitle: dto.agentTitle ?? "",
    category: extra.categoryTitle,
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
    activities: joinCsvTitles(
      (dto.activities ?? []).map(({ id }) =>
        titleOf(EntityTableName.ACTIVITY, { id: Number(id) }),
      ),
    ),
    skills: optionTitles(
      titleOf,
      EntityTableName.SKILL,
      opportunity.deal?.dealSkill,
      "skill",
    ),
    description: getOpportunityDescription(opportunity) ?? "",
    numberOfVolunteers:
      dto.numberOfVolunteers === undefined || dto.numberOfVolunteers === null
        ? ""
        : String(dto.numberOfVolunteers),
    volunteerNames: joinCsvList(extra.matchedNames),
    matchedVolunteerCount: String(extra.matchedCount),
    createdAt: new Date(opportunity.createdAt).toISOString(),
  };
}

export function dtoVolunteerExportRow(
  volunteer: Volunteer,
  extra: VolunteerExportExtras,
  showPerson: boolean,
  titleOf: OptionTitles,
  lang: Lang,
): string[] | undefined {
  try {
    const cells = volunteerExportCells(
      volunteer,
      extra,
      showPerson,
      titleOf,
      lang,
    );
    return VOLUNTEER_EXPORT_CSV_COLUMNS.map((column) => cells[column]);
  } catch (error) {
    logger.error(`Error exporting volunteer (id:${volunteer.id}): ${error}`);
  }
}

export function dtoOpportunityExportRow(
  opportunity: Opportunity,
  dto: ApiOpportunityGetList,
  extra: OpportunityExportExtras,
  titleOf: OptionTitles,
): string[] | undefined {
  try {
    const cells = opportunityExportCells(opportunity, dto, extra, titleOf);
    return OPPORTUNITY_EXPORT_CSV_COLUMNS.map((column) => cells[column]);
  } catch (error) {
    logger.error(
      `Error exporting opportunity (id:${opportunity.id}): ${error}`,
    );
  }
}
