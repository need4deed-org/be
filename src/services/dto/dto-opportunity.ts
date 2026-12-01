import {
  ApiOpportunityAddress,
  ApiOpportunityContact,
  ApiOpportunityGet,
  ApiOpportunityGetList,
  ApiVolunteerOpportunityGetList,
  Lang,
  OpportunityType,
  OpportunityVolunteerStatusType,
} from "need4deed-sdk";
import Comment from "../../data/entity/comment.entity";
import Deal from "../../data/entity/deal.entity";
import Address from "../../data/entity/location/address.entity";
import Postcode from "../../data/entity/location/postcode.entity";
import Accompanying from "../../data/entity/opportunity/accompanying.entity";
import Opportunity from "../../data/entity/opportunity/opportunity.entity";
import { Centroid, firstDistrictPostcode } from "../../data/utils/get-district";
import logger from "../../logger";
import { isNoMatchFound } from "../../server/utils/data/no-match-found";
import {
  formatAppointmentDateTime,
  formatDate,
  formatTime,
  tryCatchFn,
} from "../utils";
import { dtoOpportunityAccompanying } from "./dto-accompanying";
import { dtoOpportunityAgent } from "./dto-agent";
import { commentSerializer } from "./dto-comment";
import { getAvailability, getCoordinates } from "./utils";

interface MapPinResolution {
  lat: number | null;
  lon: number | null;
  neededDistrictId?: number;
}

// Pins don't depend on status (be#1283): the list's status filter decides what
// the map shows. An opportunity still gets no pin when neither its own/agent
// postcode nor its district has coordinates.
function resolveMapPin(opportunity: Opportunity): MapPinResolution {
  const coordinates = getCoordinates(
    getOwnLocationPostcode(opportunity) ?? opportunity.agent?.address?.postcode,
  );
  if (coordinates.latitude !== null && coordinates.longitude !== null) {
    return { lat: coordinates.latitude, lon: coordinates.longitude };
  }

  return {
    lat: null,
    lon: null,
    neededDistrictId: getOpportunityLocation(opportunity).districtId,
  };
}

export function getOpportunityDistrictIdNeedingCentroid(
  opportunity: Opportunity,
): number | undefined {
  return resolveMapPin(opportunity).neededDistrictId;
}

function getOpportunityCoordinates(
  opportunity: Opportunity,
  districtCentroid?: Centroid,
): {
  lat: number | null;
  lon: number | null;
} {
  const resolved = resolveMapPin(opportunity);
  if (resolved.neededDistrictId === undefined) {
    return { lat: resolved.lat, lon: resolved.lon };
  }
  return {
    lat: districtCentroid?.latitude ?? null,
    lon: districtCentroid?.longitude ?? null,
  };
}

export const getAvailabilityTryCatch = tryCatchFn(getAvailability, (error) => {
  logger.error(`Error getting availability for opportunity: ${error}`);
});

export function getOpportunityDescription(opportunity: Opportunity) {
  if (opportunity.type === OpportunityType.ACCOMPANYING) {
    return opportunity.infoConfidential;
  }
  return opportunity.info;
}

export function accompanyingForType(
  opportunity: Opportunity,
): Accompanying | undefined {
  return opportunity.type === OpportunityType.ACCOMPANYING
    ? opportunity.accompanying
    : undefined;
}

interface OpportunityLocation {
  postcode: string | null;
  districtId: number | undefined;
}

export function getAppointmentDistrictId(
  opportunity: Opportunity,
): number | undefined {
  return firstDistrictPostcode(
    accompanyingForType(opportunity)?.postcode?.districtPostcode,
  )?.districtId;
}

export function getOwnLocationPostcode(
  opportunity: Opportunity,
): Postcode | undefined {
  if (opportunity.type === OpportunityType.ACCOMPANYING) {
    return opportunity.accompanying?.postcode ?? undefined;
  }
  return opportunity.address?.postcode;
}

