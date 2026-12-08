import {
  Address,
  ApiPersonGet,
  ApiVolunteerGet,
  ApiVolunteerGetList,
  TimedText,
} from "need4deed-sdk";
import Comment from "../../data/entity/comment.entity";
import Timeline from "../../data/entity/timeline.entity";
import Volunteer from "../../data/entity/volunteer/volunteer.entity";
import logger from "../../logger";
import { legacyStatusType } from "../../server/utils/data/volunteer-types";
import { UNKNOWN_AUTHOR } from "./dto-comment";
import {
  getAvailability,
  getCoordinates,
  getLanguages,
  getOptionItems,
} from "./utils";

export function volunteerListSerializer(
  volunteer: Volunteer,
): ApiVolunteerGetList {
  try {
    const id = volunteer.id;
    const statusEngagement = volunteer.statusEngagement;
    const statusMatch = volunteer.statusMatch ?? null;
    const statusCommunication = volunteer.statusCommunication ?? null;
    const name = volunteer.person.name;
    const email = volunteer.person.email;
    const avatarUrl = volunteer.person?.avatarUrl || null;
    const languages = getLanguages(volunteer.deal.dealLanguage) ?? [];
    const availability = getAvailability(volunteer.deal.dealTimeslot) ?? [];
    const activities =
      getOptionItems(volunteer.deal.dealActivity, "activity") ?? [];
    const skills = getOptionItems(volunteer.deal.dealSkill, "skill") ?? [];
    const locations =
      getOptionItems(volunteer.deal.dealDistrict, "district") ?? [];
    const { latitude: lat, longitude: lon } = getCoordinates(
      volunteer.person.address?.postcode,
    );

    return {
      id,
      ownerAgentId: volunteer.ownerAgentId ?? null,
      statusEngagement,
      statusType: legacyStatusType(volunteer.statusTypes),
      statusTypes: volunteer.statusTypes ?? [],
      statusMatch,
      statusCommunication,
      name,
      email,
      avatarUrl,
      languages,
      availability,
      activities,
      skills,
      locations,
      lat,
      lon,
    };
  } catch (error) {
    logger.error(`Error serializing volunteer (id:${volunteer.id}): ${error}`);
  }
}

export function volunteerSerializer(
  volunteer: Volunteer,
  volunteerComments: Comment[],
  timedEvents: Timeline[],
): ApiVolunteerGet {
  const address: Address | null = volunteer.person.address
    ? {
        ...volunteer.person.address,
        id: volunteer.person.address.id,
        postcode: {
          ...volunteer.person.address.postcode,
          id: volunteer.person.address.postcode.id,
          code: volunteer.person.address.postcode.value,
          ...getCoordinates(volunteer.person.address.postcode),
        },
      }
    : null;

  const comments: TimedText[] = volunteerComments.map((comment) => {
    if (!comment.user.person) {
      logger.warn(
        `Comment: user with id ${comment.user.id} is missing person relation.`,
      );
    }
    return {
      id: comment.id,
      timestamp: comment.updatedAt,
      content: comment.text,
      authorName: comment.user.person?.name || UNKNOWN_AUTHOR,
    };
  });

  const timelineLogs: TimedText[] = timedEvents.map(
    ({ id, timestamp, content }) => ({
      id,
      timestamp,
      content,
      authorName: "",
    }),
  );
  const person: ApiPersonGet = {
    id: volunteer.person.id,
    email: volunteer.person.email,
    firstName: volunteer.person.firstName,
    lastName: volunteer.person.lastName,
    middleName: volunteer.person.middleName,
    phone: volunteer.person.phone,
    landline: volunteer.person.landline,
    avatarUrl: volunteer.person?.avatarUrl || null,
    address,
  };
  const preferredCommunicationType = volunteer.preferredCommunicationType;
  const goodConductCertificate = volunteer.statusCGC;
  const infoAbout = volunteer.infoAbout;
  const infoExperience = volunteer.infoExperience;
  const measlesVaccination = volunteer.statusVaccination;
  const opportunities = [];
  const opportunitiesApplied = [];
  const opportunitiesMatched = [];
  const createdAt = volunteer.createdAt;
  const updatedAt = volunteer.updatedAt;
  const activities = getOptionItems(volunteer.deal.dealActivity, "activity");
  const skills = getOptionItems(volunteer.deal.dealSkill, "skill");
  const locations = getOptionItems(volunteer.deal.dealDistrict, "district");

  const languages = getLanguages(volunteer.deal.dealLanguage);
  const availability = getAvailability(volunteer.deal.dealTimeslot);

  return {
    id: volunteer.id,
    ownerAgentId: volunteer.ownerAgentId ?? null,
    person,
    statusEngagement: volunteer.statusEngagement,
    statusCommunication: volunteer.statusCommunication,
    statusAppreciation: volunteer.statusAppreciation,
    statusType: legacyStatusType(volunteer.statusTypes),
    statusTypes: volunteer.statusTypes ?? [],
    statusMatch: volunteer.statusMatch,
    statusCgcProcess: volunteer.statusCgcProcess,
    dateReturn: volunteer.dateReturn,
    preferredCommunicationType,
    comments,
    goodConductCertificate,
    infoAbout,
    infoExperience,
    measlesVaccination,
    statusVaccinationDate: volunteer.statusVaccinationDate ?? null,
    statusCGCApplicationDate: volunteer.statusCGCApplicationDate ?? null,
    statusCGCDate: volunteer.statusCGCDate ?? null,
    opportunities,
    opportunitiesApplied,
    opportunitiesMatched,
    timelineLogs,
    createdAt,
    updatedAt,
    languages,
    availability,
    activities,
    skills,
    locations,
  } as unknown as ApiVolunteerGet;
}