export function getOpportunityLocation(
  opportunity: Opportunity,
): OpportunityLocation {
  const storedDistrictId = opportunity.district?.id ?? opportunity.districtId;
  const ownPostcode = getOwnLocationPostcode(opportunity);
  if (ownPostcode) {
    return {
      postcode: ownPostcode.value ?? null,
      districtId:
        firstDistrictPostcode(ownPostcode.districtPostcode)?.districtId ??
        storedDistrictId,
    };
  }
  return {
    postcode: opportunity.deal?.postcode?.value ?? null,
    districtId: storedDistrictId,
  };
}

export function getOpportunityContact(
  opportunity: Opportunity,
): ApiOpportunityContact {
  const submitter = opportunity.submittedByPerson;
  const submitterStillAtAgent =
    !!submitter &&
    !!opportunity.agentId &&
    !!submitter.agentPerson?.some((ap) => ap.agentId === opportunity.agentId);

  const person =
    opportunity.contactPerson ??
    (submitterStillAtAgent
      ? submitter
      : opportunity.agent?.representative?.person);

  return {
    id: person?.id,
    name: person?.name,
    phone: person?.phone,
    email: person?.email,
    waysToContact: person?.preferredCommunicationType,
  };
}

const EMPTY_DEAL = {
  categoryId: null,
  dealLanguage: [],
  dealActivity: [],
  dealSkill: [],
  dealDistrict: [],
  dealTimeslot: [],
} as unknown as Deal;

function dealOrEmpty(opportunity: Opportunity): Deal {
  return opportunity.deal ?? EMPTY_DEAL;
}

export function dtoOpportunityGetList(
  opportunity: Opportunity,
  districtCentroid?: Centroid,
): ApiOpportunityGetList {
  const deal = dealOrEmpty(opportunity);
  const location = getOpportunityLocation(opportunity);
  const { appointmentDate, appointmentTime } = formatAppointmentDateTime(
    opportunity.onetimer?.date,
  );

  return {
    id: opportunity.id,
    title: opportunity.title,
    category: { id: deal.categoryId },
    district: { id: location.districtId },
    volunteerType: opportunity.type,
    statusOpportunity: opportunity.status,
    statusMatch: opportunity.statusMatch,
    noMatchFound: isNoMatchFound(opportunity),
    numberOfVolunteers: opportunity.numberVolunteers,
    createdAt: opportunity.createdAt,
    languages: deal.dealLanguage.filter(Boolean).map((pl) => ({
      id: pl.language.id,
      title: pl.language.title,
      proficiency: pl.proficiency,
      purpose: pl.purpose,
    })),
    activities: deal.dealActivity.filter(Boolean).map((pa) => ({
      id: pa.activity.id,
    })),
    location: deal.dealDistrict.filter(Boolean).map((ld) => ({
      id: ld.district.id,
    })),
    availability: getAvailabilityTryCatch(deal.dealTimeslot) ?? [],
    accompanyingDetails: dtoOpportunityAccompanying(
      accompanyingForType(opportunity)!,
      opportunity.onetimer?.date,
      undefined,
      getAppointmentDistrictId(opportunity),
    ),
    agentTitle: opportunity.agent?.title ?? "",
    agentId: opportunity.agentId,
    appointmentDate,
    appointmentTime,
    volunteerNames: (opportunity.opportunityVolunteer ?? [])
      .filter((ov) => ov.status === OpportunityVolunteerStatusType.MATCHED)
      .map((ov) => ov.volunteer?.person?.name)
      .filter((name): name is string => Boolean(name)),
    ...getOpportunityCoordinates(opportunity, districtCentroid),
    postcode: location.postcode,
    originalLanguage:
      (opportunity.originalLanguage?.isoCode as Lang | undefined) ?? Lang.DE,
  } as ApiOpportunityGetList;
}

export function dtoVolunteerOpportunityGetList(
  opportunity: Opportunity,
): ApiVolunteerOpportunityGetList {
  const deal = dealOrEmpty(opportunity);
  const location = getOpportunityLocation(opportunity);
  return {
    id: opportunity.id,
    title: opportunity.title,
    createdAt: opportunity.createdAt,
    category: { id: deal.categoryId },
    ...(location.districtId ? { district: { id: location.districtId } } : {}),
    volunteerType: opportunity.type,
    statusOpportunity: opportunity.status,
    languages: deal.dealLanguage.filter(Boolean).map((pl) => ({
      id: pl.language.id,
      title: pl.language.title,
      proficiency: pl.proficiency,
    })),
    activities: deal.dealActivity.filter(Boolean).map((pa) => ({
      id: pa.activity.id,
    })),
    location: deal.dealDistrict.filter(Boolean).map((ld) => ({
      id: ld.district.id,
    })),
    availability: getAvailabilityTryCatch(deal.dealTimeslot) ?? [],
    accompanyingDetails: dtoOpportunityAccompanying(
      accompanyingForType(opportunity)!,
      opportunity.onetimer?.date,
      deal.dealLanguage,
      getAppointmentDistrictId(opportunity),
    ),
    statusMatch: opportunity.statusMatch,
    postcode: location.postcode,
  } as ApiVolunteerOpportunityGetList;
}

function dtoOpportunityAddress(
  address: Address | null | undefined,
): ApiOpportunityAddress | null {
  if (!address) {
    return null;
  }
  return {
    street: address.street,
    postcode: address.postcode?.value ?? "",
    city: address.city,
  };
}

export function dtoOpportunityGet(
  opportunityComments: Opportunity & { comments: Comment[] },
  districtCentroid?: Centroid,
): ApiOpportunityGet {
  const deal = dealOrEmpty(opportunityComments);
  const location = getOpportunityLocation(opportunityComments);
  const eventStart =
    opportunityComments.type === OpportunityType.EVENTS
      ? opportunityComments.onetimer?.date
      : undefined;

  const { appointmentDate, appointmentTime } = formatAppointmentDateTime(
    opportunityComments.onetimer?.date,
  );

  return {
    id: opportunityComments.id,
    title: opportunityComments.title,
    originalLanguage:
      (opportunityComments.originalLanguage?.isoCode as Lang | undefined) ??
      Lang.DE,
    volunteerType: opportunityComments.type,
    statusOpportunity: opportunityComments.status,
    createdAt: opportunityComments.createdAt,
    category: { id: deal.categoryId },
    district: { id: location.districtId },
    postcode: location.postcode,
    description: getOpportunityDescription(opportunityComments) ?? "",
    numberOfVolunteers: opportunityComments.numberVolunteers,
    agentTitle: opportunityComments.agent?.title ?? "",
    agentId: opportunityComments.agentId,
    appointmentDate,
    appointmentTime,
    languages: deal.dealLanguage.filter(Boolean).map((pl) => ({
      id: pl.language.id,
      title: pl.language.title,
      proficiency: pl.proficiency,
      purpose: pl.purpose,
    })),
    activities: deal.dealActivity.filter(Boolean).map((pa) => ({
      id: pa.activity.id,
    })),
    skills: deal.dealSkill.filter(Boolean).map((ps) => ({
      id: ps.skill.id,
    })),
    location: deal.dealDistrict.filter(Boolean).map((ld) => ({
      id: ld.district.id,
    })),
    availability: getAvailabilityTryCatch(deal.dealTimeslot) ?? [],
    contact: getOpportunityContact(opportunityComments),
    agent: dtoOpportunityAgent(opportunityComments.agent!),
    accompanyingDetails: dtoOpportunityAccompanying(
      accompanyingForType(opportunityComments)!,
      opportunityComments.onetimer?.date,
      deal.dealLanguage,
      getAppointmentDistrictId(opportunityComments),
    ),
    event: eventStart
      ? {
          date: formatDate(eventStart),
          time: formatTime(eventStart),
        }
      : undefined,
    address: dtoOpportunityAddress(opportunityComments.address),
    comments: opportunityComments.comments.map(commentSerializer),
    statusMatch: opportunityComments.statusMatch,
    noMatchFound: isNoMatchFound(opportunityComments),
    ...getOpportunityCoordinates(opportunityComments, districtCentroid),
  } as ApiOpportunityGet;
}
